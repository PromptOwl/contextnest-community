/**
 * My Work cold-load / hard reload (po-1611) — CN-WORK-COLD-001 … CN-WORK-COLD-003
 *
 * Ensures that opening `/my-work` directly or pressing F5 (hard reload) and
 * clicking the Tasks tab ends on the task panel, never a blank pane. A slow
 * load shows the loading state first.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;

test.describe('My Work cold load and reload (po-1611)', { tag: ['@regression', '@area-review-and-approval'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-WORK-COLD-001: direct deep-link to /my-work and Tasks tab shows the task panel', { tag: ['@po-1611'] }, async ({ primary_user }) => {
    await primary_user.initialize();
    const { page } = primary_user;
    await page.goto('/my-work');
    await expect(page.getByRole('tab', { name: /Tasks/i })).toBeVisible();
    await page.getByRole('tab', { name: /Tasks/i }).click();

    await expect(page.getByTestId('my-work-tasks')).toBeVisible({ timeout: 15_000 });
  });

  test('CN-WORK-COLD-002: hard reload while on /my-work keeps Tasks tab populated', { tag: ['@po-1611'] }, async ({ primary_user }) => {
    await primary_user.initialize();
    const { page } = primary_user;
    await page.goto('/my-work');
    await page.reload();
    await expect(page.getByRole('tab', { name: /Tasks/i })).toBeVisible();
    await page.getByRole('tab', { name: /Tasks/i }).click();

    await expect(page.getByTestId('my-work-tasks')).toBeVisible({ timeout: 15_000 });
  });

  test('CN-WORK-COLD-003: delayed /me/work shows loading spinner on Tasks tab instead of blank pane', { tag: ['@po-1611'] }, async ({ primary_user }) => {
    await primary_user.initialize();
    const { page } = primary_user;

    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    await page.route('**/me/work**', async (route) => {
      await gate;
      await route.continue();
    });

    await page.goto('/my-work');
    await page.getByRole('tab', { name: /Tasks/i }).click();
    await expect(page.getByTestId('my-work-tasks-loading')).toBeVisible();

    release();
    await expect(page.getByTestId('my-work-tasks')).toBeVisible({ timeout: 15_000 });
  });
});
