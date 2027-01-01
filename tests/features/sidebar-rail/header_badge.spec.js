/**
 * Header with the sidebar collapsed (po-1758) — CN-RAIL-012
 *
 * With the rail hidden the brand block moves into the top header. The search
 * box must never cover the "Community" badge: it shows in full, or not at all
 * on a bar too narrow for it. The widths sit on each side of the steps where
 * the header buttons gain their labels.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;

test.describe('Header with the sidebar collapsed', { tag: ['@regression', '@area-nest-home-and-information-architecture', '@area-stream-and-pins'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-RAIL-012: the search box never covers the Community badge', { tag: ['@po-1758'] }, async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto('/');
    await page.getByTestId('document-sidebar-collapse').click();
    await expect(page.getByTestId('nest-sidebar-expand')).toBeVisible();

    const badge = page.getByRole('banner').getByText('Community', { exact: true });
    const search = page.getByTestId('global-search-trigger');
    for (const width of [1056, 1100, 1216, 1264, 1280, 1366, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(async () => {
        const b = await badge.boundingBox();
        const s = await search.boundingBox();
        if (width >= 1280) expect(b, `badge shows at ${width}px`).not.toBeNull();
        if (b) expect(s.x - (b.x + b.width), `gap at ${width}px`).toBeGreaterThanOrEqual(8);
      }).toPass({ timeout: 5_000 });
    }
  });
});
