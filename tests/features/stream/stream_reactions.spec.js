/**
 * Stream & comment reactions (po-1223) — CN-RX-001 … CN-RX-003
 *
 * Covers AC-RX-02 (react on a stream post updates immediately without reload),
 * AC-RX-01 (toggle reaction on a document comment thread), and responsive
 * layout of the ReactionPicker popover (Add button must not overflow/clip).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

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

  test('CN-RX-001 (AC-RX-02): reacting to a stream post updates without a reload and toggles cleanly', async ({ primary_user }) => {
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

  test('CN-RX-002: ReactionPicker stays within bounds on desktop and mobile (390px)', async ({ primary_user }) => {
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

  test('CN-RX-003 (AC-RX-01): reacting via document comment API reflects in Comments UI', async ({ primary_user }) => {
    const { page } = primary_user;
    test.skip(postsIn(test) < 1, 'The stream is empty for this account.');
    await page.goto('/stream');
    const post = page.getByTestId('stream-post').first();
    await post.getByTestId('stream-open').click();

    const panel = page.getByTestId('annotations-panel');
    const panelVisible = await panel.isVisible().catch(() => false);
    test.skip(!panelVisible, 'Comments panel is not visible for the first stream document.');

    const addTrigger = panel.getByTestId('reaction-add').first();
    const hasComment = await addTrigger.isVisible().catch(() => false);
    test.skip(!hasComment, 'No existing comment on the first stream document.');

    await addTrigger.click();
    const picker = page.getByTestId('reaction-picker');
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'React with 👍' }).click();

    const chip = panel.getByTestId('reaction').filter({ hasText: '👍' }).first();
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');

    // Toggle back off to keep the document clean.
    await chip.click();
    await expect(panel.getByTestId('reaction').filter({ hasText: '👍' })).toHaveCount(0);
  });
});
