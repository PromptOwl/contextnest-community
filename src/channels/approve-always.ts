/**
 * Approve always, on a short leash (epic cold-start-in-channels, story 4,
 * PO-1552, EX-1 to EX-16). Decision D1 (Misha, 2026-11-24): one person, one
 * channel, one agent, new documents only, off any time, never governed
 * documents.
 *
 * A person who may approve gives ONE consent: "the nest agent's new
 * documents in this channel are approved by me". When the nest agent files a
 * suggestion card (suggestion-card.ts), the server, not the model, checks the
 * consent and then approves the draft AS that person, with the same rules as
 * that person tapping Approve at that moment (canUserApprove). If any check
 * fails, it asks: the card stays for a person to decide, and says why.
 *
 * Nothing the model writes can reach this decision. The model's verdict only
 * gives a kind, a folder, a title and a body; the checks below read the
 * stored consent, the stored document and the person's current rights.
 *
 * Storage: no new table. A consent is one `stream_marks` row (kind
 * `approve_always`, the person's user id, ref = the channel node id, subject
 * = the agent's node id, at = when it was given). Off = the row is deleted,
 * which is one atomic statement, so "off" always wins over a save that has
 * not approved yet (EX-15). What it saved, and what was undone, is on the
 * cards themselves (`proposal.auto`, `proposal.undone`).
 *
 * Checks, in order, before each save (a failure means it asks):
 *   new documents only (EX-2) · the nest agent only (EX-4) · not a private
 *   channel (EX-3) · not past 90 days · the person is still in the channel ·
 *   the person may still approve (EX-8) · only into the decisions folder ·
 *   everyone the card was made from can edit the nest and is a person (the
 *   security review: talk is data) · not prime, always-included or in a
 *   governed folder (EX-6) · the holder is one of the speakers in the batch
 *   (EX-5, Misha 2026-12-04) · under the hourly limit (EX-16) · still on,
 *   read again just before the save (EX-15) · the draft is still the version
 *   the card showed.
 * It ends by itself after 90 days, when the person leaves the channel, when
 * they lose approve rights, and when two saves in a row are undone (EX-12).
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { withNodeWriteLock } from "../shared/node-write-lock.js";
import { engineCache } from "../nodes/engine.js";
import { archiveNode, canArchiveNode } from "../nodes/service.js";
import { approve } from "../governance/review-service.js";
import { canUserApprove } from "../governance/stewardship-service.js";
import { getCurrentVersion } from "../governance/version-service.js";
import { isPrimeDocument } from "../governance/prime-service.js";
import { insertNotification } from "../notify/inbox.js";
import { agentPrincipalOf } from "../agents/principals.js";
import { permissionLevel, resolveNestAccess } from "../shared/access.js";
import { CodedError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { isContainerMember, isPrivateContainer, addPersonMember } from "../chat/containers.js";
import { channelNameOf } from "./channel-node.js";
import { displayNames } from "./message-meta.js";
import { getNestAgent, NEST_AGENT_FOLDER, NEST_AGENT_NODE } from "./nest-agent.js";
import { lineDiff, locateCard, refreshCard, rememberDismissal, saveMark, suggestionKey, withCardLock, type CardLocation, type SuggestionMark } from "./suggestion-card.js";

const KIND = "approve_always";
/** It ends by itself after this many days (PROPOSED in the ticket). */
const APPROVE_ALWAYS_DAYS = 90;
/** At most this many saves an hour per consent; past it, it asks (EX-16, PROPOSED). */
export const approveAlwaysPerHour = (): number => config.CHANNEL_APPROVE_ALWAYS_PER_HOUR;
/** Undo is offered for one day after a save (EX-9). */
const UNDO_HOURS = 24;

/** Tests only: run something just before the save approves (EX-15). */
export const approveAlwaysTestHooks: { beforeSave?: () => Promise<void> } = {};

type Caller = { nestId: string; userId: string; userEmail: string };
/** Was this request made by a person signed in to the app (a session, not an API key)? */
export type Signed = { signedIn: boolean };

export const ONLY_SIGNED_IN = "Only a person signed in to the app can turn on Approve always. An API key or an agent cannot.";
const NOT_FOR_YOU = "You cannot approve documents in this nest, so Approve always is not offered.";

export interface Consent {
  user_id: string;
  user_email: string;
  user_name: string;
  channel_id: string;
  channel: string;
  agent_node: string;
  since: string;
  expires_at: string;
}

/** Stored times are ISO; old rows may lack the Z. */
const iso = (at: string) => (at.includes("T") ? at : `${at.replace(" ", "T")}Z`);

async function consentRows(nestId: string, channelId?: string): Promise<Consent[]> {
  const rows = (await getDb().all(
    `SELECT m.user_id, m.ref, m.subject, m.at, u.email, u.name FROM stream_marks m JOIN users u ON u.id = m.user_id
      WHERE m.nest_id = ? AND m.kind = '${KIND}' ${channelId ? "AND m.ref = ?" : ""} ORDER BY m.at ASC`,
    channelId ? [nestId, channelId] : [nestId],
  )) as Array<{ user_id: string; ref: string; subject: string; at: string; email: string; name: string | null }>;
  return rows.map((r) => {
    const since = iso(r.at);
    return {
      user_id: r.user_id,
      user_email: r.email.toLowerCase(),
      user_name: r.name?.trim() || r.email,
      channel_id: r.ref,
      channel: channelNameOf(r.ref) ?? r.ref,
      agent_node: r.subject,
      since,
      expires_at: new Date(Date.parse(since) + APPROVE_ALWAYS_DAYS * 86_400_000).toISOString(),
    };
  });
}

/** The consent on this channel, if any (one per channel and agent; the earliest wins). */
async function consentFor(nestId: string, channelId: string, agentNode = NEST_AGENT_NODE): Promise<Consent | null> {
  return (await consentRows(nestId, channelId)).find((c) => c.agent_node === agentNode) ?? null;
}

async function endConsent(nestId: string, c: Consent): Promise<boolean> {
  const r = await getDb().run(`DELETE FROM stream_marks WHERE user_id = ? AND nest_id = ? AND kind = '${KIND}' AND ref = ? AND subject = ?`, [
    c.user_id,
    nestId,
    c.channel_id,
    c.agent_node,
  ]);
  return Number((r as { changes?: number } | undefined)?.changes ?? 1) > 0;
}

/** Ended by itself: the person is told once, in their inbox, with the reason. */
async function endWithReason(nestId: string, c: Consent, why: string): Promise<void> {
  if (!(await endConsent(nestId, c))) return;
  await insertNotification({
    nestId,
    userEmail: c.user_email,
    kind: "approve_always_stopped",
    subjectId: c.channel_id,
    message: `Approve always stopped in #${c.channel}: ${why} The nest agent asks again.`,
  }).catch(() => {});
}

/** Can edit this nest (write, admin or owner): one rule for the holder and for the speakers. */
async function editsNest(nestId: string, userId: string): Promise<boolean> {
  const a = await resolveNestAccess(nestId, userId).catch(() => null);
  return !!a && permissionLevel(a.permission) >= permissionLevel("write");
}

async function isOwnerOrAdmin(nestId: string, userId: string): Promise<boolean> {
  const a = await resolveNestAccess(nestId, userId).catch(() => null);
  return !!a && permissionLevel(a.permission) >= permissionLevel("admin");
}

/** May this person approve the nest agent's new documents here (the rights of a tap on Approve)? */
async function mayApproveHere(nestId: string, userId: string, email: string, nodeId?: string): Promise<{ ok: boolean; reason: string | null }> {
  if (await agentPrincipalOf(userId)) return { ok: false, reason: ONLY_SIGNED_IN };
  if (!(await editsNest(nestId, userId))) return { ok: false, reason: NOT_FOR_YOU };
  const persona = (await getNestAgent(nestId))?.persona.email ?? "";
  const probe = nodeId ?? `nodes/${NEST_AGENT_FOLDER}/approve-always`;
  const v = await canUserApprove(nestId, probe, email, { requestedBy: persona });
  return v.allowed ? { ok: true, reason: null } : { ok: false, reason: NOT_FOR_YOU };
}

// ─── What a person sees and sets ───────────────────────────────────────

export interface ApproveAlwaysView {
  channel: string;
  /** Approve always is on in this channel (for anyone). */
  on: boolean;
  /** It is on for THIS caller. */
  mine: boolean;
  /** Who has it on here, by name (a person in the channel sees whose name saves go under). */
  holder_name: string | null;
  since: string | null;
  expires_at: string | null;
  /** May this caller turn it on here now (a person who may approve, signed in, nobody else holds it). */
  can_turn_on: boolean;
  /** May this caller turn it off (the holder, an owner or admin, any key or agent). */
  can_turn_off: boolean;
  /** Why it cannot be turned on, in words; null when it can. */
  refusal: string | null;
  saved_last_hour: number;
  limit_per_hour: number;
  days: number;
}

async function savesInLastHour(nestId: string, channelId: string, email: string): Promise<number> {
  const persona = (await getNestAgent(nestId))?.persona.email;
  if (!persona) return 0;
  const rows = (await getDb().all(
    `SELECT c.client_json FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE t.nest_id = ? AND t.node_id = ? AND LOWER(c.author) = LOWER(?) AND c.client_json LIKE '%"auto"%'
      ORDER BY c.created_at DESC LIMIT 200`,
    [nestId, channelId, persona],
  )) as Array<{ client_json: string | null }>;
  const hour = Date.now() - 3600_000;
  let n = 0;
  for (const r of rows) {
    const auto = (safeParse(r.client_json)?.proposal as SuggestionMark | undefined)?.auto;
    if (auto && auto.by === email.toLowerCase() && Date.parse(auto.at) > hour) n++;
  }
  return n;
}

function safeParse(s: string | null): Record<string, any> | null {
  try {
    return s ? (JSON.parse(s) as Record<string, any>) : null;
  } catch {
    return null;
  }
}

async function readableChannel(caller: Caller, rawName: unknown) {
  const { getReadableChannel } = await import("./channel-service.js");
  return getReadableChannel(caller, rawName);
}

export async function viewFor(caller: Caller & Partial<Signed>, channelId: string, channel: string, isPrivate: boolean): Promise<ApproveAlwaysView> {
  const c = await consentFor(caller.nestId, channelId);
  const mine = !!c && c.user_id === caller.userId;
  const agent = !!(await agentPrincipalOf(caller.userId));
  const admin = await isOwnerOrAdmin(caller.nestId, caller.userId);
  let refusal: string | null = null;
  if (isPrivate) refusal = "Approve always is for public channels only.";
  else if (c && !mine) refusal = `${c.user_name} has Approve always here. One person per channel.`;
  else if (!mine) {
    const may = await mayApproveHere(caller.nestId, caller.userId, caller.userEmail);
    if (!may.ok) refusal = may.reason;
    else if (agent || caller.signedIn === false) refusal = ONLY_SIGNED_IN;
  }
  return {
    channel,
    on: !!c,
    mine,
    holder_name: c?.user_name ?? null,
    since: c?.since ?? null,
    expires_at: c?.expires_at ?? null,
    can_turn_on: !c && refusal === null,
    can_turn_off: !!c && (mine || admin || agent),
    refusal: mine ? null : refusal,
    saved_last_hour: c ? await savesInLastHour(caller.nestId, channelId, c.user_email) : 0,
    limit_per_hour: approveAlwaysPerHour(),
    days: APPROVE_ALWAYS_DAYS,
  };
}

/** GET …/channels/:name/approve-always */
export async function getApproveAlways(caller: Caller & Partial<Signed>, rawName: unknown): Promise<{ approve_always: ApproveAlwaysView }> {
  const { node, view } = await readableChannel(caller, rawName);
  return { approve_always: await viewFor(caller, node.id, view.name, !!view.private) };
}

/**
 * PUT …/channels/:name/approve-always { enabled }. On: a person who may
 * approve here, signed in to the app (never an API key or an agent, EX-13),
 * public channel only (EX-3), nobody else holds it. Off: the holder, an owner
 * or admin (EX-14), or any key or agent (the access table, PROPOSED).
 */
export async function setApproveAlways(caller: Caller & Signed, rawName: unknown, enabled: unknown): Promise<{ approve_always: ApproveAlwaysView }> {
  if (typeof enabled !== "boolean") throw new ValidationError("enabled must be true or false");
  const { node, view } = await readableChannel(caller, rawName);
  const current = await consentFor(caller.nestId, node.id);
  if (!enabled) {
    if (current) {
      const mine = current.user_id === caller.userId;
      const ok = mine || (await isOwnerOrAdmin(caller.nestId, caller.userId)) || !!(await agentPrincipalOf(caller.userId));
      if (!ok) throw new ForbiddenError(`Only ${current.user_name}, or the nest's owner or an admin, can turn off Approve always here.`);
      await endConsent(caller.nestId, current);
      if (!mine) {
        await insertNotification({
          nestId: caller.nestId,
          userEmail: current.user_email,
          kind: "approve_always_stopped",
          subjectId: node.id,
          message: `Approve always stopped in #${view.name}: ${caller.userEmail} turned it off. The nest agent asks again.`,
        }).catch(() => {});
      }
    }
    return { approve_always: await viewFor(caller, node.id, view.name, !!view.private) };
  }
  // Turning on. Turning off needs no post right: an admin ends it in an archived channel too.
  const { channelPostRefusal } = await import("./channel-service.js");
  const refusal = await channelPostRefusal(caller.nestId, node.id, caller.userId, caller.userEmail);
  if (refusal) throw new ForbiddenError(refusal.error);
  if (await agentPrincipalOf(caller.userId)) throw new ForbiddenError(ONLY_SIGNED_IN);
  if (!caller.signedIn) throw new ForbiddenError(ONLY_SIGNED_IN);
  if (view.private || (await isPrivateContainer(caller.nestId, node.id))) throw new ValidationError("Approve always is for public channels only.");
  const may = await mayApproveHere(caller.nestId, caller.userId, caller.userEmail);
  if (!may.ok) throw new ForbiddenError(may.reason ?? NOT_FOR_YOU);
  if (current && current.user_id !== caller.userId) throw new ConflictError(`${current.user_name} has Approve always here. One person per channel.`);
  if (!current) {
    await getDb().run(
      `INSERT INTO stream_marks (user_id, nest_id, kind, ref, subject, at) VALUES (?, ?, '${KIND}', ?, ?, ?)
       ON CONFLICT (user_id, nest_id, kind, ref, subject) DO NOTHING`,
      [caller.userId, caller.nestId, node.id, NEST_AGENT_NODE, new Date().toISOString()],
    );
    // One person per channel, also when two turn it on at the same moment
    // (PO-1552 review): insert, then look. If anyone else holds a row here,
    // ours goes and this one is told 409. Both may lose; two never win, on
    // SQLite and Postgres alike (no unique index on the channel needed).
    const others = (await consentRows(caller.nestId, node.id)).filter((r) => r.agent_node === NEST_AGENT_NODE && r.user_id !== caller.userId);
    if (others.length) {
      await endConsent(caller.nestId, { user_id: caller.userId, channel_id: node.id, agent_node: NEST_AGENT_NODE } as Consent);
      throw new ConflictError(`${others[0].user_name} has Approve always here. One person per channel.`);
    }
    // The person joins the channel, so leaving it ends this (the ticket's scope). After the 409, so a refusal leaves nothing.
    await addPersonMember(caller.nestId, node.id, { email: caller.userEmail.toLowerCase(), userId: caller.userId }, caller.userEmail.toLowerCase()).catch(() => false);
  }
  return { approve_always: await viewFor(caller, node.id, view.name, false) };
}

/** Every Approve always in the nest (owner or admin), or only the caller's own (EX-14). */
export async function listApproveAlways(caller: Caller): Promise<{ approve_always: Array<Consent & { can_turn_off: boolean }>; all: boolean }> {
  const { isNestMember } = await import("./channel-service.js");
  if (!(await isNestMember(caller.nestId, caller.userId))) throw new NotFoundError("Not found");
  const admin = await isOwnerOrAdmin(caller.nestId, caller.userId);
  const rows = await consentRows(caller.nestId);
  const visible = admin ? rows : rows.filter((r) => r.user_id === caller.userId);
  return { approve_always: visible.map((r) => ({ ...r, can_turn_off: true })), all: admin };
}

/** A person left a channel, or lost the nest (nests/lost-access.ts, every
 *  way of losing it): their Approve always ends in every channel they are no
 *  longer a member of, and they are told why. Someone who lost the nest
 *  itself is told in an account-level notice (no nest), because their inbox
 *  rightly hides rows from a nest they can no longer open (W-1, Misha
 *  2026-12-12): "You no longer have access to Juniper. Your Approve always in
 *  #ops has ended." */
export async function endWhereGone(nestId: string, userId: string): Promise<void> {
  const held = (await consentRows(nestId)).filter((r) => r.user_id === userId);
  if (held.length === 0) return;
  const a = await resolveNestAccess(nestId, userId).catch(() => null);
  // The same test the inbox hides a nest's rows by (readableNotifications).
  const lostNest = !a || (a.permission === "none" && !a.hasGrant);
  for (const c of held) {
    if (await isContainerMember(nestId, c.channel_id, userId)) continue;
    if (!lostNest) {
      await endWithReason(nestId, c, a?.permission === "none" ? "you no longer have access to the nest." : "you left the channel.");
      continue;
    }
    if (!(await endConsent(nestId, c))) continue;
    const nest = ((await getDb().get("SELECT name FROM nests WHERE id = ?", [nestId])) as { name: string } | undefined)?.name ?? "a nest";
    await insertNotification({
      nestId: null,
      userEmail: c.user_email,
      kind: "approve_always_stopped",
      subjectId: c.channel_id,
      message: `You no longer have access to ${nest}. Your Approve always in #${c.channel} has ended.`,
    }).catch(() => {});
  }
}

// ─── The save ──────────────────────────────────────────────────────────

/** Prime, always-included, or in a governed folder: Approve always never covers these (EX-6). */
export async function isGovernedDoc(nestId: string, nodeId: string): Promise<boolean> {
  if (/(^|\/)governed(\/|$)/i.test(nodeId)) return true;
  try {
    const doc = await (await engineCache.get(nestId)).storage.readDocument(nodeId);
    const fm = (doc.frontmatter ?? {}) as unknown as Record<string, unknown>;
    const meta = { ...fm, ...((fm.metadata as Record<string, unknown> | undefined) ?? {}) };
    return await isPrimeDocument(nestId, (fm.tags as unknown[]) ?? [], meta);
  } catch {
    return true; // unreadable: never auto
  }
}

/**
 * The nest agent just posted a card for a draft it filed. If someone has
 * Approve always here, and every check passes, approve it as them. Best
 * effort: any failure leaves the card waiting for a person. Returns what
 * happened, for the run's record (codes, never text).
 */
export async function maybeApproveAlways(opts: {
  nestId: string;
  agentNode: string;
  channelId: string;
  messageId: string;
  kind: "new" | "edit";
  nodeId: string;
  /** Who said what the card was made from (emails). */
  sourceAuthors?: string[];
  baseUrl?: string;
}): Promise<"saved" | "asked" | "none"> {
  const { nestId, channelId } = opts;
  const c = await consentFor(nestId, channelId).catch(() => null);
  if (!c) return "none";
  let loc: CardLocation;
  try {
    loc = await locateCard(nestId, channelId, opts.messageId);
  } catch {
    return "asked";
  }
  // Every card write is under the card's lock, on the card as it is now: a
  // Dismiss or a withdrawal that landed meanwhile is never overwritten (red team, rollup 8).
  const ask = async (why: string) => {
    await withCardLock(opts.messageId, async () => {
      const fresh = await locateCard(nestId, channelId, opts.messageId);
      if (!fresh.mark.withdrawn) await saveMark(fresh, { auto_note: why });
    }).catch((err) => console.error("[approve-always] card note failed", err));
    return "asked" as const;
  };
  try {
    // EX-4: only the nest agent's suggestions; the consent names that one agent.
    if (opts.agentNode !== c.agent_node || opts.agentNode !== NEST_AGENT_NODE) return await ask("Approve always covers the nest agent only.");
    // EX-2: never an edit.
    if (opts.kind !== "new") return await ask("Approve always covers new documents only. An edit needs a person.");
    // EX-3: never a private channel (re-checked: it may have been made private).
    if (await isPrivateContainer(nestId, channelId)) return await ask("Approve always is for public channels only.");
    if (Date.now() > Date.parse(c.expires_at)) {
      await endWithReason(nestId, c, `${APPROVE_ALWAYS_DAYS} days passed.`);
      return await ask(`Approve always ended: ${APPROVE_ALWAYS_DAYS} days passed. A person decides this one.`);
    }
    if (!(await isContainerMember(nestId, channelId, c.user_id))) {
      await endWithReason(nestId, c, "you left the channel.");
      return await ask(`Approve always stopped: ${c.user_name} left the channel.`);
    }
    // EX-8: the same rules as that person tapping Approve, now.
    const may = await mayApproveHere(nestId, c.user_id, c.user_email, opts.nodeId);
    if (!may.ok) {
      await endWithReason(nestId, c, "you can no longer approve documents here.");
      return await ask(`Approve always stopped: ${c.user_name} can no longer approve here. A person decides this one.`);
    }
    // EX-6: never governed documents.
    if (await isGovernedDoc(nestId, opts.nodeId)) return await ask("Approve always never covers prime, always-included or governed documents. A person decides this one.");
    // Security review (PO-1552): only into the nest agent's own folder. A model
    // told by the talk to file somewhere else (a handbook, a policy folder) asks.
    if (!opts.nodeId.startsWith(`nodes/${NEST_AGENT_FOLDER}/`)) return await ask(`Approve always saves only into ${NEST_AGENT_FOLDER}. A person decides this one.`);
    // Security review (PO-1552): talk is data. If anyone the card was made from
    // cannot edit the nest (a viewer) or is an agent, their words do not get
    // published under someone else's approval: it asks.
    for (const author of opts.sourceAuthors ?? []) {
      const row = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [author])) as { id: string } | undefined;
      if (!row || (await agentPrincipalOf(row.id)) || !(await editsNest(nestId, row.id))) {
        return await ask("Approve always saves only what people who can edit this nest said. A person decides this one.");
      }
    }
    // EX-5 (Misha 2026-12-04): it fires only when the holder is one of the
    // speakers in the batch. If they did not speak, a person with approve
    // rights decides the card, as usual. No speaker list means no save.
    const holder = c.user_email.toLowerCase();
    if (!(opts.sourceAuthors ?? []).some((a) => a.toLowerCase() === holder)) {
      return await ask(`Approve always saves only talk ${c.user_name} took part in. ${c.user_name} did not speak here, so a person who can approve decides this one.`);
    }
    // EX-16: a limit per hour. Count and save hold one lock per channel, so two cards at once cannot both pass it.
    const outcome = await withNodeWriteLock(`approve-always::${nestId}::${channelId}`, async () => {
      const limit = approveAlwaysPerHour();
      if ((await savesInLastHour(nestId, channelId, c.user_email)) >= limit) {
        return await ask(`Approve always paused: ${limit} saved in the last hour. A person decides this one.`);
      }
      if (approveAlwaysTestHooks.beforeSave) await approveAlwaysTestHooks.beforeSave();
      // From here on, under the card's lock and on the card as it is now (red
      // team, rollup 8): a person's Dismiss, or a withdrawal, that landed during
      // the checks above wins, and nothing is written over it.
      return await withCardLock(opts.messageId, async (): Promise<"saved" | "asked" | "withdrawn"> => {
        loc = await locateCard(nestId, channelId, opts.messageId);
        if (loc.mark.withdrawn) return "withdrawn";
        // Already holding the lock: write the note directly (ask would wait on itself).
        const askLocked = async (why: string) => {
          await saveMark(loc, { auto_note: why }).catch(() => {});
          return "asked" as const;
        };
        // EX-15: read again just before the save. Off wins.
        const still = await consentFor(nestId, channelId);
        if (!still || still.user_id !== c.user_id) return await askLocked("Approve always was turned off. A person decides this one.");
        // Publish exactly the version the card showed (PO-1552 review). If the
        // draft moved on, nothing is saved: the card is refreshed to the draft as
        // it is now, and a person decides.
        const now = await getCurrentVersion(nestId, opts.nodeId);
        if (now !== loc.mark.version) {
          await refreshCard(nestId, loc, {
            auto_note: "The draft changed after this card was made, so Approve always did not save it. The card shows it as it is now: a person decides.",
          }).catch(() => askLocked("The draft changed after this card was made, so Approve always did not save it. A person decides this one."));
          return "asked";
        }
        await approve({ nestId, nodeId: opts.nodeId, approvedBy: c.user_email, note: `Approved by Approve always for ${c.user_name} in #${c.channel}`, baseUrl: opts.baseUrl ?? config.PUBLIC_BASE_URL });
        const at = new Date().toISOString();
        // The version it saved: Undo compares against it (EX-10).
        const savedVersion = await getCurrentVersion(nestId, opts.nodeId).catch(() => null);
        await saveMark(loc, { auto: { by: c.user_email, at, version: savedVersion }, auto_note: undefined, error: undefined });
        return "saved";
      });
    });
    if (outcome === "withdrawn") return "none";
    if (outcome === "asked") return "asked";
    // EX-5: the person is told, once, in their inbox (My Work), with the way back.
    await insertNotification({
      nestId,
      userEmail: c.user_email,
      kind: "approve_always_saved",
      subjectId: opts.nodeId,
      message: `Approve always saved "${loc.mark.title}" in #${c.channel} under your name. Undo it in the channel within a day.`,
    }).catch(() => {});
    return "saved";
  } catch (err) {
    console.warn("[approve-always] save not made; the card asks", nestId, opts.nodeId, (err as Error)?.message ?? err);
    return await ask("Approve always could not save this one. A person decides it.");
  }
}

// ─── Undo ──────────────────────────────────────────────────────────────

/** Per reader: may they Undo this saved card (the holder or an owner or admin, within a day, not undone). */
async function mayUndo(caller: Caller, mark: SuggestionMark): Promise<boolean> {
  if (!mark.auto || mark.undone) return false;
  if (Date.now() - Date.parse(mark.auto.at) > UNDO_HOURS * 3600_000) return false;
  if (await agentPrincipalOf(caller.userId)) return false;
  if (await isOwnerOrAdmin(caller.nestId, caller.userId)) return true;
  // The holder, only while they may still archive it (a steward's call, as for
  // any archive): a holder who lost their rights after the save cannot (PO-1552 review).
  return mark.auto.by === caller.userEmail.toLowerCase() && (await canArchiveNode(caller.nestId, mark.node_id, caller.userEmail).catch(() => false));
}

/**
 * Undo a save Approve always made (EX-9): the document is archived, its
 * history kept, and the nest agent is told (the same thing is not suggested
 * again). Someone edited it since (EX-10): refused with what would be lost
 * until `confirm: true`. Two undone in a row end Approve always (EX-12).
 */
export async function undoSaved(caller: Caller, loc: CardLocation, confirm: unknown): Promise<{ outcome: "undone"; node_id: string; card: SuggestionMark; stopped: boolean }> {
  const mark = loc.mark;
  if (!mark.auto) throw new ConflictError("Only a save that Approve always made can be undone here.");
  if (mark.undone) throw new ConflictError("This save was already undone.");
  if (!(await mayUndo(caller, mark))) {
    if (Date.now() - Date.parse(mark.auto.at) > UNDO_HOURS * 3600_000) throw new ConflictError("Undo is offered for one day. Archive the document from the document instead.");
    throw new ForbiddenError("Only the person whose Approve always saved it (while they may still approve here), or the nest's owner or an admin, can undo it.");
  }
  const current = await getCurrentVersion(caller.nestId, mark.node_id).catch(() => null);
  const savedAt = mark.auto.version ?? mark.version;
  if (current !== null && current !== savedAt && confirm !== true) {
    const doc = await (await engineCache.get(caller.nestId)).storage.readDocument(mark.node_id).catch(() => null);
    const lost = lineDiff(mark.preview ?? "", doc?.body ?? "").filter((d) => d.op === "+" && !/^#\s/.test(d.text) && !/^_Proposed by /.test(d.text));
    throw new CodedError(
      409,
      `Someone changed ${mark.title} after it was saved (now version ${current}). Undo archives it with those changes. Confirm to undo anyway.`,
      "undo_needs_confirm",
      { needs_confirm: true, version: current, lost },
    );
  }
  await archiveNode(caller.nestId, mark.node_id, caller.userEmail, { reason: `Undone from Approve always in #${channelNameOf(loc.channelId) ?? "channel"}` });
  // The nest agent is told: the same thing is not suggested again.
  await rememberDismissal(caller.nestId, suggestionKey(mark.kind, mark.kind === "new" ? mark.title : mark.node_id), caller.userEmail);
  const card = await saveMark(loc, { undone: { by: caller.userEmail.toLowerCase(), at: new Date().toISOString() } });
  // EX-12: the two most recent saves by this person in this channel were both undone → it ends.
  let stopped = false;
  const c = await consentFor(caller.nestId, loc.channelId);
  if (c && c.user_email === mark.auto.by) {
    const recent = await recentSaves(caller.nestId, loc.channelId, c.user_email, 2);
    if (recent.length === 2 && recent.every((m) => !!m.undone)) {
      await endWithReason(caller.nestId, c, "two saves in a row were undone.");
      stopped = true;
    }
  }
  return { outcome: "undone", node_id: mark.node_id, card, stopped };
}

async function recentSaves(nestId: string, channelId: string, email: string, n: number): Promise<SuggestionMark[]> {
  const persona = (await getNestAgent(nestId))?.persona.email;
  if (!persona) return [];
  const rows = (await getDb().all(
    `SELECT c.client_json FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE t.nest_id = ? AND t.node_id = ? AND LOWER(c.author) = LOWER(?) AND c.client_json LIKE '%"auto"%'
      ORDER BY c.created_at DESC, c.id DESC LIMIT 200`,
    [nestId, channelId, persona],
  )) as Array<{ client_json: string | null }>;
  const out: SuggestionMark[] = [];
  for (const r of rows) {
    const m = safeParse(r.client_json)?.proposal as SuggestionMark | undefined;
    if (m?.auto && m.auto.by === email) out.push(m);
  }
  return out.sort((a, b) => Date.parse(b.auto!.at) - Date.parse(a.auto!.at)).slice(0, n);
}

/** The reader's view of a card's Approve always state (channel-service toMessages). */
export async function readerAutoFields(caller: Caller, mark: SuggestionMark, approveAlwaysOffered: () => Promise<boolean>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (mark.auto) {
    out.auto_by_name = (await displayNames([mark.auto.by])).get(mark.auto.by) ?? mark.auto.by;
    out.can_undo = await mayUndo(caller, mark);
  }
  out.can_approve_always = mark.kind === "new" && !mark.auto && !mark.withdrawn ? await approveAlwaysOffered() : false;
  return out;
}

export function approveAlwaysText(v: ApproveAlwaysView): string {
  if (!v.on) return `Approve always is off in #${v.channel}.${v.refusal ? ` ${v.refusal}` : ""}`;
  return `Approve always is on in #${v.channel} for ${v.holder_name}${v.mine ? " (you)" : ""} since ${v.since}, until ${v.expires_at}. ${v.saved_last_hour} of ${v.limit_per_hour} saves used this hour. New documents from the nest agent only; never edits or governed documents.`;
}

/** Is "Approve always" offered to this reader on this channel's cards (EX-7): a person who may approve, nobody else holds it, a public channel. */
export async function approveAlwaysOffered(caller: Caller, channelId: string): Promise<boolean> {
  if (await isPrivateContainer(caller.nestId, channelId)) return false;
  const v = await viewFor({ ...caller, signedIn: true }, channelId, channelNameOf(channelId) ?? "", false);
  return v.mine || v.can_turn_on;
}
