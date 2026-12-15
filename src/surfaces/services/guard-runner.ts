/**
 * Guard re-check loop (§4.17).
 *
 * Triggers mark bindings `guard_dirty`:
 *  - surface signals (members joined/left, shared/unshared, user changes) via
 *    handleSurfaceSignal;
 *  - Community changes via invalidate.ts, and — for every permission path,
 *    including ones no call site flags — the reader fingerprint: each tick
 *    recomputes EffectiveReaders for every live binding's nest and marks the
 *    binding dirty when it changed (share, visibility, link sharing, server
 *    admins, keys, agents, connectors, teams, stewards, grants);
 *  - the 24h periodic re-check.
 *
 * The tick (GUARD_TICK_MS ≤ 60 s, never overlapping) recomputes every dirty
 * binding, so a change is applied within 60 s. Multi-instance safe: every
 * status write is a compare-and-set on (status, version), and guard_dirty is
 * cleared only against the dirty epoch the re-check started from.
 */
import { getDb } from "../../db/client.js";
import { config } from "../../config.js";
import type { SurfaceSignal } from "../contract.js";
import { invalidateConversationGuards, invalidateInstallGuards, invalidateUserGuards } from "../invalidate.js";
import { surfacesEnabled } from "../flags.js";
import { effectiveReaders } from "./readers.js";
import { failClosedBinding, markRemoved, recheckBinding, type BindingRow } from "./binding-service.js";
import { logCaught } from "../log.js";

export { onBindingPaused } from "./pause-hooks.js";

export const GUARD_TICK_MS = 30_000;

/** Test-only hook point (inert in production). */
export const guardRunnerTestHooks: { beforeFingerprint?: (nestId: string) => unknown } = {};
export const GUARD_PERIODIC_MS = 24 * 60 * 60_000;
/** Periodic-only re-checks per round: 10 per 30 s = 20 conversations.info a minute, under Slack's 50. */
export const PERIODIC_PER_ROUND = 10;

export async function handleSurfaceSignal(installId: string, signal: SurfaceSignal): Promise<void> {
  switch (signal.kind) {
    case "member_joined":
    case "member_left":
      if (signal.conversation && signal.user) {
        // Best-effort: the re-check marked below rewrites the cache anyway.
        await followMember(installId, signal.conversation, signal.user, signal.kind === "member_joined").catch((err) =>
          logCaught("guard", err, { install: installId, call: "members_cache" }, "warn"),
        );
      }
      if (signal.conversation) await invalidateConversationGuards(installId, signal.conversation);
      // PO-1554 (EX-2): a person who joins is told once, privately, that Nest listens and how to stop it.
      if (signal.kind === "member_joined" && signal.conversation && signal.user) {
        const { noticeJoiner } = await import("./notice-service.js");
        await noticeJoiner(installId, signal.conversation, signal.user).catch((err) => logCaught("guard", err, { install: installId, call: "join_notice" }, "warn"));
      }
      return;
    case "conversation_shared":
    case "conversation_unshared":
      if (signal.conversation) await invalidateConversationGuards(installId, signal.conversation);
      return;
    case "user_change":
      // Only that person's bindings; no user id → the whole install, fail-safe.
      await (signal.user ? invalidateUserGuards(installId, signal.user) : invalidateInstallGuards(installId));
      return;
    case "conversation_archived":
    case "conversation_deleted":
    case "bot_removed": {
      if (!signal.conversation) return;
      const rows = (await getDb().all("SELECT * FROM surface_bindings WHERE install_id = ? AND conversation_id = ?", [
        installId,
        signal.conversation,
      ])) as BindingRow[];
      for (const r of rows) await markRemoved(r);
      return;
    }
    case "uninstalled":
    case "tokens_revoked": {
      await getDb().run("UPDATE surface_installs SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE id = ?", [
        new Date().toISOString(),
        new Date().toISOString(),
        installId,
      ]);
      const rows = (await getDb().all("SELECT * FROM surface_bindings WHERE install_id = ?", [installId])) as BindingRow[];
      for (const r of rows) await markRemoved(r);
      return;
    }
  }
}

/**
 * Keep surface_members_cache in step with a join or leave until the re-check rewrites it.
 * Flags come from the cached profile; an unknown profile is written as a guest (fail closed).
 */
async function followMember(installId: string, conversationId: string, userId: string, joined: boolean): Promise<void> {
  const db = getDb();
  if (!joined) {
    await db.run(
      "DELETE FROM surface_members_cache WHERE surface_user_id = ? AND binding_id IN (SELECT id FROM surface_bindings WHERE install_id = ? AND conversation_id = ?)",
      [userId, installId, conversationId],
    );
    return;
  }
  await db.run(
    `INSERT INTO surface_members_cache (binding_id, surface_user_id, is_guest, is_external, is_bot, home_tenant, fetched_at)
     SELECT b.id, ?,
       CASE WHEN u.surface_user_id IS NULL OR u.is_restricted = 1 OR u.is_ultra_restricted = 1 THEN 1 ELSE 0 END,
       CASE WHEN u.is_stranger = 1 OR (u.home_team_id IS NOT NULL AND u.home_team_id <> i.team_id) THEN 1 ELSE 0 END,
       COALESCE(u.is_bot, 0), u.home_team_id, ?
     FROM surface_bindings b JOIN surface_installs i ON i.id = b.install_id
     LEFT JOIN surface_users_cache u ON u.install_id = b.install_id AND u.surface_user_id = ?
     WHERE b.install_id = ? AND b.conversation_id = ?
     ON CONFLICT (binding_id, surface_user_id) DO NOTHING`,
    [userId, new Date().toISOString(), userId, installId, conversationId],
  );
}

/**
 * One pass: detect reader changes, then recompute every dirty or stale live
 * binding. Returns the ids recomputed. Exported for tests (pass a fake now).
 */
export async function runGuardSweep(now: number = Date.now()): Promise<string[]> {
  const db = getDb();
  const live = (await db.all("SELECT * FROM surface_bindings WHERE status IN ('active', 'paused_guard')")) as BindingRow[];
  const fingerprints = new Map<string, string | null>();
  const due: string[] = [];
  const periodic: BindingRow[] = [];
  for (const b of live) {
    const key = `${b.nest_id}\u0000${b.listener_agent_node_id ?? ""}\u0000${b.id}`;
    if (!fingerprints.has(key)) {
      try {
        await guardRunnerTestHooks.beforeFingerprint?.(b.nest_id);
        fingerprints.set(key, (await effectiveReaders(b.nest_id, { listenerAgentNodeId: b.listener_agent_node_id, bindingId: b.id })).fingerprint);
      } catch (err) {
        // This nest's readers can't be computed: fail its bindings closed and
        // carry on with every other nest (M1).
        logCaught("guard", err, { nest: b.nest_id, install: b.install_id, binding: b.id, call: "readers" }); // failing its bindings closed
        fingerprints.set(key, null);
      }
    }
    if (fingerprints.get(key) === null) {
      await failClosedBinding(b.id).catch((err) => logCaught("guard", err, { install: b.install_id, binding: b.id, call: "fail_closed" }));
      continue;
    }
    const changed = b.readers_fingerprint !== fingerprints.get(key);
    const stale = !b.guard_checked_at || now - Date.parse(b.guard_checked_at) >= GUARD_PERIODIC_MS;
    if (b.guard_dirty || changed) due.push(b.id);
    else if (stale) periodic.push(b);
  }
  // Periodic-only re-checks (nothing changed) are spread out, oldest first, so many channels
  // checked together don't burst past Slack's per-minute limits. Real changes are never capped.
  periodic.sort((a, b) => (a.guard_checked_at ?? "").localeCompare(b.guard_checked_at ?? ""));
  const picked = periodic.slice(0, PERIODIC_PER_ROUND);
  due.push(...picked.map((b) => b.id));
  // A rate-limited periodic re-check may keep the last verdict only while that verdict is under 48 h old.
  const deferrable = new Set(picked.filter((b) => b.guard_checked_at && now - Date.parse(b.guard_checked_at) < 2 * GUARD_PERIODIC_MS).map((b) => b.id));
  const done: string[] = [];
  for (const id of due) {
    try {
      await recheckBinding(id, { periodic: deferrable.has(id) });
      done.push(id);
    } catch (err) {
      // recheckBinding fails closed itself; this covers a throw before it got
      // that far (e.g. reading the row). Never leave a binding live on error.
      logCaught("guard", err, { binding: id, call: "recheck" });
      await failClosedBinding(id).catch((e) => logCaught("guard", e, { binding: id, call: "fail_closed" }));
    }
  }
  // S2b: retry any card redaction that failed (§4.17, redaction_pending).
  const { runGuardSweepHooks } = await import("./pause-hooks.js");
  await runGuardSweepHooks();
  return done;
}

let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<string[]> | null = null;

/**
 * One loop tick. Ticks never overlap (security L3): while a sweep is still
 * running, a tick is skipped rather than racing it.
 */
export async function guardTick(now: number = Date.now()): Promise<string[] | "skipped"> {
  if (inFlight) return "skipped";
  inFlight = runGuardSweep(now);
  const started = Date.now();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
    if (config.METRICS_ENABLED) void import("../../ops/metrics.js").then((m) => m.recordGuardRound(Date.now() - started));
  }
}

/** Start the loop. Always runs; each tick is a no-op while Surfaces is off, so
 *  turning metacognition on at runtime can't leave live bindings unchecked. */
export function startSurfacesGuardLoop(): void {
  if (timer) return;
  timer = setInterval(() => {
    if (!surfacesEnabled()) return;
    void guardTick().catch((err) => logCaught("guard", err, { call: "sweep" }));
  }, GUARD_TICK_MS);
  timer.unref?.();
}

export function stopSurfacesGuardLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
