/**
 * One read shared by this browser's tabs (PO-1806). Under a Web Lock, a tab
 * reuses a result another tab stored less than `freshMs` ago instead of asking
 * the server, so N tabs hearing one chat signal make one request, not N.
 */
type Env = {
  locks?: { request: <R>(name: string, fn: () => Promise<R>) => Promise<R> };
  store?: Pick<Storage, "getItem" | "setItem">;
  now: () => number;
};

const browserEnv = (): Env => ({
  locks: typeof navigator !== "undefined" ? (navigator.locks as Env["locks"]) : undefined,
  store: typeof localStorage !== "undefined" ? localStorage : undefined,
  now: Date.now,
});

export async function sharedRead<T>(key: string, read: () => Promise<T>, freshMs = 1_500, env: Env = browserEnv()): Promise<T> {
  const { locks, store, now } = env;
  if (!locks || !store) return read();
  return locks.request(`cn-shared-read:${key}`, async () => {
    try {
      const hit = JSON.parse(store.getItem(`cn-shared-read:${key}`) ?? "null") as { at: number; data: T } | null;
      // A negative age (clock moved back, bad entry) is a miss, never fresh.
      const age = hit ? now() - hit.at : -1;
      if (hit && age >= 0 && age < freshMs) return hit.data;
    } catch {
      /* a bad entry is a miss */
    }
    const data = await read();
    try {
      store.setItem(`cn-shared-read:${key}`, JSON.stringify({ at: now(), data }));
    } catch {
      /* storage full or blocked: this tab still has its answer */
    }
    return data;
  });
}
