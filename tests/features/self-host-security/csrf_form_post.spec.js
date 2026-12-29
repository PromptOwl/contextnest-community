/**
 * Cross-site form posts (PO-1811) — CN-SELFHOST-002
 *
 * Under test: a signed-in browser's session cookie (cnst_session, set by
 * src/auth/routes.ts) and a write route, POST /nests. PO-1811 upgrades hono
 * and @hono/node-server, which parse the bodies and carry the cookie.
 *
 * The server reads a text/plain body as JSON, so it is the cookie's
 * SameSite=Lax that keeps a form on another site from writing as the person:
 * the browser leaves the cookie off a cross-site POST, and the post arrives
 * as nobody. Given a person signed in in this browser, when a page on another
 * site submits a form to POST /nests (as text/plain shaped like JSON, as
 * urlencoded, and as multipart), no nest is created.
 *
 * Conventions
 * -----------
 * - The other site is served by the test (page.route on http://attacker.test),
 *   so the browser treats it as a different site from the server under test.
 * - The forged nest names are AUTO_ names: if one ever got created, the
 *   cleanup and the orphan sweeper remove it.
 * - The REST-level twin is test/self-host-csrf.test.ts.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import CrossSiteFormPage from '../../src/page_factory/app/cross_site_form_page.js';

const primaryRole = samples.primary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };

test.describe('Cross-site form posts', { tag: ['@regression', '@area-first-run-and-self-host'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  test('CN-SELFHOST-002 EX-7 a form on another site that posts to POST /nests while signed in creates nothing', { tag: ['@po-1811'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    // Given a person signed in in this browser with the session cookie.
    await primary_user.initialize();
    const { page, context } = primary_user;
    const api = primary_user.dashboardApi;
    const baseURL = test.info().project.use.baseURL;
    const action = new URL('/nests', baseURL).href;
    const session = (await context.cookies(baseURL)).find((c) => c.name === 'cnst_session');
    expect(session, 'the browser holds the session cookie').toBeTruthy();

    const forged = {
      'text/plain': commonFunction.generateEntityName('po1811-forged-text'),
      urlencoded: commonFunction.generateEntityName('po1811-forged-form'),
      multipart: commonFunction.generateEntityName('po1811-forged-multipart'),
    };
    cleanups.push(async () => {
      for (const nest of await api.listNests()) {
        if (Object.values(forged).includes(nest.name)) await api.deleteNest(nest.id);
      }
    });
    const forms = [
      // Shaped so the body reads as JSON: {"name":"…","description":"="}
      ['text/plain', { action, enctype: 'text/plain', fields: [[`{"name":"${forged['text/plain']}","description":"`, '"}']] }],
      ['urlencoded', { action, enctype: 'application/x-www-form-urlencoded', fields: [['name', forged.urlencoded]] }],
      ['multipart', { action, enctype: 'multipart/form-data', fields: [['name', forged.multipart]] }],
    ];

    // When a page on another site submits each form to POST /nests.
    const other = new CrossSiteFormPage(page);
    const posts = [];
    for (const [kind, form] of forms) {
      await other.serve(form);
      await other.open();
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url() === action && r.request().method() === 'POST', WRITE),
        other.submitButton.click(),
      ]);
      const sent = await response.request().allHeaders();
      posts.push({ kind, status: response.status(), cookie: /(^|;\s*)cnst_session=/.test(sent.cookie ?? '') });
    }

    // Then the browser sent none of them with the session, and the server refused each.
    expect(posts.filter((p) => p.cookie).map((p) => p.kind), 'cross-site posts that carried the session cookie').toEqual([]);
    expect(posts.filter((p) => p.status < 400).map((p) => `${p.kind} → ${p.status}`), 'cross-site posts the server accepted').toEqual([]);

    // And no nest was created: none of the person's nests carries a forged name.
    // (Other suites may add nests for this account meanwhile, so the count is not compared.)
    const after = await api.listNests();
    expect(after.map((n) => n.name).filter((name) => Object.values(forged).includes(name)), 'forged nests').toEqual([]);
  });
});
