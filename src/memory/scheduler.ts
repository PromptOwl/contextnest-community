/**
 * Memory rules — the scheduler (§11.4, §11.8).
 *
 * `tickMemoryScheduler()` runs every rule whose cadence time has come. A
 * slot that comes while a rule is paused, paused itself or capped passes
 * without a run (no catch-up). Auto-pause is told once per digest to the
 * nest's owners and admins. The boot loop calls it once a minute.
 */
import * as core from "./core.js";
import { autoPauseOf, capState, managerIds, notify, syncApproval } from "./service.js";
import { runRule } from "./runner.js";
import { allLiveRules, nowIso, saveRule } from "./store.js";
import { writesAllowed } from "../auth/free-tier.js";

export async function tickMemoryScheduler(): Promise<Array<{ rule_id: string; run_id?: string; skipped?: string }>> {
  const now = nowIso();
  const out: Array<{ rule_id: string; run_id?: string; skipped?: string }> = [];
  // A read-only server runs nothing, like scheduled distills (distill/schedules.ts).
  if (!(await writesAllowed())) return out;
  for (const rule of await allLiveRules()) {
    try {
      if ((await syncApproval(rule, now)).inReview) continue;
      const paused = await autoPauseOf(rule, now);
      if (paused && !rule.state.pauseNotified.includes(paused.digest.id)) {
        rule.state.pauseNotified.push(paused.digest.id);
        await saveRule(rule);
        for (const uid of await managerIds(rule.nestId)) {
          await notify(rule.nestId, uid, {
            kind: "auto_paused",
            rule_id: rule.id,
            title: `"${rule.name}" paused itself`,
            text: `"${rule.name}" paused itself: its digest went 7 days unreviewed. It spends nothing until it is reviewed.`,
            actions: ["Open in Memory"],
          });
        }
      }
      const slot = core.dueSlot(rule.config.cadence, rule.state.lastSlot ?? rule.state.activatedAt ?? now, now, rule.state.anchor);
      if (!slot) continue;
      const skip = rule.state.paused ? "paused" : paused ? "auto_paused" : (await capState(rule.nestId, now)).hit ? "cap_reached" : null;
      if (skip) {
        rule.state.lastSlot = slot;
        await saveRule(rule);
        out.push({ rule_id: rule.id, skipped: skip });
        continue;
      }
      const r = await runRule(rule.nestId, rule.id, null, slot);
      out.push({ rule_id: rule.id, run_id: r.run_id });
    } catch (err) {
      console.error("[memory] scheduled run failed", rule.id, err instanceof Error ? err.message : err);
      out.push({ rule_id: rule.id, skipped: "error" });
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
export function startMemoryScheduler(): void {
  if (timer) return;
  timer = setInterval(() => void tickMemoryScheduler().catch(() => {}), 60_000);
  timer.unref?.();
}
export function stopMemoryScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
