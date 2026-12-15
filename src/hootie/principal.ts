/**
 * The principal: who asks and which nests they may ask about, resolved ONCE
 * per turn and handed to every provider — no provider decides access itself.
 * Home: the person's index (owned, shared, granted, public nests, permission
 * resolved). A nest's panel: that nest alone. A nest outside it resolves as
 * a name nobody has (no existence oracle); every op still checks on its own.
 * `stillAllowed` is the ONE live re-check (its query is access.ts): the loop
 * asks it before each round and tool run, Confirm before each write.
 * `audience` narrows it further for an answer posted in a channel (PO-1757).
 */
import { config } from "../config.js";
import { resolveNestAccess, resolveNestPermission, type NestPermission } from "../shared/access.js";
import { canStillAsk } from "./access.js";
import { systemNestId } from "./system-nest.js";
import type { IndexedNest } from "../mcp/server-routes.js";
import { getNest } from "../nests/service.js";
import { nestChatEnabled } from "../chat/settings.js";
import { isNestMember } from "../channels/channel-service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import type { ChannelAudience } from "./audience.js";

export interface ReadableNest {
  id: string;
  name: string;
  permission: IndexedNest["permission"];
  pinned: boolean;
  document_count: number | null;
}

export class Principal {
  readonly nests: ReadonlyMap<string, ReadableNest>;
  private readonly memo = new Map<string, Promise<boolean>>();

  constructor(
    readonly userId: string,
    readonly email: string,
    readonly baseUrl: string,
    nests: ReadableNest[],
    /** A nest's panel; null on Home. */
    readonly nestId: string | null = null,
    private readonly sessionAlive: () => Promise<boolean> = async () => true,
    /** An answer posted in a channel: what every member there can read
     *  narrows every read (audience.ts). Null: the person's own access. */
    readonly audience: ChannelAudience | null = null,
    /** May contribute as an org contributor: false for a nest-scoped, read-only or agent key (context_ask_nest). */
    readonly contributor: boolean = true,
  ) {
    this.nests = new Map(nests.map((n) => [n.id, n]));
  }

  /** By id, else by a name exactly one nest has (case aside); unnamed, the turn's nest. */
  resolveNest(ref: unknown): ReadableNest | null {
    if ((ref === undefined || ref === null || ref === "") && this.nestId) return this.nests.get(this.nestId) ?? null;
    if (typeof ref !== "string" || !ref.trim()) return null;
    const byId = this.nests.get(ref.trim());
    if (byId) return byId;
    const key = ref.trim().toLowerCase();
    const named = [...this.nests.values()].filter((n) => n.name.toLowerCase() === key);
    return named.length === 1 ? named[0] : null;
  }

  /** Pinned first, then the fuller nests: the order fan-outs spend their budget in. */
  ranked(): ReadableNest[] {
    return [...this.nests.values()].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || (b.document_count ?? 0) - (a.document_count ?? 0),
    );
  }

  /** The session, and the nest (the turn's own; none on Home, where each op checks its nest). */
  async stillAllowed(nestId: string | null = this.nestId): Promise<boolean> {
    try {
      if (!(await this.sessionAlive())) return false;
      return nestId === null || (this.nests.has(nestId) && (await canStillAsk(nestId, this.userId)));
    } catch (err) {
      console.error("[hootie] access re-check failed; ending the turn", nestId, err);
      return false;
    }
  }

  /**
   * May this person open THIS page, now? Asked right before a read that
   * names a page: the nest re-check passes anyone who still holds some
   * share, so a share on this one page revoked mid-question would otherwise
   * still read. Open mode has no per-person access. A failed check is a no.
   */
  async mayOpen(nestId: string, nodeId: string): Promise<boolean> {
    if (config.AUTH_MODE === "open") return true;
    if (!this.nests.has(nestId)) return false;
    return canOpenNode(nestId, nodeId, this.userId, this.email).catch((err) => {
      console.error("[hootie] page access check failed; refusing the read", nestId, err);
      return false;
    });
  }

  /** Reaches the nest only through document or folder shares (no board
   *  surface, as over REST). */
  grantOnly(nestId: string): boolean {
    return config.AUTH_MODE !== "open" && this.nests.get(nestId)?.permission === "none";
  }

  /** Live, not the turn-start snapshot. */
  async permissionNow(nestId: string): Promise<NestPermission> {
    if (!this.nests.has(nestId)) return "none";
    return resolveNestPermission(nestId, this.userId).catch(() => "none" as NestPermission);
  }

  /** On the nest's roster; chat on in it. Once per turn each. */
  member(nestId: string): Promise<boolean> {
    return this.once(`m:${nestId}`, () => isNestMember(nestId, this.userId));
  }

  chatOn(nestId: string): Promise<boolean> {
    return this.once(`c:${nestId}`, () => nestChatEnabled(nestId));
  }

  private once(key: string, f: () => Promise<boolean>): Promise<boolean> {
    let p = this.memo.get(key);
    if (!p) this.memo.set(key, (p = f().catch(() => false)));
    return p;
  }
}

/** With `nestId`, that nest (absent when they may not ask); else their whole index. */
export async function resolvePrincipal(
  userId: string,
  email: string,
  baseUrl: string,
  opts: { nestId?: string | null; sessionAlive?: () => Promise<boolean>; audience?: ChannelAudience | null; contributor?: boolean } = {},
): Promise<Principal> {
  const nestId = opts.nestId ?? null;
  if (nestId) {
    const [access, nest] = await Promise.all([resolveNestAccess(nestId, userId).catch(() => null), getNest(nestId).catch(() => null)]);
    const admitted = !!access?.exists && !!nest && (config.AUTH_MODE === "open" || access.permission !== "none" || access.hasGrant);
    const one: ReadableNest[] = admitted
      ? [{ id: nestId, name: nest!.name, permission: config.AUTH_MODE === "open" ? "owner" : access!.permission, pinned: false, document_count: null }]
      : [];
    return new Principal(userId, email, baseUrl, one, nestId, opts.sessionAlive, opts.audience ?? null, opts.contributor);
  }
  // Loaded on use: the MCP routes reach back into the conversation path.
  const { buildNestIndex } = await import("../mcp/server-routes.js");
  const [index, system] = await Promise.all([buildNestIndex(userId, null), systemNestId().catch(() => null)]);
  // Hootie's own system nest frames answers; it is never a source (PO-1656).
  const nests = index.filter((n) => n.id !== system).map(({ id, name, permission, pinned, document_count }) => ({ id, name, permission, pinned, document_count }));
  return new Principal(userId, email, baseUrl, nests, null, opts.sessionAlive, opts.audience ?? null, opts.contributor);
}
