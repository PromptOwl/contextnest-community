/**
 * Comments posted over REST show in the web comments panel (po-2169) — CN-ANNO-011
 *
 * Component under test: ui/src/components/AnnotationsPanel.tsx. The document
 * and its comment are made through the REST API; the nest is deleted after
 * the test.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import DocumentCommentsPage from '../../src/page_factory/app/document_comments_page.js';

const primaryRole = samples.primary_user ?? null;

test.describe('REST comments in the panel', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-ANNO-011: a comment posted over REST shows in the panel with its reply, and Resolve and Reopen there reach REST', { tag: ['@po-2169'] }, async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const { page, collaboratorsApi: api } = primary_user;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('rest-comments'), 'Annotations suite (safe to delete)');
    try {
      const doc = await api.createDoc(nest.id, { title: 'Harbour Notes', content: '# Harbour Notes\n\nThe harbour opens at dawn.\n' });
      const url = `/nests/${nest.id}/nodes/${doc.id}/comments`;
      const { data } = await api.request('POST', url, { body: 'GATE dor: posted over REST' });
      const id = data.comment.id;
      await api.request('POST', url, { body: 'A reply over REST', parentId: id });
      const status = async () => (await api.request('GET', url)).data.comments.find((c) => c.id === id)?.status;

      const comments = new DocumentCommentsPage(page);
      await comments.openRail(nest.id, doc.id);
      const thread = comments.thread('GATE dor: posted over REST').first();
      await expect(thread).toBeVisible();
      await expect(thread).toContainText('A reply over REST');

      await comments.resolveButtons.click();
      await expect.poll(status).toBe('resolved');
      await page.getByTestId('annotations-resolved-toggle').click();
      await comments.panel.getByRole('button', { name: 'Reopen', exact: true }).click();
      await expect.poll(status).toBe('open');
    } finally {
      await api.deleteCreatedNests().catch(() => {});
    }
  });
});
