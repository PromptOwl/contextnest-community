/**
 * Memory rules — the run (§11.4) and the preview (§11.5).
 *
 * The only place Memory calls the model. One judge call per note through the
 * metacognition model seam (`createTurn`); the judge may use six read-or-propose
 * tools and nothing else. Before a note is judged the run checks an upper bound
 * of its first call, and before EVERY call (a note can take up to MAX_TURNS) it
 * reserves that call's upper bound against the cap, shared by every run and
 * preview of the nest (spend.ts), so the cap is never passed (S1, S2).
 * Lines go to reviewers as digests (service.fileDigests); a person decides each.
 */
import { teamCredential } from "../shared/team-credential.js";
import { createTurn, estimateCostUsd } from "../metacognition/model.js";
import { hootieModel, resolveGatewayModel, resolveModelCredential, type ModelCredential } from "../shared/model-credential.js";
import { storedEnvValues } from "../workflow/env-routes.js";
import * as core from "./core.js";
import {
  activeForgetCount,
  autoPauseOf,
  capState,
  fileDigests,
  gate,
  loadNotes,
  MemoryError,
  openLineNodeIds,
  personById,
  runNowUsed,
  syncApproval,
  usedThisWeek,
  type Caller,
  type FiledLine,
  type NestNote,
} from "./service.js";
import { addEvent, changeRule, getRule, getSettings, nowIso, putSettings, releaseRunLock, takeRunLock, type RuleRec, type RuleState } from "./store.js";
import { getDb } from "../db/client.js";
import { isNestArchived } from "../shared/access.js";
import { CapReached, SpendSession } from "./spend.js";

export const JUDGE_TOOLS = [
  { name: "search_nest", description: "Search the nest's notes by text. Returns ids and titles.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "list_nodes", description: "List notes in a folder. Returns ids and titles.", input_schema: { type: "object", properties: { folder: { type: "string" } } } },
  { name: "read_node", description: "Read one note's text (first 4000 characters).", input_schema: { type: "object", properties: { node_id: { type: "string" } }, required: ["node_id"] } },
  {
    name: "propose_edit",
    description: "Propose refreshed text for the note being judged (a refresh verdict).",
    input_schema: { type: "object", properties: { content: { type: "string" }, reason: { type: "string" } }, required: ["content", "reason"] },
  },
  {
    name: "propose_retire",
    description: "Propose retiring the note being judged; name the newer note that replaces it, if any.",
    input_schema: { type: "object", properties: { reason: { type: "string" }, newer_node_id: { type: "string" } }, required: ["reason"] },
  },
  {
    name: "propose_merge",
    description: "Propose merging the note being judged into another note, which stays.",
    input_schema: { type: "object", properties: { reason: { type: "string" }, into_node_id: { type: "string" } }, required: ["reason", "into_node_id"] },
  },
] as const;

const MAX_TURNS = 4;
const OVERHEAD_CHARS = 2400;

interface Judge {
  credential: ModelCredential;
  model: string;
  price: core.ModelPrice;
}

async function judgeModel(nestId: string, userId: string): Promise<Judge> {
  const credential = await teamCredential({ userId }) ?? resolveModelCredential(await storedEnvValues(nestId));
  if (!credential) throw new MemoryError(409, "no_model", "No model is configured for this nest. Add a model key in Settings.");
  const picked = hootieModel(credential);
  const model = credential.source === "promptowl" ? await resolveGatewayModel(credential, picked) : picked;
  const unit = estimateCostUsd(model, { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) ?? 3;
  const out = estimateCostUsd(model, { input_tokens: 0, output_tokens: 1_000_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) ?? 15;
  return { credential, model, price: { input: unit, output: out } };
}

const callCost = (j: Judge, usage: Record<string, number | null | undefined> | undefined) =>
  estimateCostUsd(j.model, {
    input_tokens: Number(usage?.input_tokens ?? 0),
    output_tokens: Number(usage?.output_tokens ?? 0),
    cache_read_input_tokens: Number(usage?.cache_read_input_tokens ?? 0),
    cache_creation_input_tokens: Number(usage?.cache_creation_input_tokens ?? 0),
  }) ?? 0;

/** Notes that link to the candidate (by id or [[title]]), newest first. */
function linkingNotes(candidate: NestNote, notes: NestNote[]): core.NoteFull[] {
  const id = candidate.meta.id;
  const title = candidate.meta.title;
  return notes
    .filter((n) => n.meta.id !== id && !n.meta.archived && (n.full.body.includes(id) || n.full.body.includes(`[[${title}]]`)))
    .map((n) => n.full);
}

/** A model error on some turn. `cost`/`calls`: what this note's turns spent before it, the failed call counted. */
export class JudgeFailed extends Error {
  constructor(
    message: string,
    readonly cost = 0,
    readonly calls = 0,
  ) {
    super(message);
  }
}

/** What a judge error says this note already spent (R2-S1): recorded whether the note got a verdict or not. */
const spentBy = (err: unknown) => (err instanceof CapReached || err instanceof JudgeFailed ? { cost: err.cost, calls: err.calls } : { cost: 0, calls: 1 });

/** One note, judged: the verdict and what it cost. Throws JudgeFailed on a model error. */
const TOOLS_CHARS = JSON.stringify(JUDGE_TOOLS).length;

async function judgeNote(j: Judge, candidate: NestNote, notes: NestNote[], rule: core.ForgetRuleConfig, spend: SpendSession): Promise<{ verdict: core.Verdict; cost: number; calls: number }> {
  const req = core.buildJudgeRequest(candidate.full, linkingNotes(candidate, notes), rule.prompt);
  const messages: any[] = [{ role: "user", content: `${req.instruction}\n\n${req.data}` }];
  let cost = 0;
  let calls = 0;
  let proposed: core.Verdict | null = null;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    // This call's upper bound, from what it really sends: the system text, the tools and the conversation so far.
    const maxOut = rule.max_output_tokens ?? core.DEFAULT_MAX_OUTPUT_TOKENS;
    const estimate = core.estimateJudgeCost(req.system.length + TOOLS_CHARS + JSON.stringify(messages).length, maxOut, j.price);
    if (!(await spend.reserve(estimate))) throw new CapReached(cost, calls);
    let res;
    try {
      calls++;
      res = await createTurn({
        credential: j.credential,
        request: { model: j.model, system: req.system, messages, tools: JUDGE_TOOLS as any, max_tokens: rule.max_output_tokens ?? core.DEFAULT_MAX_OUTPUT_TOKENS },
      });
    } catch (err) {
      spend.settle(estimate, 0);
      throw new JudgeFailed((err as Error).message || "model error", cost, calls);
    }
    const actual = callCost(j, res.usage as any);
    spend.settle(estimate, actual);
    cost += actual;
    const content = (res.content ?? []) as any[];
    const uses = content.filter((b) => b?.type === "tool_use");
    if (!uses.length) {
      const text = content.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n");
      if (proposed) return { verdict: onlyKnown(proposed, candidate, notes), cost, calls };
      const v = core.parseVerdict(text);
      return { verdict: "error" in v ? { verdict: "keep", reason: "No clear verdict; looked at again later." } : onlyKnown(v, candidate, notes), cost, calls };
    }
    messages.push({ role: "assistant", content });
    const results = [];
    for (const u of uses) {
      const out = runJudgeTool(u.name, u.input ?? {}, candidate, notes);
      if (out.verdict) proposed = out.verdict;
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out.result) });
    }
    messages.push({ role: "user", content: results });
  }
  return { verdict: proposed ? onlyKnown(proposed, candidate, notes) : { verdict: "keep", reason: "No clear verdict; looked at again later." }, cost, calls };
}

/**
 * The newer or surviving note a verdict names must be one of the notes this
 * run could read (the rule owner's live list), never the judged note itself
 * (R2-S2): a judge, or text in a note, can't point a digest at anything else.
 * A retire keeps its verdict without the link; a merge into an unknown note is no merge.
 */
function onlyKnown(v: core.Verdict, candidate: NestNote, notes: NestNote[]): core.Verdict {
  const known = (id: string | undefined) => !!id && id !== candidate.meta.id && notes.some((n) => n.meta.id === id && !n.meta.archived);
  if (v.verdict === "retire" && v.newerNodeId && !known(v.newerNodeId)) {
    const { newerNodeId: _drop, ...rest } = v;
    void _drop;
    return rest;
  }
  if (v.verdict === "merge" && !known(v.survivorNodeId)) return { verdict: "keep", reason: "Proposed a merge into a note this rule can't read; looked at again later." };
  return v;
}

const reason280 = (s: unknown) => String(s ?? "").trim().slice(0, 280) || "No reason given.";

function runJudgeTool(name: string, input: any, candidate: NestNote, notes: NestNote[]): { result: unknown; verdict?: core.Verdict } {
  const live = notes.filter((n) => !n.meta.archived);
  switch (name) {
    case "search_nest": {
      const q = String(input.query ?? "").toLowerCase();
      return { result: live.filter((n) => q && (n.meta.title.toLowerCase().includes(q) || n.full.body.toLowerCase().includes(q))).slice(0, 10).map((n) => ({ id: n.meta.id, title: n.meta.title })) };
    }
    case "list_nodes": {
      const f = String(input.folder ?? "/");
      return { result: live.filter((n) => core.inScope(n.meta, { folders: [f.startsWith("/") ? f : `/${f}`], tags: [] })).slice(0, 50).map((n) => ({ id: n.meta.id, title: n.meta.title })) };
    }
    case "read_node": {
      const n = live.find((x) => x.meta.id === input.node_id);
      return { result: n ? { id: n.meta.id, title: n.meta.title, body: n.full.body.slice(0, 4000) } : { error: "not_found" } };
    }
    case "propose_edit":
      return { result: { ok: true }, verdict: { verdict: "refresh", reason: reason280(input.reason), proposedContent: String(input.content ?? "") } };
    case "propose_retire":
      return { result: { ok: true }, verdict: { verdict: "retire", reason: reason280(input.reason), ...(input.newer_node_id ? { newerNodeId: String(input.newer_node_id) } : {}) } };
    case "propose_merge":
      return { result: { ok: true }, verdict: { verdict: "merge", reason: reason280(input.reason), survivorNodeId: String(input.into_node_id ?? "") } };
    default:
      void candidate;
      return { result: { error: "unknown_tool", message: `${name} is not a tool here. Tools: ${JUDGE_TOOLS.map((t) => t.name).join(", ")}.` } };
  }
}

const usd = (n: number) => (n === 0 ? "$0" : core.money(n));
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface RunResult {
  run_id: string;
  rule_id: string;
  status: string;
  due: number;
  judged: number;
  lines: number;
  auto_retired: number;
  model_calls: number;
  cost_usd: number;
  backlog: number;
  request_ids: string[];
  text: string;
  message: string;
}

/**
 * Run a rule now (a person, Run now) or at its scheduled time (caller null).
 * A scheduled run that cannot spend records why; Run now answers 409 instead.
 */
export async function runRule(nestId: string, ruleId: string, caller: Caller | null, slot?: string): Promise<RunResult> {
  const ctx = caller ? await gate(nestId, caller, "run") : null;
  const rule = await getRule(nestId, ruleId);
  if (!rule || rule.removedAt) throw new MemoryError(404, "not_found", "Rule not found.");
  const now = nowIso();
  if (await isNestArchived(nestId)) throw new MemoryError(409, "nest_archived", "This nest is archived. Its rules don't run.");
  const trigger = caller ? "run_now" : "schedule";
  if ((await syncApproval(rule, now)).inReview) throw new MemoryError(409, "rule_in_review", "In review · Runs after approval");
  if (caller) {
    if (rule.state.paused) throw new MemoryError(409, "rule_paused", "This rule is paused. Resume it to run.");
    if (await autoPauseOf(rule, now)) throw new MemoryError(409, "rule_auto_paused", "This rule paused itself: review its open digest first.");
    const cap = await capState(nestId, now);
    if (cap.hit) throw new MemoryError(409, "cap_reached", `Monthly cap reached (${core.money(cap.spent)} of ${core.money(cap.cap)}). No model calls until ${core.shortDate(core.nextMonthStart(now))} or a higher cap.`);
  }
  if (!(await takeRunLock(rule.id, now))) throw new MemoryError(409, "already_running", "This rule is already running. Wait for it to finish.");
  const spend = new SpendSession(nestId, now);
  try {
    // The rule as it stands under the lock: a run that finished just before
    // (another tick, another replica) has saved its state, so a slot never
    // runs twice and no stale copy is saved over newer state.
    const locked = await getRule(nestId, ruleId);
    if (!locked || locked.removedAt) throw new MemoryError(404, "not_found", "Rule not found.");
    if (trigger === "schedule" && slot && locked.state.lastSlot && Date.parse(locked.state.lastSlot) >= Date.parse(slot)) {
      throw new MemoryError(409, "slot_already_run", "This rule already ran for this time.");
    }
    return await runLocked(locked, ctx, trigger, now, spend, slot);
  } finally {
    // Its cost is recorded with the run (or nothing was spent): the nest stops holding it.
    spend.close();
    await releaseRunLock(rule.id);
  }
}

/**
 * What a run may still do, asked again as it goes: people change rules and
 * archive nests while the model works.
 *   drop  the rule was removed, or no longer looks at the same notes: file nothing
 *   hold  the nest is archived: keep the verdicts for the next run
 *   ask   paused, or Approve always is off: a reviewer decides its retires
 *   go    nothing changed
 */
async function runStanding(rule: RuleRec): Promise<"drop" | "hold" | "ask" | "go"> {
  const now = await getRule(rule.nestId, rule.id);
  if (!now || now.removedAt || now.state.epoch !== rule.state.epoch) return "drop";
  if (await isNestArchived(rule.nestId)) return "hold";
  return now.state.paused || !now.state.autopilot?.on ? "ask" : "go";
}

async function runLocked(rule: RuleRec, ctx: Awaited<ReturnType<typeof gate>> | null, trigger: "run_now" | "schedule", now: string, spend: SpendSession, slot?: string): Promise<RunResult> {
  const nestId = rule.nestId;
  const settings = await getSettings(nestId);
  // Only what the rule's owner can read: candidates, the judge's search and read tools, linked notes (§11.2 rule 6, S6).
  const notes = await loadNotes(nestId, rule.ownerId);
  const open = await openLineNodeIds(nestId);
  const { candidates } = core.selectCandidates(notes.map((n) => n.meta), rule.config, rule.state, open, now);
  const due = candidates.length;
  const used = await usedThisWeek(nestId, now);
  const runNow = await runNowUsed(nestId, rule.id, now);
  const k = await activeForgetCount(nestId, now);
  const autopilot = !!rule.state.autopilot?.on;
  const alloc = core.allocateBudget({
    weeklyBudget: settings.weeklyBudget,
    usedThisWeek: used,
    trigger,
    activeForgetRules: k,
    runNowUsedThisWeek: runNow,
    autopilot,
    due: due + rule.state.held.length,
    // Owners and admins skip the per-rule Run-now share, never the nest budget or the cost cap (core.allocateBudget, EX-3.1 deviation).
    shareExempt: !!ctx?.manager,
  });
  const resets = core.weekResets(now);
  if (alloc.refusal && trigger === "run_now") {
    if (alloc.refusal === "review_budget_used") {
      throw new MemoryError(409, "review_budget_used", `Review budget used until ${core.dayDate(resets)}. Scheduled runs wait at $0.`, { resets_at: resets });
    }
    const share = core.runNowShare(settings.weeklyBudget, k);
    throw new MemoryError(409, "run_now_share_used", `This rule's Run now share is used until ${core.dayDate(resets)} (${Math.min(runNow, share)} of ${share}). Scheduled runs continue.`, { resets_at: resets });
  }
  const byId = new Map(notes.map((n) => [n.meta.id, n]));
  const versions: Record<string, number> = {};
  for (const n of notes) if (!n.meta.archived && !open.has(n.meta.id)) versions[n.meta.id] = n.meta.version; // on an open digest: a held verdict on it is dropped
  const plan = core.planRun(candidates, rule.state.held, versions, alloc);
  const judge = alloc.refusal || !plan.toJudge.length ? null : await judgeModel(nestId, ctx?.userId ?? rule.ownerId);

  let status: "ok" | "quiet" | "budget" | "cap" | "failed" = due === 0 && !plan.sendHeld.length ? "quiet" : "ok";
  if (alloc.refusal) status = "budget";
  const lines: FiledLine[] = plan.sendHeld.map((h) => {
    const n = byId.get(h.nodeId)!;
    return { nodeId: h.nodeId, title: n.meta.title, path: n.meta.path, tags: n.meta.tags, verdict: h.verdict as FiledLine["verdict"], reason: h.reason, version: h.version, newerNodeId: h.newerNodeId, survivorNodeId: h.survivorNodeId, proposedContent: h.proposedContent };
  });
  let judged = 0;
  let calls = 0;
  let cost = 0;
  let error: string | null = null;
  const newHeld: core.HeldVerdict[] = [];
  const newLooks: RuleState["nextLooks"] = {};
  const autoRetire: FiledLine[] = [];
  const linesAllowed = alloc.linesAllowed;
  for (const c of plan.toJudge) {
    if (!judge) break;
    if (!autopilot && lines.length >= linesAllowed) break;
    if (["drop", "hold"].includes(await runStanding(rule))) break;
    const note = byId.get(c.nodeId)!;
    const estimate = core.estimateJudgeCost(note.full.body.length + note.full.title.length + rule.config.prompt.length + OVERHEAD_CHARS, rule.config.max_output_tokens ?? core.DEFAULT_MAX_OUTPUT_TOKENS, judge.price);
    if (!(await spend.fits(estimate))) {
      status = "cap";
      break;
    }
    let verdict: core.Verdict;
    try {
      const out = await judgeNote(judge, note, notes, rule.config, spend);
      verdict = out.verdict;
      cost += out.cost;
      calls += out.calls;
    } catch (err) {
      // The turns that already ran were paid for: count them before stopping.
      const spent = spentBy(err);
      cost += spent.cost;
      calls += spent.calls;
      if (err instanceof CapReached) {
        // A later turn of this note would pass the cap: it gets no verdict and waits.
        status = "cap";
        break;
      }
      status = "failed";
      error = "model error";
      void err;
      break;
    }
    judged++;
    if (verdict.verdict === "keep") {
      newLooks[note.meta.id] = { nextLook: core.nextLookDate(core.isoDay(now), rule.config.keep_days ?? core.DEFAULT_KEEP_DAYS, verdict.nextLook), reason: verdict.reason, keptAt: now, reviewBy: note.meta.reviewBy };
      continue;
    }
    const line: FiledLine = {
      nodeId: note.meta.id,
      title: note.meta.title,
      path: note.meta.path,
      tags: note.meta.tags,
      verdict: verdict.verdict,
      reason: verdict.reason,
      version: note.meta.version,
      ...(verdict.newerNodeId ? { newerNodeId: verdict.newerNodeId } : {}),
      ...(verdict.survivorNodeId ? { survivorNodeId: verdict.survivorNodeId } : {}),
      ...(verdict.proposedContent ? { proposedContent: verdict.proposedContent } : {}),
    };
    if (autopilot && verdict.verdict === "retire") autoRetire.push(line);
    else lines.push(line);
  }
  if (status === "cap") {
    const s = await getSettings(nestId);
    await putSettings(nestId, { ...s, capHitAt: now });
  }
  cost = round4(cost);

  const standing = await runStanding(rule);
  if (standing === "hold") newHeld.push(...[...lines, ...autoRetire].map(heldOf));
  if (standing === "hold" || standing === "drop") {
    lines.length = 0;
    autoRetire.length = 0;
  }

  // A failed run files nothing: its verdicts are held for the next run (§11.4 step 9).
  let filed = { ids: [] as string[], reviewers: [] as string[] };
  let autoRetired = 0;
  if (status === "failed") {
    for (const l of [...lines, ...autoRetire]) newHeld.push(heldOf(l));
    lines.length = 0;
  } else {
    const nest = (await getDb().get("SELECT name, user_id FROM nests WHERE id = ?", [nestId])) as { name: string; user_id: string };
    filed = await fileDigests({ nestId, nestName: nest.name, ownerId: nest.user_id, rule, ruleName: rule.name, requestedBy: ctx?.email ?? (await personById(rule.ownerId))?.email ?? "memory", lines, source: "run", runId: null, at: now });
    const auto = await applyAutopilot(rule, autoRetire, now);
    autoRetired = auto.archived;
    newHeld.push(...auto.held.map(heldOf));
  }
  const sentHeld = new Set(plan.sendHeld.map((h) => h.nodeId));
  const saved = await changeRule(nestId, rule.id, (r) => {
    r.state.held = r.state.held.filter((h) => !sentHeld.has(h.nodeId) && !plan.dropHeld.includes(h.nodeId));
    // An edit of what the rule looks at restarted its state: this run's verdicts belong to the old one.
    if (r.state.epoch === rule.state.epoch) {
      r.state.held.push(...newHeld);
      Object.assign(r.state.nextLooks, newLooks);
    }
    if (trigger === "schedule") r.state.lastSlot = slot ?? now;
  });

  const backlog = Math.max(0, due - judged - (status === "failed" ? 0 : 0));
  const reviewers = [...new Set(filed.reviewers)];
  const reviewerName = reviewers.length === 1 ? (await personById(reviewers[0]))?.name ?? null : reviewers.length ? `${reviewers.length} reviewers` : null;
  const text = runText({ status, due, judged, lines: lines.length, reviewerName, cost, backlog, held: saved.state.held.length });
  const runId = await addEvent({
    nestId,
    ruleId: rule.id,
    kind: "run",
    at: now,
    userId: ctx?.userId ?? null,
    data: { trigger, status, due, judged, lines: lines.length, reviewer: reviewers[0] ?? null, cost_usd: cost, model_calls: calls, auto_retired: autoRetired, backlog, error, text, request_ids: filed.ids },
  });
  return { run_id: runId, rule_id: rule.id, status, due, judged, lines: lines.length, auto_retired: autoRetired, model_calls: calls, cost_usd: cost, backlog, request_ids: filed.ids, text, message: text };
}

const heldOf = (l: FiledLine): core.HeldVerdict => ({ nodeId: l.nodeId, version: l.version, verdict: l.verdict, reason: l.reason, newerNodeId: l.newerNodeId, survivorNodeId: l.survivorNodeId, proposedContent: l.proposedContent });

function runText(r: { status: string; due: number; judged: number; lines: number; reviewerName: string | null; cost: number; backlog: number; held: number }): string {
  if (r.status === "budget") return "Review budget used · all wait at $0";
  if (r.status === "quiet") return "0 due · $0 · no model called";
  if (r.status === "failed") return `Failed · model error · ${r.held} verdicts saved; they go out with the next run`;
  const waiting = r.backlog ? ` · ${r.backlog} waiting at $0` : "";
  const cap = r.status === "cap" ? " · stopped at the monthly cap" : "";
  if (!r.lines) return `${r.judged} judged · nothing to review · ${usd(r.cost)}${waiting}${cap}`;
  return `${r.lines} ${r.lines === 1 ? "line" : "lines"} sent to ${r.reviewerName ?? "the reviewers"}${waiting}${cap}`;
}

/** Approve always: retires are archived at once, recorded as decided by Approve always (§11.9). `held`: what a change to the rule stopped. */
async function applyAutopilot(rule: RuleRec, lines: FiledLine[], now: string): Promise<{ archived: number; held: FiledLine[] }> {
  if (!lines.length) return { archived: 0, held: [] };
  const { archiveNode } = await import("../nodes/service.js");
  const owner = await personById(rule.ownerId);
  let n = 0;
  for (const [i, l] of lines.entries()) {
    const standing = await runStanding(rule);
    if (standing !== "go") return { archived: n, held: standing === "drop" ? [] : lines.slice(i) };
    try {
      await archiveNode(rule.nestId, l.nodeId, owner?.email ?? "memory", { reason: `Forget rule "${rule.name}" (Approve always): ${l.reason}`.slice(0, 280) });
    } catch (err) {
      console.error("[memory] autopilot archive failed", l.nodeId, err instanceof Error ? err.message : err);
      continue;
    }
    await addEvent({ nestId: rule.nestId, ruleId: rule.id, kind: "retired", userId: core.APPROVE_ALWAYS, at: now, data: { node_id: l.nodeId, title: l.title, reason: l.reason, verdict: "retire" } });
    n++;
  }
  return { archived: n, held: [] };
}

// ─── Preview (§11.5) ────────────────────────────────────────────────────

/** One sample verdict as the preview shows it; a retire or merge links the note it names (EX-2a.6). */
function sampleOf(note: NestNote, v: core.Verdict, byId?: Map<string, NestNote>) {
  const other = v.verdict === "retire" ? v.newerNodeId : v.verdict === "merge" ? v.survivorNodeId : undefined;
  const linked = other ? byId?.get(other) : undefined;
  return {
    node_id: note.meta.id,
    title: note.meta.title,
    path: note.meta.path,
    verdict: v.verdict,
    reason: v.reason,
    ...(other && linked ? { newer_node_id: other, newer_title: linked.meta.title } : {}),
  };
}

export async function previewRule(nestId: string, caller: Caller, body: { draft?: unknown; config?: unknown; sample_size?: unknown }) {
  await gate(nestId, caller, "manage");
  const raw = body.draft ?? body.config;
  let config: core.ForgetRuleConfig;
  try {
    config = core.parseRuleConfig(raw);
  } catch (err) {
    if (err instanceof core.RuleConfigError) throw new MemoryError(422, "invalid_rule", err.message, { field: err.field });
    throw err;
  }
  const now = nowIso();
  // The preview's caller is the would-be owner: it sees what their rule would (S6).
  const notes = await loadNotes(nestId, caller.userId!);
  const { candidates, matched } = core.selectCandidates(notes.map((n) => n.meta), config, { epoch: 0, nextLooks: {} }, await openLineNodeIds(nestId), now);
  const s = await getSettings(nestId);
  const left = Math.max(0, s.weeklyBudget - (await usedThisWeek(nestId, now)));
  const due = candidates.length;
  if (!due) {
    return { matched, due: 0, lines_left_this_week: left, samples: [], estimated_run_cost_usd: 0, text: `${matched} match · 0 due today · nothing to judge · no model called · $0` };
  }
  const size = Math.max(1, Math.min(5, Number(body.sample_size) || 5));
  const judge = await judgeModel(nestId, caller.userId!);
  const byId = new Map(notes.map((n) => [n.meta.id, n]));
  const spend = new SpendSession(nestId, now);
  const samples = [];
  let cost = 0;
  let calls = 0;
  try {
    for (const c of candidates.slice(0, size)) {
      const note = byId.get(c.nodeId)!;
      const estimate = core.estimateJudgeCost(note.full.body.length + note.full.title.length + config.prompt.length + OVERHEAD_CHARS, config.max_output_tokens ?? core.DEFAULT_MAX_OUTPUT_TOKENS, judge.price);
      if (!(await spend.fits(estimate))) break;
      try {
        const out = await judgeNote(judge, note, notes, config, spend);
        cost += out.cost;
        calls += out.calls;
        samples.push(sampleOf(note, out.verdict, byId));
      } catch (err) {
        const spent = spentBy(err);
        cost += spent.cost;
        calls += spent.calls;
        break;
      }
    }
    cost = round4(cost);
    if (cost > 0 || samples.length) await addEvent({ nestId, ruleId: null, kind: "cost", at: now, userId: caller.userId, data: { usd: cost, source: "preview", calls } });
  } finally {
    spend.close();
  }
  const judgeable = Math.min(due, 2 * left);
  const perNote = samples.length ? cost / samples.length : 0;
  const estimated = round4(perNote * judgeable);
  const waits = Math.max(0, due - left);
  const text = `${matched} match · ${due} due today · ${left} left this week${waits ? ` · the other ${waits} waits` : ""} · about ${usd(estimated)} a run`;
  return { matched, due, lines_left_this_week: left, samples, sample_cost_usd: cost, estimated_run_cost_usd: estimated, text };
}
