/**
 * Tracker 0 Test Suite — the screen rows of the approved examples (PRD v3.1, 2026-12-17)
 *
 * Journey: a view whose `t` block binds `{select: "type:task + #tracker"}` is
 * shown as its app on the document page. A click on a row in the app posts
 * `nest-open`; the view page's bridge answers the frame and takes the top
 * window to that task's own page, and browser Back returns to the view.
 * Messages posted with no user gesture get `no_gesture` and go nowhere.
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
    await expect(page.getByRole('heading', { name: 'Fix login' }).first()).toBeVisible(UI);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}\\?doc=nodes%2Ftracker%2Fboard-view$`), UI);
    await expect(app.rowButton('Fix login')).toBeVisible(UI);
  });

  test('EX-77 frame result: the click\'s nest-open-result reaches the frame as {type:"nest-open-result", ok:true, node:"nodes/tracker/fix-login"}', async ({ primary_user, commonFunction }) => {
    const { app, page } = await trackerApp(primary_user, commonFunction, 'trk0-open-result');
    // Hold the top-level navigation so the frame stays alive long enough to read its result.
    await page.route(/\?doc=nodes%2Ftracker%2Ffix-login/, (route) => route.abort());
    await app.rowButton('Fix login').click();
    const result = await app.lastResult();
    expect(result).toMatchObject({ type: 'nest-open-result', ok: true, node: T1 });
  });

  test('EX-24 owner o; no gesture: the frame posts nest-open for T1 on load → {ok:false, node:"nodes/tracker/fix-login", error:"no_gesture"}, no navigation', async ({ primary_user, commonFunction }) => {
    const { app, page, nest, viewId } = await trackerApp(primary_user, commonFunction, 'trk0-nogesture-open');
    await app.postWithoutGesture({ type: 'nest-open', id: 'open-1', node: T1 });
    const result = await app.lastResult();
    expect(result).toMatchObject({ type: 'nest-open-result', ok: false, node: T1, error: 'no_gesture' });
    await expect(app.rowButton('Fix login')).toBeVisible(UI);
    expect(page.url()).toContain(app.docUrl(nest.id, viewId));
  });

  test('EX-23 editor ed; no gesture since load: the frame posts a valid update of T1 with base_version:4 → {ok:false, error:"no_gesture"}, no fetch, T1 unchanged', async ({ primary_user, commonFunction }) => {
    const { app, api, page, nest } = await trackerApp(primary_user, commonFunction, 'trk0-nogesture-write');
    const before = await api.expectOk('GET', `/nests/${nest.id}/nodes/${T1}`);
    const writes = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes(`/nests/${nest.id}/nodes/`)) writes.push(r.url());
    });
    await app.postWithoutGesture({
      type: 'nest-write',
      block: 't',
      id: 'req-1',
      base_version: before.node.version,
      ops: [{ op: 'update', task: T1, set: { due: '2026-12-31' } }],
    });
    const result = await app.lastResult();
    expect(result).toMatchObject({ type: 'nest-write-result', ok: false, error: 'no_gesture' });
    expect(writes).toEqual([]);
    const after = await api.expectOk('GET', `/nests/${nest.id}/nodes/${T1}`);
    expect(after.node.version).toBe(before.node.version);
    expect(after.node.due).toBe('2026-12-20');
  });
});
