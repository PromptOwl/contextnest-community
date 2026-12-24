/**
 * Memory rules — persistence (migration 124, src/memory/schema-ddl.ts).
 *
 * Rules, the nest settings and the ledger of events the screen counts from.
 * Every timestamp comes from `nowIso()` (the server clock, `Date`), never a SQL
 * default. No decisions here: what a row means is core.ts and service.ts.
 */
import { randomUUID } from "crypto";
import { getDb } from "../db/client.js";
import type { SqlParam } from "../db/adapter.js";
import { DEFAULT_CAP_USD, DEFAULT_WEEKLY_BUDGET, type ForgetRuleConfig, type HeldVerdict, type MemoryState } from "./core.js";

export const nowIso = () => new Date().toISOString();

export interface RuleState extends MemoryState {
  held: HeldVerdict[];
  /** The last scheduled time this rule ran (or skipped while paused). */
  lastSlot: string | null;
  /** First slot, so an every-2-weeks rule keeps its rhythm. */
  anchor: string | null;
  activatedAt: string | null;
  paused: { by: string; at: string } | null;
  /** A Resume restarts the 7-day clock (§11.8). */
  resumedAt: string | null;
  autopilot: { on: boolean; since: string | null; droppedAt: string | null } | null;
  /** Digest ids whose auto-pause was already told to owners and admins. */
  pauseNotified: string[];
  /** An edit whose review was closed without approval. Not live and not shown; it applies if its document is resubmitted and approved. */
  sentBack?: { config: ForgetRuleConfig; name: string } | null;
}

export const emptyState = (): RuleState => ({
  epoch: 0,
  nextLooks: {},
  held: [],
  lastSlot: null,
  anchor: null,
  activatedAt: null,
  paused: null,
  resumedAt: null,
  autopilot: null,
  pauseNotified: [],
});

export interface RuleRec {
  id: string;
  nestId: string;
  nodeId: string;
  name: string;
  authorId: string;
  ownerId: string;
  config: ForgetRuleConfig;
  /** An approved-pending edit: applied once its agent document version is approved. */
  pending: { config: ForgetRuleConfig; name: string } | null;
  state: RuleState;
  runningSince: string | null;
  removedAt: string | null;
  createdAt: string;
}

interface RuleRow {
  id: string;
  nest_id: string;
  node_id: string;
  name: string;
  author_id: string;
  owner_id: string;
  config_json: string;
  pending_json: string | null;
  state_json: string;
  running_since: string | null;
  removed_at: string | null;
  created_at: string;
}

const toRule = (r: RuleRow): RuleRec => ({
  id: r.id,
  nestId: r.nest_id,
  nodeId: r.node_id,
  name: r.name,
  authorId: r.author_id,
  ownerId: r.owner_id,
  config: JSON.parse(r.config_json),
  pending: r.pending_json ? JSON.parse(r.pending_json) : null,
  state: { ...emptyState(), ...JSON.parse(r.state_json) },
  runningSince: r.running_since,
  removedAt: r.removed_at,
  createdAt: r.created_at,
});

export async function insertRule(r: Omit<RuleRec, "runningSince" | "removedAt" | "createdAt">): Promise<void> {
  await getDb().run(
    `INSERT INTO memory_rules (id, nest_id, node_id, name, author_id, owner_id, config_json, pending_json, state_json, running_since, removed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    [r.id, r.nestId, r.nodeId, r.name, r.authorId, r.ownerId, JSON.stringify(r.config), r.pending ? JSON.stringify(r.pending) : null, JSON.stringify(r.state), nowIso()],
  );
}

export async function getRule(nestId: string, id: string): Promise<RuleRec | null> {
  const row = (await getDb().get("SELECT * FROM memory_rules WHERE nest_id = ? AND id = ?", [nestId, id])) as RuleRow | undefined;
  return row ? toRule(row) : null;
}

export async function ruleById(id: string): Promise<RuleRec | null> {
  const row = (await getDb().get("SELECT * FROM memory_rules WHERE id = ?", [id])) as RuleRow | undefined;
  return row ? toRule(row) : null;
}

export async function listRules(nestId: string, opts: { removed?: boolean } = {}): Promise<RuleRec[]> {
  const rows = (await getDb().all(
    `SELECT * FROM memory_rules WHERE nest_id = ?${opts.removed ? "" : " AND removed_at IS NULL"} ORDER BY created_at, id`,
    [nestId],
  )) as RuleRow[];
  return rows.map(toRule);
}

export async function allLiveRules(): Promise<RuleRec[]> {
  // An archived nest runs nothing, like its distills and workflows.
  const rows = (await getDb().all(
    "SELECT r.* FROM memory_rules r JOIN nests n ON n.id = r.nest_id WHERE r.removed_at IS NULL AND n.archived_at IS NULL ORDER BY r.nest_id, r.created_at, r.id",
  )) as RuleRow[];
  return rows.map(toRule);
}

/** Whole-row save, for test seeding (testing.ts) only: the server uses changeRule. */
export async function saveRule(r: RuleRec): Promise<void> {
  await getDb().run(
    "UPDATE memory_rules SET name = ?, owner_id = ?, config_json = ?, pending_json = ?, state_json = ?, removed_at = ? WHERE id = ?",
    [r.name, r.ownerId, JSON.stringify(r.config), r.pending ? JSON.stringify(r.pending) : null, JSON.stringify(r.state), r.removedAt, r.id],
  );
}

/**
 * Change a rule as it stands now. `change` gets a fresh copy and the save lands
 * only if nobody saved in between (else it retries), so it must touch only its own fields.
 */
export async function changeRule(nestId: string, id: string, change: (r: RuleRec) => void): Promise<RuleRec> {
  const db = getDb();
  for (let i = 0; i < 20; i++) {
    const row = (await db.get("SELECT * FROM memory_rules WHERE nest_id = ? AND id = ?", [nestId, id])) as RuleRow | undefined;
    if (!row) break;
    const r = toRule(row);
    change(r);
    const saved = await db.run(
      `UPDATE memory_rules SET name = ?, owner_id = ?, config_json = ?, pending_json = ?, state_json = ?, removed_at = ?
        WHERE id = ? AND name = ? AND owner_id = ? AND config_json = ? AND state_json = ? AND COALESCE(pending_json, '') = ? AND COALESCE(removed_at, '') = ?`,
      [r.name, r.ownerId, JSON.stringify(r.config), r.pending ? JSON.stringify(r.pending) : null, JSON.stringify(r.state), r.removedAt, id, row.name, row.owner_id, row.config_json, row.state_json, row.pending_json ?? "", row.removed_at ?? ""],
    );
    if ((saved.changes ?? 0) > 0) return r;
    await new Promise((done) => setTimeout(done, Math.random() * 20));
  }
  throw new Error(`memory rule ${id} could not be saved`);
}

/** Compare-and-set the run lock (§11.4 step 1). A lock older than 30 minutes is a crashed run's. */
export async function takeRunLock(id: string, at: string): Promise<boolean> {
  const stale = new Date(new Date(at).getTime() - 30 * 60_000).toISOString();
  const r = await getDb().run("UPDATE memory_rules SET running_since = ? WHERE id = ? AND (running_since IS NULL OR running_since < ?)", [at, id, stale]);
  return (r.changes ?? 0) > 0;
}
export async function releaseRunLock(id: string): Promise<void> {
  await getDb().run("UPDATE memory_rules SET running_since = NULL WHERE id = ?", [id]);
}

// ─── Settings ───────────────────────────────────────────────────────────

export interface MemorySettings {
  weeklyBudget: number;
  capUsd: number;
  capHitAt: string | null;
}

export async function getSettings(nestId: string): Promise<MemorySettings> {
  const row = (await getDb().get("SELECT * FROM memory_settings WHERE nest_id = ?", [nestId])) as
    | { weekly_review_budget: number; cost_cap_usd: number; cap_hit_at: string | null }
    | undefined;
  return row
    ? { weeklyBudget: Number(row.weekly_review_budget), capUsd: Number(row.cost_cap_usd), capHitAt: row.cap_hit_at }
    : { weeklyBudget: DEFAULT_WEEKLY_BUDGET, capUsd: DEFAULT_CAP_USD, capHitAt: null };
}

export async function putSettings(nestId: string, s: MemorySettings): Promise<void> {
  const db = getDb();
  const has = await db.get("SELECT 1 AS x FROM memory_settings WHERE nest_id = ?", [nestId]);
  if (has) {
    await db.run("UPDATE memory_settings SET weekly_review_budget = ?, cost_cap_usd = ?, cap_hit_at = ? WHERE nest_id = ?", [s.weeklyBudget, s.capUsd, s.capHitAt, nestId]);
  } else {
    await db.run("INSERT INTO memory_settings (nest_id, weekly_review_budget, cost_cap_usd, cap_hit_at) VALUES (?, ?, ?, ?)", [nestId, s.weeklyBudget, s.capUsd, s.capHitAt]);
  }
}

// ─── Events ─────────────────────────────────────────────────────────────

export type EventKind = "run" | "cost" | "lines" | "decision" | "retired" | "restore" | "learn_proposals" | "learn_paused" | "notice";

export interface MemoryEvent<D = Record<string, any>> {
  id: string;
  nestId: string;
  ruleId: string | null;
  kind: EventKind;
  at: string;
  userId: string | null;
  data: D;
}

export async function addEvent(e: { nestId: string; ruleId?: string | null; kind: EventKind; at?: string; userId?: string | null; data: Record<string, unknown> }): Promise<string> {
  const id = `mev_${randomUUID()}`;
  await getDb().run("INSERT INTO memory_events (id, nest_id, rule_id, kind, at, user_id, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    id,
    e.nestId,
    e.ruleId ?? null,
    e.kind,
    e.at ?? nowIso(),
    e.userId ?? null,
    JSON.stringify(e.data),
  ]);
  return id;
}

export async function updateEventData(id: string, data: Record<string, unknown>): Promise<void> {
  await getDb().run("UPDATE memory_events SET data_json = ? WHERE id = ?", [JSON.stringify(data), id]);
}

type EventRow = { id: string; nest_id: string; rule_id: string | null; kind: EventKind; at: string; user_id: string | null; data_json: string };
const toEvent = (r: EventRow): MemoryEvent => ({ id: r.id, nestId: r.nest_id, ruleId: r.rule_id, kind: r.kind, at: r.at, userId: r.user_id, data: JSON.parse(r.data_json) });

export async function events(q: { nestId?: string; nestIds?: string[]; kinds: EventKind[]; ruleId?: string; userId?: string; since?: string }): Promise<MemoryEvent[]> {
  const where = [`kind IN (${q.kinds.map(() => "?").join(", ")})`];
  const args: SqlParam[] = [...q.kinds];
  if (q.nestId) {
    where.push("nest_id = ?");
    args.push(q.nestId);
  }
  if (q.nestIds) {
    if (!q.nestIds.length) return [];
    where.push(`nest_id IN (${q.nestIds.map(() => "?").join(", ")})`);
    args.push(...q.nestIds);
  }
  if (q.ruleId) {
    where.push("rule_id = ?");
    args.push(q.ruleId);
  }
  if (q.userId) {
    where.push("user_id = ?");
    args.push(q.userId);
  }
  if (q.since) {
    where.push("at >= ?");
    args.push(q.since);
  }
  const rows = (await getDb().all(`SELECT * FROM memory_events WHERE ${where.join(" AND ")} ORDER BY at, id`, args)) as EventRow[];
  return rows.map(toEvent);
}

// ─── Digests (deletion requests of target_type document_archive) ───────

export const DIGEST_TARGET = "document_archive";

export interface DigestLineRec {
  id: string;
  node_id: string;
  verdict: "retire" | "refresh" | "merge" | "keep";
  reason: string;
  version: number | null;
  title: string;
  path: string;
  tags: string[];
  newer_node_id?: string | null;
  survivor_node_id?: string | null;
  proposed_content?: string | null;
  outcome?: string;
  outcome_text?: string;
}

export interface DigestRec {
  id: string;
  nestId: string;
  ruleId: string | null;
  ruleName: string;
  reviewerId: string;
  routedAs: string;
  requestedBy: string;
  filedAt: string;
  status: "pending" | "done";
  decidedAt: string | null;
  decidedBy: string | null;
  source: "run" | "agent";
  runId: string | null;
  lines: DigestLineRec[];
}

type DigestPayload = Omit<DigestRec, "id" | "nestId" | "requestedBy">;

export async function insertDigest(d: Omit<DigestRec, "id" | "status" | "decidedAt" | "decidedBy">): Promise<string> {
  const id = randomUUID();
  const payload: DigestPayload = { ...d, status: "pending", decidedAt: null, decidedBy: null };
  delete (payload as Partial<DigestRec>).nestId;
  delete (payload as Partial<DigestRec>).requestedBy;
  await getDb().run(
    `INSERT INTO deletion_requests (id, nest_id, node_id, target_type, requested_by, reason, status, created_at, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [id, d.nestId, `memory-digest/${id}`, DIGEST_TARGET, d.requestedBy, `Forget digest · ${d.ruleName}`, d.filedAt, JSON.stringify(payload)],
  );
  return id;
}

type DigestRow = { id: string; nest_id: string; requested_by: string; payload_json: string | null };
const toDigest = (r: DigestRow): DigestRec => ({ id: r.id, nestId: r.nest_id, requestedBy: r.requested_by, ...(JSON.parse(r.payload_json ?? "{}") as DigestPayload) });

export async function listDigests(q: { nestId?: string; nestIds?: string[]; reviewerId?: string; status?: "pending" | "done" }): Promise<DigestRec[]> {
  const where = ["target_type = ?"];
  const args: SqlParam[] = [DIGEST_TARGET];
  if (q.nestId) {
    where.push("nest_id = ?");
    args.push(q.nestId);
  }
  if (q.nestIds) {
    if (!q.nestIds.length) return [];
    where.push(`nest_id IN (${q.nestIds.map(() => "?").join(", ")})`);
    args.push(...q.nestIds);
  }
  const rows = (await getDb().all(`SELECT id, nest_id, requested_by, payload_json FROM deletion_requests WHERE ${where.join(" AND ")} ORDER BY created_at, id`, args)) as DigestRow[];
  return rows
    .map(toDigest)
    .filter((d) => (!q.reviewerId || d.reviewerId === q.reviewerId) && (!q.status || d.status === q.status));
}

export async function getDigest(id: string): Promise<DigestRec | null> {
  const row = (await getDb().get("SELECT id, nest_id, requested_by, payload_json FROM deletion_requests WHERE id = ? AND target_type = ?", [id, DIGEST_TARGET])) as DigestRow | undefined;
  return row ? toDigest(row) : null;
}

/** Compare-and-set pending → done (§14.1): false when another decide got there first. */
export async function closeDigest(d: DigestRec, decidedBy: string, at: string, lines: DigestLineRec[]): Promise<boolean> {
  const before = await getDb().get("SELECT payload_json FROM deletion_requests WHERE id = ?", [d.id]) as { payload_json: string } | undefined;
  if (!before || (JSON.parse(before.payload_json) as DigestPayload).status !== "pending") return false;
  const { id: _i, nestId: _n, requestedBy: _r, ...rest } = d;
  const payload: DigestPayload = { ...rest, status: "done", decidedAt: at, decidedBy, lines };
  // The row leaves the pending set (the status CHECK has no 'done'): the payload says done.
  const r = await getDb().run("UPDATE deletion_requests SET status = 'declined', payload_json = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND payload_json = ?", [
    JSON.stringify(payload),
    decidedBy,
    at,
    d.id,
    before.payload_json,
  ]);
  return (r.changes ?? 0) > 0;
}
