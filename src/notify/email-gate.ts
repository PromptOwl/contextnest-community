/**
 * The email gate (prd-s4 §3, §8, §9): every gated email to a person is a
 * digest or a grouped "needs you" email built from their inbox rows. The
 * inbox row is the queue (`notifications.email_state`); there is no queue
 * table and no second buffer. One loop, `startEmailGateLoop`, runs next to
 * the review-SLA loop; `emailGateTick` is one pass of it.
 *
 * At insert (`emailFieldsAtInsert`, from insertNotification): the row's class
 * comes from the policy file; it is `pending` only when email is configured,
 * the class isn't `none` and the person can be emailed; a "now" row opens (or
 * joins) the person's single open window, unless it's quiet hours, the
 * weekend, or close to a digest slot. Nothing is sent at insert.
 *
 * Each tick: expire old rows, end expired leases, settle each person with
 * waiting rows (rows whose mode is now off; an orphan "now" row opens a
 * window; a due digest slot gets its batch), then claim and send every due
 * batch. A claim is one row update (status open/retry → sending); the daily
 * cap is one upsert; binding rows is one update on their state. All time is
 * the JS clock, never SQL now().
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { isEmailConfigured, sendEmailToRecipient, fromAddress } from "./email.js";
import { emailClassOf, emailPolicy, inQuietHours, type EmailClass, type EmailPolicy } from "./email-policy.js";
import { effectiveModeFrom, prefsOf, zoneOf } from "./email-prefs.js";
import type { EmailMode } from "./email-policy.js";
import { partsIn, instantOf } from "../workflow/schedule-time.js";
import { EMAIL_GATE_SINCE_SETTING } from "../email-nest/schema-ddl.js";
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { isServiceAddress } from "../shared/service-address.js";
import { digestSubject, nowSubject, orderSections, renderDigest, renderNow, type Frame, type Group, type Line, type Section } from "./email-person.js";

// ─── Time (§6): the person's zone, local days and slots ───────────────────

interface Local {
  day: string;
  hhmm: string;
  weekday: number;
  y: number;
  m: number;
  d: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function localAt(ms: number, zone: string): Local {
  const p = partsIn(ms, zone);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, hhmm: `${pad(p.hour)}:${pad(p.minute)}`, weekday, y: p.year, m: p.month, d: p.day };
}

function slotInstant(l: Local, hhmm: string, zone: string): number {
  const [hh, mm] = hhmm.split(":").map(Number);
  return instantOf(l.y, l.m, l.d, hh, mm, zone);
}

const isWeekend = (l: Local) => l.weekday === 0 || l.weekday === 6;

/** The digest times that apply to a person: twice_times when any of their modes is digest_twice. */
function slotTimes(policy: EmailPolicy, modes: EmailMode[]): string[] {
  return modes.includes("digest_twice") ? policy.digest.twice_times : policy.digest.times;
}

/** A late tick still fires a slot within this long; after it, the rows wait for the next slot. */
const SLOT_GRACE_MS = 60 * 60_000;

/** Whether a "needs you" window may open at `ms` (§3.4 rule 3): not in quiet hours, not at a weekend, not just before a slot. */
function windowMayOpen(ms: number, zone: string, slots: string[], policy: EmailPolicy): boolean {
  const l = localAt(ms, zone);
  if (policy.digest.weekdays_only && isWeekend(l)) return false;
  if (inQuietHours(l.hhmm, policy.quiet_hours)) return false;
  const fold = policy.now.fold_into_digest_minutes * 60_000;
  return !slots.some((t) => {
    const at = slotInstant(l, t, zone);
    return ms < at && ms >= at - fold;
  });
}

/** Digest slots still ahead today (the room a "needs you" email must leave under the cap). */
function slotsLeftToday(ms: number, zone: string, slots: string[], policy: EmailPolicy): number {
  const l = localAt(ms, zone);
  if (policy.digest.weekdays_only && isWeekend(l)) return 0;
  return slots.filter((t) => slotInstant(l, t, zone) > ms).length;
}

// ─── The gate's start (§8) ────────────────────────────────────────────────

let sinceCache: string | null = null;
async function gateSince(): Promise<string> {
  if (sinceCache) return sinceCache;
  const row = (await getDb().get("SELECT value FROM server_settings WHERE key = ?", [EMAIL_GATE_SINCE_SETTING])) as { value: string | null } | undefined;
  // No start recorded: nothing older than now is ever emailed.
  sinceCache = row?.value || new Date().toISOString();
  return sinceCache;
}

// ─── At insert (§3.4 rule 1) ──────────────────────────────────────────────

interface Recipient {
  id: string;
  email: string;
  name: string | null;
}

async function emailableUser(email: string): Promise<Recipient | null> {
  if (isAgentPrincipalEmail(email) || isServiceAddress(email)) return null;
  const u = (await getDb().get("SELECT id, email, name, is_service FROM users WHERE LOWER(email) = LOWER(?)", [email])) as
    | (Recipient & { is_service: number | null })
    | undefined;
  if (!u || u.is_service) return null;
  return { id: u.id, email: u.email, name: u.name };
}

/** A row joins a "needs you" window: its class is now, or the person's mode for it is now. */
function windowable(cls: string, mode: EmailMode): boolean {
  if (mode === "off" || cls === "none") return false;
  return cls === "now" || mode === "now";
}

/**
 * The email columns for a new inbox row, and the window it opens or joins.
 * `noEmail`: the event already had its own email (the welcome email).
 */
export async function emailFieldsAtInsert(row: { nestId: string | null; userEmail: string; kind: string }, noEmail = false): Promise<{ email_class: EmailClass; email_state: string; windowUserId: string | null }> {
  const cls = emailClassOf(row.kind);
  if (cls === "none" || noEmail || !isEmailConfigured()) return { email_class: cls, email_state: "none", windowUserId: null };
  const user = await emailableUser(row.userEmail);
  if (!user) return { email_class: cls, email_state: "none", windowUserId: null };
  const mode = effectiveModeFrom(await prefsOf(user.id), row.nestId);
  if (mode === "off") return { email_class: cls, email_state: "off", windowUserId: null };
  return { email_class: cls, email_state: "pending", windowUserId: windowable(cls, mode) ? user.id : null };
}

/** Open the person's window at `atMs`, or join the one already open (one open window per person: the partial unique index). */
export async function openWindow(userId: string, atMs: number): Promise<void> {
  const policy = emailPolicy();
  const prefs = await prefsOf(userId);
  const zone = (await zoneOf(userId)).effective_zone;
  if (!windowMayOpen(atMs, zone, slotTimes(policy, [...prefs.values()]), policy)) return;
  const db = getDb();
  const open = await db.get("SELECT id FROM email_batches WHERE user_id = ? AND kind = 'now' AND status = 'open'", [userId]);
  if (open) return;
  const at = new Date(atMs);
  await db.run(
    `INSERT INTO email_batches (id, user_id, kind, local_day, slot, window_start, due_at, status, attempts, policy_hash, created_at)
     VALUES (?, ?, 'now', ?, NULL, ?, ?, 'open', 0, ?, ?) ON CONFLICT DO NOTHING`,
    [randomUUID(), userId, localAt(atMs, zone).day, at.toISOString(), new Date(atMs + policy.now.group_minutes * 60_000).toISOString(), policy.hash, new Date().toISOString()],
  );
}

// ─── The tick (§9) ────────────────────────────────────────────────────────

let ticking = false;
let lastSweep = 0;

/** One pass of the loop. A pass still running when the next is due is not doubled up by the loop. */
export async function emailGateTick(): Promise<void> {
  if (!isEmailConfigured()) return;
  const policy = emailPolicy();
  const db = getDb();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const since = await gateSince();

  // Retention of emailed questions and answers (SF-4), hourly.
  if (now - lastSweep >= 3_600_000) {
    lastSweep = now;
    const { sweepEmailLog } = await import("../email-nest/inbound.js");
    await sweepEmailLog(now).catch((err) => console.error("[email-gate] retention failed", err instanceof Error ? err.message : err));
  }

  // 1. Expire (rule 8).
  await db.run("UPDATE notifications SET email_state = 'expired' WHERE email_state IN ('pending', 'held') AND created_at < ?", [
    new Date(now - policy.max_age_hours * 3_600_000).toISOString(),
  ]);

  // Lease: a batch still sending after lease_minutes is unknown; its rows wait for the next digest.
  const stale = (await db.all("SELECT id FROM email_batches WHERE status = 'sending' AND claimed_at < ?", [
    new Date(now - policy.lease_minutes * 60_000).toISOString(),
  ])) as Array<{ id: string }>;
  for (const b of stale) {
    const r = await db.run("UPDATE email_batches SET status = 'unknown' WHERE id = ? AND status = 'sending'", [b.id]);
    if (r.changes === 0) continue;
    await db.run("UPDATE notifications SET email_state = 'held' WHERE email_batch_id = ? AND email_state = 'sending'", [b.id]);
    console.warn(`[email-gate] lease expired ${b.id}`);
  }

  // 2–3. Each person with waiting rows, or with assigned tasks that may be due.
  //   user_email is stored lowercased (insertNotification), so the per-person
  //   reads below match it as is and use idx_notifications_email_state.
  const people = (await db.all(
    `SELECT DISTINCT LOWER(user_email) AS email FROM notifications
      WHERE created_at >= ? AND ((email_state IN ('pending', 'held') AND read_at IS NULL) OR (kind = 'assigned' AND email_state <> 'none'))`,
    [since],
  )) as Array<{ email: string }>;
  for (const p of people) {
    await settlePerson(p.email, now, since, policy).catch((err) => console.error("[email-gate] person failed", err instanceof Error ? err.message : err));
  }

  // 4–5. Claim and send every due batch.
  // Digests first: a window that closed while the gate was down (or across a
  // slot) folds into the digest that takes its rows; it then finds nothing.
  const due = (await db.all(
    "SELECT * FROM email_batches WHERE status IN ('open', 'retry') AND due_at <= ? ORDER BY CASE WHEN kind = 'digest' THEN 0 ELSE 1 END, due_at",
    [nowIso],
  )) as Batch[];
  for (const b of due) {
    await claimAndSend(b, now, since, policy).catch((err) => console.error("[email-gate] batch failed", b.id, err instanceof Error ? err.message : err));
  }
}

interface Batch {
  id: string;
  user_id: string;
  kind: "digest" | "now";
  local_day: string;
  slot: number | null;
  due_at: string;
  status: string;
  attempts: number;
}

async function settlePerson(email: string, now: number, since: string, policy: EmailPolicy): Promise<void> {
  const db = getDb();
  const user = await emailableUser(email);
  if (!user) return;
  const prefs = await prefsOf(user.id);
  const zone = (await zoneOf(user.id)).effective_zone;
  const rows = (await db.all(
    `SELECT id, nest_id, kind, email_class, email_state FROM notifications
      WHERE user_email = ? AND email_state IN ('pending', 'held') AND read_at IS NULL AND created_at >= ?`,
    [email, since],
  )) as Array<{ id: string; nest_id: string | null; kind: string; email_class: string; email_state: string }>;
  // Rule 9: a mode turned off since the row was written.
  const off = rows.filter((r) => effectiveModeFrom(prefs, r.nest_id) === "off");
  if (off.length)
    await db.run(
      `UPDATE notifications SET email_state = 'off' WHERE id IN (${off.map(() => "?").join(",")}) AND email_state IN ('pending', 'held')`,
      off.map((r) => r.id),
    );
  const live = rows.filter((r) => effectiveModeFrom(prefs, r.nest_id) !== "off");
  const account = effectiveModeFrom(prefs, null);
  const modes = [account, ...live.map((r) => effectiveModeFrom(prefs, r.nest_id))];
  const slots = slotTimes(policy, modes);

  // Orphan sweep: a waiting "now" row with no open window opens one (when a window may open now).
  // Not at a digest slot this tick makes: that digest takes the row, and the
  // window would only end skipped/empty (eval note, s14).
  const sweep = async () => {
    if (live.some((r) => r.email_state === "pending" && windowable(r.email_class, effectiveModeFrom(prefs, r.nest_id)))) await openWindow(user.id, now);
  };

  // A due digest slot: the latest slot of today that has passed (within the grace).
  const l = localAt(now, zone);
  if (policy.digest.weekdays_only && isWeekend(l)) return sweep();
  if (live.length === 0 && account === "off") return sweep();
  let slot = -1;
  slots.forEach((t, i) => {
    const at = slotInstant(l, t, zone);
    if (at <= now && now < at + SLOT_GRACE_MS) slot = i;
  });
  if (slot < 0) return sweep();
  if (await db.get("SELECT id FROM email_batches WHERE user_id = ? AND kind = 'digest' AND local_day = ? AND slot = ?", [user.id, l.day, slot])) return sweep();
  if (live.length === 0 && !(await mayHaveDueTasks(user, l.day))) return sweep();
  const made = await db.run(
    `INSERT INTO email_batches (id, user_id, kind, local_day, slot, window_start, due_at, status, attempts, policy_hash, created_at)
     VALUES (?, ?, 'digest', ?, ?, NULL, ?, 'open', 0, ?, ?) ON CONFLICT DO NOTHING`,
    [randomUUID(), user.id, l.day, slot, new Date(slotInstant(l, slots[slot], zone)).toISOString(), policy.hash, new Date(now).toISOString()],
  );
  if (made.changes === 0) await sweep();
}

/** Whether the person has an open task due by `day` (assigned to them), without building their briefing. */
async function mayHaveDueTasks(user: Recipient, day: string): Promise<boolean> {
  const tasks = await dueTaskLines(user, day);
  return tasks.length > 0;
}

/** Home's own computation (§3.5): the briefing's task lines due or overdue on the person's local `day`. */
async function dueTaskLines(user: Recipient, day: string) {
  const { buildBriefing } = await import("../hootie/briefing.js");
  const b = await buildBriefing({ userId: user.id, email: user.email, since: null }).catch(() => null);
  return (b?.waiting ?? []).filter((l) => l.kind === "task" && !!l.due && l.due <= day);
}

// ─── Claim, build, send (§8 Races, §9.5) ──────────────────────────────────

async function claimAndSend(b: Batch, now: number, since: string, policy: EmailPolicy): Promise<void> {
  const db = getDb();
  const nowIso = new Date(now).toISOString();
  const claimed = await db.run(
    "UPDATE email_batches SET status = 'sending', claimed_at = ?, attempts = attempts + 1 WHERE id = ? AND status IN ('open', 'retry')",
    [nowIso, b.id],
  );
  if (claimed.changes === 0) return;
  const attempts = Number(b.attempts ?? 0) + 1;
  const finish = (status: string, reason: string | null = null) =>
    db.run("UPDATE email_batches SET status = ?, skip_reason = ? WHERE id = ?", [status, reason, b.id]);
  const userRow = (await db.get("SELECT id, email, name, is_service FROM users WHERE id = ?", [b.user_id])) as (Recipient & { is_service: number | null }) | undefined;
  if (!userRow || userRow.is_service) return void (await finish("skipped", "gone"));
  const user: Recipient = { id: userRow.id, email: userRow.email, name: userRow.name };
  const email = user.email.toLowerCase();
  const prefs = await prefsOf(user.id);
  const zone = (await zoneOf(user.id)).effective_zone;
  const isDigest = b.kind === "digest";
  const local = localAt(now, zone);

  // The rows this batch may take (bound below, after the cap).
  const candidates = (await db.all(
    `SELECT id, nest_id, kind, email_class, email_state FROM notifications
      WHERE user_email = ? AND email_state IN (${isDigest ? "'pending', 'held'" : "'pending'"}) AND created_at >= ? AND created_at <= ?`,
    [email, since, b.due_at],
  )) as Array<{ id: string; nest_id: string | null; kind: string; email_class: string; email_state: string }>;
  const take = isDigest ? candidates : candidates.filter((r) => windowable(r.email_class, effectiveModeFrom(prefs, r.nest_id)));

  // Rule 3(b): the person was in the app as the window closed → the rows wait for the digest.
  if (!isDigest) {
    const close = Date.parse(b.due_at);
    const active = await db.get("SELECT 1 AS x FROM sessions WHERE user_id = ? AND last_active_at >= ? LIMIT 1", [
      user.id,
      new Date(close - policy.now.skip_if_active_minutes * 60_000).toISOString(),
    ]);
    if (active) {
      await hold(take.map((r) => r.id));
      return void (await finish("skipped", "active"));
    }
  }

  // Rule 6: the cap, one upsert. A digest may use the whole cap; a "needs you" email only what the day's remaining slots leave.
  const cap = policy.caps.per_person_per_day;
  const slots = slotTimes(policy, [effectiveModeFrom(prefs, null), ...[...prefs.values()]]);
  const limit = isDigest ? cap : cap - slotsLeftToday(now, zone, slots, policy);
  const day = isDigest ? b.local_day : local.day;
  const counted = await db.run(
    `INSERT INTO email_days (user_id, local_day, sent) VALUES (?, ?, 1)
     ON CONFLICT (user_id, local_day) DO UPDATE SET sent = email_days.sent + 1 WHERE email_days.sent < ?`,
    [user.id, day, limit],
  );
  if (counted.changes === 0 || limit < 1) {
    if (counted.changes > 0) await uncount(user.id, day);
    if (!isDigest) await hold(take.map((r) => r.id));
    return void (await finish("skipped", "cap"));
  }

  // Due and overdue tasks, computed now in the person's local date (§3.5): they join this digest.
  const dues = new Map<string, string>();
  if (isDigest) {
    const { notifyDueTasks } = await import("../hootie/nudges.js");
    const lines = await dueTaskLines(user, local.day).catch(() => []);
    for (const l of lines) dues.set(`${l.nest_id}\u0000${l.node_id}`, l.due!);
    if (lines.length) await notifyDueTasks(user.email, lines, local.day).catch(() => 0);
  }

  // Bind (one update per state set): rows already in another batch stay there.
  const ids = take.map((r) => r.id);
  if (isDigest) {
    const tasks = (await db.all(
      "SELECT id FROM notifications WHERE user_email = ? AND kind = 'task_due' AND email_state = 'pending' AND created_at >= ?",
      [email, since],
    )) as Array<{ id: string }>;
    for (const t of tasks) if (!ids.includes(t.id)) ids.push(t.id);
  }
  const heldBefore = new Set(candidates.filter((r) => r.email_state === "held").map((r) => r.id));
  for (const id of ids) {
    await db.run("UPDATE notifications SET email_state = 'sending', email_batch_id = ? WHERE id = ? AND email_state IN ('pending', 'held')", [b.id, id]);
  }
  const bound = (await db.all("SELECT id, nest_id, kind, email_class, actor_email, read_at, message FROM notifications WHERE email_batch_id = ? AND email_state = 'sending'", [
    b.id,
  ])) as BoundRow[];

  // A2: every link comes from PUBLIC_BASE_URL; without it nothing is sent and the rows wait (N-2).
  if (!config.PUBLIC_BASE_URL) {
    await db.run("UPDATE notifications SET email_state = 'held' WHERE email_batch_id = ? AND email_state = 'sending'", [b.id]);
    await uncount(user.id, day);
    console.warn("[email-gate] no_base_url: PUBLIC_BASE_URL is not set; email held");
    return void (await finish("skipped", "no_base_url"));
  }
  const built = await build(user, bound, prefs, b, local, policy, heldBefore, dues);
  if (!built) {
    await uncount(user.id, day);
    return void (await finish("skipped", "empty"));
  }
  const outcome = await sendEmailToRecipient(user.email, { ...built.email, once: true }, { nestId: built.mainNestId ?? undefined, noNest: !built.mainNestId });
  if (outcome === "sent") {
    await db.run("UPDATE notifications SET email_state = 'sent', emailed_at = ? WHERE email_batch_id = ? AND email_state = 'sending'", [nowIso, b.id]);
    await db.run("UPDATE email_batches SET status = 'sent', message_id = ?, item_count = ?, nest_count = ? WHERE id = ?", [
      built.email.messageId,
      built.items,
      built.nests,
      b.id,
    ]);
    if (built.reply) {
      await db.run(
        "INSERT INTO nest_email_log (id, kind, nest_id, user_id, address_id, message_id, subject_sent, verdict, created_at) VALUES (?, 'digest', ?, ?, ?, ?, ?, 'sent', ?)",
        [randomUUID(), built.reply.nestId, user.id, built.reply.addressId, built.email.messageId, built.email.subject, nowIso],
      );
    }
    return;
  }
  await uncount(user.id, day);
  const retry = policy.digest.retry_minutes[attempts - 1];
  if (outcome === "deferred" && isDigest && retry !== undefined) {
    // A transient failure: the same slot again later; the rows go back to waiting.
    await db.run("UPDATE notifications SET email_state = 'pending', email_batch_id = NULL WHERE email_batch_id = ? AND email_state = 'sending'", [b.id]);
    await db.run("UPDATE email_batches SET status = 'retry', due_at = ? WHERE id = ?", [new Date(now + retry * 60_000).toISOString(), b.id]);
    return;
  }
  // Permanent (or a "needs you" email, which never retries): the rows wait for the next digest.
  await db.run("UPDATE notifications SET email_state = 'held' WHERE email_batch_id = ? AND email_state = 'sending'", [b.id]);
  await finish("failed", outcome);
}

async function hold(ids: string[]): Promise<void> {
  for (const id of ids) await getDb().run("UPDATE notifications SET email_state = 'held' WHERE id = ? AND email_state = 'pending'", [id]);
}

async function uncount(userId: string, day: string): Promise<void> {
  await getDb().run("UPDATE email_days SET sent = sent - 1 WHERE user_id = ? AND local_day = ? AND sent > 0", [userId, day]);
}

// ─── Building the email ───────────────────────────────────────────────────

interface BoundRow {
  id: string;
  nest_id: string | null;
  kind: string;
  email_class: string;
  actor_email: string | null;
  read_at: string | null;
  message: string;
}

interface Built {
  email: { subject: string; text: string; html: string; fromName: string; messageId: string; replyTo?: string; headers: Record<string, string>; secrets: string[] };
  items: number;
  nests: number;
  mainNestId: string | null;
  reply: { nestId: string; addressId: string } | null;
}

/** Kinds whose line is about one document (the inbox's own list, plus the review verdicts). */
const NODE_ROW_KINDS = new Set(["mention", "comment", "comment_reply", "assigned", "external_edit", "task_due", "doc_shared", "steward", "review_approved", "review_rejected"]);

/** Which digest group each kind's line goes under (§7.1). */
const GROUP_OF: Record<string, Group> = {
  review_requested: "waiting",
  review_escalated: "waiting",
  access_requested: "waiting",
  deletion_requested: "waiting",
  pending_push: "waiting",
  mention_reader_review: "waiting",
  assigned: "assigned",
  nest_invite: "added",
  mention: "mentions",
  comment: "replies",
  comment_reply: "replies",
  external_edit: "replies",
  doc_shared: "shared",
  steward: "shared",
  review_approved: "approved",
  deletion_deleted: "approved",
  deletion_archived: "approved",
  review_rejected: "changes",
  deletion_declined: "changes",
  access_approved: "access",
  access_denied: "access",
  agent_notify: "agent",
  agent_cost_limit: "agent",
  surfaces_notice: "agent",
  memory_notice: "agent",
};

interface Item {
  row: BoundRow;
  group: Group;
  actor: string | null;
  title: string | null;
  nodeId: string | null;
  due: string | null;
}

async function build(
  user: Recipient,
  bound: BoundRow[],
  prefs: Map<string, EmailMode>,
  b: Batch,
  local: Local,
  policy: EmailPolicy,
  heldBefore: Set<string>,
  dues: Map<string, string>,
): Promise<Built | null> {
  const db = getDb();
  if (bound.length === 0) return null;
  const setState = (ids: string[], state: string) =>
    Promise.all(ids.map((id) => db.run("UPDATE notifications SET email_state = ? WHERE id = ? AND email_state = 'sending'", [state, id])));
  // Read rows leave the email (read_at only ever removes).
  const read = bound.filter((r) => r.read_at);
  await setState(read.map((r) => r.id), "skipped_read");
  // Rule 9: the mode, re-read per row.
  const off = bound.filter((r) => !r.read_at && effectiveModeFrom(prefs, r.nest_id) === "off");
  await setState(off.map((r) => r.id), "off");
  const rest = bound.filter((r) => !r.read_at && effectiveModeFrom(prefs, r.nest_id) !== "off");
  if (rest.length === 0) return null;
  // Only what the person can open now, through the inbox's own read (§3.6).
  const { listNotifications } = await import("../governance/notify-service.js");
  const readable = new Map((await listNotifications(user.email, { ids: rest.map((r) => r.id) })).map((n) => [n.id, n]));
  // A row about a document that no longer exists has nothing to open either.
  for (const [id, n] of readable) {
    if (!n.node_id || !n.nest_id || !NODE_ROW_KINDS.has(n.kind)) continue;
    if (!(await db.get("SELECT 1 AS x FROM node_index WHERE nest_id = ? AND node_id = ?", [n.nest_id, n.node_id]))) readable.delete(id);
  }
  const gone = rest.filter((r) => !readable.has(r.id));
  await setState(gone.map((r) => r.id), "dropped_access");
  const kept = rest.filter((r) => readable.has(r.id));
  if (kept.length === 0) return null;

  const { inertLine, inertEmailText } = await import("../hootie/inert.js");
  const names = new Map<string, string>();
  const nameOf = async (e: string | null) => {
    if (!e) return null;
    const k = e.toLowerCase();
    if (!names.has(k)) {
      const u = (await db.get("SELECT name FROM users WHERE LOWER(email) = ?", [k])) as { name: string | null } | undefined;
      names.set(k, inertLine(u?.name?.trim() || e));
    }
    return names.get(k)!;
  };
  // A title only for a document this person can open now, whatever the row's
  // kind: a request row is checked at nest level only, and the email leaves
  // the platform (SF-3). Otherwise the line says "a document".
  const { canOpenNode } = await import("../governance/mention-notify.js");
  const titleOf = async (nestId: string | null, nodeId: string | null) => {
    if (!nestId || !nodeId) return null;
    const t = (await db.get("SELECT title FROM node_index WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as { title: string | null } | undefined;
    if (!t?.title) return null;
    if (!(await canOpenNode(nestId, nodeId, user.id, user.email).catch(() => false))) return null;
    return inertLine(t.title);
  };
  const items: Item[] = [];
  for (const r of kept) {
    const n = readable.get(r.id)!;
    let nodeId = n.node_id;
    let title = await titleOf(r.nest_id, nodeId);
    // An access decision whose request row is gone may still name the document itself.
    if (!title && (r.kind === "access_approved" || r.kind === "access_denied" || r.kind === "agent_cost_limit")) {
      const own = await titleOf(r.nest_id, (await db.get("SELECT subject_id FROM notifications WHERE id = ?", [r.id]) as { subject_id: string } | undefined)?.subject_id ?? null);
      if (own) {
        title = own;
        nodeId = null;
      }
    }
    // "Added to the nest": the person's role there now (Editor, Viewer, …).
    if (r.kind === "nest_invite" && r.nest_id) {
      const { resolveNestAccess } = await import("../shared/access.js");
      const { permissionLabel } = await import("../governance/roles.js");
      title = permissionLabel((await resolveNestAccess(r.nest_id, user.id).catch(() => null))?.permission ?? null);
      nodeId = null;
    }
    let group = GROUP_OF[r.kind] ?? "agent";
    let due: string | null = null;
    if (r.kind === "task_due") {
      due = dues.get(`${r.nest_id}\u0000${n.node_id}`) ?? null;
      group = due && due < local.day ? "overdue" : "due_today";
    }
    items.push({ row: r, group, actor: await nameOf(r.actor_email), title, nodeId, due });
  }

  // Sections by nest.
  const base = (config.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const myWorkUrl = `${base}/?view=my-work`;
  const { boundNest, sealedNest } = await import("../surfaces/sealed.js");
  const { issueReplyAddress, nestTakesEmail } = await import("../email-nest/replies.js");
  const byNest = new Map<string | null, Item[]>();
  for (const it of items) byNest.set(it.row.nest_id, [...(byNest.get(it.row.nest_id) ?? []), it]);
  const sections: Section[] = [];
  const replyable = new Map<string, { id: string; address: string }>();
  for (const [nestId, list] of byNest) {
    let name: string | null = null;
    let countsOnly = false;
    let channel = false;
    if (nestId) {
      const nest = (await db.get("SELECT name FROM nests WHERE id = ?", [nestId])) as { name: string } | undefined;
      name = inertLine(nest?.name ?? "a nest");
      const sealed = await sealedNest(nestId);
      channel = !!sealed?.chat;
      countsOnly = channel || (await boundNest(nestId));
      if (!countsOnly && (await nestTakesEmail(nestId))) {
        const a = await issueReplyAddress(nestId, user.id);
        if (a) replyable.set(nestId, a);
      }
    }
    const groups: Section["groups"] = {};
    for (const g of new Set(list.map((i) => i.group))) {
      const of = list.filter((i) => i.group === g);
      groups[g] = { count: of.length, lines: countsOnly ? [] : linesFor(g, of, { base, nestId, nestName: name ?? "", myWorkUrl, inertEmailText }) };
    }
    sections.push({
      nestId,
      name,
      countsOnly,
      channel,
      openUrl: nestId ? `${base}/?nest=${encodeURIComponent(nestId)}` : myWorkUrl,
      groups,
      total: list.length,
      askAddress: nestId ? replyable.get(nestId)?.address ?? null : null,
    });
  }

  // The Reply-To: the replyable nest with the most items.
  const ordered = orderSections(sections);
  const replySection = [...sections].filter((s) => s.nestId && replyable.has(s.nestId)).sort((a, b2) => b2.total - a.total)[0] ?? null;
  const main = replySection ?? ordered.find((s) => s.nestId) ?? null;
  const brand = (await import("../hootie/brand.js")).effectiveHootieBrand();
  const { accountUnsubscribeToken } = await import("../email-nest/address.js");
  const token = main?.nestId ? await accountUnsubscribeToken(main.nestId, user.id) : null;
  const unsubscribeUrl = token && base ? `${base}/email/unsubscribe/${token}` : null;
  const frame: Frame = {
    base,
    settingsUrl: `${base}/account#email`,
    myWorkUrl,
    unsubscribeUrl,
    reply: replySection ? { assistant: inertLine(brand.name), nestName: replySection.name ?? "" } : null,
  };

  let rendered: { subject: string; text: string; html: string };
  if (b.kind === "now") {
    const lines = ordered.flatMap((s) => {
      const out: Line[] = [];
      for (const g of Object.keys(s.groups) as Group[]) out.push(...(s.groups[g]?.lines ?? []));
      return out;
    });
    rendered = renderNow({ lines, items: kept.length, frame });
  } else {
    const first = user.name?.trim().split(/\s+/)[0];
    const afternoon = Number(local.hhmm.slice(0, 2)) >= 12;
    const since = afternoon ? "this morning" : await previousDigestDay(user.id, b.id, local.day);
    const hello = afternoon ? "Good afternoon" : "Good morning";
    const greeting = `${first ? `${hello}, ${inertLine(first)}.` : `${hello}.`} Here's what happened since ${since}.`;
    const onlyHeldNow = kept.every((r) => r.email_class === "now" && heldBefore.has(r.id));
    const allLines = ordered.flatMap((s) => (Object.values(s.groups) as Array<{ lines: Line[] }>).flatMap((g) => g.lines));
    const subject = onlyHeldNow ? nowSubject(kept.length, kept.length === 1 ? allLines[0] ?? null : null) : digestSubject(sections);
    const account = effectiveModeFrom(prefs, null);
    rendered = renderDigest({
      greeting,
      sections,
      subject,
      footer: account === "digest_twice" ? "digest_twice" : account === "now" ? "now" : "digest",
      perKind: policy.lines.per_kind,
      maxNests: policy.lines.nests,
      frame,
    });
  }
  const domain = (fromAddress(config.NOTIFY_EMAIL_FROM ?? "").split("@")[1] || "contextnest.local").replace(/[^\w.-]/g, "");
  const messageId = `<nest-${randomUUID()}@${domain}>`;
  return {
    email: {
      ...rendered,
      fromName: "ContextNest",
      messageId,
      ...(replySection ? { replyTo: replyable.get(replySection.nestId!)!.address } : {}),
      headers: unsubscribeUrl ? { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {},
      secrets: token ? [token] : [],
    },
    items: kept.length,
    nests: sections.filter((s) => s.nestId).length,
    // The nest the send names for its recipient check: one whose content the
    // email shows. A chat or bound nest is counts only, and a chat nest is
    // sealed (its send check admits only the owner), so a digest of counts
    // alone names no nest (CB-1, EX-307).
    mainNestId: (replySection ?? ordered.find((s) => s.nestId && !s.countsOnly))?.nestId ?? null,
    reply: replySection ? { nestId: replySection.nestId!, addressId: replyable.get(replySection.nestId!)!.id } : null,
  };
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "yesterday", or the weekday of the person's previous digest (Monday's says "since Friday"). */
async function previousDigestDay(userId: string, batchId: string, today: string): Promise<string> {
  const prev = (await getDb().get(
    "SELECT local_day FROM email_batches WHERE user_id = ? AND kind = 'digest' AND status = 'sent' AND id <> ? AND local_day < ? ORDER BY local_day DESC LIMIT 1",
    [userId, batchId, today],
  )) as { local_day: string } | undefined;
  if (!prev) return "yesterday";
  const t = new Date(`${today}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  if (prev.local_day === t.toISOString().slice(0, 10)) return "yesterday";
  return WEEKDAYS[new Date(`${prev.local_day}T12:00:00Z`).getUTCDay()];
}

// ─── Lines (§7.1 rules) ───────────────────────────────────────────────────

interface LineCtx {
  base: string;
  nestId: string | null;
  nestName: string;
  myWorkUrl: string;
  inertEmailText: (s: string, max?: number) => string;
}

const q = (t: string | null) => (t ? `"${t}"` : "a document");

function linesFor(g: Group, items: Item[], c: LineCtx): Line[] {
  const nestUrl = c.nestId ? `${c.base}/?nest=${encodeURIComponent(c.nestId)}` : c.myWorkUrl;
  const workUrl = c.nestId ? `${nestUrl}&view=work` : c.myWorkUrl;
  const docUrl = (nodeId: string | null) => (c.nestId && nodeId ? `${nestUrl}&doc=${encodeURIComponent(nodeId)}` : nestUrl);
  const inNest = (text: string) => {
    const asked = / \(([^()]*) asked\)$/.exec(text);
    return asked ? `${text.slice(0, asked.index)} in ${c.nestName} (${asked[1]} asked)` : c.nestId ? `${text} in ${c.nestName}` : text;
  };
  const line = (text: string, short: string, actor: string | null, url: string | null): Line => ({ text, nowText: inNest(text), short, actor, url });

  if (g === "waiting") {
    return items.map((i) => {
      const a = i.actor;
      switch (i.row.kind) {
        case "access_requested": {
          const what = i.title ? q(i.title) : "the nest";
          return line(`${a ?? "Someone"} asked for access to ${what}`, `access to ${i.title ? q(i.title) : c.nestName}`, a, `${nestUrl}&view=requests`);
        }
        case "deletion_requested":
          return line(`${a ?? "Someone"} asked to delete ${q(i.title)}`, `delete ${q(i.title)}`, a, docUrl(i.nodeId));
        case "pending_push":
          return line(`Confirm the changes to ${q(i.title)}${a ? ` (${a} asked)` : ""}`, `confirm the changes to ${q(i.title)}`, a, docUrl(i.nodeId));
        case "mention_reader_review":
          return line(`Check who can read ${q(i.title)}${a ? ` (${a} asked)` : ""}`, `check who can read ${q(i.title)}`, a, docUrl(i.nodeId));
        default:
          return line(`Review ${q(i.title)}${a ? ` (${a} asked)` : ""}`, `review ${q(i.title)}`, a, docUrl(i.nodeId));
      }
    });
  }
  if (g === "overdue" || g === "due_today") {
    const titles = items.map((i) => q(i.title));
    const shown = titles.slice(0, 3).join(", ") + (titles.length > 3 ? ` and ${titles.length - 3} more` : "");
    return [line(shown, g === "overdue" ? `overdue: ${shown}` : `due today: ${shown}`, null, workUrl)];
  }
  // Everything else collapses by actor and kind (bulk_collapse): one line per group, with a count.
  const groups = new Map<string, Item[]>();
  for (const i of items) {
    const k = `${i.row.kind}\u0000${i.row.actor_email ? i.actor : `\u0001${i.row.id}`}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const out: Line[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    const n = list.length;
    const a = first.actor;
    const sameDoc = list.every((i) => i.nodeId === first.nodeId && i.title === first.title);
    const t = sameDoc ? first.title : null;
    const url = first.row.kind === "assigned" ? workUrl : sameDoc ? docUrl(first.nodeId) : nestUrl;
    const times = (verb: string) => (n === 1 ? `${verb}` : `${verb} ${n} times`);
    let text: string;
    /** The one-item "needs you" subject's short form, when the actor-less line doesn't read as one (§7.3). */
    let shortForm: string | null = null;
    switch (first.row.kind) {
      case "assigned":
        text = a ? (n === 1 ? `${a} assigned you ${q(first.title)}` : `${a} assigned you ${n} tasks`) : n === 1 ? `${q(first.title)} was assigned to you` : `${n} tasks were assigned to you`;
        break;
      case "nest_invite":
        text = a ? `${a} added you as ${first.title}` : `You were added as ${first.title}`;
        break;
      case "mention":
        text = `${a ?? "Someone"} ${times("mentioned you")}${t ? ` in ${q(t)}` : ""}`;
        // "Priya Shah needs you: see the mention in "Tier names"", like §7.3's `review "…"`.
        shortForm = `${n === 1 ? "see the mention" : `see ${n} mentions`}${t ? ` in ${q(t)}` : ""}`;
        break;
      case "comment_reply":
        text = `${a ?? "Someone"} ${times("replied")}${t ? ` in ${q(t)}` : ""}`;
        break;
      case "comment":
        text = `${a ?? "Someone"} ${times("commented")}${t ? ` on ${q(t)}` : ""}`;
        break;
      case "external_edit":
        text = n === 1 ? `${q(first.title)} was edited outside the app` : `${n} documents were edited outside the app`;
        break;
      case "doc_shared":
        text = n === 1 ? `${a ?? "Someone"} shared ${q(first.title)} with you` : `${a ?? "Someone"} shared ${n} documents with you`;
        break;
      case "steward":
        text = n === 1 ? `${a ?? "Someone"} made you a reviewer${first.title ? ` of ${q(first.title)}` : " in the nest"}` : `${a ?? "Someone"} made you a reviewer of ${n} documents`;
        break;
      case "review_approved":
        text = a ? (n === 1 ? `${a} approved ${first.title ? q(first.title) : "one of your documents"}` : `${a} approved ${n} of your documents`) : n === 1 ? `${q(first.title)} was approved` : `${n} documents were approved`;
        break;
      case "review_rejected":
        text = a ? (n === 1 ? `${a} requested changes to ${first.title ? q(first.title) : "one of your documents"}` : `${a} requested changes to ${n} of your documents`) : n === 1 ? `Changes were requested to ${q(first.title)}` : `Changes were requested to ${n} documents`;
        break;
      case "deletion_deleted":
      case "deletion_archived": {
        const verb = first.row.kind === "deletion_deleted" ? "deleted" : "archived";
        text = a ? (n === 1 ? `${a} ${verb} ${q(first.title)}` : `${a} ${verb} ${n} documents`) : n === 1 ? `${q(first.title)} was ${verb}` : `${n} documents were ${verb}`;
        break;
      }
      case "deletion_declined":
        text = a ? (n === 1 ? `${a} declined to delete ${q(first.title)}` : `${a} declined ${n} deletion requests`) : `${n === 1 ? "A deletion request was" : `${n} deletion requests were`} declined`;
        break;
      case "access_approved":
        text = a ? (n === 1 ? `${a} approved your request for ${first.title ? q(first.title) : c.nestName}` : `${a} approved ${n} of your requests`) : n === 1 ? `Your request for ${first.title ? q(first.title) : c.nestName} was approved` : `${n} of your requests were approved`;
        break;
      case "access_denied":
        text = a ? (n === 1 ? `${a} declined your request for ${first.title ? q(first.title) : c.nestName}` : `${a} declined ${n} of your requests`) : n === 1 ? `Your request for ${first.title ? q(first.title) : c.nestName} was declined` : `${n} of your requests were declined`;
        break;
      case "agent_notify":
        text = n === 1 ? `${a ?? "An agent"} (agent) sent you a note: ${c.inertEmailText(first.row.message.replace(/[\r\n]+/g, " "), 200)}` : `${a ?? "An agent"} (agent) sent you ${n} notes`;
        break;
      case "agent_cost_limit":
        text = n === 1 ? `${q(first.title)} reached its cost limit` : `${n} agents reached their cost limit`;
        break;
      case "memory_notice":
        text = n === 1 ? `Memory: ${c.inertEmailText(first.row.message.replace(/[\r\n]+/g, " "), 200)}` : `${n} notices from Memory`;
        break;
      case "surfaces_notice":
        text = n === 1 ? "ContextNest Surfaces sent a notice for admins" : `ContextNest Surfaces sent ${n} notices for admins`;
        break;
      default:
        text = `${n === 1 ? "An update" : `${n} updates`}`;
    }
    const short = shortForm ?? (a && text.startsWith(`${a} `) ? text.slice(a.length + 1) : text.charAt(0).toLowerCase() + text.slice(1));
    out.push(line(text, short, a, first.row.kind === "nest_invite" ? nestUrl : url));
  }
  return out;
}

// ─── The loop ─────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Start the gate loop (60 s), next to the review-SLA loop. Loads the policy
 * first, so an invalid policy file refuses to boot. With email not
 * configured, a tick is one check that does nothing. Unref'd.
 */
export function startEmailGateLoop(intervalMs = 60_000): () => void {
  emailPolicy();
  void import("../email-nest/replies.js").then((m) => m.checkReplySecretAtBoot());
  if (!timer) {
    timer = setInterval(() => {
      if (ticking) return;
      ticking = true;
      void emailGateTick()
        .catch((err) => console.error("[email-gate] tick failed", err instanceof Error ? err.message : err))
        .finally(() => {
          ticking = false;
        });
    }, intervalMs);
    (timer as { unref?: () => void }).unref?.();
  }
  return stopEmailGateLoop;
}

export function stopEmailGateLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
