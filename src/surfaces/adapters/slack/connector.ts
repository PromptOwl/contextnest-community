/**
 * The Slack adapter: S1's SurfaceConnector over the Slack Web API.
 *
 * Event-driven only. The single history read is `fetchMessages`, used by the
 * explicit-ask fetch queue (§4.3) for one message or one thread — never a
 * backfill. Every call uses the install's bot token from the secret store.
 * members() fails closed: any error, a missing profile or a page it can't
 * finish is {known:false} (AC-CON-02); MPIMs are never enumerable.
 */
import type {
  ApprovalMessage,
  ApprovalMessageRef,
  BindingRef,
  CardRef,
  FetchedMessage,
  MembersResult,
  PersonalMessage,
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
import { getSecret } from "../../services/secret-store.js";
import { getInstall } from "../../services/install-store.js";
import { getProfile, warmNow } from "../../services/identity-service.js";
import { mapBatched } from "../../../shared/batch.js";
import { slackCall, slackErrorCode } from "./api.js";
import { renderApproval, slackDate } from "./approval-blocks.js";
import { dmBlocksValid, type Block } from "./dm-blocks.js";
import { renderPersonal } from "./personal-blocks.js";
import { verifySlackSignature } from "./verify.js";
import { renderCard, renderCardText } from "./card.js";
import { cardFallback, renderCardBlocks, validateBlocks, escapeMrkdwn } from "./blockkit.js";
import type { CardModel } from "../../core/card-model.js";

/** S2b cards: the full interactive card when the view carries a CardModel;
 *  validated against every Block Kit limit before anything is sent (N5). */
function blocksFor(view: ProposalView): { text: string; blocks: unknown[] } {
  if (view.card) {
    const m = view.card as CardModel;
    const blocks = renderCardBlocks(m);
    const bad = validateBlocks(blocks, "message");
    if (bad.length) throw new Error(`card failed Block Kit validation (${bad.length})`);
    return { text: cardFallback(m), blocks };
  }
  return { text: escapeMrkdwn(renderCardText(view)), blocks: renderCard(view) };
}
import { REMEMBER_RE, SKIP_ME_RE } from "../../core/gate.js";
import { logCaught } from "../../log.js";

const MAX_MEMBER_PAGES = 50;
/** users.info calls in flight per member read. Slack Tier 4 allows ~100/min, so a burst of 8 stays well under. */
const PROFILE_CONCURRENCY = 8;
/** Uncached profiles a member read fetches one by one; past this it starts the bulk fill instead. */
const MAX_PROFILE_MISSES = 50;

/** The message token() throws when the install has no usable bot token. */
export const NO_BOT_TOKEN = "no bot token";

async function token(installId: string): Promise<string> {
  const t = await getSecret(installId, "bot_token");
  if (!t) throw new Error(NO_BOT_TOKEN);
  return t;
}

type DmContent = { text: string; blocks: Block[] };

/** Post to the bot's 1:1 conversation with the person, or under `replyTo` in it. */
async function postDm(tk: string, surfaceUserId: string, { text, blocks }: DmContent, replyTo?: ApprovalMessageRef | null): Promise<ApprovalMessageRef> {
  if (!dmBlocksValid(blocks)) throw new Error("blocks_over_limits");
  const channel = replyTo?.conversation_id || String((await slackCall("conversations.open", { users: surfaceUserId }, { token: tk })).channel?.id ?? "");
  if (!channel) throw new Error("no_im_channel");
  const r = await slackCall(
    "chat.postMessage",
    { channel, text, blocks: JSON.stringify(blocks), unfurl_links: false, unfurl_media: false, ...(replyTo ? { thread_ts: replyTo.message_id } : {}) },
    { token: tk },
  );
  return { conversation_id: String(r.channel ?? channel), message_id: String(r.ts ?? "") };
}

async function updateDm(tk: string, ref: ApprovalMessageRef, { text, blocks }: DmContent): Promise<void> {
  if (!dmBlocksValid(blocks)) throw new Error("blocks_over_limits");
  await slackCall("chat.update", { channel: ref.conversation_id, ts: ref.message_id, text, blocks: JSON.stringify(blocks) }, { token: tk });
}

function profileOf(u: Record<string, any>): SurfaceUserProfile {
  return {
    surface_user_id: String(u.id),
    home_team_id: u.team_id ? String(u.team_id) : null,
    enterprise_id: u.enterprise_user?.enterprise_id ? String(u.enterprise_user.enterprise_id) : null,
    email: typeof u.profile?.email === "string" ? u.profile.email : null,
    // V19: absent → null, so auto-match fails closed.
    email_confirmed: typeof u.is_email_confirmed === "boolean" ? u.is_email_confirmed : null,
    is_restricted: !!u.is_restricted,
    is_ultra_restricted: !!u.is_ultra_restricted,
    is_stranger: !!u.is_stranger,
    is_bot: !!u.is_bot || u.id === "USLACKBOT",
    deleted: !!u.deleted,
    user_role: null,
    display_name: (u.profile?.display_name || u.profile?.real_name || u.real_name || u.name || null) as string | null,
  };
}

async function userInfo(installId: string, userId: string): Promise<SurfaceUserProfile | null> {
  try {
    const r = await slackCall("users.info", { user: userId }, { token: await token(installId) });
    return r.user ? profileOf(r.user) : null;
  } catch (err) {
    logCaught("identity", err, { install: installId, call: "users.info" }, "warn");
    return null;
  }
}

/** Slack event_callback envelope → contract messages / signal. */
export function normalizeSlack(envelope: Record<string, any>): SurfaceMessage[] | SurfaceSignal {
  const workspace = String(envelope.team_id ?? "");
  const ev = (envelope.event ?? {}) as Record<string, any>;
  const sig = (kind: SurfaceSignal["kind"], extra: Partial<SurfaceSignal> = {}): SurfaceSignal => ({ surface: "slack", workspace, kind, ...extra });
  const author = (id: unknown) => ({ id: String(id ?? ""), is_bot: false, is_guest: false, is_external: false });
  switch (ev.type) {
    case "member_joined_channel":
      return sig("member_joined", { conversation: ev.channel, user: ev.user });
    case "member_left_channel":
      return sig("member_left", { conversation: ev.channel, user: ev.user });
    case "channel_left":
    case "group_left":
      return sig("bot_removed", { conversation: ev.channel });
    case "channel_shared":
      return sig("conversation_shared", { conversation: ev.channel });
    case "channel_unshared":
      return sig("conversation_unshared", { conversation: ev.channel });
    case "channel_archive":
    case "group_archive":
      return sig("conversation_archived", { conversation: ev.channel });
    case "channel_deleted":
    case "group_deleted":
      return sig("conversation_deleted", { conversation: ev.channel });
    case "user_change":
      return sig("user_change", { user: ev.user?.id });
    case "app_uninstalled":
      return sig("uninstalled");
    case "tokens_revoked":
      // Only user tokens revoked (Connect Slack signs its user token out at once, PO-1762 D5):
      // the bot token and the install are untouched, so this is not a teardown.
      if (!ev.tokens?.bot?.length && ev.tokens?.oauth?.length) return [];
      return sig("tokens_revoked");
    case "reaction_added": {
      if (ev.reaction !== "brain" || ev.item?.type !== "message") return [];
      return [
        {
          surface: "slack",
          workspace,
          conversation: String(ev.item.channel),
          thread: null,
          author: author(ev.user),
          text: "",
          ts: String(ev.event_ts ?? ev.item.ts),
          id: `reaction:${ev.item.ts}:${ev.user}`,
          kind: "explicit_ask",
          ask_via: "reaction",
          target: { id: String(ev.item.ts), author: ev.item_user ? String(ev.item_user) : null, thread: null },
        },
      ];
    }
    case "app_mention": {
      const text = String(ev.text ?? "");
      const base = {
        surface: "slack" as const,
        workspace,
        conversation: String(ev.channel),
        thread: ev.thread_ts ? String(ev.thread_ts) : null,
        author: author(ev.user),
        text: "",
        ts: String(ev.ts),
        id: String(ev.ts),
      };
      if (SKIP_ME_RE.test(text)) return [{ ...base, kind: "optout" }];
      if (REMEMBER_RE.test(text)) {
        const root = ev.thread_ts ? String(ev.thread_ts) : String(ev.ts);
        return [{ ...base, kind: "explicit_ask", ask_via: "mention", target: { id: root, author: null, thread: root } }];
      }
      return [];
    }
    case "message": {
      const st = ev.subtype ? String(ev.subtype) : null;
      if (st === "message_deleted") {
        return [{ surface: "slack", workspace, conversation: String(ev.channel), thread: null, author: author(null), text: "", ts: String(ev.deleted_ts), id: String(ev.deleted_ts), kind: "delete" }];
      }
      if (st === "message_changed") {
        const m = (ev.message ?? {}) as Record<string, any>;
        return [
          {
            surface: "slack",
            workspace,
            conversation: String(ev.channel),
            thread: m.thread_ts ? String(m.thread_ts) : null,
            author: author(m.user),
            text: String(m.text ?? ""),
            ts: String(m.ts),
            id: String(m.ts),
            kind: "edit",
            subtype: m.subtype ? String(m.subtype) : null,
            bot_id: m.bot_id ? String(m.bot_id) : null,
          },
        ];
      }
      return [
        {
          surface: "slack",
          workspace,
          conversation: String(ev.channel),
          thread: ev.thread_ts ? String(ev.thread_ts) : null,
          author: author(ev.user),
          text: String(ev.text ?? ""),
          ts: String(ev.ts),
          id: String(ev.ts),
          kind: "message",
          subtype: st,
          bot_id: ev.bot_id ? String(ev.bot_id) : null,
          ...(ev.channel_type === "im" ? { dm: true } : {}),
        },
      ];
    }
    default:
      return [];
  }
}

export function createSlackConnector(): SurfaceConnector {
  return {
    surface: "slack",

    /** Manifest installs: /surfaces/slack/:installId/… signed with that install's secret. */
    async verify(request: Request): Promise<VerifyResult> {
      const m = /\/surfaces\/slack\/([^/]+)\/(events|interactions)$/.exec(new URL(request.url).pathname);
      if (!m) return { ok: false, status: 404 };
      const install = await getInstall(m[1]);
      if (!install || install.surface !== "slack") return { ok: false, status: 404 };
      const raw = await request.clone().text();
      const ok = verifySlackSignature(
        await getSecret(install.id, "signing_secret"),
        request.headers.get("x-slack-request-timestamp"),
        request.headers.get("x-slack-signature"),
        raw,
      );
      return ok ? { ok: true, install_id: install.id } : { ok: false, status: 401 };
    },

    normalize(event: unknown) {
      return normalizeSlack((event ?? {}) as Record<string, any>);
    },

    async members(install: SurfaceInstallRef, conversation: string): Promise<MembersResult> {
      try {
        const tk = await token(install.id);
        const info = (await slackCall("conversations.info", { channel: conversation }, { token: tk })).channel as Record<string, any>;
        if (!info || info.is_mpim) return { known: false, reason: "not_enumerable" };
        const kind = info.is_im ? "dm" : info.is_private || info.is_group ? "private_channel" : "public_channel";
        const ids: string[] = [];
        let cursor = "";
        for (let page = 0; ; page++) {
          if (page >= MAX_MEMBER_PAGES) return { known: false, reason: "incomplete" };
          const r = await slackCall("conversations.members", { channel: conversation, limit: 200, ...(cursor ? { cursor } : {}) }, { token: tk });
          if (!Array.isArray(r.members)) return { known: false, reason: "malformed" };
          ids.push(...r.members.map(String));
          cursor = String(r.response_metadata?.next_cursor ?? "");
          if (!cursor) break;
        }
        const home = install.team_id ?? install.tenant_key;
        // Profiles from surface_users_cache (≤ 24h, kept fresh by user_change); misses fetched a few at a time.
        const profiles = await mapBatched(ids, (id) => getProfile(install.id, id, { cacheOnly: true }), PROFILE_CONCURRENCY);
        const misses = ids.flatMap((_, i) => (profiles[i] ? [] : [i]));
        // Many misses: one users.list fill beats a users.info per member (100 a minute).
        if (misses.length > MAX_PROFILE_MISSES && warmNow(install.id)) return { known: false, reason: "warming" };
        const fetched = await mapBatched(misses, (i) => getProfile(install.id, ids[i], { noStale: true }), PROFILE_CONCURRENCY);
        misses.forEach((i, k) => (profiles[i] = fetched[k]));
        const members: SurfaceMember[] = [];
        for (const [i, id] of ids.entries()) {
          const p = profiles[i];
          if (!p) return { known: false, reason: "profile_unreadable" };
          members.push({
            surface_user_id: id,
            is_bot: p.is_bot,
            is_guest: p.is_restricted || p.is_ultra_restricted,
            is_external: p.is_stranger || (!!p.home_team_id && p.home_team_id !== home),
            home_tenant: p.home_team_id,
          });
        }
        return {
          known: true,
          complete: true,
          members,
          conversation: {
            id: conversation,
            name: info.name ? String(info.name) : null,
            kind,
            is_private: kind !== "public_channel",
            is_ext_shared: !!(info.is_ext_shared || info.is_shared || info.is_pending_ext_shared),
            // Org-wide default and mandatory channels are general too (§12 R3; security L4).
            is_general: !!(info.is_general || info.is_org_default || info.is_org_mandatory),
            enumerable: true,
          },
        };
      } catch (err) {
        logCaught("guard", err, { install: install.id, call: "members" }, "warn"); // unknown members: fails closed
        return { known: false, reason: err instanceof SurfaceRateLimited ? "ratelimited" : "error" };
      }
    },

    userProfile(install: SurfaceInstallRef, surfaceUserId: string) {
      return userInfo(install.id, surfaceUserId);
    },

    /** users.list: up to 200 profiles per call (Tier 2). Throws SurfaceRateLimited on 429. */
    async listProfiles(install: SurfaceInstallRef, cursor: string) {
      const r = await slackCall("users.list", { limit: 200, ...(cursor ? { cursor } : {}) }, { token: await token(install.id) });
      const users = Array.isArray(r.members) ? (r.members as Record<string, any>[]) : [];
      return { profiles: users.filter((u) => u?.id).map(profileOf), next: String(r.response_metadata?.next_cursor ?? "") };
    },

    async postProposal(binding: BindingRef, view: ProposalView): Promise<CardRef> {
      const out = blocksFor(view);
      const r = await slackCall(
        "chat.postMessage",
        {
          channel: binding.conversation_id,
          thread_ts: view.thread_ref ?? undefined,
          text: out.text,
          blocks: JSON.stringify(out.blocks),
          unfurl_links: false,
          unfurl_media: false,
        },
        { token: await token(binding.install_id) },
      );
      return { surface: "slack", conversation: String(r.channel ?? binding.conversation_id), message_ref: String(r.ts) };
    },

    async updateProposal(ref: CardRef, view: ProposalView): Promise<void> {
      const binding = (await import("../../services/card-service.js")).getProposal;
      const p = await binding(view.proposal_id);
      if (!p) return;
      const { getBindingRow } = await import("../../services/binding-service.js");
      const b = await getBindingRow(p.binding_id);
      if (!b) return;
      const out = blocksFor(view);
      // In place (AC-CMT-02): chat.update on the card's own channel + ts.
      await slackCall("chat.update", { channel: ref.conversation, ts: ref.message_ref, text: out.text, blocks: JSON.stringify(out.blocks) }, { token: await token(b.install_id) });
    },

    async deleteProposal(install: SurfaceInstallRef, ref: CardRef): Promise<void> {
      await slackCall("chat.delete", { channel: ref.conversation, ts: ref.message_ref }, { token: await token(install.id) });
    },

    async resolveIdentity(install: SurfaceInstallRef, surfaceUserId: string) {
      const { resolveIdentity } = await import("../../services/identity-service.js");
      return resolveIdentity(install.id, surfaceUserId);
    },

    async sendPrivate(binding: BindingRef, surfaceUserId: string, view: ProposalView): Promise<void> {
      await slackCall(
        "chat.postEphemeral",
        { channel: binding.conversation_id, user: surfaceUserId, text: blocksFor(view).text, blocks: JSON.stringify(blocksFor(view).blocks) },
        { token: await token(binding.install_id) },
      );
    },

    async publishPending(install: SurfaceInstallRef, surfaceUserId: string, items: unknown[]): Promise<void> {
      // `items` is the App Home view (home-service builds it from the same core as REST/MCP).
      const view = items[0];
      await slackCall("views.publish", { user_id: surfaceUserId, view: JSON.stringify(view) }, { token: await token(install.id) });
    },

    async postNotice(binding: BindingRef, text: string): Promise<void> {
      await slackCall("chat.postMessage", { channel: binding.conversation_id, text, unfurl_links: false, unfurl_media: false }, { token: await token(binding.install_id) });
    },

    async sendDirect(install: SurfaceInstallRef, surfaceUserId: string, text: string, channel?: string | null): Promise<void> {
      const tk = await token(install.id);
      let ch = channel ?? null;
      if (!ch) ch = String((await slackCall("conversations.open", { users: surfaceUserId }, { token: tk })).channel?.id ?? "");
      if (!ch) return;
      await slackCall("chat.postMessage", { channel: ch, text, unfurl_links: false, unfurl_media: false }, { token: tk });
    },

    // ─── DMs: only ever the bot's 1:1 conversation with the person (G1) ───
    async sendApproval(install: SurfaceInstallRef, surfaceUserId: string, message: ApprovalMessage, replyTo?: ApprovalMessageRef | null): Promise<ApprovalMessageRef> {
      return postDm(await token(install.id), surfaceUserId, renderApproval(message), replyTo);
    },

    async updateApproval(install: SurfaceInstallRef, ref: ApprovalMessageRef, message: ApprovalMessage): Promise<void> {
      await updateDm(await token(install.id), ref, renderApproval(message));
    },

    async sendPersonal(install: SurfaceInstallRef, surfaceUserId: string, message: PersonalMessage, replace?: ApprovalMessageRef | null): Promise<ApprovalMessageRef> {
      const tk = await token(install.id);
      if (!replace) return postDm(tk, surfaceUserId, renderPersonal(message));
      await updateDm(tk, replace, renderPersonal(message));
      return replace;
    },

    formatDate: slackDate,
    errorCode: slackErrorCode,

    async sendNote(binding: BindingRef, surfaceUserId: string, text: string, threadRef?: string | null): Promise<void> {
      await slackCall(
        "chat.postEphemeral",
        { channel: binding.conversation_id, user: surfaceUserId, text, thread_ts: threadRef ?? undefined },
        { token: await token(binding.install_id) },
      );
    },

    async permalink(install: SurfaceInstallRef, conversation: string, messageId: string): Promise<string | null> {
      try {
        const r = await slackCall("chat.getPermalink", { channel: conversation, message_ts: messageId }, { token: await token(install.id) });
        return typeof r.permalink === "string" && /^https:\/\//.test(r.permalink) ? r.permalink : null;
      } catch (err) {
        logCaught("card", err, { install: install.id, call: "chat.getPermalink" }, "warn");
        return null;
      }
    },

    async fetchMessages(install: SurfaceInstallRef, method: string, params: Record<string, string>): Promise<FetchedMessage[]> {
      if (method !== "conversations.history" && method !== "conversations.replies") throw new Error("unsupported fetch");
      const r = await slackCall(method, params, { token: await token(install.id) });
      const msgs = Array.isArray(r.messages) ? (r.messages as Array<Record<string, any>>) : [];
      return msgs.map((m) => ({
        id: String(m.ts),
        ts: String(m.ts),
        thread: m.thread_ts ? String(m.thread_ts) : null,
        author: m.user ? String(m.user) : null,
        text: String(m.text ?? ""),
        subtype: m.subtype ? String(m.subtype) : null,
        bot_id: m.bot_id ? String(m.bot_id) : null,
      }));
    },
  };
}

/** A bot token for an install (S2b interactions). */
export async function botToken(installId: string): Promise<string> {
  return token(installId);
}
