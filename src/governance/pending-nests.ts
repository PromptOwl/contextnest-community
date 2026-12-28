/**
 * Which of these nests have something pending in one table: one query for the
 * whole set, so a caller reads the busy nests only (My Work and the Home
 * rail's decisions, PO-2078). Most visible nests have nothing pending.
 */
import { getDb } from "../db/client.js";

export type PendingTable = "review_requests" | "deletion_requests" | "access_requests" | "node_suggestions";

export async function pendingNestIds(table: PendingTable, nestIds: string[]): Promise<string[]> {
  if (nestIds.length === 0) return [];
  // A suggestion is open for as long as its row exists; the rest carry a status.
  const pending = table === "node_suggestions" ? "" : "status = 'pending' AND ";
  const rows = (await getDb().all(
    `SELECT DISTINCT nest_id FROM ${table} WHERE ${pending}nest_id IN (${nestIds.map(() => "?").join(",")})`,
    nestIds,
  )) as Array<{ nest_id: string }>;
  return rows.map((r) => r.nest_id);
}
