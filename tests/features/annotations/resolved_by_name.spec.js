/**
 * Who resolved a comment is shown by name (po-2079) — CN-ANNO-010
 *
 * Component under test: ui/src/components/AnnotationsPanel.tsx. The document
 * and its comment are made through the REST API; the nest is deleted after
 * the test.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import DocumentCommentsPage from '../../src/page_factory/app/document_comments_page.js';

const primaryRole = samples.primary_user ?? null;

test.describe('Resolved by on a comment', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-ANNO-010: the Resolved by line names the person as their comment does, not by email', { tag: ['@po-2079'] }, async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const { page, collaboratorsApi: api } = primary_user;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('resolved-by'), 'Annotations suite (safe to delete)');
    try {
      const doc = await api.createDoc(nest.id, { title: 'Harbour Notes', content: '# Harbour Notes\n\nThe harbour opens at dawn.\n' });
      await api.addComment(nest.id, doc.id, 'Is dawn still right in winter?');
      const comments = new DocumentCommentsPage(page);
      await comments.openRail(nest.id, doc.id);
      await comments.resolveButtons.click();
      await page.getByTestId('annotations-resolved-toggle').click();

      const who = comments.panel.getByText(/^Resolved by/).locator('span').first();
      await expect(who).toHaveAttribute('title', new RegExp(`^${primaryRole.email.replace(/[.+]/g, '\\$&')}$`, 'i'));
      const name = (await who.textContent()).trim();
      expect(name).not.toBe('');
      expect(name).not.toContain('@');
      // Same name as on the comment: once there, once on the Resolved by line.
      await expect(comments.panel.getByText(name, { exact: true })).toHaveCount(2);
    } finally {
      await api.deleteCreatedNests().catch(() => {});
    }
  });
});
