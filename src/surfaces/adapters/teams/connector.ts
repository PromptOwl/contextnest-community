/**
 * The Teams adapter (PO-1050): the Surfaces connector contract over the Bot
 * Connector REST API and one Graph read. A thin translation layer: the gate,
 * buffer, windows, judge, guard, cards and commits are the Slack ones.
 *
 *  - Identity: a person's surface_user_id is their aadObjectId; the workspace
 *    is the tenant id.
 *  - Event-driven only: no channel history is ever read (EX-12). An explicit
 *    ask is drafted from the messages Nest already holds.
 *  - members() fails closed: a channel Nest hasn't seen, a private or shared
 *    channel, a Graph or roster error, a page it can't finish → known:false.
 *  - Teams has no ephemeral message: a private note goes to the person's 1:1
 *    chat with the bot.
 */
import type {
  ApprovalMessage,
  ApprovalMessageRef,
  BindingRef,
  CardRef,
  MembersResult,
  ProposalView,
  SurfaceConnector,
  SurfaceInstallRef,
  SurfaceMember,
  SurfaceMessage,
  SurfaceSignal,
  SurfaceUserProfile,
  VerifyResult,
} from "../../contract.js";
import { SurfaceRateLimited } from "../../contract.js";
import type { CardModel, CardOutcome } from "../../core/card-model.js";
import { nameableReviewers } from "../../core/reviewers.js";
import { REMEMBER_RE, SKIP_ME_RE } from "../../core/gate.js";
import { getInstall, type InstallRow } from "../../services/install-store.js";
import { UNSUPPORTED_CHANNEL } from "../../services/binding-service.js";
import { getSecret } from "../../services/secret-store.js";
import { cacheProfiles, getProfile } from "../../services/identity-service.js";
import { logCaught } from "../../log.js";
import { botCall, graphGet, seg, teamsErrorCode } from "./api.js";
import { verifyBotToken } from "./verify.js";
import { adaptiveCard, approvalCard, attachment, defuse, proposalCard, type Audience } from "./cards.js";
import { teamsEnabled } from "../../flags.js";
import { bfIdFor, cardOf, channelRef, rememberCard, rememberUser, serviceUrlFor } from "./refs.js";

type Card = Record<string, any>;
const MAX_MEMBER_PAGES = 50;

export const MESSAGES_PATH = /\/surfaces\/teams\/([^/]+)\/messages$/;

// ─── normalize ───────────────────────────────────────────────────────────────

/** The tenant an activity says it comes from. */
export function activityTenant(a: Record<string, any>): string | null {
  const t = a.channelData?.tenant?.id ?? a.conversation?.tenantId;
  return typeof t === "string" && t ? t : null;
}

/** "19:…@thread.tacv2;messageid=123" → the channel and the thread root. */
export function splitConversation(a: Record<string, any>): { channel: string; root: string | null } {
  const conv = String(a.conversation?.id ?? "");
  const channel = String(a.channelData?.channel?.id ?? conv.split(";")[0]);
  const m = /;messageid=([^;]+)$/.exec(conv);
  return { channel, root: m ? m[1] : a.replyToId ? String(a.replyToId) : null };
}

/**
 * A message id as a Slack-style ts ("seconds.micro"): ordering and the card's
 * time range read it. Teams channel message ids are epoch milliseconds.
 */
export function tsOf(a: Record<string, any>): string {
  const id = String(a.id ?? "");
  const ms = /^\d{12,14}$/.test(id) ? Number(id) : Date.parse(String(a.timestamp ?? "")) || Date.now();
  return `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, "0")}000`;
}

/** Was the bot @mentioned? Then the text without the mention. */
function mentionText(a: Record<string, any>): { mentioned: boolean; text: string } {
  const bot = String(a.recipient?.id ?? "");
  const mentioned = (a.entities ?? []).some((e: any) => e?.type === "mention" && e?.mentioned?.id && String(e.mentioned.id) === bot);
  return { mentioned, text: String(a.text ?? "").replace(/<at>[^<]*<\/at>/gi, " ").replace(/\s+/g, " ").trim() };
}

/**
 * A channel activity → contract messages. Every Teams post is a thread: a
 * message's thread is its root's id, which for a new post is its own id. The
 * ts is the id written as seconds, so a new post still starts its own window
 * (and its card goes into that thread).
 */
export function normalizeTeams(a: Record<string, any>): SurfaceMessage[] | SurfaceSignal {
  if (a.conversation?.conversationType !== "channel") return [];
  const workspace = activityTenant(a) ?? "";
  const { channel, root } = splitConversation(a);
  const id = String(a.id ?? "");
  const thread = root ?? id;
  const author = { id: String(a.from?.aadObjectId ?? ""), is_bot: false, is_guest: false, is_external: false };
  const base = { surface: "teams" as const, workspace, conversation: channel, thread, author, ts: tsOf(a) };
  if (a.type === "messageDelete") return [{ ...base, text: "", kind: "delete" }];
  if (a.type === "messageUpdate") return [{ ...base, text: mentionText(a).text, kind: "edit" }];
  if (a.type !== "message") return [];
  const { mentioned, text } = mentionText(a);
  if (mentioned && SKIP_ME_RE.test(text)) return [{ ...base, text: "", kind: "optout" }];
  if (mentioned && REMEMBER_RE.test(text)) {
    return [{ ...base, text: "", kind: "explicit_ask", ask_via: "mention", target: { id: thread, author: null, thread } }];
  }
  return [{ ...base, text, kind: "message" }];
}

// ─── text: mentions and links ────────────────────────────────────────────────

async function nameOf(installId: string, aad: string): Promise<string> {
  const p = await getProfile(installId, aad).catch(() => null);
  return p?.display_name ? defuse(p.display_name) : "a teammate";
}

/** Core text (Slack mrkdwn) → Teams: "<@aad>" → the person's name, "<url|label>" → a markdown link. */
export async function teamsText(installId: string, s: string): Promise<string> {
  let out = s;
  for (const id of new Set([...s.matchAll(/<@([A-Za-z0-9_-]{1,64})>/g)].map((m) => m[1]))) {
    out = out.split(`<@${id}>`).join(await nameOf(installId, id));
  }
  return out.replace(/<(https:\/\/[^|>\s]+)\|([^>]*)>/g, "[$2]($1)").replace(/<(https:\/\/[^|>\s]+)>/g, "$1");
}

/** The same, for every string in a card. */
export async function resolveCard(installId: string, card: Card): Promise<Card> {
  const json = JSON.stringify(card);
  if (!/<@|<https:/.test(json)) return card;
  const walk = async (v: any): Promise<any> => {
    if (typeof v === "string") return teamsText(installId, v);
    if (Array.isArray(v)) return Promise.all(v.map(walk));
    if (v && typeof v === "object") {
      const o: Record<string, any> = {};
      for (const [k, x] of Object.entries(v)) o[k] = await walk(x);
      return o;
    }
    return v;
  };
  return walk(card);
}

// ─── cards ───────────────────────────────────────────────────────────────────

/** Who can approve: the eligible reviewers in this channel, named, and their Bot Framework ids. */
export async function audienceFor(installId: string, proposalId: string): Promise<Audience> {
  const none: Audience = { names: null, userIds: [] };
  const { getProposal, getItems } = await import("../../services/card-service.js");
  const { getBindingRow } = await import("../../services/binding-service.js");
  const { eligibleReviewers } = await import("../../services/routing-service.js");
  const p = await getProposal(proposalId);
  const b = p ? await getBindingRow(p.binding_id) : null;
  if (!p || !b) return none;
  try {
    const { eligible, members } = await eligibleReviewers(p, b, await getItems(p.id));
    const aads = nameableReviewers(eligible, [...members.keys()]).map((u) => members.get(u)!).filter(Boolean);
    const userIds: string[] = [];
    for (const aad of aads.slice(0, 60)) {
      const id = await bfIdFor(installId, aad);
      if (id) userIds.push(id);
    }
    return { names: aads.length ? aads.map((a) => `<@${a}>`).join(", ") : null, userIds };
  } catch (err) {
    logCaught("card", err, { install: installId, proposal: proposalId, call: "audience" }, "warn");
    return none;
  }
}

/** A view without a CardModel (the explicit-ask path, the contract fixture): title, summary, folder · nest. */
function plainCard(view: ProposalView): Card {
  return adaptiveCard([
    { type: "TextBlock", wrap: true, text: `This looks worth keeping: **${defuse(view.title)}**` },
    { type: "TextBlock", wrap: true, text: defuse(view.summary) },
    { type: "TextBlock", wrap: true, size: "Small", isSubtle: true, text: `📁 ${defuse(view.folder)} in ${defuse(view.nest_name)}` },
  ]);
}

/** The card a view shows in the channel (the base card; the outcome once decided). */
export async function channelCard(installId: string, view: ProposalView): Promise<Card> {
  const m = view.card as CardModel | undefined;
  if (!m) return plainCard(view);
  const a = m.outcome ? { names: null, userIds: [] } : await audienceFor(installId, m.proposal_id);
  return resolveCard(installId, proposalCard(m, a));
}

/**
 * The card a proposal shows now, rebuilt from the database (any instance,
 * after a restart): the decided card when `outcome` is given, else the base card.
 */
export async function cardFor(installId: string, proposalId: string, outcome: CardOutcome | null = null): Promise<Card | null> {
  const { getProposal, getItems, buildCardModel } = await import("../../services/card-service.js");
  const { getBindingRow } = await import("../../services/binding-service.js");
  const p = await getProposal(proposalId);
  const b = p ? await getBindingRow(p.binding_id) : null;
  if (!p || !b || b.install_id !== installId) return null;
  const m = await buildCardModel(p, b, await getItems(p.id), outcome);
  const a = m.outcome ? { names: null, userIds: [] } : await audienceFor(installId, p.id);
  return resolveCard(installId, proposalCard(m, a));
}

/** The card already posted for this proposal (idempotency, AC-CON-01): the proposal row, else the adapter's record. */
async function postedRef(installId: string, proposalId: string): Promise<CardRef | null> {
  const { getProposal, parseRef } = await import("../../services/card-service.js");
  const p = await getProposal(proposalId);
  const fromRow = p ? parseRef(p.card_ref) : null;
  if (fromRow && fromRow.surface === "teams") return fromRow;
  return (await cardOf(proposalId, installId))?.ref ?? null;
}

async function installOf(installId: string): Promise<InstallRow> {
  const i = await getInstall(installId);
  if (!i || i.surface !== "teams") throw new Error("not a teams install");
  return i;
}

async function serviceUrl(installId: string, channel?: string | null): Promise<string> {
  const u = await serviceUrlFor(installId, channel);
  if (!u) throw new Error("no service url");
  return u;
}

/** Post into a channel (a thread when `root` is set). Returns the new activity id. */
async function postTo(installId: string, channel: string, root: string | null, activity: Record<string, unknown>): Promise<{ conversation: string; id: string }> {
  const conversation = root ? `${channel};messageid=${root}` : channel;
  const r = await botCall(installId, await serviceUrl(installId, channel), "POST", `v3/conversations/${seg(conversation)}/activities`, { type: "message", ...activity });
  return { conversation, id: String(r.id ?? "") };
}

/** Open (or reuse) the bot's 1:1 chat with a person and post into it. */
export async function postDirect(install: InstallRow, aad: string, activity: Record<string, unknown>, conversationId?: string | null): Promise<{ conversation: string; id: string } | null> {
  const url = await serviceUrl(install.id);
  let conv = conversationId ?? null;
  if (!conv) {
    const bf = await bfIdFor(install.id, aad);
    if (!bf) return null;
    const r = await botCall(install.id, url, "POST", "v3/conversations", {
      bot: { id: install.bot_user_id },
      members: [{ id: bf }],
      isGroup: false,
      tenantId: install.tenant_key,
      channelData: { tenant: { id: install.tenant_key } },
    });
    conv = typeof r.id === "string" ? r.id : null;
    if (!conv) return null;
  }
  const r = await botCall(install.id, url, "POST", `v3/conversations/${seg(conv)}/activities`, { type: "message", ...activity });
  return { conversation: conv, id: String(r.id ?? "") };
}

const textActivity = async (installId: string, text: string) => ({ text: await teamsText(installId, text), textFormat: "markdown" });

// ─── the connector ───────────────────────────────────────────────────────────

function profileOf(m: Record<string, any>, tenant: string): SurfaceUserProfile {
  const memberTenant = typeof m.tenantId === "string" ? m.tenantId : null;
  const guest = String(m.userRole ?? "").toLowerCase() === "guest";
  const home = !!memberTenant && memberTenant === tenant;
  const upn = typeof m.userPrincipalName === "string" && m.userPrincipalName.includes("@") ? m.userPrincipalName : null;
  const mail = typeof m.email === "string" && m.email.includes("@") ? m.email : null;
  return {
    surface_user_id: String(m.aadObjectId),
    home_team_id: memberTenant,
    enterprise_id: null,
    // Only the sign-in name (UPN) of a member of the install's own tenant is vouched
    // for; Entra `mail` can be set by others, so it waits for review (as an unconfirmed Slack email).
    email: upn ?? mail,
    email_confirmed: home && !guest && !!upn ? true : null,
    is_restricted: guest,
    is_ultra_restricted: false,
    is_stranger: !home,
    is_bot: false,
    deleted: false,
    user_role: typeof m.userRole === "string" ? m.userRole : null,
    display_name: typeof m.name === "string" ? m.name : typeof m.givenName === "string" ? m.givenName : null,
  };
}

export function createTeamsConnector(): SurfaceConnector {
  return {
    surface: "teams",

    /**
     * /surfaces/teams/:installId/messages: a Bot Framework JWT for that install's
     * app (else 401), from the bound tenant — or, before the claim, the tenant
     * the credentials name (else 403).
     */
    async verify(request: Request): Promise<VerifyResult> {
      const m = MESSAGES_PATH.exec(new URL(request.url).pathname);
      const install = m ? await getInstall(m[1]) : null;
      if (!install || install.surface !== "teams" || (install.status !== "pending" && install.status !== "active")) return { ok: false, status: 401 };
      let activity: Record<string, any> = {};
      try {
        activity = (await request.clone().json()) as Record<string, any>;
      } catch {
        activity = {};
      }
      if (!(await verifyBotToken(request.headers.get("authorization"), await getSecret(install.id, "app_id"), activity.serviceUrl))) return { ok: false, status: 401 };
      const tenant = activityTenant(activity);
      const want = install.status === "active" ? install.tenant_key : await getSecret(install.id, "tenant_id");
      if (!tenant || !want || tenant !== want) return { ok: false, status: 403 };
      return { ok: true, install_id: install.id };
    },

    normalize(event: unknown) {
      return normalizeTeams((event ?? {}) as Record<string, any>);
    },

    async members(install: SurfaceInstallRef, conversation: string): Promise<MembersResult> {
      try {
        const ref = await channelRef(install.id, conversation);
        if (!ref?.team_id || !ref.aad_group_id) return { known: false, reason: "unknown_channel" };
        // Private and shared channels are refused in this version (AC-TMS-06).
        const info = await graphGet(install.id, `teams/${seg(ref.aad_group_id)}/channels/${seg(conversation)}`);
        if (info.membershipType !== "standard") return { known: false, reason: UNSUPPORTED_CHANNEL };
        const url = await serviceUrl(install.id, conversation);
        const raw: Array<Record<string, any>> = [];
        let token = "";
        for (let page = 0; ; page++) {
          if (page >= MAX_MEMBER_PAGES) return { known: false, reason: "incomplete" };
          const r = await botCall(install.id, url, "GET", `v3/conversations/${seg(conversation)}/pagedmembers?pageSize=500${token ? `&continuationToken=${encodeURIComponent(token)}` : ""}`);
          if (!Array.isArray(r.members)) return { known: false, reason: "malformed" };
          raw.push(...r.members);
          token = typeof r.continuationToken === "string" ? r.continuationToken : "";
          if (!token) break;
        }
        const tenant = install.tenant_key;
        const members: SurfaceMember[] = [];
        const profiles: SurfaceUserProfile[] = [];
        for (const m of raw) {
          if (typeof m.aadObjectId !== "string" || !m.aadObjectId) return { known: false, reason: "profile_unreadable" };
          const p = profileOf(m, tenant);
          profiles.push(p);
          if (typeof m.id === "string") await rememberUser(install.id, m.aadObjectId, m.id);
          members.push({ surface_user_id: p.surface_user_id, is_bot: false, is_guest: p.is_restricted, is_external: p.is_stranger, home_tenant: p.home_team_id });
        }
        await cacheProfiles(install.id, profiles);
        return {
          known: true,
          complete: true,
          members,
          conversation: {
            id: conversation,
            name: typeof info.displayName === "string" ? info.displayName : null,
            kind: "teams_standard",
            is_private: false,
            is_ext_shared: false,
            // A team's General channel has the team's own id.
            is_general: conversation === ref.team_id,
            enumerable: true,
          },
        };
      } catch (err) {
        logCaught("guard", err, { install: install.id, call: "members" }, "warn"); // unknown members: fails closed
        return { known: false, reason: err instanceof SurfaceRateLimited ? "ratelimited" : "error" };
      }
    },

    /** A person's profile from a team the bot is in (Bot Connector "get member"). */
    async userProfile(install: SurfaceInstallRef, surfaceUserId: string): Promise<SurfaceUserProfile | null> {
      const { knownTeams } = await import("./refs.js");
      const url = await serviceUrlFor(install.id);
      if (!url) return null;
      for (const team of (await knownTeams(install.id)).slice(0, 5)) {
        try {
          const m = await botCall(install.id, url, "GET", `v3/conversations/${seg(team)}/members/${seg(surfaceUserId)}`);
          if (typeof m.aadObjectId === "string") {
            if (typeof m.id === "string") await rememberUser(install.id, m.aadObjectId, m.id);
            return profileOf(m, install.tenant_key);
          }
        } catch (err) {
          if (teamsErrorCode(err) !== "MemberNotFoundInConversation") logCaught("identity", err, { install: install.id, call: "get_member" }, "warn");
        }
      }
      return null;
    },

    async postProposal(binding: BindingRef, view: ProposalView): Promise<CardRef> {
      const seen = await postedRef(binding.install_id, view.proposal_id);
      if (seen) return seen;
      const card = await channelCard(binding.install_id, view);
      const r = await postTo(binding.install_id, binding.conversation_id, view.thread_ref ?? null, { attachments: [attachment(card)] });
      const ref: CardRef = { surface: "teams", conversation: r.conversation, message_ref: r.id };
      await rememberCard(binding.install_id, view.proposal_id, { surface: "teams", conversation: ref.conversation, message_ref: ref.message_ref });
      return ref;
    },

    async updateProposal(ref: CardRef, view: ProposalView): Promise<void> {
      const { getProposal } = await import("../../services/card-service.js");
      const { getBindingRow } = await import("../../services/binding-service.js");
      const p = await getProposal(view.proposal_id);
      const installId = (p ? (await getBindingRow(p.binding_id))?.install_id : null) ?? (await cardOf(view.proposal_id))?.install_id ?? null;
      if (!installId) return;
      const card = await channelCard(installId, view);
      // In place (AC-TMS-10): updateActivity on the card's own conversation and id.
      await botCall(installId, await serviceUrl(installId, ref.conversation), "PUT", `v3/conversations/${seg(ref.conversation)}/activities/${seg(ref.message_ref)}`, {
        type: "message",
        id: ref.message_ref,
        attachments: [attachment(card)],
      });
    },

    async deleteProposal(install: SurfaceInstallRef, ref: CardRef): Promise<void> {
      await botCall(install.id, await serviceUrl(install.id, ref.conversation), "DELETE", `v3/conversations/${seg(ref.conversation)}/activities/${seg(ref.message_ref)}`);
    },

    async resolveIdentity(install: SurfaceInstallRef, surfaceUserId: string) {
      const { resolveIdentity } = await import("../../services/identity-service.js");
      return resolveIdentity(install.id, surfaceUserId);
    },

    /** No ephemeral messages in Teams: the card goes to the person's 1:1 chat with the bot. */
    async sendPrivate(binding: BindingRef, surfaceUserId: string, view: ProposalView): Promise<void> {
      const install = await installOf(binding.install_id);
      await postDirect(install, surfaceUserId, { attachments: [attachment(await channelCard(install.id, view))] });
    },

    /** "My pending" is the personal tab in Teams (a web page), not a pushed view. */
    async publishPending(): Promise<void> {},

    async sendNote(binding: BindingRef, surfaceUserId: string, text: string): Promise<void> {
      const install = await installOf(binding.install_id);
      await postDirect(install, surfaceUserId, await textActivity(install.id, text));
    },

    async postNotice(binding: BindingRef, text: string): Promise<void> {
      await postTo(binding.install_id, binding.conversation_id, null, await textActivity(binding.install_id, text));
    },

    async sendDirect(install: SurfaceInstallRef, surfaceUserId: string, text: string, channel?: string | null): Promise<void> {
      const row = await installOf(install.id);
      await postDirect(row, surfaceUserId, await textActivity(install.id, text), channel ?? null);
    },

    /** FEATURE_SURFACES_TEAMS: off, Teams takes no approval messages (EX-24). */
    enabled: teamsEnabled,

    /** PO-2014: an approval message in the bot's 1:1 chat with the person; an Overdue reply goes under the request. */
    async sendApproval(install: SurfaceInstallRef, surfaceUserId: string, message: ApprovalMessage, replyTo?: ApprovalMessageRef | null): Promise<ApprovalMessageRef> {
      const { text, card } = approvalCard(message);
      const activity = { type: "message", summary: text, attachments: [attachment(card)] };
      if (replyTo) {
        const r = await botCall(install.id, await serviceUrl(install.id), "POST", `v3/conversations/${seg(replyTo.conversation_id)}/activities/${seg(replyTo.message_id)}`, {
          ...activity,
          replyToId: replyTo.message_id,
        });
        return { conversation_id: replyTo.conversation_id, message_id: String(r.id ?? "") };
      }
      const out = await postDirect(await installOf(install.id), surfaceUserId, activity);
      // No team the bot knows has this person: they need the Nest app, the same as Teams' own
      // not-installed error, so the Account card shows the install link (connect.ts BOT_NOT_INSTALLED).
      if (!out) throw new Error("BotNotInConversationRoster");
      return { conversation_id: out.conversation, message_id: out.id };
    },

    async updateApproval(install: SurfaceInstallRef, ref: ApprovalMessageRef, message: ApprovalMessage): Promise<void> {
      const { text, card } = approvalCard(message);
      await botCall(install.id, await serviceUrl(install.id), "PUT", `v3/conversations/${seg(ref.conversation_id)}/activities/${seg(ref.message_id)}`, {
        type: "message",
        id: ref.message_id,
        summary: text,
        attachments: [attachment(card)],
      });
    },

    async permalink(): Promise<string | null> {
      return null;
    },

    errorCode: teamsErrorCode,
  };
}
