/**
 * Definitions: deleting a term asks first (po-2080) — CN-DEF-001
 *
 * Page under test: ui/src/components/DefinitionsPage.tsx, route
 * /nest/<nestId>/definitions. The nest and its term are made through the REST
 * API; the nest is deleted after the test.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;

test.describe('Definitions: delete a term', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-DEF-001: the trash icon asks first; Cancel keeps the term, Delete removes it', { tag: ['@po-2080'] }, async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const { page, newDocumentApi: api } = primary_user;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('definitions'), 'Definitions suite (safe to delete)');
    try {
      await api.expectOk('POST', `/nests/${nest.id}/definitions`, { term: 'Laytime', definition: 'Time allowed to load a ship.' });
      const terms = async () => (await api.expectOk('GET', `/nests/${nest.id}/definitions`)).definitions.map((d) => d.term);

      await page.goto(`/nest/${nest.id}/definitions`);
      const row = page.getByTestId('definitions-row').filter({ hasText: 'Laytime' });
      const dialog = page.getByTestId('definitions-delete-dialog');

      await row.getByTestId('definitions-delete').click({ timeout: 30_000 });
      await expect(dialog).toContainText('Laytime');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(row).toBeVisible();
      expect(await terms()).toEqual(['Laytime']);

      await row.getByTestId('definitions-delete').click();
      await dialog.getByTestId('definitions-delete-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(row).toHaveCount(0);
      expect(await terms()).toEqual([]);
    } finally {
      await api.deleteCreatedNests().catch(() => {});
    }
  });
});
