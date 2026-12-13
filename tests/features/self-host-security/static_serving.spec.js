/**
 * Self-hosted static serving (PO-1811) — TC-006
 *
 * Under test: how the server hands out the built UI (src/app.ts: serveStatic
 * for /assets/*, the SPA fallback for navigations) on @hono/node-server and
 * hono, which PO-1811 upgrades.
 *
 * Given a signed-in person, the app at "/", a nest's deep link and the
 * shell's hashed script all load. A request whose path climbs out of the UI
 * folder with "..", written encoded, double-encoded or with backslashes, gets
 * nothing from outside it, and the server keeps serving the app afterwards.
 *
 * Conventions
 * -----------
 * - The climbing requests are written on a socket byte for byte
 *   (tests/src/lib/raw_http.js): a browser would normalize "%2e%2e" away
 *   before sending. Each is sent twice, as an asset fetch and as a browser
 *   navigation, since the server answers those two differently.
 * - "Outside the UI" is checked with files every self-hosted checkout has next
 *   to dist/: package.json (its devDependencies) and /etc/passwd. The
 *   unit-level twin, test/self-host-static-serving.test.ts, plants canaries.
 * - The nest is an AUTO_ name in the entity registry, deleted after the test.
 */

import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import StaticServingPage from '../../src/page_factory/app/static_serving_page.js';
import { rawGet } from '../../src/lib/raw_http.js';

const primaryRole = samples.primary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };

/** How a browser asks for a page (the server answers it with the app shell). */
const NAVIGATION = { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
/** How a script or fetch asks for a file. */
const ASSET = { Accept: '*/*', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' };

/** Paths that climb out of the UI folder, as an attacker writes them. */
const CLIMBS = [
  '/assets/../../package.json',
  '/assets/..%2f..%2fpackage.json',
  '/assets/..%2F..%2Fpackage.json',
  '/assets/%2e%2e/%2e%2e/package.json',
  '/assets/%2e%2e%2f%2e%2e%2fpackage.json',
  '/assets/.%2e/.%2e/package.json',
  '/assets/..%252f..%252fpackage.json',
  '/assets/%252e%252e/%252e%252e/package.json',
  '/assets/..%5c..%5cpackage.json',
  '/assets/..\\..\\package.json',
  '/..%2f..%2fpackage.json',
  '/%2e%2e/%2e%2e/package.json',
  '/assets/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/etc/passwd',
  '/assets/..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd',
  '/assets/%c0%ae%c0%ae/%c0%ae%c0%ae/package.json',
];

/** Text that only a file outside the UI folder would carry. */
function outsideMarkers() {
  const pkg = fs.readFileSync(path.resolve('package.json'), 'utf8');
  const name = JSON.parse(pkg).name;
  return [`"name": "${name}"`, '"devDependencies"', 'root:x:0:0'];
}

test.describe('Self-hosted static serving', { tag: ['@regression', '@area-first-run-and-self-host'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  test('TC-006 EX-6 the app, a nest deep link and a static asset load; an encoded ".." path serves nothing outside the UI', { tag: ['@po-1811'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    // Given a signed-in person with a nest.
    await primary_user.initialize();
    const api = primary_user.newDocumentApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('po1811-static'), 'Static serving suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    const shell = new StaticServingPage(primary_user.page, primaryRole.alias);
    const baseURL = test.info().project.use.baseURL;

    // When they open the app, the nest's deep link, and the shell's script.
    const home = await shell.openApp();
    expect(home?.status(), '"/" answers').toBe(200);
    const deep = await shell.openNest(nest.id, nest.name);
    expect(deep?.status(), 'the nest deep link answers').toBe(200);
    const [asset] = await shell.assetPaths();
    expect(asset, 'the shell loads a hashed script from /assets').toMatch(/^\/assets\/.+\.js$/);
    const script = await primary_user.page.request.get(asset, WRITE);

    // Then each loads: the shell, the nest, and the script with a long cache life.
    expect(script.status(), `${asset} answers`).toBe(200);
    expect(script.headers()['content-type'] ?? '').toMatch(/javascript/);
    expect(script.headers()['cache-control'] ?? '').toMatch(/immutable/);
    expect((await script.body()).length).toBeGreaterThan(0);
    // Stored: the nest the deep link opened is the one the server holds.
    expect((await api.expectOk('GET', `/nests/${nest.id}`)).nest?.name ?? null).toBe(nest.name);

    // When a client asks for paths that climb out of the UI folder.
    const markers = outsideMarkers();
    const leaks = [];
    const wrong = [];
    for (const target of CLIMBS) {
      for (const [kind, headers] of [['asset', ASSET], ['navigation', NAVIGATION]]) {
        const res = await rawGet(baseURL, target, headers);
        const found = markers.filter((m) => res.body.includes(m));
        if (found.length > 0) leaks.push(`${kind} ${target} → ${res.status} carrying ${found.join(', ')}`);
        // An asset fetch gets an error; a navigation gets an error or the app shell.
        const shellPage = res.status === 200 && res.body.includes('<div id="root">');
        if (kind === 'asset' ? res.status < 400 : !(res.status >= 400 || shellPage)) wrong.push(`${kind} ${target} → ${res.status}`);
      }
    }

    // Then nothing from outside the UI folder is served.
    expect(leaks, 'files from outside the UI folder').toEqual([]);
    expect(wrong, 'answers that are neither an error nor the app shell').toEqual([]);

    // And the server keeps serving the app and its script.
    await shell.openApp();
    expect((await primary_user.page.request.get(asset, WRITE)).status(), `${asset} after the probes`).toBe(200);
  });
});
