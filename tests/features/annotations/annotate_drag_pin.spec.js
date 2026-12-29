/**
 * Comment mode pins the next comment to a drag selection (PO-1899): select
 * text, and the composer shows the quote with no extra click, even when the
 * drag ends outside the document text.
 */
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const UI = { timeout: 15_000 };
const SENTENCE = 'The harbour opens at dawn for the fishing boats';

async function domClick(page, selector) {
  await page.locator(selector).first().evaluate((el) => el.click());
}

test.describe('Comment mode drag pin', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-ANNO-005 a drag selection in Comment mode pins the next comment to the quote', async ({ primary_user }) => {
    await primary_user.initialize();
    const api = primary_user.dashboardApi;
    const nest = await api.createNest(primary_user.commonFunction.generateEntityName('drag-pin'));
    try {
      const doc = await api.expectOk('POST', `/nests/${nest.id}/nodes`, {
        title: 'Drag Pin Doc',
        content: `# Drag Pin Doc\n\n${SENTENCE}.\n\nA second paragraph that is not selected.\n`,
      });
      const page = primary_user.page;
      await page.goto(`/nest/${nest.id}?doc=${encodeURIComponent(doc.node.id)}`);
      await page.waitForSelector('.ProseMirror');
      await domClick(page, '[data-testid="document-editor-comments-toggle"]');
      await domClick(page, '[data-testid="annotations-comment-mode"]');
      const surface = page.getByTestId('document-view-surface');
      await expect(surface).toBeVisible(UI);

      // Drag from the start of the sentence to past the end of its line.
      const p = surface.locator('p', { hasText: SENTENCE }).first();
      const box = await p.boundingBox();
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width + 40, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();

      const pin = page.getByTestId('annotations-pending-anchor');
      await expect(pin).toBeVisible(UI);
      await expect(pin).toContainText('The harbour opens');
    } finally {
      await api.deleteNest(nest.id).catch(() => {});
    }
  });
});
