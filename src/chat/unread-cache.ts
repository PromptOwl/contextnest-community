/**
 * The per-person cache in front of the chat unread summary (chat/unread.ts).
 * It imports nothing, so anything that changes a person's counts can drop
 * their entries without pulling the chat modules in.
 */

/** A summary is served from memory for this long per person, or until
 *  `invalidateChatUnread` drops it because their counts changed. On a Cloud
 *  Storage mount one build can take minutes, so the TTL matches the
 *  document-discovery cache (DISCOVERY_TTL_MS in nodes/engine.ts). */
export const CACHE_MS = 30_000;

const cache = new Map<string, { at: number; value: unknown }>();
/** The build in flight per key. Concurrent reads join it instead of each
 *  starting their own: without this, every read that arrived during a slow
 *  build started another one, and together they filled every request slot. */
const inflight = new Map<string, Promise<unknown>>();

const keyOf = (userId: string, variant: string) => `${userId}\u0000${variant}`;

/** The cached value for this person and variant of the read, else `build()`. */
export function cachedChatUnread<T>(userId: string, variant: string, build: () => Promise<T>): Promise<T> {
  const key = keyOf(userId, variant);
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - CACHE_MS) return Promise.resolve(hit.value as T);
  if (cache.size > 2000) for (const [k, v] of cache) if (v.at <= Date.now() - CACHE_MS) cache.delete(k);
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const run: Promise<T> = build()
    .then((value) => {
      // A build that was invalidated while it ran may predate the change: not kept.
      if (inflight.get(key) === run) cache.set(key, { at: Date.now(), value });
      return value;
    })
    .finally(() => {
      if (inflight.get(key) === run) inflight.delete(key);
    });
  inflight.set(key, run);
  return run;
}

/**
 * This person's chat counts changed (a message for them, their own read
 * mark, a membership, chat switched on or off): forget what is cached for
 * them, and any build in flight, so their next read counts afresh. The one
 * way the cache is invalidated; `announceWork(userId, "chat")` calls it.
 */
export function invalidateChatUnread(userId: string): void {
  const mine = keyOf(userId, "");
  for (const k of cache.keys()) if (k.startsWith(mine)) cache.delete(k);
  for (const k of inflight.keys()) if (k.startsWith(mine)) inflight.delete(k);
}

/** Tests only. */
export function _resetUnreadCache(): void {
  cache.clear();
  inflight.clear();
}
