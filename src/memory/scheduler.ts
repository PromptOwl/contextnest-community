/**
 * Memory rules — the scheduler (§11.4, §11.8).
 *
 * `tickMemoryScheduler()` runs every rule whose cadence time has come. A
 * slot that comes while a rule is paused, paused itself or capped passes
 * without a run (no catch-up). Auto-pause is told once per digest to the
 * nest's owners and admins. The distill schedules' 60-second check calls it
 * (distill/schedules.ts startDistillScheduler); it has no loop of its own.
 */
import * as core from "./core.js";
import { autoPauseOf, capState, managerIds, notify, syncApproval } from "./service.js";
import { runRule } from "./runner.js";
import { MemoryError } from "./service.js";
import { allLiveRules, getRule, nowIso, saveRule, type RuleRec } from "./store.js";
import { writesAllowed } from "../auth/free-tier.js";

/** Change a rule as it stands now, never a copy loaded earlier in the tick (a run or a decision may have saved since). */
async function updateRule(stale: RuleRec, change: (r: RuleRec) => void): Promise<void> {
  const fresh = await getRule(stale.nestId, stale.id);
  if (!fresh || fresh.removedAt) return;
  change(fresh);
  await saveRule(fresh);
}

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
        await updateRule(rule, (r) => {
          if (!r.state.pauseNotified.includes(paused.digest.id)) r.state.pauseNotified.push(paused.digest.id);
        });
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
        await updateRule(rule, (r) => {
          if (!r.state.lastSlot || Date.parse(r.state.lastSlot) < Date.parse(slot)) r.state.lastSlot = slot;
        });
        out.push({ rule_id: rule.id, skipped: skip });
        continue;
      }
      const r = await runRule(rule.nestId, rule.id, null, slot);
      out.push({ rule_id: rule.id, run_id: r.run_id });
    } catch (err) {
      // Another tick or replica already ran this slot: nothing to do (runner.ts re-reads under the lock).
      if (err instanceof MemoryError && (err.code === "slot_already_run" || err.code === "already_running")) {
        out.push({ rule_id: rule.id, skipped: err.code });
        continue;
      }
      console.error("[memory] scheduled run failed", rule.id, err instanceof Error ? err.message : err);
      out.push({ rule_id: rule.id, skipped: "error" });
    }
  }
  return out;
}
