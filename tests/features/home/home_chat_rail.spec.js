/**
 * Home — Chat plus a rail, CN-HOME-001/002 (PO-1628, One nest shape story 4)
 *
 * Component under test: ui/src/pages/app/home/page.tsx (Home at /), with
 * ui/src/components/HomeRail.tsx and the cross-nest Chat it sits beside.
 *
 * EX-20: Home opens on the chat, with the rail beside it: My tasks, Needs your
 * decision, Apps, Pinned nests, top to bottom. EX-31: a task clicked in My
 * tasks opens its card on that nest's Board. EX-24: the left nav's All nests
 * opens today's nest list, now its own page (/all-nests). The rows themselves
 * (what is listed, what is counted, what is denied) are pinned by the unit and
 * server tests: test/home-rail-access.test.ts, ui/src/components/HomeRail.test.tsx.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const SLOW = { timeout: 20_000 };

/** Undo steps for what a test seeded, run after it. */
const cleanups = [];
test.afterEach(async () => {
  while (cleanups.length) await cleanups.pop()().catch(() => {});
});

test.describe('Home — Chat plus a rail', () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-HOME-001 (EX-20): Home is the chat with the rail beside it, sections in order', async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByTestId('home')).toBeVisible(SLOW);
    await expect(page.getByTestId('one-chat')).toBeVisible();
    const rail = page.getByTestId('home-rail');
    await expect(rail).toBeVisible();
    const titles = await rail.locator('section > div > h2').allTextContents();
    // Pinned (documents pinned to Home, PO-1634) shows only when there is one.
    expect(titles.filter((t) => t !== 'Pinned')).toEqual(['My tasks', 'Needs your decision', 'Apps', 'Pinned nests']);
  });

  test('CN-HOME-002 (EX-24): All nests opens the nest list on its own page', async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    await page.goto('/');
    await expect(page.getByTestId('home-rail')).toBeVisible(SLOW);
    await page.getByTestId('document-sidebar-all-nests').click();
    await expect(page).toHaveURL(/\/all-nests$/);
    await expect(page.getByTestId('page-title')).toBeVisible();
    await expect(page.getByTestId('home-rail')).toHaveCount(0);
    // Home is one click back.
    await page.getByTestId('document-sidebar-home').click();
    await expect(page.getByTestId('home-rail')).toBeVisible(SLOW);
  });

  test('CN-HOME-003 (EX-31): a task in My tasks opens its card on that nest\'s Board', async ({ primary_user, commonFunction }) => {
    test.slow();
    await primary_user.initialize();
    const page = primary_user.page;
    const api = primary_user.myWorkApi;
    const nest = await api.createNest(commonFunction.generateEntityName('home-task'), 'Seeded by the Home suite');
    cleanups.push(() => api.deleteNest(nest.id));
    const task = await api.createTask(nest.id, {
      title: commonFunction.generateEntityName('rail-task'),
      assignee: primaryRole.email,
    });
    await api.waitForWork(
      (work) => (work.assigned ?? []).some((a) => a.nest_id === nest.id && a.node_id === task.id),
      { what: `the assigned row for ${task.title}` }
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const row = page.getByTestId('home-rail-task').filter({ hasText: task.title });
    await expect(row).toBeVisible(SLOW);
    await row.getByRole('button', { name: task.title }).click();

    // The nest's Board, not the task's document page, with its card in view
    // and marked as the one that was opened.
    await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}/board(\\?|$)`), SLOW);
    const card = page.locator(`[data-testid="board-card"][data-card-id="${task.id}"]`);
    await expect(card).toBeVisible(SLOW);
    await expect(card).toHaveAttribute('data-focused', 'true');
    await expect(card).toBeInViewport();
  });
});
