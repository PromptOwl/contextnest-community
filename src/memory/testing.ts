/**
 * TEST-ONLY. Never imported by the server: tests record Memory history that
 * the public routes cannot create after the fact (past runs, costs,
 * decisions, restores, autopilot, open digests, next looks, held verdicts).
 * It writes the same rows the real paths write, so every read path is real.
 */
import { randomUUID } from "crypto";
import { getDb } from "../db/client.js";
import { loadNotes, personById, routedAs, stewardMap } from "./service.js";
import { addEvent, getRule, insertDigest, saveRule, type DigestLineRec } from "./store.js";

type Verdict = "keep" | "refresh" | "merge" | "retire";

export interface SeedPayload {
  nestId: string;
  runs?: Array<{ rule: string; at: string; trigger?: "schedule" | "run_now"; status?: string; due: number; judged: number; lines: number; reviewer?: string; cost_usd: number; model_calls?: number }>;
  costs?: Array<{ rule: string; at: string; usd: number }>;
  decisions?: Array<{ rule: string; at: string; decider: string; approved: boolean; self_approved?: boolean; count?: number }>;
  restores?: Array<{ rule: string; at: string; by: string; node_id?: string }>;
  learn_proposals?: Array<{ rule: string; at: string; proposed: number; approved: number }>;
  autopilot?: Array<{ rule: string; on: boolean; since: string }>;
  spend_this_month_usd?: number;
  used_this_week?: number;
  open_digests?: Array<{ rule: string; reviewer: string; filed_at: string; lines: Array<{ node_id: string; verdict: Verdict; reason: string; version?: number }> }>;
  next_looks?: Array<{ rule: string; node_id: string; next_look: string; reason: string }>;
  held?: Array<{ rule: string; node_id: string; version: number; verdict: Verdict; reason: string }>;
}

const STATUS: Record<string, string> = { budget_used: "budget", cap_reached: "cap" };

export async function seedMemoryHistory(p: SeedPayload): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("seedMemoryHistory is for tests only");
  const nestId = p.nestId;
  const now = new Date().toISOString();
  for (const r of p.runs ?? []) {
    const trigger = r.trigger ?? "schedule";
    const status = STATUS[r.status ?? ""] ?? r.status ?? (r.due === 0 ? "quiet" : "ok");
    await addEvent({
      nestId,
      ruleId: r.rule,
      kind: "run",
      at: r.at,
      data: { trigger, status, due: r.due, judged: r.judged, lines: r.lines, reviewer: r.reviewer ?? null, cost_usd: r.cost_usd, model_calls: r.model_calls ?? r.judged, auto_retired: 0, backlog: Math.max(0, r.due - r.judged), error: status === "failed" ? "model error" : null, seeded: true },
    });
    const rule = await getRule(nestId, r.rule);
    if (rule && trigger === "schedule") {
      // The rule's last scheduled time is the latest seeded one.
      if (!(rule.state as any).seededSlot || r.at > (rule.state as any).seededSlot) {
        rule.state.lastSlot = r.at;
        rule.state.anchor = r.at;
        (rule.state as any).seededSlot = r.at;
      }
      await saveRule(rule);
    }
  }
  for (const c of p.costs ?? []) await addEvent({ nestId, ruleId: c.rule, kind: "cost", at: c.at, data: { usd: c.usd, seeded: true } });
  if (p.spend_this_month_usd) await addEvent({ nestId, ruleId: null, kind: "cost", at: now, data: { usd: p.spend_this_month_usd, seeded: true } });
  if (p.used_this_week) await addEvent({ nestId, ruleId: null, kind: "lines", at: now, data: { lines: p.used_this_week, seeded: true } });
  for (const d of p.decisions ?? []) {
    for (let i = 0; i < (d.count ?? 1); i++) {
      await addEvent({ nestId, ruleId: d.rule, kind: "decision", at: d.at, userId: d.decider, data: { approved: d.approved, outcome: d.approved ? "approved" : "unticked", self_approved: !!d.self_approved, seeded: true } });
    }
  }
  for (const r of p.restores ?? []) await addEvent({ nestId, ruleId: r.rule, kind: "restore", at: r.at, userId: r.by, data: { node_id: r.node_id ?? null, seeded: true } });
  for (const l of p.learn_proposals ?? []) await addEvent({ nestId, ruleId: l.rule, kind: "learn_proposals", at: l.at, data: { proposed: l.proposed, approved: l.approved } });
  for (const a of p.autopilot ?? []) {
    const rule = await getRule(nestId, a.rule);
    if (!rule) continue;
    rule.state.autopilot = { on: a.on, since: a.on ? a.since : null, droppedAt: null };
    await saveRule(rule);
  }
  for (const n of p.next_looks ?? []) {
    const rule = await getRule(nestId, n.rule);
    if (!rule) continue;
    rule.state.nextLooks[n.node_id] = { nextLook: n.next_look, reason: n.reason, keptAt: now, reviewBy: null };
    await saveRule(rule);
  }
  for (const h of p.held ?? []) {
    const rule = await getRule(nestId, h.rule);
    if (!rule) continue;
    rule.state.held.push({ nodeId: h.node_id, version: h.version, verdict: h.verdict, reason: h.reason });
    await saveRule(rule);
  }
  if (p.open_digests?.length) {
    const notes = new Map((await loadNotes(nestId)).map((n) => [n.meta.id, n.meta]));
    const routing = await stewardMap(nestId);
    const nest = (await getDb().get("SELECT name, user_id FROM nests WHERE id = ?", [nestId])) as { name: string; user_id: string };
    for (const d of p.open_digests) {
      const rule = await getRule(nestId, d.rule);
      const lines: DigestLineRec[] = d.lines.map((l) => {
        const m = notes.get(l.node_id);
        return {
          id: `ln_${randomUUID().slice(0, 12)}`,
          node_id: l.node_id,
          verdict: l.verdict,
          reason: l.reason,
          version: l.version ?? m?.version ?? null,
          title: m?.title ?? l.node_id.split("/").pop()!,
          path: m?.path ?? `/${l.node_id.split("/").slice(1, -1).join("/")}`,
          tags: m?.tags ?? [],
        };
      });
      const owner = await personById(rule?.ownerId ?? nest.user_id);
      await insertDigest({
        nestId,
        ruleId: rule?.id ?? null,
        ruleName: rule?.name ?? "Forget rule",
        reviewerId: d.reviewer,
        routedAs: lines[0] ? routedAs({ path: lines[0].path, tags: lines[0].tags }, d.reviewer, routing, nest.user_id, nest.name) : "reviewer",
        requestedBy: owner?.email ?? "memory",
        filedAt: d.filed_at,
        source: "run",
        runId: null,
        lines,
      });
    }
  }
}
