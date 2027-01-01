/**
 * Memory rules — the service (PRD "one Memory screen" §12.2, §13).
 *
 * One function per REST route and MCP action; both call these, so results and
 * errors are identical (§9). Every function asks `canMemory` (core.ts) first.
 * A Forget rule is an agent document (reviewed like any other change) plus a
 * memory_rules row; a digest is a deletion request (target_type
 * document_archive); Learn rows are the existing metacognition agents and
 * distill schedules of the nest, read in place.
 *
 * The run itself is runner.ts, the only place that calls the model.
 */
import { randomUUID } from "crypto";
import { getDb } from "../db/client.js";
import { engineCache } from "../nodes/engine.js";
import { approvedBodyOrNull } from "../nodes/readable-body.js";
import { nodeWriteKey, withNodeWriteLock } from "../shared/node-write-lock.js";
import { resolveNestAccess, isServerAdminUserId } from "../shared/access.js";
import { getStewardsForNest } from "../governance/stewardship-service.js";
import { filterAccessible } from "../governance/access-guard.js";
import { getPendingReview, submitForReview, withdrawReviewAsSystem } from "../governance/review-service.js";
import { listAgents } from "../metacognition/store.js";
import { createFieldDefinition, listFieldDefinitions, storedFieldsOf } from "../nodes/custom-fields.js";
import { ConflictError, LockedError } from "../shared/errors.js";
import { writesAllowed } from "../auth/free-tier.js";
import { config } from "../config.js";
import * as core from "./core.js";
import {
  addEvent,
  changeRule,
  closeDigest,
  DIGEST_TARGET,
  emptyState,
  events,
  getDigest,
  getRule,
  getSettings,
  insertDigest,
  insertRule,
  listDigests,
  listRules,
  nowIso,
  putSettings,
  updateEventData,
  type DigestLineRec,
  type DigestRec,
  type MemoryEvent,
  type RuleRec,
} from "./store.js";

// ─── Errors and callers ─────────────────────────────────────────────────

export class MemoryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
  body() {
    return { error: this.code, message: this.message, ...this.extra };
  }
}

const fail = (d: core.MemoryDenial) => new MemoryError(d.status, d.code, d.message);

/** Who is asking: a person by session or key, as the auth middleware set it. */
export interface Caller {
  userId: string | null;
  /** The key's nest (a nest-scoped key), or null. */
  nestScope: string | null;
  readOnly: boolean;
  /** A browser session (Control room and Hootie answer sessions only). */
  session: boolean;
}

export interface Ctx {
  nestId: string;
  nestName: string;
  ownerId: string;
  userId: string;
  email: string;
  name: string;
  role: string;
  manager: boolean;
}

interface Person {
  id: string;
  email: string;
  name: string;
}

const people = new Map<string, Person>();
export async function personById(id: string | null | undefined): Promise<Person | null> {
  if (!id) return null;
  const row = (await getDb().get("SELECT id, email, name FROM users WHERE id = ?", [id])) as { id: string; email: string; name: string | null } | undefined;
  if (!row) return null;
  const p = { id: row.id, email: row.email, name: row.name || row.email };
  people.set(id, p);
  return p;
}
async function personByEmail(email: string): Promise<Person | null> {
  const row = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = ?", [email.toLowerCase()])) as { id: string } | undefined;
  return row ? personById(row.id) : null;
}
const nameOf = async (id: string | null | undefined) => (id === core.APPROVE_ALWAYS ? "Approve always" : (await personById(id))?.name ?? "Someone");
const firstName = (name: string) => name.split(/\s+/)[0];

async function nestRow(nestId: string): Promise<{ id: string; name: string; ownerId: string } | null> {
  const row = (await getDb().get("SELECT id, name, user_id FROM nests WHERE id = ?", [nestId])) as { id: string; name: string; user_id: string } | undefined;
  return row ? { id: row.id, name: row.name, ownerId: row.user_id } : null;
}

/**
 * The nest role of a person by membership (the superadmin override does not
 * count): a superadmin who is also a member has exactly their nest role here
 * (access table 7.1), so a read collaborator is a reader, not a manager.
 */
async function memberRole(nestId: string, userId: string): Promise<{ role: string; superadmin: boolean }> {
  const access = await resolveNestAccess(nestId, userId, { asMember: true }).catch(() => null);
  if (!access || !access.exists) return { role: "none", superadmin: false };
  const superadmin = await isServerAdminUserId(userId);
  const role = access.isPublicReader ? "none" : access.permission;
  return { role, superadmin };
}

/** An editor or higher: who `canMemory` lets decide a digest sent to them. */
async function canDecide(nestId: string, userId: string): Promise<boolean> {
  // Not memberRole: its superadmin lookup is not needed here, and My Work asks this once per open digest.
  const access = await resolveNestAccess(nestId, userId, { asMember: true }).catch(() => null);
  return !!access?.exists && !access.isPublicReader && ["write", "admin", "owner"].includes(access.permission);
}

/** A sealed personal nest or a channel's own nest: nobody asks their way in (governance/access-request-service.ts). */
async function nestTakesNoAsks(nestId: string): Promise<boolean> {
  return (await import("../governance/access-request-service.js")).nestTakesNoAsks(nestId);
}

/** The access gate every service function starts with (access table 7.3). */
/** Throws 503 read_only, worded like the server MCP's refusal, when the server takes no writes. */
export async function assertWritable(userId: string): Promise<void> {
  if (await writesAllowed()) return;
  const { readOnlyMessage } = await import("../auth/license-copy.js");
  throw new MemoryError(503, "read_only", await readOnlyMessage(userId), { read_only: true });
}

export async function gate(
  nestId: string,
  caller: Caller,
  action: core.MemoryAction,
  extra: { isRoutedReviewer?: boolean; approvedLine?: boolean } = {},
): Promise<Ctx> {
  const signedIn = !!caller.userId;
  const nest = signedIn ? await nestRow(nestId) : null;
  const otherNestKey = !!caller.nestScope && caller.nestScope !== nestId;
  const { role, superadmin } = nest && signedIn && !otherNestKey ? await memberRole(nestId, caller.userId!) : { role: "none", superadmin: false };
  const denial = core.canMemory(action, {
    signedIn,
    otherNestKey: otherNestKey || (signedIn && !nest),
    isSuperadmin: superadmin,
    nestRole: role,
    keyReadOnly: caller.readOnly,
    ...extra,
  });
  if (denial) {
    // A superadmin who isn't a member is told whose nest it is, so the no-access page can say who to ask (EX-1.26). No rule data.
    // A sealed personal nest or a channel's own nest is never asked for: it answers like a missing nest, no name, no owner (F1).
    if (denial.code === "not_a_member" && nest && (await nestTakesNoAsks(nestId))) throw new MemoryError(404, "not_found", core.NOT_FOUND_MESSAGE);
    if (denial.code === "not_a_member" && nest) {
      // `asked`: this person already has an open ask, so the page keeps saying so after any reload (EX-1.26).
      throw new MemoryError(denial.status, denial.code, denial.message, { nest_name: nest.name, owner_name: (await personById(nest.ownerId))?.name ?? null, can_ask_access: true, asked: await hasOpenAsk(nestId, caller.userId!) });
    }
    throw fail(denial);
  }
  // Read-only server (suspended, offline-locked, or unlicensed past the Free
  // tier): every Memory change is refused, whichever way it comes in (REST,
  // per-nest or server MCP, a Hootie card). The same predicate every other
  // write asks; REST also meets the nest API's own 503 first (rule-routes.ts).
  if (action !== "read") await assertWritable(caller.userId!);
  const me = (await personById(caller.userId))!;
  return { nestId, nestName: nest!.name, ownerId: nest!.ownerId, userId: me.id, email: me.email, name: me.name, role, manager: role === "owner" || role === "admin" };
}

// ─── Notes, as the rules see them ───────────────────────────────────────

const RULE_TYPES = new Set(["agent", "skill", "channel", "conversation", "view", "artifact"]);

export interface NestNote {
  meta: core.NoteMeta;
  full: core.NoteFull;
}

export const pathOf = (nodeId: string) => {
  const segs = nodeId.split("/");
  return `/${segs.slice(1, -1).join("/")}`.replace(/\/$/, "") || "/";
};

/** The nest's notes with what selection needs. `forUserId` limits them to what that person can read (§11.2 rule 6). */
/** The approved (published) version of each note: what a verdict was judged at. A pending draft does not move it. */
async function approvedVersions(nestId: string, nodeId?: string): Promise<Map<string, number>> {
  const rows = (await getDb().all(
    `SELECT node_id, approved_version FROM approved_versions WHERE nest_id = ?${nodeId ? " AND node_id = ?" : ""}`,
    nodeId ? [nestId, nodeId] : [nestId],
  )) as Array<{ node_id: string; approved_version: number }>;
  return new Map(rows.map((r) => [r.node_id, Number(r.approved_version)]));
}

export async function loadNotes(nestId: string, forUserId?: string): Promise<NestNote[]> {
  const { storage } = await engineCache.get(nestId);
  const approved = await approvedVersions(nestId);
  const docs = (await storage.discoverDocuments()).filter((d) => d.id.startsWith("nodes/") && !RULE_TYPES.has(String(d.frontmatter?.type ?? "document")));
  const pending = new Set(
    ((await getDb().all("SELECT node_id FROM review_requests WHERE nest_id = ? AND status = 'pending'", [nestId])) as Array<{ node_id: string }>).map((r) => r.node_id),
  );
  let readable = docs;
  if (forUserId) {
    const p = await personById(forUserId);
    readable = p ? await filterAccessible(nestId, forUserId, p.email, docs) : [];
  }
  return readable.map((d) => {
    const fm = d.frontmatter ?? ({} as any);
    const fields = storedFieldsOf(fm.metadata);
    const reviewBy = typeof fields.review_by === "string" && fields.review_by ? String(fields.review_by).slice(0, 10) : null;
    const at = String(fm.updated_at ?? fm.created_at ?? new Date(0).toISOString());
    const archived = String(fm.status ?? "") === "archived" || !!fm.archived;
    const meta: core.NoteMeta = {
      id: d.id,
      title: String(fm.title ?? d.id),
      path: pathOf(d.id),
      tags: (fm.tags ?? []).map((t: string) => String(t).replace(/^#/, "")),
      lastPublishedAt: new Date(at).toISOString(),
      reviewBy,
      archived,
      pendingReview: pending.has(d.id),
      version: approved.get(d.id) ?? Number(fm.version ?? 1),
    };
    return { meta, full: { id: d.id, title: meta.title, path: meta.path, body: String(d.body ?? ""), version: meta.version, lastPublishedAt: meta.lastPublishedAt, reviewBy } };
  });
}

export async function noteVersion(nestId: string, nodeId: string): Promise<{ version: number; archived: boolean; title: string; body: string; updatedAt: string | null; reviewBy: string | null } | null> {
  try {
    const doc = await (await engineCache.get(nestId)).storage.readDocument(nodeId);
    const fm = doc.frontmatter ?? ({} as any);
    const approved = (await approvedVersions(nestId, nodeId)).get(nodeId);
    const rb = storedFieldsOf(fm.metadata).review_by;
    return {
      version: approved ?? Number(fm.version ?? 1),
      archived: String(fm.status) === "archived" || !!fm.archived,
      title: String(fm.title ?? nodeId),
      body: String(doc.body ?? ""),
      updatedAt: fm.updated_at ? String(fm.updated_at) : null,
      reviewBy: typeof rb === "string" && rb ? rb.slice(0, 10) : null,
    };
  } catch {
    return null;
  }
}

// ─── Stewards and reviewer routing (§11.7) ──────────────────────────────

export interface Routing {
  folders: Record<string, string>;
  tags: Record<string, string>;
}

/** Each folder's and tag's steward, skipping one who may not decide a digest (a reader), so it never lands where nobody can act. */
export async function stewardMap(nestId: string): Promise<Routing> {
  const out: Routing = { folders: {}, tags: {} };
  const able = new Map<string, boolean>();
  for (const s of await getStewardsForNest(nestId)) {
    const id = s.userId ?? (await personByEmail(s.userEmail))?.id;
    if (!id) continue;
    if (!able.has(id)) able.set(id, await canDecide(nestId, id));
    if (!able.get(id)) continue;
    if (s.scope === "document" && s.nodePattern) {
      const folder = `/${s.nodePattern.replace(/^nodes\//, "").replace(/\/+$/, "")}`;
      out.folders[folder] ??= id;
    }
    if (s.scope === "tag" && s.tagName) out.tags[s.tagName.replace(/^#/, "")] ??= id;
  }
  return out;
}

/** "steward of /pricing", "steward of #contracts", "owner of Northwind Ops". */
export function routedAs(note: { path: string; tags: string[] }, reviewerId: string, routing: Routing, ownerId: string, nestName: string): string {
  const segs = note.path.split("/").filter(Boolean);
  for (let i = segs.length; i > 0; i--) {
    const f = `/${segs.slice(0, i).join("/")}`;
    if (routing.folders[f] === reviewerId) return `steward of ${f}`;
  }
  for (const t of [...note.tags].sort()) if (routing.tags[t] === reviewerId) return `steward of #${t}`;
  return reviewerId === ownerId ? `owner of ${nestName}` : "reviewer";
}

export async function readableBy(nestId: string, userIds: string[], nodeIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const uid of new Set(userIds)) {
    const p = await personById(uid);
    if (!p) {
      out.set(uid, new Set());
      continue;
    }
    const ok = await filterAccessible(nestId, uid, p.email, nodeIds.map((id) => ({ id })));
    out.set(uid, new Set(ok.map((n) => n.id)));
  }
  return out;
}

// ─── Clock-derived counters ─────────────────────────────────────────────

export async function usedThisWeek(nestId: string, now = nowIso()): Promise<number> {
  const rows = await events({ nestId, kinds: ["run", "lines"], since: core.weekStart(now) });
  return rows.reduce((a, e) => a + Number(e.data.lines ?? 0), 0);
}

export async function runNowUsed(nestId: string, ruleId: string, now = nowIso()): Promise<number> {
  const rows = await events({ nestId, ruleId, kinds: ["run"], since: core.weekStart(now) });
  return rows.filter((e) => e.data.trigger === "run_now").reduce((a, e) => a + Number(e.data.lines ?? 0), 0);
}

/** Metacognition spend this month (runs.est_cost_micros), per agent node. */
async function agentSpend(nestId: string, since: string): Promise<Map<string, number>> {
  const rows = (await getDb().all(
    "SELECT agent_node, COALESCE(SUM(est_cost_micros), 0) AS micros FROM runs WHERE nest_id = ? AND started_at >= ? GROUP BY agent_node",
    [nestId, since],
  ).catch(() => [])) as Array<{ agent_node: string; micros: number | string }>;
  return new Map(rows.map((r) => [r.agent_node, Number(r.micros) / 1_000_000]));
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** The nest's Memory spend this month: rule runs, previews and recorded costs, and the metacognition runs (§11.11). */
export async function spentThisMonth(nestId: string, now = nowIso()): Promise<number> {
  const since = core.monthStart(now);
  const evs = await events({ nestId, kinds: ["run", "cost"], since });
  const own = evs.reduce((a, e) => a + Number(e.kind === "run" ? e.data.cost_usd ?? 0 : e.data.usd ?? 0), 0);
  const agents = [...(await agentSpend(nestId, since)).values()].reduce((a, b) => a + b, 0);
  return round4(own + agents);
}

export async function capState(nestId: string, now = nowIso()) {
  const s = await getSettings(nestId);
  const spent = await spentThisMonth(nestId, now);
  const hit = (!!s.capHitAt && s.capHitAt >= core.monthStart(now)) || spent >= s.capUsd;
  return { spent, cap: s.capUsd, hit, settings: s };
}

// ─── Rule lifecycle: the agent document and its review ──────────────────

function ruleDocBody(name: string, c: core.ForgetRuleConfig): string {
  return [
    `# ${name}`,
    "",
    "A Forget rule (Setup › Memory). It proposes retiring, refreshing or merging notes; a person decides every line.",
    "",
    `- Looks at: ${core.scopeLabel(c)}`,
    `- Due when: ${core.dueLabel(c)}`,
    `- Runs: ${core.cadenceLabel(c.cadence)}`,
    "",
    "## Instructions",
    "",
    ruleDocConfig(c),
  ].join("\n");
}

/** The part of the document that is the rule: its prompt and its settings. */
const ruleDocConfig = (c: core.ForgetRuleConfig) => [c.prompt, "", "```json", JSON.stringify(c, null, 2), "```"].join("\n");

/** Is this text the rule document of this name and config? A reviewer may reword what is around them while approving. */
function isRuleDoc(text: string, name: string, c: core.ForgetRuleConfig): boolean {
  const lf = (t: string) => t.replace(/\r\n/g, "\n").trim();
  return lf(text).startsWith(`# ${name}\n`) && lf(text).includes(lf(ruleDocConfig(c)));
}

/** The last edit goes live when the approved document holds exactly that edit, and never otherwise. */
function applyIfApproved(r: RuleRec, approvedBody: string | null): void {
  const edit = r.pending ?? r.state.sentBack;
  if (!edit || approvedBody === null || !isRuleDoc(approvedBody, edit.name, edit.config)) return;
  r.state = { ...core.runStateOnEdit(r.config, edit.config, r.state), sentBack: null };
  r.config = edit.config;
  r.name = edit.name;
  r.pending = null;
}

/** Is the rule waiting for a review? Once it is decided, applies the approved edit or sets the refused one aside. */
export async function syncApproval(rule: RuleRec, now = nowIso()): Promise<{ inReview: boolean }> {
  if (rule.removedAt) return { inReview: false };
  const settled = !rule.pending && !rule.state.sentBack && !!rule.state.activatedAt;
  // Under the document's lock: a decision writes its review and its approved version separately.
  const { open, body } = await withNodeWriteLock(nodeWriteKey(rule.nestId, rule.nodeId), async () => {
    const open = !!(await getPendingReview(rule.nestId, rule.nodeId));
    if (open && !rule.pending && rule.state.sentBack) return { open, body: (await (await engineCache.get(rule.nestId)).storage.readDocument(rule.nodeId)).body };
    return { open, body: open || settled ? null : await approvedBodyOrNull(rule.nestId, rule.nodeId) };
  });
  const back = rule.state.sentBack;
  if (open && back && body && isRuleDoc(body, back.name, back.config)) {
    // The same draft was resubmitted: it is the pending edit again.
    const saved = await changeRule(rule.nestId, rule.id, (r) => {
      if (r.pending || JSON.stringify(r.state.sentBack) !== JSON.stringify(back)) return;
      r.pending = back;
      r.state.sentBack = null;
    });
    Object.assign(rule, saved);
  }
  if (open || settled) return { inReview: open };
  const seen = JSON.stringify(rule);
  const decide = (r: RuleRec) => {
    applyIfApproved(r, body);
    if (r.pending) {
      r.state.sentBack = r.pending;
      r.pending = null;
    }
    // A new rule starts only on approved text: until then it waits, whatever happened to its review.
    if (!r.state.activatedAt && body !== null && isRuleDoc(body, r.name, r.config)) {
      r.state.activatedAt = now;
      r.state.lastSlot ??= now;
      r.state.anchor ??= core.nextSlot(r.config.cadence, now);
    }
  };
  const preview = structuredClone(rule);
  decide(preview);
  if (JSON.stringify(preview) !== seen) {
    const decided = JSON.stringify(rule.pending);
    // Only the edit seen above is decided; one filed since waits for its own review.
    const saved = await changeRule(rule.nestId, rule.id, (r) => {
      if (JSON.stringify(r.pending) === decided) decide(r);
    });
    Object.assign(rule, saved);
  }
  return { inReview: !rule.state.activatedAt };
}

/** The review queue approved a rule's agent document: activate it (or its edit) at the approval time. */
export async function ruleDocumentApproved(nestId: string, nodeId: string): Promise<void> {
  const row = (await getDb().get("SELECT id FROM memory_rules WHERE nest_id = ? AND node_id = ? AND removed_at IS NULL", [nestId, nodeId])) as { id: string } | undefined;
  if (!row) return;
  const rule = await getRule(nestId, row.id);
  if (rule) await syncApproval(rule, nowIso());
}

/** A governed nest reviews a rule like any agent document; an ungoverned one publishes it. */
async function ruleWriteOpts(nestId: string) {
  const { isStewardshipEnabled } = await import("../nests/service.js");
  return (await isStewardshipEnabled(nestId)) ? { alwaysDraft: true, creatorReviews: false } : { creatorReviews: false };
}

async function fileForReview(nestId: string, res: { node: { id: string; frontmatter?: { status?: unknown } }; version: number }, email: string): Promise<void> {
  if (String(res.node.frontmatter?.status) === "published") return;
  if (await getPendingReview(nestId, res.node.id)) return;
  await submitForReview({ nestId, nodeId: res.node.id, version: res.version, requestedBy: email, note: "A Forget rule: it runs after approval." });
}

export async function createRule(nestId: string, caller: Caller, body: { kind?: unknown; name?: unknown; config?: unknown }) {
  const ctx = await gate(nestId, caller, "manage");
  if (body.kind !== undefined && body.kind !== "forget") {
    throw new MemoryError(422, "invalid_rule", "kind must be forget. Learn rules are set up as agents or distills.", { field: "kind" });
  }
  const name = parseName(body.name);
  const config = parseConfig(body.config);
  await ensureReviewByField(nestId, ctx.userId, config);
  const { createNode } = await import("../nodes/service.js");
  const created = await createNode(
    nestId,
    { title: name, content: ruleDocBody(name, config), type: "agent", folder: "agents/memory" },
    ctx.email,
    await ruleWriteOpts(nestId),
  ).catch((err: Error) => {
    if (/exists|conflict/i.test(err.message)) throw new MemoryError(409, "rule_exists", `A rule named "${name}" already exists.`);
    throw err;
  });
  const nodeId = created.node.id;
  await fileForReview(nestId, created, ctx.email);
  const id = `mr_${randomUUID()}`;
  await insertRule({ id, nestId, nodeId, name, authorId: ctx.userId, ownerId: ctx.userId, config, pending: null, state: emptyState() });
  const rule = (await getRule(nestId, id))!;
  const { inReview } = await syncApproval(rule);
  return { rule_id: id, node_id: nodeId, state: inReview ? "in_review" : "active" };
}

function parseName(v: unknown): string {
  const name = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  if (!name) throw new MemoryError(422, "invalid_rule", "name is required.", { field: "name" });
  if (name.length > 80) throw new MemoryError(422, "invalid_rule", "name is at most 80 characters.", { field: "name" });
  return name;
}

function parseConfig(v: unknown): core.ForgetRuleConfig {
  try {
    return core.parseRuleConfig(v);
  } catch (err) {
    if (err instanceof core.RuleConfigError) throw new MemoryError(422, "invalid_rule", err.message, { field: err.field });
    throw err;
  }
}

/** Whether a note of this type can hold a review_by date: the nest defines the field. */
export async function hasReviewByField(nestId: string, nodeType = "document"): Promise<boolean> {
  return (await listFieldDefinitions(nestId)).some((d) => d.key === "review_by" && ["date", "text"].includes(d.type) && (d.applies_to.includes("*") || d.applies_to.includes(nodeType)));
}

/** A rule on review_by needs the field; its owner or admin may define fields, so saving the rule adds it. */
async function ensureReviewByField(nestId: string, userId: string, c: core.ForgetRuleConfig): Promise<void> {
  if (!c.due_when.review_by_passed || (await listFieldDefinitions(nestId)).some((d) => d.key === "review_by")) return;
  await createFieldDefinition(nestId, userId, { key: "review_by", label: "Review by", type: "date", applies_to: ["*"] }).catch((err) => {
    // Another rule saved at the same moment added it.
    if (!(err instanceof ConflictError)) throw err;
  });
}

async function liveRule(nestId: string, ruleId: string): Promise<RuleRec> {
  const rule = await getRule(nestId, ruleId);
  if (!rule || rule.removedAt) throw new MemoryError(404, "not_found", "Rule not found.");
  return rule;
}

export async function updateRule(nestId: string, ruleId: string, caller: Caller, patch: Record<string, unknown>) {
  const ctx = await gate(nestId, caller, "manage");
  // One edit of a rule at a time: each merges onto the one before, and one the review lock refuses writes nothing.
  return withNodeWriteLock(`${nestId}::memory-rule:${ruleId}`, () => editRule(ctx, nestId, ruleId, patch));
}

async function editRule(ctx: Ctx, nestId: string, ruleId: string, patch: Record<string, unknown>) {
  const rule = await liveRule(nestId, ruleId);
  await syncApproval(rule); // a rejected edit is not what this one builds on
  const base = rule.pending?.config ?? rule.config;
  const merged = { ...base, ...(patch.config && typeof patch.config === "object" ? (patch.config as object) : {}) } as Record<string, unknown>;
  for (const k of ["scope", "due_when", "prompt", "cadence", "keep_days", "max_output_tokens"]) if (patch[k] !== undefined) merged[k] = patch[k];
  const config = parseConfig(merged);
  const name = patch.name !== undefined ? parseName(patch.name) : rule.pending?.name ?? rule.name;
  const clears = core.changesWhatItLooksAt(rule.config, config) ? Object.keys(rule.state.nextLooks).length : 0;
  await ensureReviewByField(nestId, ctx.userId, config);
  const { updateNode } = await import("../nodes/service.js");
  const res = await updateNode(nestId, rule.nodeId, { content: ruleDocBody(name, config), changeNote: "Forget rule edited" }, ctx.email, await ruleWriteOpts(nestId));
  await fileForReview(nestId, res, ctx.email);
  const approvedBody = await approvedBodyOrNull(nestId, rule.nodeId);
  const saved = await changeRule(nestId, rule.id, (r) => {
    applyIfApproved(r, approvedBody); // the edit before this one, approved meanwhile
    r.pending = { config, name };
    r.state.sentBack = null;
  });
  const { inReview } = await syncApproval(saved);
  return {
    rule_id: rule.id,
    state: inReview ? "in_review" : "active",
    clears_next_looks: clears,
    ...(clears ? { message: `Changing what it looks at clears ${clears} next-look dates.` } : {}),
  };
}

export async function removeRule(nestId: string, ruleId: string, caller: Caller) {
  const ctx = await gate(nestId, caller, "manage");
  const rule = await liveRule(nestId, ruleId);
  const { archiveNode } = await import("../nodes/service.js");
  // A pending edit of the rule goes with it.
  const pending = await getPendingReview(nestId, rule.nodeId);
  if (pending) await withdrawReviewAsSystem({ nestId, reviewId: pending.id, reason: "Forget rule removed" });
  await archiveNode(nestId, rule.nodeId, ctx.email, { reason: "Forget rule removed" });
  await changeRule(nestId, rule.id, (r) => {
    r.removedAt = nowIso();
  });
  return { rule_id: rule.id, removed: true };
}

export async function pauseRule(nestId: string, ruleId: string, caller: Caller, paused: boolean) {
  const ctx = await gate(nestId, caller, "manage");
  const rule = await liveRule(nestId, ruleId);
  const now = nowIso();
  if ((await syncApproval(rule, now)).inReview) {
    throw new MemoryError(409, "rule_in_review", "Runs after approval — nothing to pause yet");
  }
  const saved = await changeRule(nestId, rule.id, (r) => {
    if (paused) r.state.paused = { by: ctx.userId, at: now };
    else {
      r.state.paused = null;
      r.state.resumedAt = now;
    }
  });
  return (await forgetRows(ctx, [saved]))[0];
}

export async function setAutopilot(nestId: string, ruleId: string, caller: Caller, on: unknown) {
  const ctx = await gate(nestId, caller, "manage");
  if (typeof on !== "boolean") throw new MemoryError(422, "invalid_request", "on must be true or false.");
  const rule = await liveRule(nestId, ruleId);
  const now = nowIso();
  if (on) {
    const rec = await recordOf(rule, now);
    if (!rec.eligible) {
      throw new MemoryError(409, "record_not_met", "Autopilot needs at least 20 decisions by others, at least 95% approved and no restores in 30 days.", { autopilot_record: rec });
    }
  }
  const saved = await changeRule(nestId, rule.id, (r) => {
    r.state.autopilot = on ? { on: true, since: now, droppedAt: null } : { on: false, since: null, droppedAt: r.state.autopilot?.droppedAt ?? null };
  });
  return (await forgetRows(ctx, [saved]))[0];
}

// ─── Settings ───────────────────────────────────────────────────────────

export async function setSettings(nestId: string, caller: Caller, body: { weekly_review_budget?: unknown; cost_cap_usd?: unknown }) {
  const ctx = await gate(nestId, caller, "manage");
  const s = await getSettings(nestId);
  if (body.weekly_review_budget !== undefined) {
    const n = Number(body.weekly_review_budget);
    if (!Number.isInteger(n) || n < core.BUDGET_RANGE.min || n > core.BUDGET_RANGE.max) throw new MemoryError(422, "invalid_budget", "Enter a number from 1 to 500");
    s.weeklyBudget = n;
  }
  if (body.cost_cap_usd !== undefined) {
    if (ctx.role !== "owner") throw new MemoryError(403, "forbidden_role", "Only the nest owner changes the monthly cap.");
    const cap = Number(body.cost_cap_usd);
    if (!Number.isFinite(cap) || cap < 0 || cap > 10_000) throw new MemoryError(422, "invalid_cap", "Enter a cap from $0 to $10,000.");
    if (cap > s.capUsd) s.capHitAt = null;
    s.capUsd = cap;
  }
  await putSettings(nestId, s);
  return settingsView(ctx);
}

async function settingsView(ctx: Ctx, now = nowIso()) {
  const { spent, cap, settings } = await capState(ctx.nestId, now);
  const used = await usedThisWeek(ctx.nestId, now);
  const owner = await personById(ctx.ownerId);
  return {
    weekly_review_budget: settings.weeklyBudget,
    used_this_week: used,
    left_this_week: Math.max(0, settings.weeklyBudget - used),
    week_resets_at: core.weekResets(now),
    cost_cap_usd: cap,
    cost_this_month_usd: round2(spent),
    can_change_budget: ctx.manager,
    can_change_cap: ctx.role === "owner",
    owner_name: owner?.name ?? null,
  };
}

// ─── Rows ───────────────────────────────────────────────────────────────

interface RuleStats {
  lastRun: MemoryEvent | null;
  lastGood: MemoryEvent | null;
  runsEver: number;
  costMonth: number;
  hasCost: boolean;
  proposalsMonth: number;
  approved: number;
  decided: number;
  restores: MemoryEvent[];
}

async function statsOf(nestId: string, ruleId: string, now: string): Promise<RuleStats> {
  const month = core.monthStart(now);
  const evs = await events({ nestId, ruleId, kinds: ["run", "cost", "decision", "restore", "retired"] });
  const runs = evs.filter((e) => e.kind === "run");
  const monthCost = evs.filter((e) => (e.kind === "run" || e.kind === "cost") && e.at >= month);
  const decisions = evs.filter((e) => e.kind === "decision");
  return {
    lastRun: runs.at(-1) ?? null,
    lastGood: [...runs].reverse().find((r) => r.data.status !== "failed") ?? null,
    runsEver: runs.length,
    costMonth: round4(monthCost.reduce((a, e) => a + Number(e.kind === "run" ? e.data.cost_usd ?? 0 : e.data.usd ?? 0), 0)),
    hasCost: evs.some((e) => e.kind === "run" || e.kind === "cost"),
    proposalsMonth: runs.filter((r) => r.at >= month).reduce((a, r) => a + Number(r.data.lines ?? 0) + Number(r.data.auto_retired ?? 0), 0),
    approved: decisions.filter((d) => d.data.approved).length,
    decided: decisions.length,
    restores: evs.filter((e) => e.kind === "restore"),
  };
}

async function recordOf(rule: RuleRec, now: string): Promise<core.AutopilotRecord> {
  const evs = await events({ nestId: rule.nestId, ruleId: rule.id, kinds: ["decision", "restore"] });
  const decisions = evs.filter((e) => e.kind === "decision").map((e) => ({ deciderId: e.userId ?? "", approved: !!e.data.approved, selfApproved: !!e.data.self_approved, at: e.at }));
  const restores = evs.filter((e) => e.kind === "restore").map((e) => ({ at: e.at, by: e.userId ?? undefined }));
  return core.autopilotRecord(decisions, restores, rule.authorId, now);
}

/** A digest is open while undecided; its 7-day clock restarts at a Resume. */
async function openDigestsOf(rule: RuleRec): Promise<DigestRec[]> {
  return (await listDigests({ nestId: rule.nestId, status: "pending" })).filter((d) => d.ruleId === rule.id);
}

export async function autoPauseOf(rule: RuleRec, now: string): Promise<{ digest: DigestRec; since: string } | null> {
  const open = await openDigestsOf(rule);
  const resumed = rule.state.resumedAt;
  for (const d of open) {
    const clock = resumed && resumed > d.filedAt ? resumed : d.filedAt;
    const p = core.shouldAutoPause([{ filedAt: clock, decided: false }], now);
    if (p.pause) return { digest: d, since: p.since! };
  }
  return null;
}

export async function activeForgetCount(nestId: string, now: string): Promise<number> {
  let n = 0;
  for (const r of await listRules(nestId)) {
    if (r.state.paused || (await syncApproval(r, now)).inReview || (await autoPauseOf(r, now))) continue;
    n++;
  }
  return n;
}

const runView = async (e: MemoryEvent | null) =>
  e
    ? {
        id: e.id,
        at: e.at,
        trigger: e.data.trigger ?? "schedule",
        status: e.data.status ?? "ok",
        due: Number(e.data.due ?? 0),
        judged: Number(e.data.judged ?? 0),
        lines: Number(e.data.lines ?? 0),
        auto_retired: Number(e.data.auto_retired ?? 0),
        model_calls: Number(e.data.model_calls ?? 0),
        reviewer: e.data.reviewer ? { id: e.data.reviewer, name: await nameOf(e.data.reviewer) } : null,
        cost_usd: round4(Number(e.data.cost_usd ?? 0)),
        backlog: e.data.backlog !== undefined ? Number(e.data.backlog) : Math.max(0, Number(e.data.due ?? 0) - Number(e.data.judged ?? 0)),
        error: e.data.error ?? null,
      }
    : null;

function lastRunOf(v: Awaited<ReturnType<typeof runView>>, held: number): core.LastRun | null {
  if (!v) return null;
  const status = (v.status === "failed" ? "failed" : v.status === "budget_used" || v.status === "budget" ? "budget" : v.status === "cap_reached" || v.status === "cap" ? "cap" : v.due === 0 ? "quiet" : "ok") as core.LastRun["status"];
  return { at: v.at, status, due: v.due, judged: v.judged, lines: v.lines, reviewerName: v.reviewer?.name ?? null, costUsd: v.cost_usd, held, error: v.error };
}

/** The Forget rows as `ctx`'s viewer sees them (§12.2 ForgetRow). */
export async function forgetRows(ctx: Ctx, rules: RuleRec[], now = nowIso()) {
  const { spent, cap, hit, settings } = await capState(ctx.nestId, now);
  const rows = [];
  for (const rule of rules) {
    const { inReview } = await syncApproval(rule, now);
    const st = await statsOf(ctx.nestId, rule.id, now);
    const last = await runView(st.lastRun);
    const auto = inReview ? null : await autoPauseOf(rule, now);
    const pausedBy = rule.state.paused ? { byName: await nameOf(rule.state.paused.by), at: rule.state.paused.at } : null;
    const running = !!rule.runningSince;
    const state = core.ruleRowState({
      inReview,
      running,
      spentThisMonth: spent,
      cap,
      capHit: hit,
      autoPaused: auto ? { reviewerName: await nameOf((await reviewerNow(auto.digest)).reviewerId), filedAt: auto.digest.filedAt } : null,
      paused: pausedBy,
      lastRun: lastRunOf(last, rule.state.held.length),
      lastGoodRunAt: st.lastGood?.at ?? null,
    });
    const owner = await personById(rule.ownerId);
    const author = await personById(rule.authorId);
    const ap = rule.state.autopilot;
    const lines = [...state.lines];
    if (last) lines.push(core.lastRunLine(lastRunOf(last, rule.state.held.length)!));
    if (ap?.on && ap.since) lines.push(`Retires without asking · since ${core.shortDate(ap.since)}`);
    else if (ap?.droppedAt) lines.push(`Back to asking · a note was restored ${core.shortDate(ap.droppedAt)}`);
    const capped = state.state === "cap_reached";
    const blocked = inReview || !!rule.state.paused || !!auto || capped;
    const nextRun = blocked ? null : core.nextSlot(rule.config.cadence, rule.state.lastSlot ?? now, rule.state.anchor);
    const backlog = last ? last.backlog : null;
    rows.push({
      id: rule.id,
      kind: "forget" as const,
      name: rule.name,
      node_id: rule.nodeId,
      owner: owner ? { id: owner.id, name: owner.name } : null,
      author: author ? { id: author.id, name: author.name } : null,
      looks_at: core.scopeLabel(rule.config),
      due_when: core.dueLabel(rule.config),
      cadence: core.cadenceLabel(rule.config.cadence),
      state: state.state,
      state_lines: lines,
      last_run: last ? { at: last.at, status: last.status, due: last.due, judged: last.judged, lines: last.lines, reviewer: last.reviewer?.name ?? null, cost_usd: last.cost_usd } : null,
      next_run: nextRun,
      next_run_display: capped ? "After Jan 1 · or a higher cap" : nextRun ? core.dayDate(nextRun) + " " + nextRun.slice(11, 16) : "–",
      proposals_this_month: st.runsEver ? st.proposalsMonth : null,
      approved: st.approved,
      decided: st.decided,
      approved_display: core.approvalDisplay(st.approved, st.decided),
      cost_this_month_usd: st.hasCost ? round2(st.costMonth) : null,
      backlog,
      backlog_display: core.backlogDisplay(backlog, settings.weeklyBudget, state.state),
      autopilot: { on: !!ap?.on, since: ap?.on ? ap.since : null, dropped_at: ap?.droppedAt ?? null },
      can_run: !blocked,
      run_disabled_reason: inReview ? "Runs after approval" : rule.state.paused ? "Resume to run" : capped ? "Monthly cap reached" : auto ? "Paused itself: review its digest" : null,
      can_pause: ctx.manager && !inReview,
      pause_disabled_reason: inReview ? "Runs after approval — nothing to pause yet" : null,
      can_edit: ctx.manager,
      can_set_autopilot: ctx.manager,
    });
  }
  return rows;
}

const WEEKDAY_NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

interface DistillRow {
  id: string;
  user_id: string;
  name: string;
  enabled: number;
  every_minutes: number | null;
  at_time: string | null;
  weekday: number | null;
  time_zone: string | null;
  last_run_at: string | null;
  source_json: string;
  source_nest_id: string | null;
}

const learnId = (nodeId: string) => `lrn_${Buffer.from(nodeId).toString("base64url")}`;
export const learnNodeOf = (id: string) => (id.startsWith("lrn_") ? Buffer.from(id.slice(4), "base64url").toString() : null);

/** The Learn rows: the nest's keep-current agents and the distills that write into it. */
export async function learnRows(ctx: Ctx, now = nowIso(), opts: { metadataOnly?: boolean } = {}) {
  const db = getDb();
  const since = core.monthStart(now);
  const spend = await agentSpend(ctx.nestId, since);
  const rows: any[] = [];
  const schedules = (await db.all("SELECT agent_node, enabled, every_minutes FROM schedules WHERE nest_id = ?", [ctx.nestId]).catch(() => [])) as Array<{ agent_node: string; enabled: number; every_minutes: number }>;
  for (const agent of await listAgents(ctx.nestId)) {
    const id = learnId(agent.node_id);
    const evs = await events({ nestId: ctx.nestId, ruleId: id, kinds: ["cost", "learn_proposals"] });
    const cost = evs.filter((e) => e.kind === "cost" && e.at >= since).reduce((a, e) => a + Number(e.data.usd ?? 0), 0) + (spend.get(agent.node_id) ?? 0);
    const hasCost = evs.some((e) => e.kind === "cost") || spend.has(agent.node_id);
    const props = evs.filter((e) => e.kind === "learn_proposals");
    const proposed = props.reduce((a, e) => a + Number(e.data.proposed ?? 0), 0);
    const approvedN = props.reduce((a, e) => a + Number(e.data.approved ?? 0), 0);
    const lastRun = (await db.get("SELECT started_at, status FROM runs WHERE nest_id = ? AND agent_node = ? ORDER BY started_at DESC LIMIT 1", [ctx.nestId, agent.node_id]).catch(() => null)) as
      | { started_at: string; status: string }
      | null;
    const sched = schedules.filter((s) => s.agent_node === agent.node_id);
    const paused = !agent.enabled || (sched.length > 0 && sched.every((s) => !Number(s.enabled)));
    const creator = await personByEmail(agent.created_by);
    rows.push({
      id,
      kind: "learn",
      type: "keep_current",
      name: agent.persona.name,
      node_id: agent.node_id,
      owner: creator ? { id: creator.id, name: creator.name } : null,
      creator: creator ? { id: creator.id, name: creator.name } : null,
      state: paused ? "paused" : "active",
      state_lines: [paused ? "Paused" : sched.length ? "Keep-current agent · on a schedule" : "Keep-current agent · after each capture"],
      last_run: lastRun ? { at: lastRun.started_at, status: lastRun.status, due: null, judged: null, lines: null, reviewer: null, cost_usd: null } : null,
      next_run: null,
      proposals_this_month: props.filter((e) => e.at >= since).reduce((a, e) => a + Number(e.data.proposed ?? 0), 0) || (props.length ? 0 : null),
      approved: approvedN,
      decided: proposed,
      approved_display: core.approvalDisplay(approvedN, proposed),
      cost_this_month_usd: hasCost ? round2(cost) : null,
      source_nest_name: null,
      can_run: !paused,
      can_pause: ctx.manager,
      can_edit: ctx.manager,
    });
  }
  const distills = (await db.all("SELECT * FROM distill_schedules WHERE nest_id = ? AND deleted_at IS NULL ORDER BY created_at, id", [ctx.nestId]).catch(() => [])) as DistillRow[];
  for (const d of distills) {
    const creator = await personById(d.user_id);
    const mine = d.user_id === ctx.userId;
    let sourceName: string | null = null;
    if (d.source_nest_id && !opts.metadataOnly) {
      const role = (await memberRole(d.source_nest_id, ctx.userId)).role;
      if (role !== "none") sourceName = (await nestRow(d.source_nest_id))?.name ?? null;
    }
    const when = d.at_time ? `${d.weekday === null ? "Daily" : WEEKDAY_NAMES[d.weekday]} ${d.at_time}` : `Every ${Math.round((d.every_minutes ?? 0) / 60)} hours`;
    const paused = !Number(d.enabled);
    const pausedEv = paused ? (await events({ nestId: ctx.nestId, ruleId: d.id, kinds: ["learn_paused"] })).at(-1) : undefined;
    const lines = [`Scheduled distill · ${creator?.name ?? "Another member"} · ${when}`];
    lines.push(sourceName ? `Source: ${sourceName}` : d.source_nest_id ? "Source: a nest you don't have access to" : `Source: ${(JSON.parse(d.source_json) as { kind?: string }).kind ?? "a source"}`);
    if (paused) lines.push(pausedEv ? `Paused by ${await nameOf(pausedEv.userId)} on ${core.shortDate(pausedEv.at)}` : "Paused");
    if (!mine && ctx.manager) lines.push("Owners can pause it, not edit or run it.");
    if (mine) lines.push("Edit it on the Distill page.");
    rows.push({
      id: d.id,
      kind: "learn",
      type: "distill",
      name: d.name,
      owner: creator ? { id: creator.id, name: creator.name } : null,
      creator: creator ? { id: creator.id, name: creator.name } : null,
      state: paused ? "paused" : "active",
      state_lines: lines,
      last_run: d.last_run_at ? { at: d.last_run_at, status: "ok", due: null, judged: null, lines: null, reviewer: null, cost_usd: null } : null,
      next_run: null,
      proposals_this_month: null,
      approved: 0,
      decided: 0,
      approved_display: "–",
      cost_this_month_usd: null,
      source_nest_name: sourceName,
      edit_url: mine ? "/distill" : null,
      can_run: mine,
      can_pause: mine || ctx.manager,
      can_edit: mine,
    });
  }
  return rows;
}

// ─── Starters ───────────────────────────────────────────────────────────

export const STARTERS = [
  {
    id: "expired-review-by",
    name: "Watch expired review_by dates",
    config: {
      scope: { folders: [], tags: [] },
      due_when: { review_by_passed: true },
      prompt: "Retire a note whose review_by has passed if a newer note replaces it. Otherwise ask its owner to refresh it.",
      cadence: { unit: "day", every: 1, at: "06:00" },
    } as core.ForgetRuleConfig,
    count: (n: number) => `${n} ${n === 1 ? "note" : "notes"} past their review_by date`,
  },
  {
    id: "old-meeting-notes",
    name: "Retire meeting notes older than 180 days",
    config: {
      scope: { folders: ["/meetings"], tags: [] },
      due_when: { untouched_days: 180 },
      prompt: "Retire a meeting note when nothing in it is still open. Keep the rest.",
      cadence: { unit: "week", every: 2, weekday: "wed", at: "06:00" },
    } as core.ForgetRuleConfig,
    count: (n: number) => `${n} ${n === 1 ? "note matches" : "notes match"} today`,
  },
];

async function starters(ctx: Ctx, rules: RuleRec[], now: string) {
  if (!ctx.manager) return [];
  const names = new Set(rules.map((r) => r.name));
  // Only notes the viewer (the rule's would-be owner) can read count (§11.2 rule 6).
  const notes = (await loadNotes(ctx.nestId, ctx.userId)).map((n) => n.meta);
  return STARTERS.filter((s) => !names.has(s.name)).map((s) => {
    const { candidates } = core.selectCandidates(notes, s.config, { epoch: 0, nextLooks: {} }, new Set(), now);
    // The contract (questions.md Q26): { id, title, match_count, config }. `text` is the
    // same line ready-made, for MCP readers; the screen builds its own from title and count.
    return { id: s.id, title: s.name, match_count: candidates.length, config: s.config, text: `${s.name} · ${s.count(candidates.length)}` };
  });
}

// ─── The Memory screen ──────────────────────────────────────────────────

export async function memoryScreen(nestId: string, caller: Caller) {
  const ctx = await gate(nestId, caller, "read");
  const now = nowIso();
  const rules = await listRules(nestId);
  const forget = await forgetRows(ctx, rules, now);
  const learn = await learnRows(ctx, now);
  const settings = await settingsView(ctx, now);
  const strip = core.summarizeNest([...learn, ...forget], settings);
  const retiredMonth = (await events({ nestId, kinds: ["retired"], since: core.monthStart(now) })).length;
  const waiting = await listDigests({ nestId, status: "pending" });
  const over7 = waiting.filter((d) => core.shouldAutoPause([{ filedAt: d.filedAt, decided: false }], now).pause).length;
  return {
    settings: { ...settings, ...(ctx.manager ? {} : { callout: `Owners and admins add and change rules. Message ${settings.owner_name ?? "the owner"} to add one.` }) },
    strip: { ...strip, retired_this_month: retiredMonth, digests_waiting: waiting.length, digests_over_7_days: over7 },
    learn,
    forget,
    starters: await starters(ctx, rules, now),
  };
}

// ─── The rule page ──────────────────────────────────────────────────────

async function ruleFor(nestId: string, ruleId: string): Promise<RuleRec> {
  const rule = await getRule(nestId, ruleId);
  if (!rule) throw new MemoryError(404, "not_found", "Rule not found.");
  return rule;
}

export async function rulePage(nestId: string, ruleId: string, caller: Caller) {
  const ctx = await gate(nestId, caller, "read");
  const rule = await ruleFor(nestId, ruleId);
  const now = nowIso();
  const [row] = await forgetRows(ctx, [rule], now);
  const st = await statsOf(nestId, rule.id, now);
  const rec = await recordOf(rule, now);
  const owner = await personById(rule.ownerId);
  const author = (await personById(rule.authorId))?.name ?? "the author";
  const retired = (await events({ nestId, ruleId: rule.id, kinds: ["retired"] })).length;
  return {
    rule: {
      ...row,
      config: rule.config,
      pending_config: rule.pending?.config ?? null,
      removed: !!rule.removedAt,
      owner_line: `${owner?.name ?? "Someone"} owns this rule`,
      run_state: { epoch: rule.state.epoch, next_looks: Object.keys(rule.state.nextLooks).length, held: rule.state.held.length },
    },
    stats: { retired, restores: st.restores.length, approved: st.approved, decided: st.decided, kept: Object.keys(rule.state.nextLooks).length, cost_this_month_usd: round2(st.costMonth) },
    autopilot_record: { ...rec, eligible_from: rec.eligibleFrom, lines: core.autopilotLines(rec, firstName(author)) },
  };
}

/** Which of these note ids the person may read, archived or not (the nest's own access rules). */
async function readableIds(nestId: string, userId: string, ids: string[]): Promise<Set<string>> {
  const p = await personById(userId);
  if (!p) return new Set();
  const shown = await filterAccessible(nestId, userId, p.email, [...new Set(ids)].map((id) => ({ id })));
  return new Set(shown.map((d) => d.id));
}

export async function ruleKept(nestId: string, ruleId: string, caller: Caller) {
  const ctx = await gate(nestId, caller, "read");
  const rule = await ruleFor(nestId, ruleId);
  // Only notes the viewer can read are listed: an editor never learns the title of a note behind a grant (S7).
  const titles = new Map((await loadNotes(nestId, ctx.userId)).map((n) => [n.meta.id, n.meta.title]));
  const kept = Object.entries(rule.state.nextLooks)
    .filter(([nodeId]) => titles.has(nodeId))
    .map(([nodeId, l]) => ({ node_id: nodeId, title: titles.get(nodeId) ?? nodeId, next_look: l.nextLook, next_look_text: `Next look: ${core.longDate(l.nextLook)}`, reason: l.reason, kept_at: l.keptAt ?? null }))
    .sort((a, b) => (a.next_look < b.next_look ? -1 : 1));
  return { kept };
}

export async function ruleRuns(nestId: string, ruleId: string, caller: Caller) {
  await gate(nestId, caller, "read");
  const rule = await ruleFor(nestId, ruleId);
  const evs = await events({ nestId, ruleId: rule.id, kinds: ["run", "decision"] });
  const decisions = evs.filter((e) => e.kind === "decision");
  const runs = [];
  for (const e of evs.filter((x) => x.kind === "run").reverse()) {
    const v = (await runView(e))!;
    runs.push({ ...v, line: core.lastRunLine(lastRunOf(v, 0)!), text: e.data.text ?? null });
  }
  const ledger = [];
  for (const d of decisions.reverse()) {
    ledger.push({ at: d.at, node_id: d.data.node_id ?? null, decider: await nameOf(d.userId), approved: !!d.data.approved, outcome: d.data.outcome ?? (d.data.approved ? "approved" : "unticked"), self_approved: !!d.data.self_approved, note: d.data.self_approved ? "self-approved, not counted" : null });
  }
  return { runs, decisions: ledger };
}

export async function ruleRetired(nestId: string, ruleId: string, caller: Caller) {
  const ctx = await gate(nestId, caller, "read");
  const rule = await ruleFor(nestId, ruleId);
  const evs = await events({ nestId, ruleId: rule.id, kinds: ["retired", "restore"] });
  const restores = evs.filter((e) => e.kind === "restore");
  // Archived notes included: what the viewer could read, they may see the title of (S7).
  const readable = await readableIds(nestId, ctx.userId, evs.map((e) => String(e.data.node_id)));
  const out = [];
  for (const e of evs.filter((x) => x.kind === "retired").reverse()) {
    if (!readable.has(e.data.node_id)) continue;
    const restored = restores.find((r) => r.data.node_id === e.data.node_id && r.at >= e.at);
    const mine = e.userId === ctx.userId;
    const canRestore = !restored && (ctx.manager || mine);
    out.push({
      node_id: e.data.node_id,
      title: e.data.title ?? e.data.node_id,
      retired_at: e.at,
      decider: await nameOf(e.userId),
      decider_note: e.data.self_approved ? "self-approved" : e.userId === core.APPROVE_ALWAYS ? "Approve always" : null,
      reason: e.data.reason ?? null,
      restored: restored ? { by: await nameOf(restored.userId), at: restored.at } : null,
      status_line: restored ? `Restored by ${await nameOf(restored.userId)} · ${core.shortDate(restored.at)}` : `Retired by ${e.userId === core.APPROVE_ALWAYS ? "Approve always" : await nameOf(e.userId)}${e.data.self_approved ? " (self-approved)" : ""} · ${core.shortDate(e.at)}`,
      can_restore: canRestore,
      action: restored ? null : canRestore ? "Restore" : "Ask to restore",
    });
  }
  return { retired: out };
}

// ─── Restore and ask to restore (§11.14) ────────────────────────────────

async function lastRetirement(nestId: string, nodeId: string): Promise<MemoryEvent | null> {
  const evs = await events({ nestId, kinds: ["retired", "restore"] });
  const mine = evs.filter((e) => e.data.node_id === nodeId);
  const last = mine.at(-1);
  return last && last.kind === "retired" ? last : null;
}

async function isReviewerAnywhere(nestId: string, userId: string): Promise<boolean> {
  const r = await stewardMap(nestId);
  return Object.values(r.folders).includes(userId) || Object.values(r.tags).includes(userId);
}

export async function restoreNote(nestId: string, nodeId: string, caller: Caller) {
  const pre = await gate(nestId, caller, "read");
  const retired = await lastRetirement(nestId, nodeId);
  const approvedLine = pre.manager ? undefined : retired && retired.userId === pre.userId ? true : (await isReviewerAnywhere(nestId, pre.userId)) ? false : undefined;
  const ctx = await gate(nestId, caller, "restore", { approvedLine });
  const note = await noteVersion(nestId, nodeId);
  if (!note || !note.archived) throw new MemoryError(404, "not_found", "That note is not retired.");
  const { unarchiveNode } = await import("../nodes/service.js");
  await unarchiveNode(nestId, nodeId, ctx.email);
  const now = nowIso();
  let dropped = false;
  if (retired?.ruleId) {
    await addEvent({ nestId, ruleId: retired.ruleId, kind: "restore", userId: ctx.userId, at: now, data: { node_id: nodeId } });
    await changeRule(nestId, retired.ruleId, (rule) => {
      // The note's review_by as it stands: a date already passed is not a change, so the
      // note waits for its next look instead of coming straight back as due (EX-3.14).
      rule.state.nextLooks[nodeId] = { nextLook: core.isoDay(new Date(now).getTime() + core.UNTICKED_NEXT_LOOK_DAYS * 86_400_000), reason: "Restored: looked at again after 90 days.", keptAt: now, reviewBy: note.reviewBy };
      if (rule.state.autopilot?.on) {
        rule.state.autopilot = { on: false, since: null, droppedAt: now };
        dropped = true;
      }
    });
  }
  await resolveAskRestore(nestId, nodeId, "restored");
  return { node_id: nodeId, autopilot_dropped: dropped };
}

export async function askRestore(nestId: string, nodeId: string, caller: Caller, note?: unknown) {
  const ctx = await gate(nestId, caller, "ask_restore");
  const retired = await lastRetirement(nestId, nodeId);
  const doc = await noteVersion(nestId, nodeId);
  if (!retired && !doc?.archived) throw new MemoryError(404, "not_found", "That note is not retired.");
  // One open ask per person and note: asking again answers the same ask, no new notices (F8).
  const open = (await events({ nestId, kinds: ["notice"] })).find((e) => e.data.kind === "ask_restore" && e.data.node_id === nodeId && e.data.requested_by === ctx.email && !e.data.done);
  if (open) return { request_id: String(open.data.request_id) };
  const requestId = `mask_${randomUUID()}`;
  const title = retired?.data.title ?? doc?.title ?? nodeId;
  for (const uid of await managerIds(nestId)) {
    if (uid === ctx.userId) continue;
    await notify(nestId, uid, {
      kind: "ask_restore",
      request_id: requestId,
      node_id: nodeId,
      rule_id: retired?.ruleId ?? null,
      title: `${ctx.name} asks to restore a note`,
      text: `${ctx.name} asks to restore "${title}".${typeof note === "string" && note.trim() ? ` "${note.trim().slice(0, 500)}"` : ""}`,
      actions: ["Restore", "Keep it retired", "Open in Memory"],
      requested_by: ctx.email,
    });
  }
  return { request_id: requestId };
}

async function resolveAskRestore(nestId: string, nodeId: string, how: string) {
  for (const e of await events({ nestId, kinds: ["notice"] })) {
    if (e.data.kind !== "ask_restore" || e.data.node_id !== nodeId || e.data.done) continue;
    await updateEventData(e.id, { ...e.data, done: how });
    // Answered: its inbox row is read too, so it leaves the email (a read row is never emailed).
    await getDb().run("UPDATE notifications SET read_at = ? WHERE nest_id = ? AND kind = 'memory_notice' AND subject_id = ? AND read_at IS NULL", [nowIso(), nestId, e.id]);
  }
}

// ─── Notices (My Work) ──────────────────────────────────────────────────

export async function managerIds(nestId: string): Promise<string[]> {
  const nest = await nestRow(nestId);
  const admins = (await getDb().all("SELECT user_id FROM nest_collaborators WHERE nest_id = ? AND permission IN ('admin', 'owner')", [nestId])) as Array<{ user_id: string }>;
  return [...new Set([nest?.ownerId, ...admins.map((a) => a.user_id)].filter((x): x is string => !!x))];
}

/**
 * "Ask <owner> for access" from Memory's no-access page or a Control room group
 * (EX-1.26, EX-4.2): a superadmin who is not a member asks for the nest. It is
 * an ordinary nest-level read access request (governance/access-request-
 * service.ts), so the owner decides it where every ask is decided, approving
 * adds them, and its inbox row carries the email. Only for that case (403
 * not_a_member is what the gate answers them); one open ask per person and nest.
 */
async function hasOpenAsk(nestId: string, requesterId: string): Promise<boolean> {
  return !!(await getDb().get("SELECT 1 FROM access_requests WHERE nest_id = ? AND requester_id = ? AND target_type = 'nest' AND status = 'pending'", [nestId, requesterId]));
}

export async function askAccess(nestId: string, caller: Caller) {
  if (!caller.userId) throw new MemoryError(401, "unauthenticated", "Sign in or send an API key.");
  const nest = await nestRow(nestId);
  if (!nest || (caller.nestScope && caller.nestScope !== nestId)) throw new MemoryError(404, "not_found", core.NOT_FOUND_MESSAGE);
  const { role, superadmin } = await memberRole(nestId, caller.userId);
  // Anyone else outside the nest learns nothing about it, not even that it
  // exists (N-R2-2); nor does a superadmin about a sealed personal nest or a
  // channel's own nest, which nobody asks their way into (F1).
  if (role === "none" && (!superadmin || (await nestTakesNoAsks(nestId)))) throw new MemoryError(404, "not_found", core.NOT_FOUND_MESSAGE);
  if (role !== "none") throw new MemoryError(409, "not_needed", "You're already a member of this nest.");
  // The ask is a button on a signed-in screen; a superadmin's key or app does not file asks (access table 7.2).
  if (!caller.session) throw new MemoryError(403, "session_only", "Ask for access from the Memory screen while signed in.");
  if (caller.readOnly) throw new MemoryError(403, "read_only_key", "This key is read-only.");
  await assertWritable(caller.userId);
  const me = (await personById(caller.userId))!;
  const owner = await personById(nest.ownerId);
  const { createAccessRequest } = await import("../governance/access-request-service.js");
  // A superadmin has a reason to ask for a nest they cannot see: Memory's Control room showed it to them.
  await createAccessRequest({ nestId, requesterId: me.id, requesterEmail: me.email, targetType: "nest", level: "read", note: "Asked from Memory.", knowsNest: true, baseUrl: config.PUBLIC_BASE_URL || undefined });
  return { asked: true, owner_name: owner?.name ?? null, text: `Asked ${owner?.name ?? "the owner"} for access.` };
}

/**
 * A Memory notice: one row in Memory's ledger, which is its one My Work item
 * (with its actions), and one inbox row keyed by that ledger row, which the
 * email gate's digests carry. My Work does not list the inbox row a second
 * time (me/my-work.ts). An informational notice closes when its inbox row is
 * read; an ask to restore closes when it is answered (EX-1.28).
 */
export async function notify(nestId: string, userId: string, data: Record<string, unknown>) {
  const eventId = await addEvent({ nestId, kind: "notice", userId, data: { ...data, done: null } });
  const to = await personById(userId);
  if (!to) return;
  const { insertNotification } = await import("../notify/inbox.js");
  await insertNotification({ nestId, userEmail: to.email, kind: "memory_notice", subjectId: eventId, message: String(data.text ?? data.title ?? "") }, { from: typeof data.requested_by === "string" ? data.requested_by : null }).catch((err) =>
    console.error("[memory] inbox notice failed", err instanceof Error ? err.message : err),
  );
}

/** Memory's My Work rows for a person: their digests (deletion-request rows) and the notices. */
export async function memoryWorkItems(userId: string, nestNames: Map<string, string>) {
  const nestIds = [...nestNames.keys()];
  if (!nestIds.length) return [];
  const out: any[] = [];
  for (const d of await digestsWaitingOn(userId, nestIds)) {
    const n = d.lines.length;
    out.push({
      type: "deletion" as const,
      target_type: DIGEST_TARGET,
      nest_id: d.nestId,
      nest_name: nestNames.get(d.nestId)!,
      node_id: d.id,
      title: `Forget digest · ${d.ruleName} · ${n} ${n === 1 ? "line" : "lines"}`,
      requested_by: d.requestedBy,
      requested_at: d.filedAt,
      priority: "normal" as const,
      reason: core.digestHeadline(d.lines),
      request_id: d.id,
    });
  }
  const notices = await events({ nestIds, kinds: ["notice"], userId });
  // Each notice's inbox row (subject_id = the ledger row): read closes an informational one.
  const me = notices.length ? await personById(userId) : null;
  const inbox = new Map<string, { id: string; read_at: string | null }>();
  if (me) {
    const rows = (await getDb().all("SELECT id, subject_id, read_at FROM notifications WHERE kind = 'memory_notice' AND LOWER(user_email) = LOWER(?)", [me.email])) as Array<{ id: string; subject_id: string; read_at: string | null }>;
    for (const r of rows) inbox.set(r.subject_id, r);
  }
  for (const e of notices) {
    if (e.data.done) continue;
    const informational = e.data.kind !== "ask_restore";
    const row = inbox.get(e.id);
    if (informational && row?.read_at) continue;
    out.push({
      type: "memory" as const,
      kind: e.data.kind,
      nest_id: e.nestId,
      nest_name: nestNames.get(e.nestId)!,
      node_id: e.data.node_id ?? null,
      title: e.data.title,
      text: e.data.text,
      reason: e.data.text,
      actions: e.data.actions ?? ["Open in Memory"],
      informational,
      notification_id: row?.id ?? null,
      link: `/nest/${e.nestId}/setup/memory${e.data.rule_id ? `/${e.data.rule_id}` : ""}`,
      requested_by: e.data.requested_by ?? "",
      requested_at: e.at,
      priority: "normal" as const,
      request_id: e.data.request_id ?? e.id,
    });
  }
  return out;
}

/** A Learn distill paused or resumed from Memory (owner/admin, or its creator). */
/** A keep-current agent's Learn row id (lrn_…) back to its node id, or null. */
function agentOfLearnId(id: string): string | null {
  if (!id.startsWith("lrn_")) return null;
  try {
    return Buffer.from(id.slice(4), "base64url").toString("utf8") || null;
  } catch {
    return null;
  }
}

/**
 * Pause or resume a Learn row in place. A distill (dsch_…) switches its
 * schedule; a keep-current agent (lrn_…) switches the agent's own `enabled`
 * flag through the metacognition settings save (a body of only `enabled`
 * keeps every other setting), so it reads the same in the agent's settings.
 */
export async function pauseLearn(nestId: string, scheduleId: string, caller: Caller, paused: boolean) {
  const pre = await gate(nestId, caller, "read");
  const agentNode = agentOfLearnId(scheduleId);
  if (agentNode) {
    const ctx = await gate(nestId, caller, "manage");
    const agent = (await listAgents(nestId)).find((a) => a.node_id === agentNode);
    if (!agent) throw new MemoryError(404, "not_found", "Rule not found.");
    const { configureAgent } = await import("../metacognition/manage.js");
    try {
      await configureAgent({ nestId, nodeId: agentNode, body: { enabled: !paused }, savedBy: ctx.email });
    } catch (err) {
      // A managed agent (its settings come from elsewhere) says why, and nothing changes.
      throw new MemoryError(409, "not_changed", err instanceof Error && err.message ? err.message : "This agent couldn't be paused here.");
    }
    const now = nowIso();
    await addEvent({ nestId, ruleId: scheduleId, kind: "learn_paused", userId: ctx.userId, at: now, data: { paused } });
    return (await learnRows(ctx, now)).find((r) => r.id === scheduleId);
  }
  const row = (await getDb().get("SELECT * FROM distill_schedules WHERE id = ? AND nest_id = ? AND deleted_at IS NULL", [scheduleId, nestId])) as DistillRow | undefined;
  const ctx = row?.user_id === pre.userId ? await gate(nestId, caller, "run") : await gate(nestId, caller, "manage");
  if (!row) throw new MemoryError(404, "not_found", "Rule not found.");
  const { setScheduleEnabled } = await import("../distill/schedules.js");
  await setScheduleEnabled(scheduleId, !paused);
  const now = nowIso();
  await addEvent({ nestId, ruleId: scheduleId, kind: "learn_paused", userId: ctx.userId, at: now, data: { paused } });
  if (paused && row.user_id !== ctx.userId) {
    await notify(nestId, row.user_id, {
      kind: "learn_paused",
      title: `${ctx.name} paused your distill`,
      text: `${ctx.name} paused your distill "${row.name}", which writes into ${ctx.nestName}.`,
      actions: ["Open in Memory"],
      requested_by: ctx.email,
    });
  }
  return (await learnRows(ctx, now)).find((r) => r.id === scheduleId);
}

/** Someone left the nest: the rules they owned pass to the nest owner (§11.12 owner transfer). */
export async function ownerLeft(nestId: string, userId: string) {
  const nest = await nestRow(nestId);
  if (!nest || nest.ownerId === userId) return;
  const { role } = await memberRole(nestId, userId);
  if (role === "admin" || role === "owner") return;
  const leaver = await personById(userId);
  for (const rule of await listRules(nestId)) {
    if (rule.ownerId !== userId) continue;
    await changeRule(nestId, rule.id, (r) => {
      r.ownerId = nest.ownerId;
    });
    await notify(nestId, nest.ownerId, {
      kind: "owner_transfer",
      rule_id: rule.id,
      title: `You now own "${rule.name}"`,
      text: `You now own "${rule.name}": ${leaver?.name ?? "its owner"} left the nest.`,
      actions: ["Open in Memory"],
    });
  }
}

// ─── Digests: the reviewer's pane (§11.6) ───────────────────────────────

/**
 * An open digest with who reviews it now: the person it was sent to, or the
 * nest owner once that person can't decide (removed, now a reader, account
 * deleted). Worked out on read, so no way of losing access strands a digest.
 */
async function reviewerNow(d: DigestRec): Promise<DigestRec> {
  if (d.status !== "pending" || (await canDecide(d.nestId, d.reviewerId))) return d;
  const nest = await nestRow(d.nestId);
  return nest ? { ...d, reviewerId: nest.ownerId, routedAs: `owner of ${nest.name}` } : d;
}

/** The open digests waiting on this person, in these nests (or every nest). */
async function digestsWaitingOn(userId: string, nestIds?: string[]): Promise<DigestRec[]> {
  const owned = new Set(((await getDb().all("SELECT id FROM nests WHERE user_id = ?", [userId])) as Array<{ id: string }>).map((n) => n.id));
  const out: DigestRec[] = [];
  for (const stored of await listDigests({ nestIds, status: "pending" })) {
    if (stored.reviewerId !== userId && !owned.has(stored.nestId)) continue;
    const d = await reviewerNow(stored);
    if (d.reviewerId === userId && (await canDecide(d.nestId, userId))) out.push(d);
  }
  return out;
}

/** The digests a person may see in a nest: their own, and every one for an owner or admin. */
export async function digestsFor(nestId: string, userId: string) {
  const { role } = await memberRole(nestId, userId);
  if (role === "none" || role === "read") return [];
  const manager = role === "owner" || role === "admin";
  const all = await listDigests({ nestId });
  const out = [];
  for (const stored of all) {
    const d = await reviewerNow(stored);
    if (manager || d.reviewerId === userId) out.push(await digestView(d, userId));
  }
  return out;
}

/** A digest as `viewerId` sees it (the gate is the caller's job). Exported for tests. */
export async function digestView(d: DigestRec, viewerId: string) {
  const rule = d.ruleId ? await getRule(d.nestId, d.ruleId) : null;
  const reviewer = await personById(d.reviewerId);
  const lines = [];
  // The newer or surviving note is shown only to a viewer who can open it (R2-S2).
  const others = d.lines.map((l) => l.survivor_node_id ?? l.newer_node_id).filter((x): x is string => !!x);
  const readable = others.length ? await readableIds(d.nestId, viewerId, others) : new Set<string>();
  for (const l of d.lines) lines.push(await lineView(d, l, readable));
  const live = lines.filter((l) => l.can_tick).length;
  return {
    id: d.id,
    kind: DIGEST_TARGET,
    target_type: DIGEST_TARGET,
    nest_id: d.nestId,
    status: d.status,
    status_text: d.status === "done" ? "Done" : "Waiting for review",
    rule_id: d.ruleId,
    rule_name: d.ruleName,
    rule_removed: !!rule?.removedAt,
    rule_note: rule?.removedAt ? "Rule removed" : null,
    reviewer_id: d.reviewerId,
    reviewer_name: reviewer?.name ?? null,
    routed_as: d.routedAs,
    came_to_you: `Came to you as ${d.routedAs}`,
    headline: core.digestHeadline(d.lines),
    title: `Forget digest · ${d.ruleName} · ${d.lines.length} ${d.lines.length === 1 ? "line" : "lines"}`,
    filed_at: d.filedAt,
    decided_at: d.decidedAt,
    can_decide: d.status === "pending" && d.reviewerId === viewerId,
    approve_label: live ? `Approve ${live}` : `Keep all ${d.lines.length}`,
    lines,
  };
}

/** What a line shows for a note the viewer can't open: no title, no excerpt, no id. */
export const HIDDEN_NOTE = "a note you can't open";

async function lineView(d: DigestRec, l: DigestLineRec, readable: Set<string>) {
  const current = await noteVersion(d.nestId, l.node_id);
  const withdrawn = d.status === "pending" && l.version !== null && !!current && current.version !== l.version;
  let withdrawnText: string | null = null;
  if (withdrawn) {
    // Who edited it: the author of the change that was approved after the verdict.
    const row = (await getDb().get("SELECT requested_by AS author FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'approved' ORDER BY resolved_at DESC, requested_at DESC LIMIT 1", [d.nestId, l.node_id]).catch(() => undefined)) as { author: string } | undefined
      ?? ((await getDb().get("SELECT author FROM node_versions WHERE nest_id = ? AND node_id = ? ORDER BY version DESC LIMIT 1", [d.nestId, l.node_id])) as { author: string } | undefined);
    const who = row ? (await personByEmail(row.author))?.name ?? row.author : "Someone";
    withdrawnText = `Withdrawn: ${firstName(who)} edited it on ${core.shortDate(current!.updatedAt ?? nowIso())}, after the verdict. It will be judged again on the next run.`;
  }
  const named = l.survivor_node_id ?? l.newer_node_id ?? null;
  const hidden = !!named && !readable.has(named);
  const other = hidden ? null : named;
  const otherNote = other ? await noteVersion(d.nestId, other) : null;
  const excerpt = (body: string) => body.replace(/^#.*$/m, "").replace(/\s+/g, " ").trim().slice(0, 140);
  return {
    id: l.id,
    node_id: l.node_id,
    verdict: l.verdict,
    verdict_label: l.verdict === "retire" ? "Retire" : l.verdict === "refresh" ? "Refresh" : l.verdict === "merge" ? "Merge" : "Keep",
    title: current?.title ?? l.title,
    path: l.path,
    reason: l.reason,
    version: l.version,
    newer_node_id: hidden ? null : l.newer_node_id ?? null,
    newer_title: l.newer_node_id && !hidden ? otherNote?.title ?? null : null,
    newer_hidden: hidden,
    hidden_note_text: hidden ? HIDDEN_NOTE : null,
    survivor_node_id: hidden ? null : l.survivor_node_id ?? null,
    proposed_content: l.proposed_content ?? null,
    merge:
      l.verdict === "merge"
        ? {
            archived: { node_id: l.node_id, title: current?.title ?? l.title, excerpt: excerpt(current?.body ?? ""), label: "Archived on approval" },
            stays: hidden ? { node_id: null, title: HIDDEN_NOTE, excerpt: "", label: "Stays", hidden: true } : { node_id: other, title: otherNote?.title ?? other, excerpt: excerpt(otherNote?.body ?? ""), label: "Stays" },
          }
        : null,
    ticked: !withdrawn,
    can_tick: d.status === "pending" && !withdrawn,
    withdrawn_text: withdrawnText,
    outcome: l.outcome ?? null,
    outcome_text: l.outcome_text ?? null,
  };
}

const NOT_APPLIED = "Not applied: another review is open on this note";
const NOTE_GONE = "Not applied: the note was deleted, moved or already archived";
const NOTE_FAILED = "Not applied: something went wrong with this note";

/** Decide a digest, line by line, once (§11.6). */
export async function decideDigest(nestId: string, requestId: string, caller: Caller, approveLineIds: unknown) {
  const stored = await getDigest(requestId);
  const digest = stored && (await reviewerNow(stored));
  const mine = !!digest && digest.nestId === nestId && digest.reviewerId === caller.userId;
  const ctx = await gate(nestId, caller, "decide", { isRoutedReviewer: mine });
  if (!digest || digest.nestId !== nestId) throw new MemoryError(404, "not_found", "Digest not found.");
  if (!Array.isArray(approveLineIds) || approveLineIds.some((x) => typeof x !== "string")) {
    throw new MemoryError(422, "invalid_request", "approve_line_ids must be a list of line ids.");
  }
  if (digest.status !== "pending") throw new MemoryError(409, "already_decided", "This digest was already decided.");
  const now = nowIso();
  const rule = digest.ruleId ? await getRule(nestId, digest.ruleId) : null;
  const versions: Record<string, number> = {};
  const gone = new Set<string>();
  for (const l of digest.lines) {
    const v = await noteVersion(nestId, l.node_id);
    if (v) versions[l.node_id] = v.version;
    if (!v || v.archived) gone.add(l.node_id);
  }
  const outcomes = core.decideDigest(
    { lines: digest.lines.map((l) => ({ id: l.id, nodeId: l.node_id, ...(l.version !== null ? { version: l.version } : {}) })) },
    approveLineIds as string[],
    versions,
    ctx.userId,
    rule?.authorId ?? "",
    now,
  );
  // Claim the digest before anything is applied: a second decide finds it done.
  const claimed = digest.lines.map((l) => ({ ...l }));
  if (!(await closeDigest(digest, ctx.userId, now, claimed))) throw new MemoryError(409, "already_decided", "This digest was already decided.");
  const { archiveNode } = await import("../nodes/service.js");
  // The ledger never decides an outcome: a failed write is logged, the lines still settle.
  const record = (e: Parameters<typeof addEvent>[0]) => addEvent(e).catch((err) => console.error("[memory] digest event failed", err instanceof Error ? err.message : err));
  const result: Array<{ line_id: string; node_id: string; outcome: string; text?: string }> = [];
  // Next looks to set (or clear, null) on the rule once every line is settled.
  const looks = new Map<string, RuleRec["state"]["nextLooks"][string] | null>();
  for (const o of outcomes) {
    const line = claimed.find((l) => l.id === o.lineId)!;
    let outcome: string = o.outcome;
    let text: string | undefined;
    if (o.outcome === "approved" && gone.has(line.node_id)) {
      outcome = "not_applied";
      text = NOTE_GONE;
    } else if (o.outcome === "approved") {
      try {
        if (await otherChangeOpen(nestId, line.node_id, Number(line.version ?? 0))) throw new LockedError(NOT_APPLIED);
        if (line.verdict === "retire" || line.verdict === "merge") {
          await archiveNode(nestId, line.node_id, ctx.email, { reason: `Forget rule "${digest.ruleName}": ${line.reason}`.slice(0, 280) });
          if (rule) await record({ nestId, ruleId: rule.id, kind: "retired", userId: ctx.userId, at: now, data: { node_id: line.node_id, title: line.title, reason: line.reason, self_approved: o.selfApproved, request_id: digest.id, verdict: line.verdict } });
          else await record({ nestId, ruleId: null, kind: "retired", userId: ctx.userId, at: now, data: { node_id: line.node_id, title: line.title, reason: line.reason, request_id: digest.id, verdict: line.verdict } });
        } else if (line.verdict === "refresh" && line.proposed_content) {
          text = await applyRefresh(nestId, line.node_id, line.proposed_content, rule ? (await personById(rule.ownerId))?.email ?? ctx.email : ctx.email, line.reason);
        }
      } catch (err) {
        if (err instanceof LockedError || (err as { statusCode?: number }).statusCode === 423 || /awaiting review/i.test((err as Error).message)) {
          text = NOT_APPLIED;
        } else {
          // The digest is already closed: one note's failure must not stop the other lines.
          console.error("[memory] digest line failed", line.node_id, err instanceof Error ? err.message : err);
          text = NOTE_FAILED;
        }
        outcome = "not_applied";
      }
    } else if (o.outcome === "unticked" && rule) {
      // Same as a restore (EX-3.5): the current review_by, so a passed date doesn't make it due again at once.
      looks.set(line.node_id, { nextLook: core.isoDay(new Date(now).getTime() + core.UNTICKED_NEXT_LOOK_DAYS * 86_400_000), reason: "Kept by the reviewer.", keptAt: now, reviewBy: (await noteVersion(nestId, line.node_id))?.reviewBy ?? null });
    } else if (o.outcome === "withdrawn" && rule) {
      looks.set(line.node_id, null);
    }
    line.outcome = outcome;
    if (text) line.outcome_text = text;
    if (rule && outcome !== "withdrawn") {
      await record({ nestId, ruleId: rule.id, kind: "decision", userId: ctx.userId, at: now, data: { node_id: line.node_id, line_id: line.id, approved: o.outcome === "approved", outcome, self_approved: o.selfApproved, request_id: digest.id } });
    }
    result.push({ line_id: line.id, node_id: line.node_id, outcome, ...(text ? { text } : {}) });
  }
  const done = (await getDigest(digest.id))!;
  await closeDigestLines(done, claimed);
  if (rule && looks.size) {
    await changeRule(nestId, rule.id, (r) => {
      for (const [id, look] of looks) {
        if (look) r.state.nextLooks[id] = look;
        else delete r.state.nextLooks[id];
      }
    });
  }
  return { request_id: digest.id, status: "done", outcomes: result };
}

async function closeDigestLines(d: DigestRec, lines: DigestLineRec[]) {
  const { id: _i, nestId: _n, requestedBy: _r, ...rest } = d;
  await getDb().run("UPDATE deletion_requests SET payload_json = ? WHERE id = ?", [JSON.stringify({ ...rest, lines }), d.id]);
}

/**
 * An approved refresh line: the judge's text becomes an ordinary draft, filed
 * by the rule owner, that goes through the nest's normal review (Stage 6b
 * round 3 ruling on S3/S4). Approving the line never publishes it and borrows
 * no one's approval; the reviewer saw the proposed text in full on the line.
 * In a nest without review the update publishes as any other edit there does.
 * Returns the line's outcome text.
 */
async function applyRefresh(nestId: string, nodeId: string, content: string, ownerEmail: string, reason: string): Promise<string> {
  const { updateNode } = await import("../nodes/service.js");
  const res = await updateNode(nestId, nodeId, { content, changeNote: `Refreshed: ${reason}`.slice(0, 200) }, ownerEmail);
  // A nest without review publishes the edit itself, as it does every edit there.
  if (String(res.node.frontmatter?.status) === "published") return REFRESH_PUBLISHED;
  if (!(await getPendingReview(nestId, nodeId))) {
    await submitForReview({ nestId, nodeId, version: res.version, requestedBy: ownerEmail, note: "Refresh from a Forget rule digest" });
  }
  return REFRESH_FILED;
}

const REFRESH_FILED = "Filed as a draft for review";
const REFRESH_PUBLISHED = "Saved as a new version";

/** Someone else's change is open on the note: a pending review, a staged outside edit, or an unreviewed draft. */
async function otherChangeOpen(nestId: string, nodeId: string, judgedVersion: number): Promise<boolean> {
  if (await getPendingReview(nestId, nodeId)) return true;
  const suggestion = await getDb().get("SELECT 1 AS x FROM node_suggestions WHERE nest_id = ? AND node_id = ?", [nestId, nodeId]).catch(() => undefined);
  if (suggestion) return true;
  try {
    const doc = await (await engineCache.get(nestId)).storage.readDocument(nodeId);
    const approved = (await approvedVersions(nestId, nodeId)).get(nodeId);
    // A version past the approved one is a change still open on the note (a pending change).
    return Number(doc.frontmatter?.version ?? 0) > (approved ?? judgedVersion);
  } catch {
    return false;
  }
}

// ─── Filing digests (runs and agent proposals) ──────────────────────────

export interface FiledLine {
  nodeId: string;
  title: string;
  path: string;
  tags: string[];
  verdict: "retire" | "refresh" | "merge";
  reason: string;
  version: number;
  newerNodeId?: string;
  survivorNodeId?: string;
  proposedContent?: string;
}

/** One document_archive request per reviewer (§11.6, §11.7); returns their ids and the first reviewer. */
export async function fileDigests(o: { nestId: string; nestName: string; ownerId: string; rule: RuleRec | null; ruleName: string; requestedBy: string; lines: FiledLine[]; source: "run" | "agent"; runId: string | null; at: string }) {
  if (!o.lines.length) return { ids: [] as string[], reviewers: [] as string[] };
  const routing = await stewardMap(o.nestId);
  const candidates = [...new Set([...Object.values(routing.folders), ...Object.values(routing.tags)])];
  const readers = await readableBy(o.nestId, candidates, o.lines.map((l) => l.nodeId));
  const reviewerOf = (l: FiledLine) => core.resolveReviewer({ path: l.path, tags: l.tags }, routing, o.ownerId, (uid) => readers.get(uid)?.has(l.nodeId) ?? false);
  const coreLines = o.lines.map((l) => ({ ...l, id: `ln_${randomUUID().slice(0, 12)}` }));
  const digests = core.assembleDigest(coreLines as any, (l: any) => reviewerOf(l), o.ruleName);
  const ids: string[] = [];
  for (const d of digests) {
    const lines: DigestLineRec[] = (d.lines as any[]).map((l) => ({
      id: l.id,
      node_id: l.nodeId,
      verdict: l.verdict,
      reason: l.reason,
      version: l.version,
      title: l.title,
      path: l.path,
      tags: l.tags,
      newer_node_id: l.newerNodeId ?? null,
      survivor_node_id: l.survivorNodeId ?? null,
      proposed_content: l.proposedContent ?? null,
    }));
    const first = lines[0];
    ids.push(
      await insertDigest({
        nestId: o.nestId,
        ruleId: o.rule?.id ?? null,
        ruleName: o.ruleName,
        reviewerId: d.reviewerId,
        routedAs: routedAs({ path: first.path, tags: first.tags }, d.reviewerId, routing, o.ownerId, o.nestName),
        requestedBy: o.requestedBy,
        filedAt: o.at,
        source: o.source,
        runId: o.runId,
        lines,
      }),
    );
  }
  return { ids, reviewers: digests.map((d) => d.reviewerId) };
}

/** Node ids on an open digest line of any rule (one open line per note, §11.2 rule 4). */
export async function openLineNodeIds(nestId: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const d of await listDigests({ nestId, status: "pending" })) for (const l of d.lines) out.add(l.node_id);
  return out;
}

/** propose_retire / propose_merge outside a run: a 1-line digest, 1 line of the budget (§12.4). */
export async function proposeLine(nestId: string, caller: Caller, p: { kind: "retire" | "merge"; nodeId: unknown; reason: unknown; newerNodeId?: unknown; intoNodeId?: unknown }) {
  const ctx = await gate(nestId, caller, "run");
  if (typeof p.nodeId !== "string" || !p.nodeId) throw new MemoryError(422, "invalid_request", "node_id is required.");
  const reason = typeof p.reason === "string" ? p.reason.trim().slice(0, 280) : "";
  if (!reason) throw new MemoryError(422, "invalid_request", "reason is required.");
  const now = nowIso();
  const s = await getSettings(nestId);
  const used = await usedThisWeek(nestId, now);
  if (used >= s.weeklyBudget) {
    throw new MemoryError(409, "review_budget_used", `Review budget used until ${core.dayDate(core.weekResets(now))}.`, { resets_at: core.weekResets(now) });
  }
  const note = (await loadNotes(nestId, ctx.userId)).find((n) => n.meta.id === p.nodeId);
  if (!note || note.meta.archived) throw new MemoryError(404, "not_found", "Note not found.");
  const into = p.kind === "merge" ? (await loadNotes(nestId, ctx.userId)).find((n) => n.meta.id === p.intoNodeId) : null;
  if (p.kind === "merge" && (!into || into.meta.archived || into.meta.id === note.meta.id)) throw new MemoryError(422, "invalid_request", "into_node_id must be another readable note.");
  if ((await openLineNodeIds(nestId)).has(note.meta.id)) throw new MemoryError(409, "already_proposed", "That note is already on an open digest.");
  const nest = (await nestRow(nestId))!;
  const { ids } = await fileDigests({
    nestId,
    nestName: nest.name,
    ownerId: nest.ownerId,
    rule: null,
    ruleName: "Agent proposals",
    requestedBy: ctx.email,
    source: "agent",
    runId: null,
    at: now,
    lines: [
      {
        nodeId: note.meta.id,
        title: note.meta.title,
        path: note.meta.path,
        tags: note.meta.tags,
        verdict: p.kind,
        reason,
        version: note.meta.version,
        ...(p.kind === "retire" && typeof p.newerNodeId === "string" ? { newerNodeId: p.newerNodeId } : {}),
        ...(into ? { survivorNodeId: into.meta.id } : {}),
      },
    ],
  });
  await addEvent({ nestId, kind: "lines", userId: ctx.userId, at: now, data: { lines: 1, request_id: ids[0] } });
  return { request_id: ids[0], node_id: note.meta.id, verdict: p.kind };
}

// ─── Control room (§12.2, story 4) ──────────────────────────────────────

export async function controlRoom(caller: Caller, q: { filter?: string; page?: string; page_size?: string }) {
  if (!caller.userId) throw new MemoryError(401, "unauthenticated", "Sign in or send an API key.");
  const message = "Control room is for superadmins. You can see this nest's rules in Setup › Memory.";
  if (!caller.session || !(await isServerAdminUserId(caller.userId))) throw new MemoryError(403, "superadmin_only", message);
  const now = nowIso();
  const month = core.monthStart(now);
  const nests = (await getDb().all("SELECT id, name, user_id, visibility FROM nests ORDER BY name, id")) as Array<{ id: string; name: string; user_id: string; visibility: string | null }>;
  const rows: any[] = [];
  for (const n of nests) {
    const { role } = await memberRole(n.id, caller.userId);
    const member = role !== "none";
    const me = (await personById(caller.userId))!;
    const ctx: Ctx = { nestId: n.id, nestName: n.name, ownerId: n.user_id, userId: me.id, email: me.email, name: me.name, role, manager: false };
    const rules = await listRules(n.id);
    const forget = rules.length ? await forgetRows(ctx, rules, now) : [];
    const learn = await learnRows(ctx, now, { metadataOnly: !member });
    if (!forget.length && !learn.length) continue;
    const decisions = await events({ nestId: n.id, kinds: ["decision"], since: month });
    const latest = member ? await listDigests({ nestId: n.id }) : [];
    for (const r of [...learn, ...forget]) {
      const decidedRows = decisions.filter((d) => d.ruleId === r.id);
      const row: Record<string, unknown> = {
        nest_id: n.id,
        nest: n.name,
        rule_id: r.id,
        rule: r.name,
        name: r.name,
        kind: r.kind,
        type: r.type ?? "forget",
        owner: r.owner?.name ?? null,
        state: r.state === "cap_reached" ? "cap_reached" : r.state,
        state_lines: r.kind === "forget" ? r.state_lines.filter((l: string) => !l.includes("Source:")) : [],
        last_run: r.last_run,
        next_run: r.next_run,
        proposals_this_month: r.proposals_this_month,
        approved_display: r.approved_display,
        cost_this_month_usd: r.cost_this_month_usd,
        backlog: r.kind === "forget" ? r.backlog : null,
        backlog_display: r.kind === "forget" ? r.backlog_display : "–",
        approved_this_month: decidedRows.filter((d) => d.data.approved).length,
        decided_this_month: decidedRows.length,
        // Grouping for a nest the superadmin isn't in (EX-4.2): "<Nest> · Private · metadata only", one "Ask <owner> for access".
        member,
        metadata_only: !member,
        nest_visibility: n.visibility ?? "private",
        nest_owner: (await personById(n.user_id))?.name ?? null,
      };
      if (member) {
        const digest = latest.filter((d) => d.ruleId === r.id).at(-1);
        row.reason = digest ? digest.lines.map((l) => l.reason).slice(0, 5).join(" · ") : null;
        row.open_url = `/nest/${n.id}/setup/memory${r.kind === "forget" ? `/${r.id}` : ""}`;
        if (r.kind === "learn" && r.source_nest_name) row.source_nest_name = r.source_nest_name;
      }
      rows.push(row);
    }
  }
  const filter = q.filter ?? "all";
  const ATTENTION = new Set(["auto_paused", "failed", "paused", "cap_reached"]);
  const filtered = rows.filter((r) => filter === "all" || (filter === "learn" && r.kind === "learn") || (filter === "forget" && r.kind === "forget") || (filter === "attention" && ATTENTION.has(r.state)));
  const sum = core.summarizeControlRoom(filtered as any, new Set(nests.map((n) => n.id).filter((id) => filtered.some((r) => r.nest_id === id))));
  const size = Math.min(100, Math.max(1, Number(q.page_size) || 25));
  const page = Math.max(1, Number(q.page) || 1);
  const label = filter === "all" ? `All ${filtered.length} rules` : `${filter === "attention" ? "Needs attention" : filter === "learn" ? "Learn" : "Forget"} · ${filtered.length}`;
  return {
    strip: {
      ...sum,
      label,
      cost_text: `Memory AI cost this month ${core.money(sum.costThisMonth)}`,
      approved_text: sum.decidedThisMonth ? `${sum.approvedRate}% · ${sum.approvedThisMonth} of ${sum.decidedThisMonth}` : "0% · 0 of 0",
    },
    total: filtered.length,
    page,
    page_size: size,
    showing: filtered.length ? `Showing ${(page - 1) * size + 1}–${Math.min(filtered.length, page * size)} of ${filtered.length} rules` : "No Learn or Forget rules in any nest yet. Nest owners add them in Setup › Memory.",
    rows: filtered.slice((page - 1) * size, page * size),
  };
}

/** Retired notes of one rule, or of every rule of the nest (MCP list_retired). */
export async function retiredList(nestId: string, ruleId: string | null, caller: Caller) {
  if (ruleId) return ruleRetired(nestId, ruleId, caller);
  await gate(nestId, caller, "read");
  const out = [];
  for (const rule of await listRules(nestId, { removed: true })) out.push(...(await ruleRetired(nestId, rule.id, caller)).retired.map((r) => ({ ...r, rule_id: rule.id, rule_name: rule.name })));
  return { retired: out };
}

/** A new note proposed as a draft for review, with its review_by date (MCP context_propose_new). */
export async function proposeNewNote(nestId: string, caller: Caller, args: Record<string, unknown>) {
  const ctx = await gate(nestId, caller, "run");
  const title = typeof args.title === "string" ? args.title.trim().slice(0, 200) : "";
  const content = typeof args.content === "string" ? args.content : "";
  if (!title || !content) throw new MemoryError(422, "invalid_request", "title and content are required.");
  let reviewBy: string | null = null;
  if (args.review_by !== undefined && args.review_by !== null && args.review_by !== "") {
    reviewBy = core.resolveReviewBy(String(args.review_by), core.isoDay(nowIso()));
    if (!reviewBy) throw new MemoryError(422, "invalid_request", "review_by must be a date (YYYY-MM-DD).", { field: "review_by" });
  }
  const noField = !!reviewBy && !(await hasReviewByField(nestId));
  if (noField) reviewBy = null;
  const folder = typeof args.folder === "string" ? args.folder.replace(/^\/+|\/+$/g, "").replace(/^nodes\//, "") : "";
  const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === "string").slice(0, 10) : undefined;
  const { createNode } = await import("../nodes/service.js");
  const created = await createNode(
    nestId,
    { title, content, ...(folder ? { folder } : {}), ...(tags?.length ? { tags } : {}), ...(reviewBy ? { fields: { review_by: reviewBy } } : {}) },
    ctx.email,
    { alwaysDraft: true, creatorReviews: false },
  );
  if (!(await getPendingReview(nestId, created.node.id))) {
    await submitForReview({ nestId, nodeId: created.node.id, version: created.version, requestedBy: ctx.email, note: typeof args.note === "string" ? args.note.slice(0, 2000) : "Proposed by an agent." });
  }
  return { node_id: created.node.id, review_by: reviewBy, status: "in_review", ...(noField ? { note: "review_by was not saved: this nest has no review_by field." } : {}) };
}

// ─── Hootie's Confirm card for a rule ───────────────────────────────────

/** What a rule draft would do, as the Confirm card lines (EX-2b.1, EX-2b.9). Gated like create: owners and admins. */
export async function ruleCard(nestId: string, caller: Caller, body: { name?: unknown; config?: unknown; rule_id?: unknown }) {
  const ctx = await gate(nestId, caller, "manage");
  const now = nowIso();
  const rule = typeof body.rule_id === "string" ? await getRule(nestId, body.rule_id) : null;
  const config = body.config === undefined && rule ? rule.config : parseConfig(body.config);
  const name = body.name === undefined && rule ? rule.name : parseName(body.name);
  // The notes the rule's owner can read (the person setting it up), as a run sees them (S6).
  const notes = (await loadNotes(nestId, rule?.ownerId ?? ctx.userId)).map((n) => n.meta);
  const { candidates } = core.selectCandidates(notes, config, { epoch: 0, nextLooks: {} }, await openLineNodeIds(nestId), now);
  const routing = await stewardMap(nestId);
  const owner = (await personById(ctx.ownerId))?.name ?? "the owner";
  const reviewer = config.scope.folders.length
    ? (
        await Promise.all(
          config.scope.folders.map(async (f) => {
            const id = core.resolveReviewer({ path: f, tags: [] }, routing, ctx.ownerId, () => true);
            const who = (await personById(id))?.name ?? owner;
            return id === ctx.ownerId && !routing.folders[f] ? `${who}, owner of ${ctx.nestName}` : `${who}, steward of ${f}`;
          }),
        )
      ).join("; ")
    : `The steward of each note's folder, falling back to ${owner}`;
  const s = await settingsView(ctx, now);
  const lines = {
    name,
    looks_at: core.scopeLabel(config),
    due_when: core.dueLabel(config),
    prompt: config.prompt,
    cadence: `${core.cadenceLabel(config.cadence)} · First run ${core.dayLongDate(core.nextSlot(config.cadence, now))}`,
    matches: `${candidates.length} match`,
    reviewer,
    budget: `Uses the nest review budget: ${s.weekly_review_budget} a week · ${s.left_this_week} left`,
  };
  return { ctx, config, name, lines };
}

// ─── The digest pane (My Work) ──────────────────────────────────────────

/** The caller's open Forget digests, across nests: what My Work's digest pane lists. */
export async function myDigests(caller: Caller) {
  if (!caller.userId) throw new MemoryError(401, "unauthenticated", "Sign in to see your Forget digests.");
  const out = [];
  for (const d of await digestsWaitingOn(caller.userId, caller.nestScope ? [caller.nestScope] : undefined)) {
    out.push({ ...(await digestView(d, caller.userId)), nest_name: (await nestRow(d.nestId))?.name ?? null });
  }
  return { requests: out };
}

/** One digest, for its reviewer or the nest's owners and admins. */
export async function digestDetail(nestId: string, requestId: string, caller: Caller) {
  const ctx = await gate(nestId, caller, "read");
  const stored = await getDigest(requestId);
  const d = stored && (await reviewerNow(stored));
  if (!d || d.nestId !== nestId || (!ctx.manager && d.reviewerId !== ctx.userId)) throw new MemoryError(404, "not_found", "Digest not found.");
  return { request: await digestView(d, ctx.userId) };
}
