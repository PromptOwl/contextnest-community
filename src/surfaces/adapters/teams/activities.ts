/**
 * What the Teams messaging endpoint does with a verified activity (PO-1050).
 * The route has already checked the JWT, the tenant and the feature flag.
 *
 *  - personal message on a pending install: the tenant claim (AC-TMS-03);
 *  - channel message / edit / delete: the same ingest as Slack (AC-TMS-04);
 *  - installationUpdate / conversationUpdate: the team's channels, its
 *    roster changes (the guard re-check) and the app's removal (AC-TMS-15);
 *  - invoke adaptiveCard/action: a card click, answered in the response with
 *    the refreshed card or a short message (AC-TMS-07, AC-TMS-10).
 */
import { createHash } from "crypto";
import { config } from "../../../config.js";
import { getDb } from "../../../db/client.js";
import { ORG_ID } from "../../flags.js";
import type { SurfaceSignal } from "../../contract.js";
import { PICKABLE_REASONS, type RejectReason } from "../../core/card-model.js";
import { isCardVerb, type CardCommitVerb } from "../../core/identity-rules.js";
import type { InstallRow } from "../../services/install-store.js";
import { ingest, count } from "../../services/ingest-service.js";
import { handleSurfaceSignal } from "../../services/guard-runner.js";
import { activeLink, confirmFirstUse, getProfile, linkExplicit } from "../../services/identity-service.js";
import { authorizeDialog, commit, decideFromDm, editableItems, DM_VERB, type CommitResult, type DmAction, type Origin, type Responder } from "../../services/commit-service.js";
import { NOTE_MAX } from "../../core/approval-model.js";
import { buildCardModel, getItems, getProposal, nestName, reviewerCanEdit } from "../../services/card-service.js";
import { getBindingRow } from "../../services/binding-service.js";
import { readMeta, signMeta } from "../../services/signed-meta.js";
import { logCaught } from "../../log.js";
import { botCall, seg, forgetTokens } from "./api.js";
import { ADAPTIVE, REVIEW_VERB, VERB, confirmCard, reviewNoteId, editFormCard, proposalCard, rejectFormCard } from "./cards.js";
import { activityTenant, audienceFor, cardFor, normalizeTeams, resolveCard, splitConversation, teamsText } from "./connector.js";
import { rememberActivity, rememberChannel, rememberUser, teamChannels } from "./refs.js";

type Card = Record<string, any>;
export interface ActivityResult {
  status: number;
  body: unknown;
}
const OK: ActivityResult = { status: 200, body: {} };
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const CLAIM_TTL_MS = 15 * 60_000;
export const CLAIM_PURPOSE = "teams_claim";

// ─── entry ───────────────────────────────────────────────────────────────────

export async function handleActivity(install: InstallRow, a: Record<string, any>): Promise<ActivityResult> {
  await rememberActivity(install.id, a).catch((err) => logCaught("teams", err, { install: install.id, call: "refs" }, "warn"));
  if (a.type === "invoke") {
    if (install.status !== "active") return OK;
    return a.name === "adaptiveCard/action" ? handleCardAction(install, a) : OK;
  }
  if (a.conversation?.conversationType === "personal") {
    if (a.type === "message") await personalMessage(install, a);
    return OK;
  }
  if (install.status !== "active") return OK;
  switch (a.type) {
    case "installationUpdate":
      if (a.action === "add" || a.action === "add-upgrade") await learnTeam(install, a);
      else if (a.action === "remove") await teamRemoved(install, a.channelData?.team?.id);
      return OK;
    case "conversationUpdate":
      await conversationUpdate(install, a);
      return OK;
    case "message":
    case "messageUpdate":
    case "messageDelete":
      await channelActivity(install, a);
      return OK;
    default:
      return OK;
  }
}

// ─── the tenant claim (AC-TMS-03) ────────────────────────────────────────────

/** A new single-use claim code for an install (15 minutes). Only its hash is kept. */
export async function newClaimCode(install: InstallRow, userId: string): Promise<{ code: string; expires_at: string }> {
  const { randomInt } = await import("crypto");
  const code = Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join("");
  const expires = iso(Date.now() + CLAIM_TTL_MS);
  // Older unused codes for this install stop working.
  await getDb().run("UPDATE surface_oauth_states SET used_at = ? WHERE install_id = ? AND purpose = ? AND used_at IS NULL", [iso(), install.id, CLAIM_PURPOSE]);
  await getDb().run(
    "INSERT INTO surface_oauth_states (state_hash, install_id, org_id, user_id, session_hash, nest_id, expires_at, created_at, purpose) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [sha(`teams-claim:${code}`), install.id, ORG_ID, userId, sha(`teams-claim:${install.id}`), install.home_nest_id, expires, iso(), CLAIM_PURPOSE],
  );
  return { code, expires_at: expires };
}

const CLAIM_WRONG = "That code didn't work. Codes work once, for 15 minutes. Make a new one in Control room → Setup → Teams and send it to me here.";
const CLAIM_TAKEN = "This Microsoft 365 tenant is already connected to Nest. Nothing changed. Disconnect the other connection first, in Control room → Setup.";
const CLAIM_DONE = "Nest is connected to this Microsoft 365 tenant, and your Teams account is linked to your ContextNest account. Next: add the Nest app to a team, then choose the channels in Control room → Setup.";
const PERSONAL_HELP = "I read the Teams channels your team connects to Nest, and suggest what is worth keeping. Reviewers approve each suggestion on its card. To leave yourself out in a channel, mention me there and say \"skip me\".";

async function reply(install: InstallRow, a: Record<string, any>, text: string): Promise<void> {
  try {
    await botCall(install.id, String(a.serviceUrl), "POST", `v3/conversations/${seg(String(a.conversation?.id ?? ""))}/activities`, { type: "message", text, textFormat: "plain" });
  } catch (err) {
    logCaught("teams", err, { install: install.id, call: "reply" }, "warn");
  }
}

async function personalMessage(install: InstallRow, a: Record<string, any>): Promise<void> {
  const text = String(a.text ?? "").replace(/<[^>]*>/g, "").trim();
  if (install.status === "active") {
    await reply(install, a, PERSONAL_HELP);
    return;
  }
  if (install.status !== "pending") return;
  const aad = String(a.from?.aadObjectId ?? "");
  const tenant = activityTenant(a);
  const row = /^[A-Za-z0-9-]{4,40}$/.test(text)
    ? ((await getDb().get("SELECT * FROM surface_oauth_states WHERE state_hash = ? AND install_id = ? AND purpose = ?", [sha(`teams-claim:${text.toUpperCase()}`), install.id, CLAIM_PURPOSE])) as
        | { state_hash: string; user_id: string; expires_at: string; used_at: string | null }
        | undefined)
    : undefined;
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now() || !aad || !tenant) {
    await reply(install, a, CLAIM_WRONG);
    return;
  }
  const used = await getDb().run("UPDATE surface_oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL", [iso(), row.state_hash]);
  if (used.changes === 0) {
    await reply(install, a, CLAIM_WRONG);
    return;
  }
  const owner = await getDb().get("SELECT id FROM surface_installs WHERE surface = 'teams' AND tenant_key = ? AND status IN ('pending', 'active') AND id <> ?", [tenant, install.id]);
  if (owner) {
    await reply(install, a, CLAIM_TAKEN);
    return;
  }
  const appId = (await import("../../services/secret-store.js")).getSecret(install.id, "app_id");
  try {
    const r = await getDb().run(
      "UPDATE surface_installs SET tenant_key = ?, team_id = ?, bot_user_id = ?, status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'",
      [tenant, tenant, `28:${await appId}`, iso(), install.id],
    );
    if (r.changes === 0) return;
  } catch (err) {
    // The (surface, tenant) unique index: another install took the tenant first.
    logCaught("teams", err, { install: install.id, call: "activate" }, "warn");
    await reply(install, a, CLAIM_TAKEN);
    return;
  }
  await linkExplicit({ installId: install.id, surfaceUserId: aad, communityUserId: row.user_id }).catch((err) => logCaught("identity", err, { install: install.id, call: "claim_link" }));
  await reply(install, a, CLAIM_DONE);
}

// ─── teams, channels and rosters ─────────────────────────────────────────────

/** The app was added to a team: remember its channels, so they can be bound. */
async function learnTeam(install: InstallRow, a: Record<string, any>): Promise<void> {
  const team = a.channelData?.team ?? {};
  if (typeof team.id !== "string") return;
  const group = typeof team.aadGroupId === "string" ? team.aadGroupId : null;
  try {
    const r = await botCall(install.id, String(a.serviceUrl), "GET", `v3/teams/${seg(team.id)}/conversations`);
    for (const c of (r.conversations ?? []) as Array<{ id?: unknown }>) if (typeof c.id === "string") await rememberChannel(install.id, c.id, team.id, group, String(a.serviceUrl));
  } catch (err) {
    logCaught("teams", err, { install: install.id, call: "team_channels" }, "warn");
    await rememberChannel(install.id, team.id, team.id, group, String(a.serviceUrl)); // at least General
  }
}

/** The app left a team (removed, or the bot taken off its roster): every binding there ends (AC-TMS-15). */
async function teamRemoved(install: InstallRow, teamId: unknown): Promise<void> {
  if (typeof teamId !== "string") return;
  const channels = new Set([teamId, ...(await teamChannels(install.id, teamId))]);
  for (const ch of channels) await handleSurfaceSignal(install.id, { surface: "teams", workspace: install.tenant_key, kind: "bot_removed", conversation: ch });
}

async function boundChannels(install: InstallRow, teamId: string): Promise<string[]> {
  const chans = new Set([teamId, ...(await teamChannels(install.id, teamId))]);
  const rows = (await getDb().all("SELECT DISTINCT conversation_id FROM surface_bindings WHERE install_id = ? AND status <> 'removed'", [install.id])) as Array<{ conversation_id: string }>;
  return rows.map((r) => r.conversation_id).filter((c) => chans.has(c));
}

async function conversationUpdate(install: InstallRow, a: Record<string, any>): Promise<void> {
  const cd = a.channelData ?? {};
  const teamId = typeof cd.team?.id === "string" ? cd.team.id : null;
  const bot = String(a.recipient?.id ?? install.bot_user_id ?? "");
  const added = (a.membersAdded ?? []) as Array<{ id?: string; aadObjectId?: string }>;
  const removed = (a.membersRemoved ?? []) as Array<{ id?: string; aadObjectId?: string }>;
  if (!teamId) return;
  if (removed.some((m) => m.id === bot) || cd.eventType === "teamDeleted") return teamRemoved(install, teamId);
  if (added.some((m) => m.id === bot)) return learnTeam(install, a);
  if (cd.eventType === "channelCreated" && typeof cd.channel?.id === "string") {
    await rememberChannel(install.id, cd.channel.id, teamId, cd.team?.aadGroupId ?? null, String(a.serviceUrl));
    return;
  }
  if (cd.eventType === "channelDeleted" && typeof cd.channel?.id === "string") {
    await handleSurfaceSignal(install.id, { surface: "teams", workspace: install.tenant_key, kind: "conversation_deleted", conversation: cd.channel.id });
    return;
  }
  // A roster change re-checks every bound channel of the team (a standard channel's members are the team's).
  const signals: Array<[SurfaceSignal["kind"], { id?: string; aadObjectId?: string }]> = [
    ...added.map((m): [SurfaceSignal["kind"], typeof m] => ["member_joined", m]),
    ...removed.map((m): [SurfaceSignal["kind"], typeof m] => ["member_left", m]),
  ];
  if (!signals.length) return;
  const channels = await boundChannels(install, teamId);
  for (const [kind, m] of signals) {
    if (!m.aadObjectId) continue;
    if (m.id) await rememberUser(install.id, m.aadObjectId, m.id);
    for (const ch of channels) await handleSurfaceSignal(install.id, { surface: "teams", workspace: install.tenant_key, kind, conversation: ch, user: m.aadObjectId });
  }
}

// ─── channel messages ────────────────────────────────────────────────────────

async function channelActivity(install: InstallRow, a: Record<string, any>): Promise<void> {
  const out = normalizeTeams(a);
  if (!Array.isArray(out) || !out.length) return;
  // An edit is keyed on its time and text too: every edit of a message reaches the
  // buffer (the latest text replaces what an earlier edit removed), a redelivery doesn't.
  const version = a.type === "messageUpdate" ? `:${sha(`${String(a.timestamp ?? "")}\n${String(a.text ?? "")}`).slice(0, 24)}` : "";
  const eventId = `${a.type}:${String(a.id ?? "").slice(0, 80)}${version}`;
  const seen = await getDb().run(
    "INSERT INTO surface_events_seen (install_id, event_id, received_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (install_id, event_id) DO NOTHING",
    [install.id, eventId, iso(), iso()],
  );
  if (seen.changes === 0) {
    await count("drop_duplicate", null, install.id);
    return;
  }
  await ingest(install, out);
}

// ─── card actions (Action.Execute) ───────────────────────────────────────────

const cardBody = (card: Card): ActivityResult => ({ status: 200, body: { statusCode: 200, type: ADAPTIVE, value: card } });
const messageBody = (text: string): ActivityResult => ({ status: 200, body: { statusCode: 200, type: "application/vnd.microsoft.activity.message", value: text } });
const orgOnly = () => `Only ${config.SURFACES_ORG_NAME || "this workspace's"} members can act on this.`;

/** Notes the commit path would send privately, kept to answer the click with. */
function collector(): Responder & { notes: Array<{ text: string; blocks?: unknown[] }> } {
  const notes: Array<{ text: string; blocks?: unknown[] }> = [];
  return {
    notes,
    async note(text, blocks) {
      notes.push({ text, blocks });
    },
  };
}

/** The confirm button's value inside the Slack-shaped confirm blocks the commit path builds. */
function confirmValue(blocks: unknown[] | undefined): string | null {
  for (const b of (blocks ?? []) as Array<Record<string, any>>) {
    for (const e of (b.elements ?? []) as Array<Record<string, any>>) if (typeof e.value === "string" && /confirm_yes$/.test(String(e.action_id ?? ""))) return e.value;
  }
  return null;
}

/** Answer a click from what the commit path said. */
async function answer(install: InstallRow, proposalId: string | null, r: CommitResult | null, notes: Array<{ text: string; blocks?: unknown[] }>): Promise<ActivityResult> {
  if (r?.status === "done" && proposalId) {
    // Rebuilt from the database: right on any instance and after a restart.
    const card = await cardFor(install.id, proposalId, r.outcome);
    if (card) return cardBody(card);
  }
  const last = notes[notes.length - 1];
  if (last) {
    const v = confirmValue(last.blocks);
    if (v) return cardBody(confirmCard(await teamsText(install.id, last.text.replace(/\*\*(.+?)\*\*/g, "$1")), v));
    return messageBody(await teamsText(install.id, last.text));
  }
  return messageBody(r?.status === "done" ? "Done." : "Nothing changed.");
}

interface Click {
  install: InstallRow;
  user: string;
  tenant: string | null;
  origin: Origin;
  interactionId: string;
}

async function handleCardAction(install: InstallRow, a: Record<string, any>): Promise<ActivityResult> {
  const action = a.value?.action ?? {};
  const verb = String(action.verb ?? "");
  const data = (action.data && typeof action.data === "object" ? action.data : {}) as Record<string, any>;
  const user = String(a.from?.aadObjectId ?? "");
  const tenant = activityTenant(a);
  if (!user) return messageBody(orgOnly());
  const profile = await getProfile(install.id, user).catch(() => null);
  const click: Click = {
    install,
    user,
    tenant,
    interactionId: String(a.id ?? ""),
    origin: { source: "card", team_id: tenant, enterprise_id: null, channel_id: splitConversation(a).channel, clicker_home_team: profile?.home_team_id ?? null },
  };
  try {
    switch (verb) {
      case REVIEW_VERB.approve:
      case REVIEW_VERB.changes:
      case REVIEW_VERB.reject:
        return reviewClick(click, REVIEW_ACTION[verb], data);
      case VERB.refresh:
        return refreshFor(click, typeof data.p === "string" ? data.p : null);
      case VERB.approve:
      case VERB.approveSelected:
      case VERB.updateRecord:
      case VERB.keepRecord: {
        if (typeof data.p !== "string") return messageBody("Nothing changed.");
        const itemIds = verb === VERB.approveSelected ? ticked(data) : undefined;
        const { out, notes } = await runCommit(click, { proposalId: data.p, verb: verb as CardCommitVerb, itemIds });
        return answer(install, data.p, out, notes);
      }
      case VERB.edit:
      case VERB.reject:
        if (typeof data.p !== "string") return messageBody("Nothing changed.");
        return openForm(click, verb, data.p);
      case VERB.editSave:
      case VERB.rejectSave:
        return saveForm(click, verb, data);
      case VERB.confirmYes:
      case VERB.confirmNo:
        return confirmed(click, verb === VERB.confirmYes, data);
      default:
        return messageBody("Nothing changed.");
    }
  } catch (err) {
    logCaught("teams", err, { install: install.id, call: `card_${verb.slice(0, 20)}` });
    return messageBody("Something went wrong on our side. Nothing changed. Try again.");
  }
}

function ticked(data: Record<string, any>): string[] {
  return Object.entries(data)
    .filter(([k, v]) => k.startsWith("keep:") && String(v) === "true")
    .map(([k]) => k.slice(5));
}

async function runCommit(c: Click, req: { proposalId: string; verb: CardCommitVerb; itemIds?: string[]; reason?: RejectReason | null; edits?: Record<string, { title: string; summary: string; body: string }>; confirmed?: boolean }) {
  const r = collector();
  const out = await commit({ installId: c.install.id, surfaceUserId: c.user, interactionId: c.interactionId, origin: c.origin, responder: r, ...req });
  return { out, notes: r.notes };
}

/** The card as this person sees it: the buttons while it's open, else what it shows now. */
async function refreshFor(c: Click, proposalId: string | null): Promise<ActivityResult> {
  const p = proposalId ? await getProposal(proposalId) : null;
  const b = p ? await getBindingRow(p.binding_id) : null;
  if (!p || !b || b.install_id !== c.install.id || b.conversation_id !== c.origin.channel_id) return messageBody(orgOnly());
  const pending = (await getItems(p.id)).filter((i) => i.state === "pending");
  if (p.state !== "posted" || !pending.length) {
    return messageBody("This proposal was already decided.");
  }
  const link = await activeLink(c.install.id, c.user);
  const canEdit = link ? await reviewerCanEdit(p.nest_id, link.community_user_id, pending) : false;
  const model = await buildCardModel(p, b, pending);
  return cardBody(await resolveCard(c.install.id, proposalCard(model, await audienceFor(c.install.id, p.id), { canEdit })));
}

async function openForm(c: Click, verb: "edit" | "reject", proposalId: string, opts: { confirmed?: boolean; itemIds?: string[] } = {}): Promise<ActivityResult> {
  const r = collector();
  const a = await authorizeDialog({ installId: c.install.id, surfaceUserId: c.user, proposalId, verb, itemIds: opts.itemIds, origin: c.origin, responder: r, confirmed: opts.confirmed });
  if (!a.ok) return answer(c.install, proposalId, null, r.notes);
  const meta = signMeta({
    k: verb,
    p: a.p.id,
    i: a.items.map((i) => i.id),
    n: a.p.nest_id,
    f: a.items[0]?.target_folder ?? "",
    u: c.user,
    t: c.tenant,
    v: verb,
    l: (await activeLink(c.install.id, c.user))?.id,
    s: c.install.id,
    x: Date.now() + 60 * 60_000,
  });
  if (!meta) return messageBody("Editing isn't available on this server right now.");
  if (verb === "reject") return cardBody(rejectFormCard(meta));
  return cardBody(editFormCard(await editableItems(a.items), meta, await nestName(a.p.nest_id), a.items[0]?.target_folder ?? ""));
}

/** Save an Edit or Reject card: the signed metadata must still match this person, proposal, nest and items. */
async function saveForm(c: Click, verb: string, data: Record<string, any>): Promise<ActivityResult> {
  const refuse = messageBody("This card can't be used. Open the proposal again.");
  const meta = readMeta(data.m, c.install.id);
  const kind = verb === VERB.editSave ? "edit" : "reject";
  if (!meta || meta.s !== c.install.id || meta.k !== kind || meta.u !== c.user || (meta.t ?? null) !== (c.tenant ?? null) || c.tenant !== c.install.tenant_key) return refuse;
  const prop = meta.p ? await getProposal(meta.p) : null;
  if (!prop || prop.nest_id !== meta.n) return refuse;
  const items = await getItems(prop.id);
  const ids = new Set(items.map((i) => i.id));
  if (!meta.i?.length || meta.i.some((i) => !ids.has(i)) || items.filter((i) => meta.i!.includes(i.id)).some((i) => i.target_folder !== meta.f && meta.i!.length === 1)) return refuse;
  const binding = await getBindingRow(prop.binding_id);
  if (!binding || binding.install_id !== c.install.id) return refuse;
  // L3: a link changed since the card opened asks "Is this you?" again.
  const sameLink = !!meta.l && (await activeLink(c.install.id, c.user))?.id === meta.l;
  if (kind === "reject") {
    const reason: RejectReason | null = PICKABLE_REASONS.includes(data.reason) ? data.reason : null;
    const { out, notes } = await runCommit(c, { proposalId: prop.id, verb: "reject", reason, confirmed: sameLink });
    return answer(c.install, prop.id, out, notes);
  }
  const edits: Record<string, { title: string; summary: string; body: string }> = {};
  for (const id of meta.i) {
    if (meta.i.length > 1 && String(data[`keep:${id}`]) !== "true") continue;
    edits[id] = { title: String(data[`title:${id}`] ?? "").trim(), summary: String(data[`summary:${id}`] ?? "").trim(), body: String(data[`body:${id}`] ?? "").trim() };
  }
  const { out, notes } = await runCommit(c, { proposalId: prop.id, verb: "edit", itemIds: meta.i, edits, confirmed: sameLink });
  if (out.status === "invalid") {
    // The card again, with what the person typed and what to fix.
    const shown = (await editableItems(items.filter((i) => meta.i!.includes(i.id)))).map((it) => ({ ...it, ...(edits[it.id] ?? {}) }));
    return cardBody(editFormCard(shown, String(data.m), await nestName(prop.nest_id), meta.f ?? "", Object.values(out.errors)));
  }
  return answer(c.install, prop.id, out, notes);
}

/** "Yes, that's me" / "That's not me" on the first-use confirm: continue the original action, or revoke. */
async function confirmed(c: Click, yes: boolean, data: Record<string, any>): Promise<ActivityResult> {
  let v: Record<string, any> = {};
  try {
    v = JSON.parse(String(data.v ?? "")) as Record<string, any>;
  } catch {
    return messageBody("Nothing changed.");
  }
  const verb = String(v.v ?? "");
  if (typeof v.d === "string") return confirmedReview(c, yes, v);
  if (typeof v.l !== "string" || typeof v.p !== "string" || !isCardVerb(verb)) return messageBody("Nothing changed.");
  const link = await activeLink(c.install.id, c.user);
  if (!link || link.id !== v.l) return messageBody("This confirmation isn't yours.");
  const ans = await confirmFirstUse({ linkId: v.l, action: verb, answer: yes ? "yes" : "not_me" });
  if (ans.status === "revoked") return messageBody("Thanks. That link was removed and nothing was done. Your admins have been told.");
  if (!isCardVerb(ans.action)) return messageBody("Nothing changed.");
  const itemIds = Array.isArray(v.i) ? v.i.map(String) : undefined;
  if (ans.action === "edit" || ans.action === "reject") return openForm(c, ans.action, v.p, { confirmed: true, itemIds });
  const { out, notes } = await runCommit(c, { proposalId: v.p, verb: ans.action, itemIds, reason: PICKABLE_REASONS.includes(v.r) ? v.r : null, confirmed: true });
  return answer(c.install, v.p, out, notes);
}

// ─── review requests in a 1:1 chat (PO-2014) ─────────────────────────────────

const REVIEW_ACTION: Record<string, DmAction> = { [REVIEW_VERB.approve]: "approve", [REVIEW_VERB.changes]: "changes", [REVIEW_VERB.reject]: "reject" };
const REVIEW_DONE: Record<DmAction, string> = { approve: "Approved.", changes: "Sent back for changes.", reject: "Rejected." };

/** B2: the version a review button names, if it is a real one. */
const shownVersion = (x: unknown): number | undefined => (typeof x === "number" && Number.isInteger(x) && x > 0 ? x : undefined);

/**
 * Approve, Request changes or Reject on a review card, as the linked person,
 * through commit-service's decideFromDm (the one path Slack uses too). The
 * note is on the card (Action.ShowCard); an empty one changes nothing. Every
 * copy is then updated by the review's own "resolved" event.
 */
async function reviewClick(c: Click, action: DmAction, data: Record<string, any>, confirmed = false): Promise<ActivityResult> {
  if (typeof data.d !== "string") return messageBody("Nothing changed.");
  const note = action === "approve" ? undefined : String(data[reviewNoteId(action)] ?? "").trim().slice(0, NOTE_MAX);
  if (action !== "approve" && !note) return messageBody("Write a note for the author. Nothing changed.");
  const r = collector();
  try {
    const out = await decideFromDm({
      installId: c.install.id,
      surfaceUserId: c.user,
      dmId: data.d,
      action,
      note,
      origin: c.origin,
      responder: r,
      interactionId: c.interactionId,
      confirmed,
      version: shownVersion(data.rv),
    });
    const last = r.notes[r.notes.length - 1];
    if (last) {
      const v = confirmValue(last.blocks);
      if (v) return cardBody(confirmCard(await teamsText(c.install.id, last.text.replace(/\*\*(.+?)\*\*/g, "$1")), withNote(v, note)));
      return messageBody(await teamsText(c.install.id, last.text));
    }
    return messageBody(out.status === "done" ? REVIEW_DONE[action] : "Nothing changed.");
  } catch (err) {
    logCaught("approvals", err, { dm: data.d, call: "decide_from_dm" });
    return messageBody("Something went wrong on our side. Nothing changed. Try again, or open it in ContextNest.");
  }
}

/** The confirm button carries the note typed on the card, so "Yes, that's me" can finish the decision. */
function withNote(value: string, note: string | undefined): string {
  if (!note) return value;
  try {
    return JSON.stringify({ ...(JSON.parse(value) as Record<string, unknown>), n: note });
  } catch {
    return value;
  }
}

/** "Yes, that's me" / "That's not me" on a review card's first-use confirm (B4). */
async function confirmedReview(c: Click, yes: boolean, v: Record<string, any>): Promise<ActivityResult> {
  const verb = String(v.v ?? "");
  const action = (Object.keys(DM_VERB) as DmAction[]).find((k) => DM_VERB[k] === verb);
  if (!action || typeof v.l !== "string") return messageBody("Nothing changed.");
  const link = await activeLink(c.install.id, c.user);
  if (!link || link.id !== v.l) return messageBody("This confirmation isn't yours.");
  const ans = await confirmFirstUse({ linkId: v.l, action: verb, answer: yes ? "yes" : "not_me" });
  if (ans.status === "revoked") return messageBody("Thanks. That link was removed and nothing was done. Your admins have been told.");
  return reviewClick(c, action, { d: v.d, rv: v.rv, ...(action === "approve" ? {} : { [reviewNoteId(action)]: typeof v.n === "string" ? v.n : "" }) }, true);
}

/** Forget what the adapter cached for an install (new credentials). */
export function resetInstallCaches(installId: string): void {
  forgetTokens(installId);
}
