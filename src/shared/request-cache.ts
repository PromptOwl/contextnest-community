import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request memo for nest access (PO-2025): one request resolved the same
 * (nest, user) up to a dozen times. The store closes when the request's
 * handler returns, so streams and work left running after the response
 * always resolve fresh, and any write, commit or rollback in the request
 * clears it. A change made by another request is seen from the next request.
 */
interface Store {
  open: boolean;
  access: Map<string, Promise<unknown>>;
  /** The user an OAuth app acts for (PO-1969 SF-10): resolves as a member. */
  appUserId?: string;
}

const scope = new AsyncLocalStorage<Store>();

export async function runWithRequestCache<T>(fn: () => Promise<T>): Promise<T> {
  const store: Store = { open: true, access: new Map() };
  try {
    return await scope.run(store, fn);
  } finally {
    store.open = false;
    store.access.clear();
  }
}

/** This request is an MCP OAuth app acting for `userId`: every access check for
 *  that user skips the admin override (REST does this per route). */
export function markOAuthAppUser(userId: string): void {
  const store = scope.getStore();
  if (store) store.appUserId = userId;
}

export function isOAuthAppUser(userId: string): boolean {
  return scope.getStore()?.appUserId === userId;
}

/** The open request's access memo, or null outside a request. */
export function requestAccessCache(): Map<string, Promise<unknown>> | null {
  const store = scope.getStore();
  return store?.open ? store.access : null;
}

/** Called by the DB adapters after each statement: anything but a SELECT may
 *  change access, so it drops the memo. */
export function noteStatement(sql: string): void {
  const store = scope.getStore();
  if (!store || store.access.size === 0) return;
  if (!/^\s*select\b/i.test(sql)) store.access.clear();
}
