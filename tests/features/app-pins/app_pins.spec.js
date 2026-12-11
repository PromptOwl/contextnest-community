/**
 * App Pins Test Suite — CN-APPPIN-001 … CN-APPPIN-003 (PO-1613)
 *
 * Journey: a view that is an app (its layout has an html block) is pinned as an
 * icon tile. "Pin to nest front" puts it in the nest's Apps row for everyone
 * who reads it; "Pin to my Home" puts it in Home's Your apps row. A tile opens
 * the view as the app (`&app=1`).
 *
 * Conventions
 * -----------
 * - primary_user owns every nest; secondary_user is a reader. A case skips when
 *   the document pins switch is off (/health experimental.doc_pins) or the
 *   server has no free seat for the share (402).
 * - The nest, its artifact and its app view are made through the REST API
 *   (`appPinsApi`). Every nest is an AUTO_ name, deleted after the test.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;
const UI = { timeout: 30_000 };
const APP_TITLE = 'Pipeline board';

test.describe('App pins', { tag: ['@regression', '@area-stream-and-pins'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /** The owner's nest with one app view. Skips when pins are off. */
  async function ownerNest(role, commonFunction, suffix) {
    await role.initialize();
    const api = role.appPinsApi;
    test.skip(!(await api.docPinsOn()), 'Document pins are off on this server (Settings → Features).');
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), 'App pins suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    const view = await api.createAppView(nest.id, APP_TITLE);
    return { api, nest, view, page: role.page };
  }

  const docUrl = (nestId, nodeId) => `/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`;

  async function openPinMenu(page) {
    await page.getByTestId('document-pin-control').click(UI);
  }

  test('CN-APPPIN-001: Verify that the owner pins an app to the nest front, the Apps row shows its tile, and the tile opens the view as the app', async ({ primary_user, commonFunction }) => {
    const { nest, view, page } = await ownerNest(primary_user, commonFunction, 'apppin-front');

    await page.goto(docUrl(nest.id, view.id));
    await openPinMenu(page);
    await expect(page.getByRole('menuitem', { name: 'Pin to nest front' })).toBeVisible(UI);
    await expect(page.getByRole('menuitem', { name: 'Pin to my Home' })).toBeVisible(UI);
    await page.getByRole('menuitem', { name: 'Pin to nest front' }).click();

    await page.goto(`/nest/${nest.id}`);
    const tile = page.getByTestId('nest-apps').getByTestId(`app-tile-${view.id}`);
    await expect(tile).toBeVisible(UI);
    await expect(tile).toContainText(APP_TITLE);

    await tile.getByRole('link').click();
    await expect(page).toHaveURL(/[?&]app=1(&|$)/, UI);
  });

  test('CN-APPPIN-002: Verify that "Pin to my Home" puts the app in Your apps with its nest, not on the nest front, and the X takes it off', async ({ primary_user, commonFunction }) => {
    const { api, nest, view, page } = await ownerNest(primary_user, commonFunction, 'apppin-home');

    await page.goto(docUrl(nest.id, view.id));
    await openPinMenu(page);
    await page.getByRole('menuitem', { name: 'Pin to my Home' }).click();
    await expect.poll(async () => (await api.homeApps()).map((a) => a.node_id), UI).toContain(view.id);

    // A pin for me is a Home tile only: the nest front shows no Apps row.
    await page.goto(`/nest/${nest.id}`);
    await expect(page.getByTestId(`app-tile-${view.id}`)).toHaveCount(0);

    await page.goto('/');
    const tile = page.getByTestId('home-apps').getByTestId(`app-tile-${view.id}`);
    await expect(tile).toBeVisible(UI);
    await expect(tile).toContainText(nest.name);

    await tile.hover();
    await tile.getByRole('button', { name: `Unpin ${APP_TITLE} from my Home` }).click();
    await expect(page.getByTestId(`app-tile-${view.id}`)).toHaveCount(0, UI);
    await page.reload();
    await expect(page.getByTestId(`app-tile-${view.id}`)).toHaveCount(0, UI);
  });

  test('CN-APPPIN-003: Verify that a reader sees the nest-front tile but may only pin the app to their own Home', async ({ primary_user, secondary_user, commonFunction }) => {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    const owner = await ownerNest(primary_user, commonFunction, 'apppin-reader');
    await owner.api.expectOk('POST', `/nests/${owner.nest.id}/pins`, { node_id: owner.view.id, scope: 'nest' });
    const share = await owner.api.grant(owner.nest.id, secondaryRole.email, 'read');
    test.skip(share.status === 402, 'No free Viewer seat on this server.');
    expect(share.ok, `share as read: HTTP ${share.status} ${share.data?.error ?? ''}`).toBe(true);

    await secondary_user.initialize();
    const page = secondary_user.page;
    await page.goto(`/nest/${owner.nest.id}`);
    const tile = page.getByTestId('nest-apps').getByTestId(`app-tile-${owner.view.id}`);
    await expect(tile).toBeVisible(UI);
    await tile.hover();
    await expect(tile.getByRole('button')).toHaveCount(0);

    await page.goto(docUrl(owner.nest.id, owner.view.id));
    await openPinMenu(page);
    await expect(page.getByRole('menuitem', { name: 'Pin to my Home' })).toBeVisible(UI);
    await expect(page.getByRole('menuitem', { name: 'Pin to nest front' })).toHaveCount(0);
  });
});
