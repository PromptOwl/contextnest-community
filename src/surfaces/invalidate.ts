/**
 * Guard invalidation (§4.17). Marks bindings `guard_dirty`; the guard loop
 * (services/guard-runner.ts) recomputes dirty bindings within one tick.
 *
 * Deliberately tiny and dependency-free beyond the DB, so permission code
 * anywhere in the server can call it after a mutation without an import
 * cycle. Best-effort: invalidation never fails the mutation that called it —
 * and the guard loop's reader fingerprint catches any change a missed call
 * would have flagged.
 */
import { getDb } from "../db/client.js";

const LIVE = "status IN ('active', 'paused_guard')";

async function mark(where: string, params: string[]): Promise<void> {
  try {
    await getDb().run(`UPDATE surface_bindings SET guard_dirty = 1, guard_dirty_epoch = guard_dirty_epoch + 1, guard_dirty_at = ? WHERE ${LIVE}${where}`, [
      new Date().toISOString(),
      ...params,
    ]);
  } catch (err) {
    // Best-effort: the guard sweep's reader fingerprint is the backstop.
    console.warn("[surfaces] guard invalidation failed; the next sweep re-checks", (err as Error)?.message);
  }
}

export function invalidateNestGuards(nestId: string): Promise<void> {
  return mark(" AND nest_id = ?", [nestId]);
}

export function invalidateInstallGuards(installId: string): Promise<void> {
  return mark(" AND install_id = ?", [installId]);
}

/** A person's profile changed: only the bindings that person is a member of (surface_members_cache). */
export function invalidateUserGuards(installId: string, surfaceUserId: string): Promise<void> {
  return mark(
    " AND install_id = ? AND EXISTS (SELECT 1 FROM surface_members_cache m WHERE m.binding_id = surface_bindings.id AND m.surface_user_id = ?)",
    [installId, surfaceUserId],
  );
}

export function invalidateConversationGuards(installId: string, conversationId: string): Promise<void> {
  return mark(" AND install_id = ? AND conversation_id = ?", [installId, conversationId]);
}

/** Server-wide changes (server admin set, a user's email verification). */
export function invalidateAllGuards(): Promise<void> {
  return mark("", []);
}
