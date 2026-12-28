/**
 * Tracker 0 Test Suite — the screen rows of the approved examples (PRD v3.1, 2026-12-17)
 *
 * Journey: a view whose `t` block binds `{select: "type:task + #tracker"}` is
 * shown as its app on the document page. A click on a row in the app posts
 * `nest-open`; the view page's bridge answers the frame and takes the top
 * window to that task's own page, and browser Back returns to the view.
 * The no-gesture rows (EX-23, EX-24) run in vitest only (bridge.test.ts; TD-5).
 *
 * Conventions
 * -----------
 * - primary_user owns the nest and plays the examples' editor `ed` (owner has
 *   write; questions.md Q9). The nest, its tasks, the app and the view are made
 *   through the REST API (`Tracker0Api`). Every nest is an AUTO_ name, deleted
 *   after the test.
 * - Only `primary_user.page` is signed in; the default `page` is never used.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import Tracker0Api, { T1 } from '../../src/lib/tracker0_api.js';
import Tracker0AppPage from '../../src/page_factory/app/tracker0_app_page.js';

const primaryRole = samples.primary_user ?? null;
const UI = { timeout: 30_000 };

test.describe('Tracker 0: tasks in live views', { tag: ['@regression', '@area-boards-and-tasks'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  async function trackerApp(role, commonFunction, suffix) {
    await role.initialize();
    const api = new Tracker0Api(role.page);
    const made = await api.trackerNest(commonFunction.generateEntityName(suffix));
    cleanups.push(() => api.deleteCreatedNests());
    const app = new Tracker0AppPage(role.page, role.roleInfo.alias);
    await app.open(made.nest.id, made.viewId);
    return { api, app, page: role.page, ...made };
  }

  test('EX-77 editor ed; the app is shown at /nest/n1?doc=nodes%2Ftracker%2Fboard-view: a click in the frame posts {type:"nest-open", token, node:"nodes/tracker/fix-login"}; the frame gets {type:"nest-open-result", ok:true, node:"nodes/tracker/fix-login"}, the top window goes to /nest/n1?doc=nodes%2Ftracker%2Ffix-login, and browser Back returns to /nest/n1?doc=nodes%2Ftracker%2Fboard-view', async ({ primary_user, commonFunction }) => {
    const { app, page, nest, viewId } = await trackerApp(primary_user, commonFunction, 'trk0-open');
    const viewUrl = app.docUrl(nest.id, viewId);
    const taskUrl = app.docUrl(nest.id, T1);
    expect(viewUrl).toContain('?doc=nodes%2Ftracker%2Fboard-view');

    await app.rowButton('Fix login').click();

    await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}\\?doc=nodes%2Ftracker%2Ffix-login$`), UI);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(taskUrl);
    // TD-3: the task page shows its title to the owner as an editable textbox named "Title".
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Fix login', UI);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}\\?doc=nodes%2Ftracker%2Fboard-view$`), UI);
    await expect(app.rowButton('Fix login')).toBeVisible(UI);
  });

  test('EX-77 frame result: the click\'s nest-open is accepted ({ok:true}), seen as the bridge\'s top-level navigation to /nest/n1?doc=nodes%2Ftracker%2Ffix-login', async ({ primary_user, commonFunction }) => {
    const { app, page, nest } = await trackerApp(primary_user, commonFunction, 'trk0-open-result');
    // Aborting a main-frame navigation shows Chromium's error page (and #result goes with it), so the
    // navigation is fulfilled with a tiny page, and the accepted open is asserted on the request itself:
    // the bridge navigates the top window only after an ok nest-open-result.
    await page.route(/\?doc=nodes%2Ftracker%2Ffix-login$/, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>held</title>' }),
    );
    const nav = page.waitForRequest((r) => r.isNavigationRequest() && r.url().endsWith(`?doc=${encodeURIComponent(T1)}`), UI);
    await app.rowButton('Fix login').click();
    const req = await nav;
    expect(req.frame()).toBe(page.mainFrame());
    expect(new URL(req.url()).pathname).toBe(`/nest/${nest.id}`);
  });

  // EX-23 and EX-24 (no gesture) are not run in the browser: Playwright runs every evaluate with
  // userGesture:true, so a page here can't send a gesture-less message reliably (TD-5). The vitest
  // rows EX-23 and EX-24 in test/tracker0/bridge.test.ts cover them.
});
