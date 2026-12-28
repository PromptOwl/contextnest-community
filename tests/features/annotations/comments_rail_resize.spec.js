/**
 * The comments rail beside a document can be made wider (PO-942).
 *
 * - The width is remembered per browser.
 * - However wide it is set, the document keeps at least half of the space
 *   they share, also when Hootie's panel takes part of the window.
 */
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import DocumentCommentsPage from '../../src/page_factory/app/document_comments_page.js';

const primaryRole = samples.primary_user ?? null;

test.describe('Comments rail width', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-ANNO-009 the comments rail widens by dragging, keeps its width after a reload, and leaves the document room when Hootie opens', { tag: ['@po-942'] }, async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const { page, collaboratorsApi: api } = primary_user;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('rail-width'), 'Annotations suite (safe to delete)');
    try {
      const doc = await api.createDoc(nest.id, { title: 'Harbour Notes', content: 'The harbour opens at dawn.\n' });
      const comments = new DocumentCommentsPage(page);
      // Wide enough for Hootie to sit beside the page instead of over it.
      await page.setViewportSize({ width: 1440, height: 900 });
      await comments.openRail(nest.id, doc.id);
      expect(await comments.railWidth()).toBe(320);

      await comments.dragRail(-200);
      await expect.poll(() => comments.railWidth()).toBe(520);

      await comments.openRail(nest.id, doc.id);
      await expect.poll(() => comments.railWidth(), 'remembered after a reload').toBe(520);

      // The app's own open event; the button for it sits inside the chat panel.
      await page.evaluate(() => window.dispatchEvent(new Event('hootie:open')));
      await expect(page.getByTestId('hootie-panel')).toHaveAttribute('data-pushes', 'true');
      await expect.poll(async () => (await comments.documentWidth()) >= (await comments.railWidth()) - 1, 'the document keeps half').toBe(true);
    } finally {
      await api.deleteCreatedNests().catch(() => {});
    }
  });
});
