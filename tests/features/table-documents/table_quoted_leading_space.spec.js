/**
 * Table quoted field with leading whitespace (po-2051) — CN-TBL-QUOTE-001
 *
 * Reproduces the exact bug: pasting CSV with a space before a quoted value
 * containing a comma (`Blue, "Big, quiet", 2`), switching to Table view,
 * editing another row (`Red`: `small` -> `tiny`), publishing, and confirming
 * the untouched `Blue` row is not split or shifted into an extra column.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;

test.describe('Table quoted values with leading space (po-2051)', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-TBL-QUOTE-001: editing one row does not split or shift an untouched row with a spaced quoted value', async ({ primary_user }) => {
    const { page } = primary_user;
    await primary_user.initialize();

    const csv = 'room:key, note, floor\nBlue, "Big, quiet", 2\nRed, small, 3';
    const title = `AUTO_Rooms_PO2051_${Date.now()}`;

    await page.goto('/');
    // Create a new Table document using the primary nest created for the user.
    const nestCard = page.getByTestId('nest-card').first();
    const hasNest = await nestCard.isVisible().catch(() => false);
    test.skip(!hasNest, 'No nest available to create a table document.');
    await nestCard.click();

    await page.getByRole('button', { name: /new document|\+/i }).first().click();
    await page.getByPlaceholder(/title/i).first().fill(title);
    await page.getByRole('button', { name: /^table$/i }).first().click();

    await page.getByRole('tab', { name: /^csv$/i }).click();
    const textarea = page.locator('textarea').last();
    await textarea.fill(csv);
    await page.getByRole('button', { name: /publish/i }).first().click();

    await page.getByRole('tab', { name: /^table$/i }).click();
    const redNote = page.locator('input[value="small"]').first();
    await expect(redNote).toBeVisible();
    await redNote.fill('tiny');
    await redNote.press('Tab');
    await page.getByRole('button', { name: /publish/i }).first().click();

    await page.getByRole('tab', { name: /^csv$/i }).click();
    const updatedCsv = await page.locator('textarea').last().inputValue();
    expect(updatedCsv).toContain('Blue,"Big, quiet", 2');
    expect(updatedCsv).toContain('Red,tiny, 3');
    expect(updatedCsv).not.toContain('"""Big"');
  });
});
