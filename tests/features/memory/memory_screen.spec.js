/**
 * Memory screen — screen-only examples (PRD section 6), CN-MEM-*.
 *
 * Page under test: Nest → Setup → Memory, the Forget digest pane in My Work,
 * Control room → Memory.
 *
 * Conventions
 * -----------
 * - Written blind (stage 6a) before the screen exists. The rows here are the
 *   ones only a browser can check: loading skeletons, error callouts, ticks
 *   and button labels, copy on the strip, tab order. Their server halves are
 *   the vitest suites in test/memory/.
 * - The primary account owns one seeded nest (AUTO_ name, registered for
 *   teardown). Memory responses are stubbed at the network boundary
 *   (tests/src/lib/memory_stubs.js) with the PRD's response shapes, so the
 *   states are forced, not raced.
 * - data-testids used are listed in test/memory/TESTIDS.md.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import MemoryPage from '../../src/page_factory/app/memory_page.js';
import MyWorkPage from '../../src/page_factory/app/my_work_page.js';
import { stubMemory, stubDigest, digest, stubControlRoomMemory } from '../../src/lib/memory_stubs.js';

const primaryRole = samples.primary_user ?? null;
/**
 * The primary account's signed-in page. Playwright's default `page` has no
 * session; the role fixture signs in only `primary_user.page` (base_test.js).
 * @returns {Promise<import('@playwright/test').Page>}
 */
async function signedIn(primary_user) {
  await primary_user.initialize();
  return primary_user.page;
}

/** @type {{ nestId: string } | null} */
let seeded = null;

test.describe('Memory screen', { tag: ['@regression', '@area-agents-hire-metacognition-and-plugins'] }, () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test.beforeAll(async ({ primary_user }) => {
    await primary_user.initialize();
    const nest = await primary_user.dashboardApi.createNest(primary_user.commonFunction.generateEntityName('memory'));
    seeded = { nestId: nest.id };
  });

  test('EX-1.1 the rule-list request has not answered yet: both tables show their column headers with 3 skeleton rows each; no empty-state copy appears while loading', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubMemory(page, seeded.nestId, 'pending');
    await memory.goto(seeded.nestId);
    await expect(memory.headers('learn')).toHaveText(['Rule', 'Last run', 'Next run', /Proposals\s*this month/, /Approved\s*all time/, /Cost\s*this month/]);
    await expect(memory.headers('forget')).toHaveText(['Rule', 'Last run', 'Next run', /Proposals\s*this month/, /Approved\s*all time/, /Cost\s*this month/, 'Backlog']);
    await expect(memory.skeletonRows('learn')).toHaveCount(3);
    await expect(memory.skeletonRows('forget')).toHaveCount(3);
    await expect(page.getByText(/Nothing is (learning|being forgotten)/)).toHaveCount(0);
  });

  test('EX-1.2 (screen) Dana opens Memory: the Learn table has no Backlog column; Setup section 3 is titled "Memory"', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubMemory(page, seeded.nestId);
    await memory.goto(seeded.nestId);
    await expect(memory.row('Keep meeting captures current')).toBeVisible();
    await expect(memory.headers('learn').filter({ hasText: 'Backlog' })).toHaveCount(0);
    await expect(memory.headers('forget').filter({ hasText: 'Backlog' })).toHaveCount(1);
    await page.goto(`/nest/${seeded.nestId}/setup`);
    await expect(memory.setupSection(3)).toContainText('Memory');
    await expect(memory.setupSection(3)).not.toContainText('Metacognition agents');
  });

  test('EX-1.4 (screen) the strip reads "AI cost this month $3.20 of $40.00 cap" and "Review budget this week 9 of 25 digest lines · 16 left"', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubMemory(page, seeded.nestId);
    await memory.goto(seeded.nestId);
    await expect(memory.stripCost).toContainText('AI cost this month $3.20 of $40.00 cap');
    await expect(memory.stripBudget).toContainText('Review budget this week 9 of 25 digest lines · 16 left');
  });

  test('EX-1.5 (screen) a nest with no rules: Learn shows "Nothing is learning into this nest yet" with "Add a Learn rule" and "Ask Hootie to suggest one"; Forget shows "Nothing is being forgotten, so agents can still quote old notes", two starters each with "Set up with Hootie", and "Add a Forget rule"; the strip reads "0 of 25 digest lines · 25 left"', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubMemory(page, seeded.nestId, {
      settings: { weekly_review_budget: 25, used_this_week: 0, left_this_week: 25, week_resets_at: '2026-12-21T00:00:00Z', cost_cap_usd: 40, cost_this_month_usd: 0, can_change_budget: true, can_change_cap: true },
      strip: {},
      learn: [],
      forget: [],
      starters: [
        // Starter shape is not in the PRD (questions.md Q26).
        { id: 'expired_review_by', title: 'Watch expired review_by dates', match_count: 12, config: { scope: { folders: [], tags: [] }, due_when: { review_by_passed: true }, prompt: 'Retire a note whose review_by has passed if a newer note replaces it. Otherwise ask its owner to refresh it.', cadence: { unit: 'day', every: 1, at: '06:00' } } },
        { id: 'old_meetings', title: 'Retire meeting notes older than 180 days', match_count: 84, config: { scope: { folders: ['/meetings'], tags: [] }, due_when: { untouched_days: 180 }, prompt: 'Retire a meeting note when nothing in it is still open. Keep the rest.', cadence: { unit: 'week', every: 1, weekday: 'mon', at: '06:00' } } },
      ],
    });
    await memory.goto(seeded.nestId);
    await expect(memory.learnEmpty).toContainText('Nothing is learning into this nest yet');
    await expect(memory.learnEmpty.getByRole('button', { name: 'Add a Learn rule' })).toBeVisible();
    await expect(memory.learnEmpty.getByRole('button', { name: 'Ask Hootie to suggest one' })).toBeVisible();
    await expect(memory.forgetEmpty).toContainText('Nothing is being forgotten, so agents can still quote old notes');
    await expect(memory.forgetEmpty).toContainText('Watch expired review_by dates · 12 notes');
    await expect(memory.forgetEmpty).toContainText('Retire meeting notes older than 180 days · 84 notes match today');
    await expect(memory.forgetEmpty.getByRole('button', { name: 'Set up with Hootie' })).toHaveCount(2);
    await expect(memory.forgetEmpty.getByRole('button', { name: 'Add a Forget rule' })).toBeVisible();
    await expect(memory.stripBudget).toContainText('0 of 25 digest lines · 25 left');
  });

  test('EX-1.7 Memory is loaded with F1–F4 and the next refresh returns HTTP 500: an error callout with "Retry" above the tables; the rows stay, greyed and marked stale; Pause and Run now disabled on stale rows; never blank', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubMemory(page, seeded.nestId, 'ok-then-error');
    await memory.goto(seeded.nestId);
    await expect(memory.row('Superseded pricing notes')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.reload();
    await expect(memory.errorCallout).toBeVisible();
    await expect(memory.retry).toBeVisible();
    for (const name of ['Superseded pricing notes', 'Expired review_by dates', 'Meeting notes older than 180 days', 'Customer contacts who have left']) {
      await expect(memory.row(name)).toBeVisible();
      await expect(memory.row(name)).toHaveAttribute('data-stale', 'true');
      await expect(memory.rowButton(name, 'Run now')).toBeDisabled();
      await expect(memory.rowButton(name, 'Pause')).toBeDisabled();
    }
  });

  test('EX-1.8 the first rule-list request returns HTTP 500: an error callout with "Retry" and no rows; no "Nothing is…" copy; Retry re-requests the list', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    const calls = await stubMemory(page, seeded.nestId, 'error');
    await memory.goto(seeded.nestId);
    await expect(memory.errorCallout).toBeVisible();
    await expect(page.getByTestId('memory-rule-row')).toHaveCount(0);
    await expect(page.getByText(/Nothing is/)).toHaveCount(0);
    const before = calls.calls;
    await memory.retry.click();
    await expect.poll(() => calls.calls).toBeGreaterThan(before);
  });

  test('EX-3.2 (screen) Marcus reads the 8-line digest: all lines ticked; the main button reads "Approve 8"; "delete" appears nowhere in the pane', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubDigest(page, { detail: digest() });
    await new MyWorkPage(page).goto();
    await page.getByText('Forget digest · Superseded pricing notes · 8 lines').click();
    await expect(memory.digestLines).toHaveCount(8);
    for (let i = 0; i < 8; i++) await expect(memory.digestLineCheckbox(i)).toBeChecked();
    await expect(memory.digestApprove).toHaveText('Approve 8');
    await expect(memory.digestPane).not.toContainText(/delete/i);
  });

  test('EX-3.3 Marcus unticks 1 line, then clicks "Untick all": the button reads "Approve 7", then "Keep all 8"', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubDigest(page, { detail: digest() });
    await new MyWorkPage(page).goto();
    await page.getByText('Forget digest · Superseded pricing notes · 8 lines').click();
    await memory.digestLineCheckbox(0).uncheck();
    await expect(memory.digestApprove).toHaveText('Approve 7');
    await memory.digestUntickAll.click();
    await expect(memory.digestApprove).toHaveText('Keep all 8');
  });

  test('EX-3.24 the digest request has not answered: the pane shows a skeleton with the headline area and 3 line placeholders; Approve is disabled until the lines load', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    await stubDigest(page, { detail: 'pending' });
    await new MyWorkPage(page).goto();
    await page.getByText(/Forget digest/).first().click();
    await expect(memory.digestSkeleton).toBeVisible();
    await expect(memory.digestSkeleton.getByTestId('memory-digest-skeleton-headline')).toBeVisible();
    await expect(memory.digestSkeleton.getByTestId('memory-digest-skeleton-line')).toHaveCount(3);
    await expect(memory.digestApprove).toBeDisabled();
  });

  test('EX-3.25 the decide request returns HTTP 500 when Marcus clicks "Approve 8": "Couldn\'t approve. Nothing was changed. Try again."; the lines and ticks stay as they were', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    const memory = new MemoryPage(page);
    const state = await stubDigest(page, { detail: digest(), decide: 'error' });
    await new MyWorkPage(page).goto();
    await page.getByText('Forget digest · Superseded pricing notes · 8 lines').click();
    await memory.digestApprove.click();
    await expect.poll(() => state.decides).toBe(1);
    await expect(memory.digestError).toHaveText("Couldn't approve. Nothing was changed. Try again.");
    await expect(memory.digestLines).toHaveCount(8);
    for (let i = 0; i < 8; i++) await expect(memory.digestLineCheckbox(i)).toBeChecked();
    await expect(memory.digestApprove).toHaveText('Approve 8');
  });

  test('EX-4.1 (screen) Sam opens Control room: a "Memory" tab appears after "How it works"', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    test.skip(!(await primary_user.dashboardApi.isServerAdmin()), 'Control room → Memory is for superadmins; the primary account is not one.');
    const memory = new MemoryPage(page);
    await memory.gotoControlRoom();
    await expect(memory.controlRoomTabs.filter({ hasText: 'Memory' })).toBeVisible();
    const names = await memory.controlRoomTabs.allTextContents();
    expect(names.findIndex((n) => /Memory/.test(n))).toBe(names.findIndex((n) => /How it works/.test(n)) + 1);
  });

  test('EX-4.10 GET /api/control-room/memory first shows a skeleton, then returns HTTP 500: first a skeleton table with headers and no empty copy; then an error callout with Retry and no rows', async ({ primary_user }) => {
    const page = await signedIn(primary_user);
    test.skip(!(await primary_user.dashboardApi.isServerAdmin()), 'Control room → Memory is for superadmins; the primary account is not one.');
    const memory = new MemoryPage(page);
    const gate = await stubControlRoomMemory(page);
    await memory.gotoControlRoom();
    await expect(memory.controlRoomTable.getByRole('columnheader').first()).toBeVisible();
    await expect(memory.controlRoomTable.getByTestId('memory-skeleton-row').first()).toBeVisible();
    await expect(page.getByText('No Learn or Forget rules in any nest yet.')).toHaveCount(0);
    gate.release();
    await expect(memory.controlRoomError).toBeVisible();
    await expect(memory.controlRoomError.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(memory.controlRoomTable.getByTestId('control-room-memory-row')).toHaveCount(0);
  });
});

