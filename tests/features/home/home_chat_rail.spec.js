/**
 * Home — Chat plus a rail, CN-HOME-001/002 (PO-1628, One nest shape story 4)
 *
 * Component under test: ui/src/pages/app/home/page.tsx (Home at /), with
 * ui/src/components/HomeRail.tsx and the cross-nest Chat it sits beside.
 *
 * EX-20: Home opens on the chat, with the rail beside it: My tasks, Needs your
 * decision, Apps, Pinned nests, top to bottom. EX-24: the left nav's All nests
 * opens today's nest list, now its own page (/all-nests). The rows themselves
 * (what is listed, what is counted, what is denied) are pinned by the unit and
 * server tests: test/home-rail-access.test.ts, ui/src/components/HomeRail.test.tsx.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const SLOW = { timeout: 20_000 };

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
});
