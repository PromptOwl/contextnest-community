// @ts-check
/**
 * "Wait until the page's reads have finished" without `networkidle`.
 *
 * Every signed-in page holds a long-lived `/me/events` stream (PO-1681), and
 * the Chat page a `/chat/events` one, so Playwright's `networkidle` never
 * comes. Track requests from the start, leave event streams out, and wait
 * until nothing else has been in flight for `quietMs`.
 *
 *   const net = trackNetwork(page);   // before the navigation
 *   await page.goto(...);
 *   await net.quiet();
 */

const EVENT_STREAM = /\/(?:me|chat)\/events(?:[?#]|$)/;

/** @param {import('@playwright/test').Page} page */
export function trackNetwork(page) {
  const open = new Set();
  let lastChange = Date.now();
  const start = (/** @type {import('@playwright/test').Request} */ r) => {
    if (EVENT_STREAM.test(r.url())) return;
    open.add(r);
    lastChange = Date.now();
  };
  const end = (/** @type {import('@playwright/test').Request} */ r) => {
    if (open.delete(r)) lastChange = Date.now();
  };
  page.on('request', start);
  page.on('requestfinished', end);
  page.on('requestfailed', end);
  return {
    /** Resolves once no request but an event stream has been open for `quietMs`. */
    async quiet({ quietMs = 500, timeout = 30_000 } = {}) {
      const until = Date.now() + timeout;
      for (;;) {
        if (open.size === 0 && Date.now() - lastChange >= quietMs) return;
        if (Date.now() > until) throw new Error(`network not quiet after ${timeout} ms: ${[...open].map((r) => r.url()).join(', ')}`);
        await page.waitForTimeout(50);
      }
    },
  };
}
