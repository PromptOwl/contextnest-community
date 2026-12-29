/**
 * Table quoted field with leading whitespace (po-2051) — CN-TBL-QUOTE-001
 *
 * A CSV with a space before a quoted value that holds a comma
 * (`Blue, "Big, quiet", 2`): editing the Red row in the Table view and saving
 * must leave the Blue row's values alone. The table is made through the REST
 * API and read back the same way; the nest is deleted after the test.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const UI = { timeout: 30_000 };
const WRITE = { timeout: 60_000 };
const CSV = 'room:key, note, floor\nBlue, "Big, quiet", 2\nRed, small, 3';

test.describe('Table quoted values with leading space (po-2051)', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-TBL-QUOTE-001: editing one row does not split or shift an untouched row with a spaced quoted value', { tag: ['@po-2051'] }, async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const { page, newDocumentApi: api } = primary_user;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('table-quote'), 'Table Documents suite (safe to delete)');
    try {
      const { node } = await api.expectOk('POST', `/nests/${nest.id}/nodes`, { title: 'Rooms', type: 'table', content: CSV });

      await page.goto(`/nest/${nest.id}?doc=${encodeURIComponent(node.id)}`);
      const rows = page.locator('[data-testid="table-grid-editor"] tbody tr');
      await expect(rows).toHaveCount(2, UI);
      await expect(rows.nth(0).locator('input').nth(1)).toHaveValue('Big, quiet');
      const redNote = rows.nth(1).locator('input').nth(1);
      await redNote.fill('tiny');
      await redNote.press('Tab');

      await expect(page.getByTestId('document-editor-save')).toBeEnabled(UI);
      await page.getByTestId('document-editor-save').click();
      const saved = async () => (await api.findDocument(nest.id, node.id))?.content ?? '';
      // One read holds both rows: the edit is in, and the other row is as it was.
      await expect.poll(saved, WRITE).toMatch(/Blue,"Big, quiet", 2\s+Red,tiny, 3/);
    } finally {
      await api.deleteCreatedNests().catch(() => {});
    }
  });
});
