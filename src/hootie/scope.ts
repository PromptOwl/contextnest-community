/**
 * Who is asking and which nests they may ask about — resolved ONCE per Home
 * turn and handed to every tool provider, so no provider decides access on
 * its own.
 *
 * The nests are the person's grounded index (`buildNestIndex`, the list
 * nest_index and GET /index serve), each kept only when the per-nest chat
 * route would admit this person (`canStillAsk`, the middleware's rule). A
 * nest outside this map does not exist as far as the turn is concerned: a
 * reference to it resolves exactly as a name nobody has (no existence
 * oracle). Every read still runs through the gated service or MCP op as the
 * person, which checks again on its own.
 */
import { systemNestId } from "./system-nest.js";
import { buildNestIndex, type IndexedNest } from "../mcp/server-routes.js";
import { canStillAsk } from "./access.js";

export interface ReadableNest {
  id: string;
  name: string;
  permission: IndexedNest["permission"];
  pinned: boolean;
  document_count: number | null;
}

export class HomeScope {
  readonly nests: ReadonlyMap<string, ReadableNest>;

  constructor(
    readonly userId: string,
    readonly email: string,
    readonly baseUrl: string,
    nests: ReadableNest[],
  ) {
    this.nests = new Map(nests.map((n) => [n.id, n]));
  }

  /** A nest the model named — by id, else by exact name (case aside) when
   *  exactly one readable nest has it. Null for anything else. */
  resolveNest(ref: unknown): ReadableNest | null {
    if (typeof ref !== "string" || !ref.trim()) return null;
    const byId = this.nests.get(ref.trim());
    if (byId) return byId;
    const key = ref.trim().toLowerCase();
    const named = [...this.nests.values()].filter((n) => n.name.toLowerCase() === key);
    return named.length === 1 ? named[0] : null;
  }

  /** Pinned first, then the fuller nests: the order retrieval spends its budget in. */
  ranked(): ReadableNest[] {
    return [...this.nests.values()].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || (b.document_count ?? 0) - (a.document_count ?? 0),
    );
  }
}

export async function resolveHomeScope(userId: string, email: string, baseUrl: string): Promise<HomeScope> {
  const [index, system] = await Promise.all([buildNestIndex(userId, null), systemNestId().catch(() => null)]);
  const kept = await Promise.all(
    // Hootie's own system nest is what frames answers, never a source (PO-1656).
    index.map(async (n) => (n.id !== system && (await canStillAsk(n.id, userId).catch(() => false)) ? n : null)),
  );
  return new HomeScope(
    userId,
    email,
    baseUrl,
    kept
      .filter((n): n is IndexedNest => n !== null)
      .map((n) => ({ id: n.id, name: n.name, permission: n.permission, pinned: n.pinned, document_count: n.document_count })),
  );
}
