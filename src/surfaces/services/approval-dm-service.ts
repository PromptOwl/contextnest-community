/**
 * Approvals in a DM (PO-1762, PRD §A–C, E). A document submitted for review
 * reaches the people who can approve it as a DM from the Nest app, and every
 * copy of that DM follows the review until it is decided.
 *
 * Surface-neutral. This service decides who, when and what (the models in
 * contract.ts); delivery goes through the install's connector
 * (`getConnector(install.surface)`: sendApproval / updateApproval). A surface
 * whose connector doesn't implement those is skipped, so a new surface (Teams)
 * gets approvals by implementing them, a renderer, and a click handler that
 * calls commit-service's decideFromDm. Slack's are in adapters/slack.
 *
 * Who (A2): every active reviewer steward resolved for the document
 * (document, tag and nest scope); the nest owner when none resolves. That
 * fallback lives here, not in resolveStewardsForNode, so the reviewer email
 * and the SLA steps are unchanged (PRD S3). The list is then filtered by
 * canUserApprove and by whether the person can open the document, and never
 * holds the submitter, an agent or a service user. A Surfaces private nest
 * reaches its owner only (E4). Each person needs an active link, by any method
 * (D9), with their own switch on (E2), and the admin switch must be on (E1).
 * Drafts Nest captured from a conversation are skipped: they have a card (A5).
 *
 * Every DM is a `surface_approval_dms` row, claimed before it is sent: the
 * unique index makes a send happen once, and the burst rule (C3) counts the
 * rows, so several server instances count the same. Each send is in the
 * message log, failures included (E3). Nothing here throws into the action
 * that raised the event: review-service hands events over in the background,
 * after the node lock is released (review-dm-hook.ts).
 *
 * Clicks are handled in commit-service (decideFromDm), the one place in
 * Surfaces that calls review-service approve / reject.
 */
import { isServiceAddress } from "../../shared/service-address.js";
import { v4 as uuid } from "uuid";
import { config } from "../../config.js";
import { getDb } from "../../db/client.js";
import { canUserApprove, getNestOwnerEmail, resolveStewardsForNode } from "../../governance/stewardship-service.js";
import { canOpenNode } from "../../governance/mention-notify.js";
import { buildDocContext, folderForNode } from "../../governance/title-resolver.js";
import { isPrimeDocument } from "../../governance/prime-service.js";
import { engineCache } from "../../nodes/engine.js";
import { recordOutbound, type OutboundChannel } from "../../notify/outbound-log.js";
import { surfacesPersonalOwner } from "../draft-visibility.js";
import { surfacesEnabled } from "../flags.js";
import { logCaught } from "../log.js";
import { getConnector } from "../registry.js";
import type { ApprovalMessage, ApprovalMessageRef, ApprovalOutcome, ReviewDmModel, Surface, SurfaceConnector, SurfaceInstallRef } from "../contract.js";
import { approvalText, decidedText, parseIso, surfaceLabel } from "../core/approval-model.js";
import { getInstall, installRef } from "./install-store.js";
import { getSettings } from "./settings-service.js";
import type { ReviewDmEvent } from "../review-dm-hook.js";

/** C3: more than this many requests to one person inside the window become one summary. */
export const BURST_MAX = 5;
export const BURST_WINDOW_MS = 2 * 60_000;

const iso = (ms = Date.now()) => new Date(ms).toISOString();
/**
 * Agents, personas and access keys act under RFC 2606 `.invalid` addresses
 * (as the message log's senderFor reads them), and are service users too:
 * neither ever gets a review DM.
 */
const serviceAddress = isServiceAddress;

export interface ReviewRow {
  id: string;
  nest_id: string;
  node_id: string;
  version: number;
  requested_by: string;
  request_note: string | null;
  priority: string | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  resolution_kind: string | null;
  requested_at: string;
  escalation_level?: number | null;
}

export interface ApprovalDmRow {
  id: string;
  install_id: string;
  kind: "review" | "summary" | "verdict";
  review_id: string | null;
  nest_id: string | null;
  node_id: string | null;
  version: number | null;
  community_user_id: string;
  surface_user_id: string;
  link_id: string;
  /** The bot's 1:1 conversation with the person, and the message in it (Slack: channel and ts). */
  conversation_id: string | null;
  message_id: string | null;
  state: "sending" | "open" | "sent" | "batched" | "closed" | "failed";
  outcome: ApprovalOutcome | null;
  decided_by_user_id: string | null;
  decided_by_surface_user_id: string | null;
  decided_action: string | null;
  decided_at: string | null;
  escalated_at: string | null;
  created_at: string;
}

interface ApprovalLink {
  id: string;
  install_id: string;
  surface: Surface;
  surface_user_id: string;
  community_user_id: string;
  approvals_dm: number;
}

export async function getReview(reviewId: string): Promise<ReviewRow | null> {
  return ((await getDb().get("SELECT * FROM review_requests WHERE id = ?", [reviewId])) as ReviewRow | undefined) ?? null;
}

export async function getApprovalDm(id: string): Promise<ApprovalDmRow | null> {
  return ((await getDb().get("SELECT * FROM surface_approval_dms WHERE id = ?", [id])) as ApprovalDmRow | undefined) ?? null;
}

/** E1: the admin switch "Send approvals to people in Slack" (and any other connected surface). */
export async function approvalsEnabled(): Promise<boolean> {
  if (!surfacesEnabled()) return false;
  return (await getSettings()).approvals_dm !== false;
}

// ─── delivery: through the install's connector ──────────────────────────────

type Approver = Required<Pick<SurfaceConnector, "sendApproval" | "updateApproval">> & SurfaceConnector;

/** A surface takes approvals when its connector can both send and update them. */
function approverFor(surface: Surface): Approver | null {
  const c = getConnector(surface);
  return c?.sendApproval && c.updateApproval && (c.enabled?.() ?? true) ? (c as Approver) : null;
}

interface Transport {
  install: SurfaceInstallRef;
  connector: Approver;
}

async function transport(installId: string): Promise<Transport> {
  const row = await getInstall(installId);
  const connector = row ? approverFor(row.surface) : null;
  if (!row || !connector) throw new Error("no_connector");
  return { install: installRef(row), connector };
}

async function send(installId: string, surfaceUserId: string, msg: ApprovalMessage, replyTo?: ApprovalMessageRef | null): Promise<ApprovalMessageRef> {
  const t = await transport(installId);
  return t.connector.sendApproval(t.install, surfaceUserId, msg, replyTo ?? null);
}

async function update(installId: string, ref: ApprovalMessageRef, msg: ApprovalMessage): Promise<void> {
  const t = await transport(installId);
  await t.connector.updateApproval(t.install, ref, msg);
}

const refOf = (dm: Pick<ApprovalDmRow, "conversation_id" | "message_id">): ApprovalMessageRef | null =>
  dm.conversation_id && dm.message_id ? { conversation_id: dm.conversation_id, message_id: dm.message_id } : null;

function errorCode(surface: Surface, err: unknown): string {
  const own = getConnector(surface)?.errorCode?.(err);
  if (own) return own;
  return err instanceof Error && /^[a-z0-9_]{1,60}$/i.test(err.message) ? err.message : "error";
}

const OUTBOUND: Record<Surface, OutboundChannel> = { slack: "slack", teams: "msteams", email: "email" };

/** E3: every DM in the message log. Recipients are the person's ContextNest email. */
async function logSend(p: {
  surface: Surface;
  email: string;
  nestId: string | null;
  nodeId: string | null;
  what: string;
  msg: ApprovalMessage;
  ok: boolean;
  error?: string | null;
}): Promise<void> {
  await recordOutbound({
    channel: OUTBOUND[p.surface] ?? "slack",
    senderKind: "system",
    senderId: null,
    recipients: [p.email],
    subject: `${p.what} (${surfaceLabel(p.surface)} DM)`,
    body: approvalText(p.msg),
    status: p.ok ? "sent" : "failed",
    error: p.ok ? null : (p.error ?? "error"),
    nestId: p.nestId,
    nodeId: p.nodeId,
  });
}

// ─── A2: who gets the DM ────────────────────────────────────────────────────

/**
 * The people who can approve this review and open its document, minus the
 * submitter, agents and service users. A Surfaces private nest: its owner only.
 */
export async function reviewRecipients(
  r: Pick<ReviewRow, "nest_id" | "node_id" | "requested_by">,
  audience?: Iterable<string>,
): Promise<Array<{ userId: string; email: string }>> {
  const submitter = r.requested_by.toLowerCase();
  let emails: string[];
  // A6: an escalation names its own audience (a higher rung, the owner); the same gates apply to it.
  if (audience) emails = [...new Set([...audience].map((e) => e.toLowerCase()))];
  else {
    const personal = await surfacesPersonalOwner(r.nest_id);
    if (personal) emails = [personal.email.toLowerCase()];
    else {
      const stewards = await resolveStewardsForNode(r.nest_id, r.node_id);
      emails = [...new Set(stewards.filter((s) => s.steward.role === "reviewer").map((s) => s.steward.userEmail.toLowerCase()))];
      if (!emails.length) {
        const owner = await getNestOwnerEmail(r.nest_id);
        if (owner) emails = [owner.toLowerCase()];
      }
    }
  }
  emails = emails.filter((e) => e !== submitter && !serviceAddress(e));
  if (!emails.length) return [];
  const users = (await getDb().all(
    `SELECT id, email, is_service FROM users WHERE LOWER(email) IN (${emails.map(() => "?").join(",")})`,
    emails,
  )) as Array<{ id: string; email: string; is_service: number | null }>;
  const out: Array<{ userId: string; email: string }> = [];
  for (const u of users) {
    if (u.is_service) continue;
    const may = await canUserApprove(r.nest_id, r.node_id, u.email, { requestedBy: r.requested_by }).catch((err) => {
      logCaught("approvals", err, { nest: r.nest_id, call: "can_approve" }, "warn");
      return { allowed: false };
    });
    if (!may.allowed) continue;
    // Fails closed, and says so: a permission outage must not look like "nobody gets a DM".
    const opens = await canOpenNode(r.nest_id, r.node_id, u.id, u.email).catch((err) => {
      logCaught("approvals", err, { nest: r.nest_id, call: "can_open" }, "warn");
      return false;
    });
    if (!opens) continue;
    out.push({ userId: u.id, email: u.email.toLowerCase() });
  }
  return out;
}

/** A5: a draft Nest captured from a conversation already has its card there. */
async function capturedFromConversation(r: ReviewRow): Promise<boolean> {
  const hit = await getDb().get(
    `SELECT 1 AS hit FROM surface_proposal_items
      WHERE review_id = ? OR (nest_id = ? AND node_id = ? AND state IN ('creating', 'pending')) LIMIT 1`,
    [r.id, r.nest_id, r.node_id],
  );
  return !!hit;
}

/** D9: every active link to a live install whose surface takes approvals, by any link method. */
async function approvalLinks(userId: string): Promise<ApprovalLink[]> {
  const links = (await getDb().all(
    `SELECT l.id, l.install_id, i.surface, l.surface_user_id, l.community_user_id, l.approvals_dm
       FROM surface_identity_links l JOIN surface_installs i ON i.id = l.install_id
      WHERE l.community_user_id = ? AND l.status = 'active' AND i.status = 'active'`,
    [userId],
  )) as ApprovalLink[];
  return links.filter((l) => approverFor(l.surface));
}

// ─── the message ────────────────────────────────────────────────────────────

/** Who a stored email is, for a message: their name, else the email. */
async function personName(email: string | null | undefined): Promise<string | null> {
  if (!email) return null;
  if (email.startsWith("system:")) return null; // withdrawn by the system (review-service SYSTEM_WITHDRAWER)
  const u = (await getDb().get("SELECT name FROM users WHERE LOWER(email) = LOWER(?)", [email])) as { name: string | null } | undefined;
  return u?.name?.trim() || email;
}

async function isPrime(nestId: string, nodeId: string): Promise<boolean> {
  try {
    const { storage } = await engineCache.get(nestId);
    const doc = await storage.readDocument(nodeId);
    return await isPrimeDocument(nestId, (doc.frontmatter.tags || []) as string[], doc.frontmatter.metadata);
  } catch (err) {
    logCaught("approvals", err, { nest: nestId, call: "prime" }, "warn");
    return false;
  }
}

function outcomeOf(r: ReviewRow): ApprovalOutcome | null {
  if (r.status === "approved") return "approved";
  if (r.status === "rejected") return r.resolution_kind === "reject" ? "rejected" : "changes";
  if (r.status === "cancelled") return "withdrawn";
  return null;
}

interface DocFacts {
  nest: string;
  title: string;
  folder: string | null;
  submitter: string;
  prime: boolean;
  link: string | null;
}

async function docFacts(r: ReviewRow, baseUrl?: string): Promise<DocFacts> {
  const ctx = await buildDocContext(r.nest_id, r.node_id, baseUrl);
  const nest = ((await getDb().get("SELECT name FROM nests WHERE id = ?", [r.nest_id])) as { name?: string } | undefined)?.name || r.nest_id;
  const folder = folderForNode(r.node_id) || null;
  return {
    nest,
    title: ctx.docTitle,
    folder,
    submitter: (await personName(r.requested_by)) ?? r.requested_by,
    prime: await isPrime(r.nest_id, r.node_id),
    link: ctx.link || null,
  };
}

/** The current message for one review DM row. */
async function modelFor(dm: ApprovalDmRow, r: ReviewRow, facts: DocFacts, flags: { updatedTo?: boolean; overdue?: boolean } = {}): Promise<ApprovalMessage> {
  const base = {
    dmId: dm.id,
    nest: facts.nest,
    title: facts.title,
    folder: facts.folder,
    version: Number(dm.version ?? r.version),
    submitter: facts.submitter,
    note: r.request_note,
    priority: r.priority ?? "normal",
    prime: facts.prime,
    link: facts.link,
  };
  let model: ReviewDmModel;
  if (dm.state === "closed" && dm.outcome) {
    const decided = dm.outcome !== "disconnected" && dm.outcome !== "withdrawn";
    model = {
      ...base,
      state: {
        kind: "closed",
        outcome: dm.outcome,
        by: decided ? await personName(r.resolved_by) : null,
        at: dm.outcome === "disconnected" ? null : r.resolved_at,
        note: decided ? r.resolution_note : null,
      },
    };
  } else model = { ...base, state: { kind: "open", ...flags } };
  return { kind: "review", model };
}

// ─── A1, A3, C3: send the requests ──────────────────────────────────────────

export async function handleReviewEvent(evt: ReviewDmEvent): Promise<void> {
  switch (evt.type) {
    case "requested":
      await sendReviewRequests(evt.reviewId, { baseUrl: evt.baseUrl });
      return;
    case "resolved": {
      // Independent: a failure updating the reviewers' copies must not cost the submitter the verdict.
      const done = await Promise.allSettled([closeReviewDms(evt.reviewId, evt.baseUrl), sendVerdict(evt.reviewId, evt.baseUrl)]);
      for (const d of done) if (d.status === "rejected") logCaught("approvals", d.reason, { review: evt.reviewId, call: "review_resolved" }, "warn");
      return;
    }
    case "moved":
      await moveReviewDms(evt.reviewId);
      return;
    case "escalated":
      return escalateReviewDms(evt.reviewId, evt.recipients);
  }
}

/** A1: DM each eligible reviewer. `audience` names the recipients instead (A6's first-time DMs). */
export async function sendReviewRequests(reviewId: string, opts: { baseUrl?: string; audience?: Set<string>; overdue?: boolean } = {}): Promise<number> {
  if (!(await approvalsEnabled())) return 0;
  const r = await getReview(reviewId);
  if (!r || r.status !== "pending") return 0;
  if (await capturedFromConversation(r)) return 0;
  const people = await reviewRecipients(r, opts.audience);
  if (!people.length) return 0;
  let facts: DocFacts | null = null;
  let sent = 0;
  for (const person of people) {
    for (const link of await approvalLinks(person.userId)) {
      if (!link.approvals_dm) continue;
      facts ??= await docFacts(r, opts.baseUrl);
      if (await sendOne(r, facts, person, link, !!opts.overdue)) sent++;
    }
  }
  return sent;
}

async function sendOne(r: ReviewRow, facts: DocFacts, person: { userId: string; email: string }, link: ApprovalLink, overdue: boolean): Promise<boolean> {
  const db = getDb();
  const id = uuid();
  const now = Date.now();
  // A DM the surface refused before doesn't keep the place: a later event for
  // this review (an escalation) may send it. Its failure stays in the message log.
  // On escalation, a request that reached the person only inside a burst
  // summary (C3, `batched`) gets its own Overdue DM too (A6).
  const stale = overdue ? "('failed', 'batched')" : "('failed')";
  await db.run(`DELETE FROM surface_approval_dms WHERE review_id = ? AND install_id = ? AND community_user_id = ? AND kind = 'review' AND state IN ${stale}`, [
    r.id,
    link.install_id,
    person.userId,
  ]);
  const claimed = await db.run(
    `INSERT INTO surface_approval_dms (id, install_id, kind, review_id, nest_id, node_id, version, community_user_id, surface_user_id, link_id, state, created_at, updated_at)
     VALUES (?, ?, 'review', ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?) ON CONFLICT DO NOTHING`,
    [id, link.install_id, r.id, r.nest_id, r.node_id, r.version, person.userId, link.surface_user_id, link.id, iso(now), iso(now)],
  );
  if (claimed.changes === 0) return false; // this person already has this review's DM here

  // C3: counted from the rows, so every server instance counts the same.
  const recent = (await db.get(
    "SELECT COUNT(*) AS n FROM surface_approval_dms WHERE community_user_id = ? AND install_id = ? AND kind = 'review' AND created_at > ? AND created_at <= ?",
    [person.userId, link.install_id, iso(now - BURST_WINDOW_MS), iso(now)],
  )) as { n: number | string };
  if (Number(recent.n) > BURST_MAX) {
    await db.run("UPDATE surface_approval_dms SET state = 'batched', updated_at = ? WHERE id = ? AND state = 'sending'", [iso(), id]);
    await summarize(person, link, now);
    return false;
  }

  const dm = (await getApprovalDm(id))!;
  const msg = await modelFor(dm, r, facts, { overdue });
  const log = { surface: link.surface, email: person.email, nestId: r.nest_id, nodeId: r.node_id, what: "Review requested", msg };
  try {
    const out = await send(link.install_id, link.surface_user_id, msg);
    const opened = await db.run("UPDATE surface_approval_dms SET state = 'open', conversation_id = ?, message_id = ?, updated_at = ? WHERE id = ? AND state = 'sending'", [
      out.conversation_id,
      out.message_id,
      iso(),
      id,
    ]);
    if (opened.changes === 0) {
      // Decided or withdrawn while this was being sent: show that at once.
      await db.run("UPDATE surface_approval_dms SET conversation_id = ?, message_id = ?, updated_at = ? WHERE id = ?", [out.conversation_id, out.message_id, iso(), id]);
      await refreshDm(id);
    }
    await logSend({ ...log, ok: true });
    return true;
  } catch (err) {
    const code = errorCode(link.surface, err);
    logCaught("approvals", err, { install: link.install_id, call: "review_dm" }, "warn");
    // A copy closed meanwhile stays closed.
    await db.run("UPDATE surface_approval_dms SET state = 'failed', error = ?, updated_at = ? WHERE id = ? AND state = 'sending'", [code, iso(), id]);
    await logSend({ ...log, ok: false, error: code });
    return false;
  }
}

/**
 * C3: one summary DM per burst, its count kept current. A burst's summary is
 * `open` while the burst lasts and is retired (`sent`) when the next one
 * starts. The unique index allows one `sending`/`open` summary per person and
 * workspace, so concurrent requests, or several server instances, post one.
 */
async function summarize(person: { userId: string; email: string }, link: ApprovalLink, now: number): Promise<void> {
  const db = getDb();
  const since = iso(now - BURST_WINDOW_MS);
  // An earlier burst's summary retires; a send that never finished frees its place.
  await db.run(
    `UPDATE surface_approval_dms SET state = CASE WHEN state = 'open' THEN 'sent' ELSE 'failed' END, updated_at = ?
      WHERE community_user_id = ? AND install_id = ? AND kind = 'summary' AND state IN ('sending', 'open') AND created_at <= ?`,
    [iso(), person.userId, link.install_id, since],
  );
  // The batched requests a summary stands for: those since its burst began.
  const countSince = async (start: number) =>
    Number(
      ((await db.get(
        "SELECT COUNT(*) AS n FROM surface_approval_dms WHERE community_user_id = ? AND install_id = ? AND kind = 'review' AND state = 'batched' AND created_at > ?",
        [person.userId, link.install_id, iso(start - BURST_WINDOW_MS)],
      )) as { n: number | string }).n,
    );
  const base = (config.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const msgFor = (count: number): ApprovalMessage => ({ kind: "summary", count: Math.max(count, 1), myWorkUrl: base ? `${base}/my-work` : null });
  const existing = (await db.get(
    "SELECT * FROM surface_approval_dms WHERE community_user_id = ? AND install_id = ? AND kind = 'summary' AND state IN ('sending', 'open') ORDER BY created_at DESC LIMIT 1",
    [person.userId, link.install_id],
  )) as ApprovalDmRow | undefined;
  let msg = msgFor(0);
  const log = () => ({ surface: link.surface, email: person.email, nestId: null, nodeId: null, what: "Review requests summary", msg });
  let posting: string | null = null;
  try {
    if (existing) {
      const ref = refOf(existing);
      // Still being posted (here or on another instance): that send recounts once it lands.
      if (ref) await update(link.install_id, ref, (msg = msgFor(await countSince(Date.parse(existing.created_at)))));
      return;
    }
    const id = uuid();
    const claimed = await db.run(
      `INSERT INTO surface_approval_dms (id, install_id, kind, community_user_id, surface_user_id, link_id, state, created_at, updated_at)
       VALUES (?, ?, 'summary', ?, ?, ?, 'sending', ?, ?) ON CONFLICT DO NOTHING`,
      [id, link.install_id, person.userId, link.surface_user_id, link.id, iso(now), iso(now)],
    );
    if (!claimed.changes) return; // another request claimed this burst's summary
    posting = id;
    msg = msgFor(await countSince(now));
    const out = await send(link.install_id, link.surface_user_id, msg);
    await db.run("UPDATE surface_approval_dms SET state = 'open', conversation_id = ?, message_id = ?, updated_at = ? WHERE id = ? AND state = 'sending'", [
      out.conversation_id,
      out.message_id,
      iso(),
      id,
    ]);
    posting = null;
    await logSend({ ...log(), ok: true });
    // Requests batched while it was being posted: bring the count up to date.
    const latest = msgFor(await countSince(now));
    if (latest.kind === "summary" && msg.kind === "summary" && latest.count !== msg.count) await update(link.install_id, out, (msg = latest));
  } catch (err) {
    const code = errorCode(link.surface, err);
    logCaught("approvals", err, { install: link.install_id, call: "summary_dm" }, "warn");
    // A summary that never went out must not hold back the next one.
    if (posting) await db.run("UPDATE surface_approval_dms SET state = 'failed', error = ?, updated_at = ? WHERE id = ? AND state = 'sending'", [code, iso(), posting]);
    await logSend({ ...log(), ok: false, error: code });
  }
}

// ─── C1, B2, B3, D8: keep every copy current ────────────────────────────────

/**
 * Re-render one review DM from its row and the review, in place. Always
 * from fresh reads, never an event's snapshot. Events run after the node
 * lock, so a decision can close the DM while an "open" render (say "Updated
 * to vN. Review again.") is on its way: the row is read again after the
 * edit, and if it closed meanwhile the closed copy is sent last.
 */
export async function refreshDm(dmId: string, flags: { updatedTo?: boolean } = {}, recheck = true): Promise<void> {
  const dm = await getApprovalDm(dmId);
  const ref = dm ? refOf(dm) : null;
  if (!dm || dm.kind !== "review" || !ref || !dm.review_id) return;
  const r = await getReview(dm.review_id);
  if (!r) return;
  try {
    await update(dm.install_id, ref, await modelFor(dm, r, await docFacts(r), flags));
  } catch (err) {
    logCaught("approvals", err, { install: dm.install_id, call: "review_dm_update" }, "warn");
    return;
  }
  if (recheck && dm.state === "open" && (await getApprovalDm(dmId))?.state !== "open") await refreshDm(dmId, {}, false);
}

/** C1: decided or withdrawn, from anywhere: every DM for it loses its buttons and shows the outcome. */
export async function closeReviewDms(reviewId: string, baseUrl?: string): Promise<number> {
  const r = await getReview(reviewId);
  const outcome = r ? outcomeOf(r) : null;
  if (!r || !outcome) return 0;
  const rows = (await getDb().all("SELECT * FROM surface_approval_dms WHERE review_id = ? AND kind = 'review' AND state IN ('sending', 'open', 'batched')", [reviewId])) as ApprovalDmRow[];
  let facts: DocFacts | null = null;
  let n = 0;
  for (const dm of rows) {
    const closed = await getDb().run("UPDATE surface_approval_dms SET state = 'closed', outcome = ?, updated_at = ? WHERE id = ? AND state = ?", [outcome, iso(), dm.id, dm.state]);
    const ref = refOf(dm);
    if (!closed.changes || dm.state !== "open" || !ref) continue;
    facts ??= await docFacts(r, baseUrl);
    try {
      await update(dm.install_id, ref, await modelFor({ ...dm, state: "closed", outcome }, r, facts));
      n++;
    } catch (err) {
      logCaught("approvals", err, { install: dm.install_id, call: "review_dm_close" }, "warn");
    }
  }
  return n;
}

/** B2: the author edited the submission. Open DMs move to the new version: "Updated to vN. Review again." */
export async function moveReviewDms(reviewId: string): Promise<number> {
  const r = await getReview(reviewId);
  if (!r || r.status !== "pending") return 0;
  const rows = (await getDb().all("SELECT * FROM surface_approval_dms WHERE review_id = ? AND kind = 'review' AND state = 'open' AND version <> ?", [reviewId, r.version])) as ApprovalDmRow[];
  for (const dm of rows) {
    const moved = await getDb().run("UPDATE surface_approval_dms SET version = ?, updated_at = ? WHERE id = ? AND state = 'open'", [r.version, iso(), dm.id]);
    if (moved.changes) await refreshDm(dm.id, { updatedTo: true });
  }
  return rows.length;
}

/** B2 at click time: bring one DM to the review's current version. */
export async function moveDmTo(dmId: string, version: number): Promise<void> {
  await getDb().run("UPDATE surface_approval_dms SET version = ?, updated_at = ? WHERE id = ? AND state = 'open'", [version, iso(), dmId]);
  await refreshDm(dmId, { updatedTo: true });
}

/** B3 at click time: the review was decided elsewhere and the event hasn't closed this DM yet. */
export async function closeDm(dmId: string): Promise<void> {
  const dm = await getApprovalDm(dmId);
  const r = dm?.review_id ? await getReview(dm.review_id) : null;
  const outcome = r ? outcomeOf(r) : null;
  if (!dm || !outcome) return;
  await getDb().run("UPDATE surface_approval_dms SET state = 'closed', outcome = ?, updated_at = ? WHERE id = ? AND state IN ('sending', 'open')", [outcome, iso(), dm.id]);
  await refreshDm(dm.id);
}

/** D8: a link was revoked. DMs stop, and its open DMs say "No longer connected". */
export async function disconnectLinkDms(linkId: string): Promise<number> {
  const rows = (await getDb().all("SELECT * FROM surface_approval_dms WHERE link_id = ? AND kind = 'review' AND state IN ('sending', 'open', 'batched')", [linkId])) as ApprovalDmRow[];
  let n = 0;
  for (const dm of rows) {
    const closed = await getDb().run("UPDATE surface_approval_dms SET state = 'closed', outcome = 'disconnected', updated_at = ? WHERE id = ? AND state = ?", [iso(), dm.id, dm.state]);
    if (closed.changes && dm.state === "open") {
      await refreshDm(dm.id);
      n++;
    }
  }
  return n;
}

// ─── A6: overdue ────────────────────────────────────────────────────────────

/** People already DM'd get an "Overdue" reply under their DM; anyone reached for the first time gets a new DM. */
export async function escalateReviewDms(reviewId: string, recipientEmails: string[]): Promise<void> {
  const r = await getReview(reviewId);
  if (!r || r.status !== "pending") return;
  const waited = Math.floor((Date.now() - parseIso(r.requested_at)) / 3_600_000);
  const msg: ApprovalMessage = { kind: "overdue", hours: Number.isFinite(waited) ? Math.max(1, waited) : null };
  const emails = new Set(recipientEmails.map((e) => e.toLowerCase()));
  const open = (await getDb().all(
    `SELECT d.*, LOWER(u.email) AS email, i.surface FROM surface_approval_dms d
       JOIN users u ON u.id = d.community_user_id JOIN surface_installs i ON i.id = d.install_id
      WHERE d.review_id = ? AND d.kind = 'review' AND d.state = 'open'`,
    [reviewId],
  )) as Array<ApprovalDmRow & { email: string; surface: Surface }>;
  const reached = new Set<string>();
  for (const dm of open) {
    if (!emails.has(dm.email)) continue;
    reached.add(dm.email);
    const claimed = await getDb().run("UPDATE surface_approval_dms SET escalated_at = ?, updated_at = ? WHERE id = ? AND escalated_at IS NULL", [iso(), iso(), dm.id]);
    const ref = refOf(dm);
    if (!claimed.changes || !ref) continue;
    const log = { surface: dm.surface, email: dm.email, nestId: r.nest_id, nodeId: r.node_id, what: "Review overdue", msg };
    try {
      await send(dm.install_id, dm.surface_user_id, msg, ref);
      await logSend({ ...log, ok: true });
    } catch (err) {
      logCaught("approvals", err, { install: dm.install_id, call: "overdue_reply" }, "warn");
      await logSend({ ...log, ok: false, error: errorCode(dm.surface, err) });
    }
  }
  const fresh = new Set([...emails].filter((e) => !reached.has(e)));
  if (fresh.size) await sendReviewRequests(reviewId, { audience: fresh, overdue: true });
}

// ─── C2: the submitter's verdict ────────────────────────────────────────────

export async function sendVerdict(reviewId: string, baseUrl?: string): Promise<number> {
  if (!(await approvalsEnabled())) return 0;
  const r = await getReview(reviewId);
  const outcome = r ? outcomeOf(r) : null;
  if (!r || !outcome || outcome === "withdrawn" || outcome === "disconnected") return 0;
  // Mirrors the verdict email: a person who submitted it, not the one who decided it.
  if (!r.requested_by.includes("@") || serviceAddress(r.requested_by)) return 0;
  if (r.resolved_by && r.resolved_by.toLowerCase() === r.requested_by.toLowerCase()) return 0;
  const submitter = (await getDb().get("SELECT id, email, is_service FROM users WHERE LOWER(email) = LOWER(?)", [r.requested_by])) as
    | { id: string; email: string; is_service: number | null }
    | undefined;
  if (!submitter || submitter.is_service) return 0;
  const links = (await approvalLinks(submitter.id)).filter((l) => l.approvals_dm);
  if (!links.length) return 0;
  const facts = await docFacts(r, baseUrl);
  const msg: ApprovalMessage = {
    kind: "verdict",
    model: {
      outcome,
      title: facts.title,
      nest: facts.nest,
      version: Number(r.version),
      by: (await personName(r.resolved_by)) ?? "a reviewer",
      note: r.resolution_note,
      link: facts.link,
    },
  };
  let sent = 0;
  for (const link of links) {
    const id = uuid();
    // Claimed before sending, as review DMs are: a repeated "resolved" event
    // (a retry, a second instance) finds it taken and sends nothing.
    const claimed = await getDb().run(
      `INSERT INTO surface_approval_dms (id, install_id, kind, review_id, nest_id, node_id, version, community_user_id, surface_user_id, link_id, state, outcome, created_at, updated_at)
       VALUES (?, ?, 'verdict', ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?, ?) ON CONFLICT DO NOTHING`,
      [id, link.install_id, r.id, r.nest_id, r.node_id, r.version, submitter.id, link.surface_user_id, link.id, outcome, iso(), iso()],
    );
    if (!claimed.changes) continue;
    const log = { surface: link.surface, email: submitter.email.toLowerCase(), nestId: r.nest_id, nodeId: r.node_id, what: "Review verdict", msg };
    try {
      const out = await send(link.install_id, link.surface_user_id, msg);
      await getDb().run("UPDATE surface_approval_dms SET state = 'sent', conversation_id = ?, message_id = ?, updated_at = ? WHERE id = ?", [out.conversation_id, out.message_id, iso(), id]);
      await logSend({ ...log, ok: true });
      sent++;
    } catch (err) {
      const code = errorCode(link.surface, err);
      logCaught("approvals", err, { install: link.install_id, call: "verdict_dm" }, "warn");
      await getDb().run("UPDATE surface_approval_dms SET state = 'failed', error = ?, updated_at = ? WHERE id = ?", [code, iso(), id]);
      await logSend({ ...log, ok: false, error: code });
    }
  }
  return sent;
}

/** B5: a decision made from a DM, recorded on its row with the surface's user id. */
export async function recordDmDecision(dmId: string, p: { userId: string; surfaceUserId: string; action: "approve" | "changes" | "reject" }): Promise<void> {
  await getDb().run("UPDATE surface_approval_dms SET decided_by_user_id = ?, decided_by_surface_user_id = ?, decided_action = ?, decided_at = ?, updated_at = ? WHERE id = ?", [
    p.userId,
    p.surfaceUserId,
    p.action,
    iso(),
    iso(),
    dmId,
  ]);
}

/** B3: what a click on an already-decided review is told: who decided it and when, in the surface's own date format. */
export async function decidedNote(r: ReviewRow, surface: Surface): Promise<string> {
  const fmt = getConnector(surface)?.formatDate;
  return decidedText(outcomeOf(r), await personName(r.resolved_by), r.resolved_at, fmt ? (s) => fmt(s) : undefined);
}

/** The document's title, for the note dialog. */
export async function reviewTitle(r: ReviewRow): Promise<string> {
  return (await buildDocContext(r.nest_id, r.node_id)).docTitle;
}
