/**
 * Stream & comment reactions (po-1223) — CN-RX-001 … CN-RX-003
 *
 * Covers AC-RX-02 (react on a stream post updates immediately without reload),
 * AC-RX-01 (toggle reaction on a document comment thread), and responsive
 * layout of the ReactionPicker popover (Add button must not overflow/clip).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import DocumentCommentsPage from '../../src/page_factory/app/document_comments_page.js';

const primaryRole = samples.primary_user ?? null;

test.describe('Reactions on stream posts and document comments (po-1223)', { tag: ['@regression', '@area-stream-and-pins'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  async function feedState(page) {
    const r = await page.request.get('/me/stream?limit=1&facets=0');
    if (r.status() !== 200) return { enabled: false, posts: 0 };
    const body = await r.json();
    return { enabled: body.counts === null, posts: body.total ?? 0 };
  }

  test.beforeEach(async ({ primary_user }) => {
    await primary_user.initialize();
    const state = await feedState(primary_user.page);
    test.skip(!state.enabled, 'Document stream is not enabled on this server.');
    test.info().annotations.push({ type: 'posts', description: String(state.posts) });
  });

  const postsIn = (t) => Number(t.info().annotations.find((a) => a.type === 'posts')?.description ?? 0);

  test('CN-RX-001 (AC-RX-02): reacting to a stream post updates without a reload and toggles cleanly', { tag: ['@po-1223'] }, async ({ primary_user }) => {
    const { page } = primary_user;
    test.skip(postsIn(test) < 1, 'The stream is empty for this account.');
    await page.goto('/stream');
    const post = page.getByTestId('stream-post').first();
    await expect(post).toBeVisible();

    // Open reaction picker and add 🚀.
    await post.getByTestId('reaction-add').first().click();
    const picker = page.getByTestId('reaction-picker');
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'React with 🚀' }).click();

    // Chip appears immediately without reloading.
    const chip = post.getByTestId('reaction').filter({ hasText: '🚀' });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');

    // Toggle the reaction off to leave data clean.
    await chip.click();
    await expect(post.getByTestId('reaction').filter({ hasText: '🚀' })).toHaveCount(0);
  });

  test('CN-RX-002: ReactionPicker stays within bounds on desktop and mobile (390px)', { tag: ['@po-1223'] }, async ({ primary_user }) => {
    const { page } = primary_user;
    test.skip(postsIn(test) < 1, 'The stream is empty for this account.');

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/stream');
      const post = page.getByTestId('stream-post').first();
      await post.getByTestId('reaction-add').first().click();

      const picker = page.getByTestId('reaction-picker');
      await expect(picker).toBeVisible();
      const addBtn = picker.getByRole('button', { name: 'Add', exact: true });

      const pickerBox = await picker.boundingBox();
      const addBox = await addBtn.boundingBox();
      expect(pickerBox, 'picker bounding box').not.toBeNull();
      expect(addBox, 'Add button bounding box').not.toBeNull();
      expect(addBox.x + addBox.width).toBeLessThanOrEqual(pickerBox.x + pickerBox.width + 1);
      expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(viewport.width);

      await page.keyboard.press('Escape');
    }
  });

  test('CN-RX-003 (AC-RX-01): a reaction on a document comment shows in the comments panel and toggles off', { tag: ['@po-1223'] }, async ({ primary_user, commonFunction }) => {
    const { page, collaboratorsApi: api } = primary_user;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('comment-react'), 'Stream suite (safe to delete)');
    try {
      const doc = await api.createDoc(nest.id, { title: 'Harbour Notes', content: '# Harbour Notes\n\nThe harbour opens at dawn.\n' });
      await api.addComment(nest.id, doc.id, 'Is dawn still right in winter?');

      const comments = new DocumentCommentsPage(page);
      const panel = page.getByTestId('annotations-panel');
      await comments.openRail(nest.id, doc.id);
      await panel.getByTestId('reaction-add').click();
      await page.getByTestId('reaction-picker').getByRole('button', { name: 'React with 👍' }).click();

      const chip = panel.getByTestId('reaction').filter({ hasText: '👍' });
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await comments.openRail(nest.id, doc.id);
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await chip.click();
      await expect(chip).toHaveCount(0);
    } finally {
      await api.deleteCreatedNests().catch(() => {});
    }
  });
});
