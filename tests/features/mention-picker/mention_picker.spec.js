/**
 * The @-mention list in a comment box (PO-1632)
 *
 * - The owner seeds a nest with one document over REST and shares it with
 *   secondary_user, so there is someone to mention. The nest is deleted after.
 * - The UI is driven only for the comment box: type `@`, then pick by keyboard.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe('Mention picker', { tag: ['@regression', '@area-agent-team-stream-and-chat', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must be configured. See tests/env.template.');

  /** @type {{ api: any, nestId: string, docId: string } | null} */
  let seeded = null;

  test.beforeAll(async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const api = primary_user.collaboratorsApi;
    const nest = await api.createNest(commonFunction.generateEntityName('mention-picker'), 'Mention picker suite (safe to delete)');
    const doc = await api.createDoc(nest.id, { title: 'Mention Doc' });
    const share = await api.grant(nest.id, secondaryRole.email, 'write');
    test.skip(share.status === 402, 'No free Editor seat on this server.');
    expect(share.ok, `share: HTTP ${share.status}`).toBe(true);
    seeded = { api, nestId: nest.id, docId: doc.id };
  });

  test.afterAll(async () => {
    await seeded?.api.deleteCreatedNests().catch(() => {});
  });

  test('PO-1632 EX-4 the list opens fully on screen; Down then Enter inserts the person', async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    await page.goto(`/nest/${seeded.nestId}?doc=${encodeURIComponent(seeded.docId)}`);

    const rail = page.locator('[data-testid="document-comments-rail"]');
    if (!(await rail.isVisible())) await page.locator('[data-testid="document-editor-comments-toggle"]').click();
    const box = rail.locator('textarea').last();
    await box.click(); // turns comment mode on
    await box.pressSequentially(`@${secondaryRole.email.slice(0, 4)}`);

    const list = page.locator('[data-testid="mention-picker"]');
    await expect(list).toBeVisible();
    const r = await list.boundingBox();
    const viewport = page.viewportSize();
    expect(r.y, 'list starts on screen').toBeGreaterThanOrEqual(0);
    expect(r.y + r.height, 'list ends on screen').toBeLessThanOrEqual(viewport.height);

    await box.press('ArrowDown');
    await box.press('Enter');
    await expect(list).toBeHidden();
    // PO-1650 EX-4/EX-5 (#717): the picker inserts the person's short handle (the email's local part when it is
    // unique in the list), or the full email when it is not. Either one names exactly this person.
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const [local] = secondaryRole.email.split('@');
    await expect(box).toHaveValue(new RegExp(`@(${esc(secondaryRole.email)}|${esc(local)})\\s`, 'i'));
  });
});
