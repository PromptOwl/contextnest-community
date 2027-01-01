/** PO-1844: layout assertions must detect clipped text, including clipping by ancestors. */
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

// A short, recognizable nest name, with a deliberately long document title.
const TITLE = '[Pricing policy] Discount ladder and returns window for regional customer accounts';

async function expectUnclipped(locator) {
  await expect(locator).toBeVisible();
  await expect(async () => {
    expect(await locator.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 1) return 'text overflows its box';
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent);
        if (/(hidden|clip|auto|scroll)/.test(css.overflowX)) {
          const bounds = parent.getBoundingClientRect();
          if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1) return 'clipped by ancestor';
        }
      }
      return rect.left >= 0 && rect.right <= innerWidth + 1 ? 'fully visible' : 'outside viewport';
    })).toBe('fully visible');
  }).toPass({ timeout: 5000 });
}

test.describe('Document header preserves location and status', { tag: ['@regression', '@area-nest-home-and-information-architecture', '@area-stream-and-pins'] }, () => {
  test.skip(!samples.primary_user || !samples.secondary_user, 'Two authenticated accounts are required.');
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length) await cleanups.pop()();
  });

  async function arrange(primary, secondary, commonFunction) {
    await primary.initialize();
    await secondary.initialize();
    const owner = primary.reviewQueueApi;
    const author = secondary.reviewQueueApi;
    const nest = await owner.createNest(commonFunction.generateEntityName('Finance'), 'PO-1844 header layout');
    cleanups.push(() => owner.deleteCreatedNests());
    cleanups.push(() => owner.settleNotificationsFor(nest.id));
    cleanups.push(() => author.settleNotificationsFor(nest.id));
    await owner.governNest(nest.id);
    // Do not fall back to an admin: this regression specifically needs an editor.
    await owner.addCollaborator(nest.id, samples.secondary_user.email, 'write');
    await author.settleInvitesFor(nest.id);
    const doc = await author.createDoc(nest.id, { title: TITLE });
    return { owner, author, nest, doc };
  }

  for (const state of ['sent-back', 'draft', 'rejected']) {
    test('CN-RAIL-013 EX-1: editor keeps the nest name beside all three actions at 1440px — ' + state, { tag: ['@po-1844'] }, async ({ primary_user, secondary_user, commonFunction }) => {
      const { owner, author, nest, doc } = await arrange(primary_user, secondary_user, commonFunction);
      if (state !== 'draft') {
        await author.submitForReview(nest.id, doc.id);
        await owner.expectOk('POST', `/nests/${nest.id}/nodes/${doc.id}/reject`, {
          note: 'Please clarify the discount ladder.',
          ...(state === 'rejected' ? { kind: 'reject' } : {}),
        });
      }
      const page = secondary_user.page;
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/nest/${nest.id}?doc=${encodeURIComponent(doc.id)}`);
      const actions = page.getByTestId('document-editor-actions-top');
      await expect(actions).toBeVisible();
      for (const action of ['discard', 'submit', 'save']) {
        await expectUnclipped(actions.getByTestId(`document-editor-${action}`));
      }
      const nestCrumb = page.getByTestId('header-breadcrumb').getByRole('button', { name: nest.name, exact: true });
      await expectUnclipped(nestCrumb);
      // Hiding the rail must not reintroduce the squeeze when labels expand.
      await page.getByTestId('document-sidebar-collapse').click();
      await expectUnclipped(nestCrumb);
      await page.screenshot({ path: test.info().outputPath(`${state}-1440.png`) });
    });
  }

  test('CN-RAIL-016 EX-2: reviewer sees In review in full at 1440px', { tag: ['@po-1844'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    const { author, nest, doc } = await arrange(primary_user, secondary_user, commonFunction);
    await author.submitForReview(nest.id, doc.id);
    const page = primary_user.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/nest/${nest.id}?doc=${encodeURIComponent(doc.id)}`);
    const badge = page.getByTestId('document-status-pending_review');
    await expect(badge).toHaveText('In review');
    await expectUnclipped(badge);
    await page.getByTestId('document-sidebar-collapse').click();
    await expectUnclipped(badge);
    await page.screenshot({ path: test.info().outputPath('review-1440.png') });
  });
});