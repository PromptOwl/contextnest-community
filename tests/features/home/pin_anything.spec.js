/**
 * Pin anything you open — CN-PIN-001/002 (PO-1634, One nest shape story 5)
 *
 * Components under test: the Home rail's Apps and Pinned
 * (ui/src/components/HomeRail.tsx, HomeApps.tsx), the nest front's Apps row
 * and Pinned list (ui/src/components/nest/DocPins.tsx PinnedStrip), and the
 * Pin action on the board header (MaturityBoard.tsx).
 *
 * EX-26: a board pinned to Home is a tile in Apps with its nest's name.
 * EX-28: a document pinned is a list row under Pinned, not a tile.
 * The access rows (EX-29: gone, with no placeholder) are pinned by the server
 * tests: test/pin-anything.test.ts.
 *
 * Every nest is an AUTO_ name, deleted after the test (its pins go with it).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const SLOW = { timeout: 20_000 };

test.describe('Pin anything you open', { tag: ['@regression', '@area-nest-home-and-information-architecture'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test.afterEach(async ({ primary_user }) => {
    if (!primary_user._initialized) return;
    await primary_user.nestOverviewApi.deleteCreatedNests().catch(() => {});
  });

  test('CN-PIN-001 (EX-26, EX-28): a board pinned from its header is a Home tile with the nest name; a document is a Pinned row', async ({
    primary_user,
    commonFunction,
  }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    const health = await (await page.request.get('/health')).json();
    test.skip(health?.experimental?.doc_pins !== true, 'Document pins are off on the server under test.');
    await page.setViewportSize({ width: 1440, height: 900 });

    const api = primary_user.nestOverviewApi;
    const nest = await api.createNest(commonFunction.generateEntityName('pins'), 'Pin anything suite (safe to delete)');
    const doc = await api.createTypedDocument(nest.id, { title: 'Strategic Priorities' });
    const b = await page.request.post(`/nests/${nest.id}/boards`, { data: { name: 'Renewals board', config: { dimension: 'status' } } });
    expect(b.ok(), 'POST /boards').toBe(true);
    const boardId = (await b.json()).board.id;

    // Pin the board from its header: Pin this board → Pin to my Home.
    await page.goto(`/nest/${nest.id}/board?board=${boardId}`);
    await page.getByRole('button', { name: 'Pin this board' }).click(SLOW);
    await page.getByRole('menuitem', { name: 'Pin to my Home' }).click();
    await expect(page.getByRole('button', { name: 'Pin this board' })).toHaveAttribute('title', /Pinned/, SLOW);

    // The document, pinned to Home over REST (its header's Pin to my Home is the same call).
    const p = await page.request.post(`/nests/${nest.id}/pins`, { data: { node_id: doc.id, scope: 'user' } });
    expect(p.status()).toBe(201);

    await page.goto('/');
    const tile = page.getByTestId(`app-tile-board:${boardId}`);
    await expect(tile).toBeVisible(SLOW);
    await expect(tile).toContainText('Renewals board');
    await expect(tile).toContainText(nest.name);
    await expect(tile.locator('a')).toHaveAttribute('href', `/nest/${nest.id}/board?board=${boardId}`);

    const pinned = page.getByTestId('home-rail-pinned-docs');
    await expect(pinned).toBeVisible();
    await expect(pinned.getByTestId('home-rail-pinned-doc').filter({ hasText: 'Strategic Priorities' })).toHaveCount(1);
    await expect(pinned.getByTestId('home-rail-pinned-doc').filter({ hasText: 'Strategic Priorities' })).toContainText(nest.name);
    await expect(page.getByTestId(`app-tile-${doc.id}`)).toHaveCount(0);

    // A tile opens what it is: the board, selected.
    await tile.locator('a').click();
    await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}/board`));
    await expect(page.getByRole('button', { name: 'Pin this board' })).toBeVisible(SLOW);
  });

  test('CN-PIN-002 (EX-27, EX-28): a plain view pinned to the nest is a tile in its Apps; a document is a row in Pinned', async ({
    primary_user,
    commonFunction,
  }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    const health = await (await page.request.get('/health')).json();
    test.skip(health?.experimental?.doc_pins !== true, 'Document pins are off on the server under test.');

    const api = primary_user.nestOverviewApi;
    const nest = await api.createNest(commonFunction.generateEntityName('pins'), 'Pin anything suite (safe to delete)');
    const doc = await api.createTypedDocument(nest.id, { title: 'Deal Desk Approval' });
    const v = await page.request.post(`/nests/${nest.id}/nodes`, {
      data: { title: 'Weekly review', type: 'view', content: 'A plain view.', view: { blocks: [{ callout: { text: 'Monday numbers' } }] } },
    });
    expect(v.status(), 'POST view').toBe(201);
    const viewId = (await v.json()).node.id;
    for (const id of [viewId, doc.id]) {
      const r = await page.request.post(`/nests/${nest.id}/pins`, { data: { node_id: id, scope: 'nest' } });
      expect(r.status()).toBe(201);
    }

    await page.goto(`/nest/${nest.id}`);
    const apps = page.getByTestId('nest-apps');
    await expect(apps).toBeVisible(SLOW);
    const tile = apps.getByTestId(`app-tile-${viewId}`);
    await expect(tile).toContainText('Weekly review');
    await expect(tile).toContainText('View');
    const strip = page.getByTestId('pinned-strip');
    await expect(strip.getByTestId(`pinned-nest-${doc.id}`)).toContainText('Deal Desk Approval');
    await expect(strip.getByTestId(`pinned-nest-${viewId}`)).toHaveCount(0);
  });
});
