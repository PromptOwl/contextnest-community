/**
 * Rollup 13 (PO-1853, "no friction"): the frictions the independent walk of
 * PR #783 found on the screens this rollup changed, as journeys.
 *
 *   W-10  Chat opens on #general with the composer focused (EX-1 "the
 *         composer is ready").
 *   W-1   Channel Members → Add people → an address outside the nest: the
 *         "Add to the nest" offer opens inside the sheet (one click), and
 *         Escape cancels it visibly, leaving the sheet open.
 *   W-9   A reader in #general is not offered "Add people" (everyone in the
 *         nest is already in it, and they cannot add anyone from outside).
 *   W-5   Invite → Send invite: the cursor stays in the address box for the
 *         next person (EX-11).
 *
 * primary_user (Priya) owns an AUTO_ nest; secondary_user (Vic) is a reader.
 * Team chat is a server switch: with it off the suite skips, and
 * CN_EXPECT_TEAM_CHAT=1 turns that skip into a failure.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe('No friction: the walk of Rollup 13', { tag: ['@regression', '@area-nest-home-and-information-architecture', '@area-sharing-visibility-and-access'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must be configured. See tests/env.template.');

  let seeded = null;
  let skipReason = null;

  test.beforeAll(async ({ primary_user, commonFunction }) => {
    test.setTimeout(120_000);
    await primary_user.initialize();
    const api = primary_user.chatApi;
    const nest = await api.createNest(commonFunction.generateEntityName('no-friction'), 'No-friction walk suite (safe to delete)');
    seeded = { api, nestId: nest.id };
    if (!(await api.chatOn(nest.id))) {
      if (process.env.CN_EXPECT_TEAM_CHAT === '1') throw new Error('Team chat is off on the server under test (TEAM_CHAT_ENABLED).');
      skipReason = 'Team chat is off on the server under test (TEAM_CHAT_ENABLED).';
      return;
    }
    const share = await api.grant(nest.id, secondaryRole.email, 'read');
    expect(share.ok, `share: HTTP ${share.status}`).toBe(true);
  });

  test.afterAll(async () => {
    await seeded?.api.deleteCreatedNests().catch(() => {});
  });

  test.beforeEach(() => {
    test.skip(!!skipReason, skipReason ?? '');
  });

  test('W-10 Chat opens on #general with the composer focused', async ({ primary_user }) => {
    await primary_user.initialize();
    const chat = primary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await expect(chat.channelComposer.locator('textarea')).toBeFocused();
  });

  test('W-1 the add-to-the-nest offer opens inside the Members sheet; Escape cancels it visibly; Add is one click', async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    const outsider = `w1-${Date.now()}@outside.example.com`;
    await primary_user.chatPage.openChannel(seeded.nestId, 'general');
    const sheet = page.getByTestId('chat-members');

    const offer = async () => {
      await page.getByTestId('chat-members-open').click();
      await expect(sheet).toBeVisible();
      await sheet.getByTestId('member-add').click();
      await sheet.getByLabel('Find a person or an agent').fill(outsider);
      await sheet.getByTestId('people-option-outsider').click();
      await sheet.getByTestId('member-add-confirm').click();
      const card = sheet.getByTestId('mention-invite-prompt');
      await expect(card).toBeVisible();
      return card;
    };

    // Escape: the offer goes, with a line that says so; the sheet stays.
    await offer();
    await page.keyboard.press('Escape');
    await expect(sheet.getByTestId('mention-invite-prompt')).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await expect(page.getByText(`${outsider} was not added`)).toBeVisible();
    // Only one card anywhere: none behind the sheet either.
    await expect(page.getByTestId('mention-invite-prompt')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // Add to the nest: one click, and they are in #general. On a private nest
    // the add takes a seat (PO-1868), so the billing confirm comes first.
    const card = await offer();
    await expect(page.getByTestId('mention-invite-prompt')).toHaveCount(1);
    await card.getByTestId('mention-invite-nest').click();
    await page.getByTestId('billing-confirm').click();
    await expect(page.getByText(`${outsider} is in this nest and in #general`)).toBeVisible();
    await expect(sheet.getByTestId('mention-invite-prompt')).toHaveCount(0);
    const list = await primary_user.chatApi.listCollaborators(seeded.nestId);
    expect(list.map((c) => (c.email || '').toLowerCase())).toContain(outsider);
  });

  test('W-9 a reader in #general is not offered Add people', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const page = secondary_user.page;
    await secondary_user.chatPage.openChannel(seeded.nestId, 'general');
    await page.getByTestId('chat-members-open').click();
    const sheet = page.getByTestId('chat-members');
    await expect(sheet.getByTestId('member-list')).toBeVisible();
    await expect(sheet.getByTestId('member-add')).toHaveCount(0);
  });

  test('W-5 after Send invite the cursor stays in the address box', async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    await page.goto(`/nest/${seeded.nestId}`);
    await page.getByTestId('nest-invite').click();
    const box = page.getByTestId('collab-person-input');
    await expect(box).toBeFocused();
    await box.fill(`w5-${Date.now()}@outside.example.com`);
    await page.getByRole('button', { name: 'Send invite' }).click();
    // PO-1868: a new person on a private nest takes a seat; confirm it.
    await page.getByTestId('billing-confirm').click();
    await expect(box).toHaveValue('');
    await expect(box).toBeFocused();
  });
});
