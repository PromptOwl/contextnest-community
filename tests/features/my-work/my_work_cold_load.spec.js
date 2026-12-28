/**
 * My Work cold-load / hard reload (po-1611) — CN-WORK-COLD-001 … CN-WORK-COLD-003
 *
 * Ensures that opening `/my-work` directly or pressing F5 (hard reload) and
 * clicking the Tasks tab always renders content — loading state, error + Retry,
 * or the task list/empty state — never a blank pane.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;

test.describe('My Work cold load and reload (po-1611)', { tag: ['@regression', '@area-my-work'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-WORK-COLD-001: direct deep-link to /my-work and Tasks tab always renders content', async ({ primary_user }) => {
    const { page } = primary_user;
    await primary_user.initialize();
    await page.goto('/my-work');
    await expect(page.getByRole('tab', { name: /Tasks/i })).toBeVisible();
    await page.getByRole('tab', { name: /Tasks/i }).click();

    // Must eventually show the Tasks panel (AssignedTasks header/filter/empty state), never blank.
    const loading = page.getByTestId('my-work-tasks-loading');
    const error = page.getByTestId('my-work-tasks-error');
    const content = page.getByText(/open task|assigned to you|no tasks|all tasks|caught up/i).first();
    await expect(loading.or(error).or(content)).toBeVisible();
    await expect(error.or(content)).toBeVisible({ timeout: 15_000 });
  });

  test('CN-WORK-COLD-002: hard reload while on /my-work keeps Tasks tab populated', async ({ primary_user }) => {
    const { page } = primary_user;
    await primary_user.initialize();
    await page.goto('/my-work');
    await page.reload();
    await expect(page.getByRole('tab', { name: /Tasks/i })).toBeVisible();
    await page.getByRole('tab', { name: /Tasks/i }).click();

    const error = page.getByTestId('my-work-tasks-error');
    const content = page.getByText(/open task|assigned to you|no tasks|all tasks|caught up/i).first();
    await expect(error.or(content)).toBeVisible({ timeout: 15_000 });
  });

  test('CN-WORK-COLD-003: delayed /me/work shows loading spinner on Tasks tab instead of blank pane', async ({ primary_user }) => {
    const { page } = primary_user;
    await primary_user.initialize();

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
    const content = page.getByText(/open task|assigned to you|no tasks|all tasks|caught up/i).first();
    await expect(content).toBeVisible({ timeout: 15_000 });
  });
});
