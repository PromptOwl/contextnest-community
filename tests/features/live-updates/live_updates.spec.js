/**
 * Live updates across screens and tabs — CN-LIVE-001 … CN-LIVE-005
 * (#767 walk-through W-1 to W-4, W-8).
 *
 * The app holds ONE live stream per browser (`GET /me/events`). Every screen
 * that shows review state (Home, My Work, the review pane, the nest Stream,
 * the author's Sent back) re-reads on its signals, and chat rides the same
 * stream. These tests cross screens and people without a reload, and time
 * each change against a bound well under the old 30 s polls.
 *
 * - The primary owns a fresh nest with self-approve on, so it reviews; the
 *   secondary writes in it and submits. Preconditions go through REST; the
 *   UI is only read.
 * - The e2e server is plain HTTP/1.1, where Chrome allows six connections per
 *   host: CN-LIVE-004 opens six chat tabs in one browser.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const secondaryRole = samples.secondary_user ?? null;
const NEEDS_SECOND_ACCOUNT = 'secondary_user is not configured: the changes are raised by a second account.';

/** "Live": well under the 30 s polls this replaces, with room for a slow CI box. */
const LIVE = { timeout: 5_000 };

/** A fresh nest: the primary owns and reviews, the secondary writes. */
async function seed(primary_user, secondary_user, commonFunction, label) {
  await primary_user.initialize();
  await secondary_user.initialize();
  const owner = primary_user.myWorkApi;
  const author = secondary_user.myWorkApi;
  const nest = await owner.createNest(commonFunction.generateEntityName(`live-${label}`), 'Seeded by the live updates suite');
  await owner.setSelfApprove(nest.id, true);
  await owner.shareForAuthoring(nest.id, secondaryRole.email);
  const change = async (title) => {
    const node = await author.createDocument(nest.id, { title });
    await author.submitForReview(nest.id, node.id, 'please');
    return node;
  };
  return { owner, author, nest, change };
}

/** Open the change titled `title` in My Work's Needs your decision. */
async function openInMyWork(page, title) {
  await page.goto('/my-work');
  await page.getByTestId('my-work-tab-reviews').click();
  await page.getByTestId('my-work-queue-review').click();
  await page.getByTestId('my-work').getByText(title, { exact: true }).first().click();
  await expect(page.getByTestId('review-pane-approve')).toBeVisible({ timeout: 15_000 });
}

test.describe('Live updates', { tag: ['@regression', '@area-stream-and-pins'] }, () => {
  test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);

  test('CN-LIVE-001 #767 W-1: a change withdrawn while its pane is open loses Publish at once', async ({ primary_user, secondary_user, commonFunction }) => {
    const { author, nest, change } = await seed(primary_user, secondary_user, commonFunction, 'w1');
    const title = `Returns window ${Date.now()}`;
    const node = await change(title);
    const page = primary_user.page;
    await openInMyWork(page, title);

    const res = await author.cancelReview(nest.id, node.id);
    expect(res.ok, `withdraw → ${res.status}`).toBe(true);

    // The list and the pane agree: the row goes, Publish goes with it, and
    // the pane says which change is no longer waiting.
    await expect(page.getByTestId('review-pane-approve')).toHaveCount(0, LIVE);
    await expect(page.getByTestId('my-work-row').filter({ hasText: title })).toHaveCount(0, LIVE);
    await expect(page.getByText('Not waiting for review')).toBeVisible(LIVE);
    await expect(page.getByTestId('my-work').getByText(title, { exact: true })).toBeVisible();
  });

  test('CN-LIVE-002 #767 W-2: Home, My Work and the nest Stream drop a withdrawn change together', async ({ primary_user, secondary_user, commonFunction }) => {
    const { author, nest, change } = await seed(primary_user, secondary_user, commonFunction, 'w2');
    const stamp = Date.now();
    const kept = await change(`Refund policy ${stamp}`);
    const gone = await change(`Discount ladder ${stamp}`);
    const ctx = primary_user.context;
    const home = primary_user.page;
    const myWork = await ctx.newPage();
    const stream = await ctx.newPage();
    await home.goto('/');
    await myWork.goto('/my-work');
    await stream.goto(`/nest/${nest.id}?tab=stream`);
    for (const p of [home, myWork, stream]) {
      await expect(p.getByText(`Discount ladder ${stamp}`).first()).toBeVisible({ timeout: 15_000 });
    }
    await expect(stream.getByTestId('nest-stream-needs-count')).toHaveText('2', { timeout: 15_000 });

    const res = await author.cancelReview(nest.id, gone.id);
    expect(res.ok, `withdraw → ${res.status}`).toBe(true);

    // All three, without a reload, within the same few seconds.
    await expect(stream.getByTestId('nest-stream-needs-count')).toHaveText('1', LIVE);
    await expect(stream.getByTestId('nest-stream-pending').filter({ hasText: `Discount ladder ${stamp}` })).toHaveCount(0, LIVE);
    await expect(home.getByTestId('home-rail-decision').filter({ hasText: `Discount ladder ${stamp}` })).toHaveCount(0, LIVE);
    await expect(myWork.getByTestId('my-work-row').filter({ hasText: `Discount ladder ${stamp}` })).toHaveCount(0, LIVE);
    await expect(stream.getByTestId('nest-stream-pending').filter({ hasText: `Refund policy ${stamp}` })).toHaveCount(1);
    await author.cancelReview(nest.id, kept.id);
    await myWork.close();
    await stream.close();
  });

  test("CN-LIVE-003 #767 W-3: the author's Sent back moves the moment the reviewer sends a change back", async ({ primary_user, secondary_user, commonFunction }) => {
    const { owner, nest, change } = await seed(primary_user, secondary_user, commonFunction, 'w3');
    const title = `Shipping rules ${Date.now()}`;
    const node = await change(title);
    const page = secondary_user.page;
    await page.goto('/my-work');
    await page.getByTestId('my-work-tab-reviews').click();
    const tab = page.getByTestId('my-work-queue-sent_back');
    await tab.click();
    // The account may hold sent-back drafts from other suites: count from here.
    await expect(tab).toHaveText(/^Sent back\d*$/, { timeout: 15_000 });
    const count = async () => Number((await tab.innerText()).replace(/\D/g, '') || 0);
    const before = await count();

    await owner.expectOk('POST', `/nests/${nest.id}/nodes/${node.id}/reject`, { note: 'Add the VAT line' });

    await expect.poll(count, LIVE).toBe(before + 1);
    await expect(page.getByTestId('my-work').getByText(title, { exact: true }).first()).toBeVisible(LIVE);
  });

  test("CN-LIVE-005 #767 W-8: the cross-nest Stream takes the review buttons off a change withdrawn elsewhere", async ({ primary_user, secondary_user, commonFunction }) => {
    const { owner, author, nest, change } = await seed(primary_user, secondary_user, commonFunction, 'w8');
    // The cross-nest Stream is experimental and off by default: a superadmin
    // turns it on for this test and back off after.
    const before = (await owner.request('GET', '/admin/settings')).data?.experimental_doc_stream_enabled;
    const on = await owner.request('PATCH', '/admin/settings', { experimental_doc_stream_enabled: true });
    test.skip(!on.ok, `the primary account cannot switch the experimental Stream on (HTTP ${on.status})`);
    try {
      const title = `Tax notes ${Date.now()}`;
      const node = await change(title);
      const page = primary_user.page;
      await page.goto('/stream');
      await expect(page.getByTestId('doc-stream')).toBeVisible({ timeout: 15_000 });
      const post = page.getByTestId('stream-post').filter({ hasText: title }).first();
      await expect(post.getByTestId('stream-request-changes')).toBeVisible({ timeout: 15_000 });

      const res = await author.cancelReview(nest.id, node.id);
      expect(res.ok, `withdraw → ${res.status}`).toBe(true);

      await expect(post.getByTestId('stream-request-changes')).toHaveCount(0, LIVE);
      await expect(post.getByTestId('stream-approve')).toHaveCount(0, LIVE);
    } finally {
      await owner.request('PATCH', '/admin/settings', { experimental_doc_stream_enabled: !!before });
    }
  });

  test('CN-LIVE-004 #767 W-4: six chat tabs keep the app answering, and a post reaches every tab', async ({ primary_user, secondary_user, commonFunction }) => {
    const { owner, author, nest } = await seed(primary_user, secondary_user, commonFunction, 'w4');
    // Every nest starts with #general (PO-1853 EX-1); a server with it off still gets one here.
    const made = await owner.request('POST', `/nests/${nest.id}/channels`, { name: 'general', purpose: 'Team talk' });
    expect(made.ok || made.status === 409, `channel: HTTP ${made.status}`).toBe(true);
    const ctx = primary_user.context;
    const tabs = [primary_user.page];
    for (let i = 1; i < 6; i++) tabs.push(await ctx.newPage());
    for (const p of tabs) {
      await p.goto(`/nest/${nest.id}/chat`, { timeout: 20_000 });
      await expect(p.getByText('general').first()).toBeVisible({ timeout: 20_000 });
    }

    // A plain request from the first tab still gets a connection.
    const health = await tabs[0].evaluate(async () => {
      const t = performance.now();
      const c = new AbortController();
      setTimeout(() => c.abort(), 5000);
      try {
        const r = await fetch('/health', { signal: c.signal, cache: 'no-store' });
        return { status: r.status, ms: performance.now() - t };
      } catch (e) {
        return { status: 0, ms: performance.now() - t };
      }
    });
    expect(health.status, `GET /health from tab 1 with six chat tabs open (${Math.round(health.ms)} ms)`).toBe(200);

    const text = `Cut-off moves to 3pm ${Date.now()}`;
    await author.expectOk('POST', `/nests/${nest.id}/nodes/${encodeURIComponent('nodes/channels/general')}/annotations`, { body: text });
    for (const p of tabs) {
      await p.getByText('general').first().click();
    }
    for (const [i, p] of tabs.entries()) {
      await expect(p.getByText(text).first(), `tab ${i + 1}`).toBeVisible({ timeout: 10_000 });
    }
    for (const p of tabs.slice(1)) await p.close();
  });
});
