/**
 * My Work Test Suite — CN-WORK-001 … CN-WORK-026
 *
 * Page under test: ui/src/pages/app/my-work/page.tsx (route `/my-work`): the
 * queues, the pane that opens a row (ReviewPane's decision rail, or the
 * request pane) and the governance ReasonDialog.
 *
 * Conventions
 * -----------
 * - My Work is an inbox: it shows what *other people* asked of the caller. So
 *   the rows are raised for real by a second account (`secondary_user`), which
 *   writes in a nest the primary owns — it submits documents for review and
 *   flags documents, folders and the nest for deletion or archiving. Every
 *   case that needs someone else's request skips when no second account is
 *   configured (see tests/env.template).
 * - Preconditions go through the REST API via `role.myWorkApi`; the UI is only
 *   driven for the behaviour under test.
 * - The whole suite shares one seeded nest (AUTO_ name, registered for
 *   teardown) rather than a nest per test: the dashboard suite runs alongside
 *   this one on the same account and counts that account's nests, so this
 *   suite changes that count as rarely as it can. Each test withdraws whatever
 *   it left pending, so the next one starts from a quiet nest.
 * - A few states cannot be arranged from a real account — the loading spinner,
 *   the empty inbox, more than 8 unread notifications, "Mark all read" (which
 *   would clear the account's real inbox), 51 reviews in one nest and a second
 *   page of them. Those are driven through `src/lib/my_work_stubs.js`, which
 *   serves the real response shape to the real UI. Each such test says so.
 * - The account's inbox is not assumed to be otherwise empty: rows are located
 *   by the unique titles and reasons a test seeded, and counts are asserted
 *   against the response the page itself rendered.
 * - The suite runs serially (see `mode: 'serial'` in playwright.config.js).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { getEntities } from '../../src/lib/entity_registry.js';
import MyWorkApi from '../../src/lib/my_work_api.js';
import {
  reviewItem,
  reviewItems,
  notificationRow,
  emptyWork,
  stubMyWork,
  stubNotifications,
  holdMyWork,
  captureNotificationsRead,
} from '../../src/lib/my_work_stubs.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

const NEEDS_SECOND_ACCOUNT =
  'secondary_user is not configured — My Work rows are raised by a second account. See tests/env.template.';

/**
 * How long a decision may take to land. On nest-dev an approve, reject or
 * delete commits to the vault and answers in 5–11s (a bulk approve of two took
 * 11s), well past the 5s expect default; locally it is well under a second.
 * Only the first check after a write waits this long — once it has landed,
 * the rest read settled state.
 */
const WRITE = { timeout: 30_000 };

// ── Shared helpers ─────────────────────────────────────────────────────────

/** Name suffix that marks this suite's shared nest in the entity registry. */
const WORK_NEST_SUFFIX = 'my-work';

/**
 * Undo steps for whatever the running test left pending — run after it, last
 * in first out, each on a best-effort basis.
 * @type {Array<() => Promise<any>>}
 */
const cleanups = [];

/**
 * The suite's shared nest: owned by the primary, with self-approve on so that
 * what collaborators submit lands in the owner's inbox. Created once per run
 * and found again through the registry afterwards (a retried test runs in a
 * fresh worker), or recreated if a test has archived it.
 */
async function ensureWorkNest(api, commonFunction) {
  const registered = new Set(
    getEntities('nests')
      .filter((e) => !e.deleted && e.name.endsWith(WORK_NEST_SUFFIX))
      .map((e) => e.id)
  );
  const live = (await api.listNests()).find((n) => registered.has(n.id));
  if (live) return live;

  const nest = await api.createNest(
    commonFunction.generateEntityName(WORK_NEST_SUFFIX),
    'Seeded by the My Work suite'
  );
  await api.setSelfApprove(nest.id, true);
  return nest;
}

/**
 * Arrange a test that only needs the primary account.
 * @returns {Promise<{page: import('@playwright/test').Page, myWork: any, api: any, nest: any}>}
 */
async function asReviewer(primary_user, commonFunction) {
  await primary_user.initialize();
  const api = primary_user.myWorkApi;
  const nest = await ensureWorkNest(api, commonFunction);
  return { page: primary_user.page, myWork: primary_user.myWorkPage, api, nest };
}

/**
 * Arrange a test where the secondary account raises work for the primary:
 * `author` is the secondary's REST helper, with write access to the nest.
 * @returns {Promise<{page: import('@playwright/test').Page, myWork: any, api: any, author: any, nest: any}>}
 */
async function withAuthor(primary_user, secondary_user, commonFunction) {
  const reviewer = await asReviewer(primary_user, commonFunction);
  await secondary_user.initialize();
  const author = secondary_user.myWorkApi;
  await reviewer.api.shareForAuthoring(reviewer.nest.id, secondaryRole.email);
  // Whatever the seeded requests and their verdicts put in either account's
  // notification inbox is settled by id once the test is over — never "all".
  cleanups.push(() => reviewer.api.settleNotificationsFor(reviewer.nest.id));
  cleanups.push(() => author.settleNotificationsFor(reviewer.nest.id));
  return { ...reviewer, author };
}

/** How My Work names the person who asked (PO-1640): their display name,
 *  their email only when they set none. Read from the same /me/work row. */
async function requesterLabel(page, nodeId) {
  const res = await page.request.get('/me/work');
  const items = (await res.json()).items ?? [];
  // The row for this document; for a dialog about a folder or a nest, any row the same person asked for.
  const row = items.find((i) => i.node_id === nodeId) ?? items.find((i) => i.requested_by === secondaryRole.email);
  return (row?.requested_by_name || row?.requested_by || secondaryRole.email).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `author` writes a document and submits it for review. */
async function seedReview(author, nest, title, { note, folder } = {}) {
  const doc = await author.createDocument(nest.id, { title, folder });
  await author.submitForReview(nest.id, doc.id, note);
  cleanups.push(() => author.cancelReview(nest.id, doc.id));
  return doc;
}

/** `author` writes a document and flags it for deletion. */
async function seedDocumentDeletion(author, nest, title, reason, { folder } = {}) {
  const doc = await author.createDocument(nest.id, { title, folder });
  const request = await author.requestDocumentDeletion(nest.id, doc.id, reason);
  cleanups.push(() => author.withdrawDeletionRequest(nest.id, request.id));
  return { doc, request };
}

/** `author` flags a folder, or the nest itself, for deletion or archiving. */
async function seedNestRequest(author, nest, targetType, reason, target) {
  const request = await author.requestNestDeletion(nest.id, targetType, reason, target);
  cleanups.push(() => author.withdrawDeletionRequest(nest.id, request.id));
  return request;
}

/** Wait until the primary's inbox carries every one of these documents. */
async function waitForReviews(api, docs) {
  return api.waitForWork(
    (work) => docs.every((d) => work.items.some((i) => i.type === 'review' && i.node_id === d.id)),
    { what: `the review rows for ${docs.map((d) => d.title).join(', ')}` }
  );
}

/** A reason / note no other row on the page will carry. */
function uniqueText(label) {
  return `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** How the page renders a server timestamp (formatServerDate in ui/src/lib/dates.ts). */
async function asShownDate(page, raw) {
  return page.evaluate((value) => {
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
      ? `${value.replace(' ', 'T')}Z`
      : value;
    return new Date(iso).toLocaleString();
  }, raw);
}

/** The document the app has open (`?doc=`), or null on a nest / app page. */
function openDocument(page) {
  return new URL(page.url()).searchParams.get('doc');
}

test.describe('My Work', { tag: ['@regression', '@area-review-and-approval', '@journey-reviewer'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test.afterEach(async () => {
    for (const undo of cleanups.splice(0).reverse()) {
      await undo().catch(() => {});
    }
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Getting there, loading and the empty inbox
  // ══════════════════════════════════════════════════════════════════════════
  test.describe('Access and shell', () => {
    // CN-WORK-001 fails on dev since #582: the sidebar rail was removed (My Work / My Drafts in the header, settings pages under Workspace settings, Help in the account menu).
    // test('CN-WORK-001: My Work opens from the rail with a badge counting pending items', async ({
    //   primary_user,
    //   commonFunction,
    // }) => {
    //   // Several writes and two page loads on a shared server: more than the default 2 minutes.
    //   test.slow();
    //   const { page, myWork, api, nest } = await asReviewer(primary_user, commonFunction);
    //   // Something of the primary's own is pending, so the badge has a count.
    //   const doc = await api.createDocument(nest.id, {
    //     title: commonFunction.generateEntityName('badge'),
    //   });
    //   await api.submitForReview(nest.id, doc.id);
    //   cleanups.push(() => api.cancelReview(nest.id, doc.id));

    //   // An open task assigned to the primary waits on them too, and the badge
    //   // counts it (CU-wdqcq05jg8 / PR #436; API.md "Assigned rows"). Seeded
    //   // here so the assigned half of the count is never just whatever other
    //   // suites left on the shared account.
    //   const task = await api.createTask(nest.id, {
    //     title: commonFunction.generateEntityName('badge-task'),
    //     assignee: primaryRole.email,
    //   });
    //   cleanups.push(() => api.deleteNode(nest.id, task.id));
    //   const seeded = await api.waitForWork(
    //     (work) => (work.assigned ?? []).some((a) => a.nest_id === nest.id && a.node_id === task.id),
    //     { what: `the assigned row for ${task.title}` }
    //   );
    //   expect(seeded.pagination.total).toBeGreaterThan(0);

    //   /**
    //    * Load `open` and check the badge shows what is waiting on the user:
    //    * the reviews and requests waiting on them, the tasks assigned to them
    //    * and their unread notifications (`waitingOnMeCount`). Other suites —
    //    * and other runs on the shared server — raise and settle work on this
    //    * account in parallel, so the count can move between any two reads. The
    //    * badge is held to the counts the server reported from just before the
    //    * page loaded until now: it must lie within them, never outside.
    //    */
    //   const pendingTotal = async () => MyWorkApi.waitingOnMe(await api.myWork({ limit: 1 }));
    //   const expectBadgeMatchesServer = async (open) => {
    //     const seen = [await pendingTotal()];
    //     await open();
    //     await expect(myWork.railItem).toBeVisible();
    //     await expect
    //       .poll(async () => {
    //         const shown = (await myWork.railBadge.count()) ? Number(await myWork.railBadge.textContent()) : 0;
    //         seen.push(await pendingTotal());
    //         return shown >= Math.min(...seen) && shown <= Math.max(...seen);
    //       }, { message: 'the rail badge should show reviews + requests + assigned tasks + unread notifications', timeout: 30_000 })
    //       .toBe(true);
    //   };

    //   await expectBadgeMatchesServer(() => primary_user.nestsPage.goto());
    //   await expect(myWork.railItem).toContainText('My Work');

    //   // The badge follows the inbox: the submission withdrawn and the task
    //   // deleted, the count the page shows after a reload is the server's new one.
    //   await api.cancelReview(nest.id, doc.id);
    //   expect((await api.deleteNode(nest.id, task.id)).ok).toBe(true);
    //   const after = await api.myWork();
    //   expect(after.waiting.some((w) => w.node_id === doc.id)).toBe(false);
    //   expect((after.assigned ?? []).some((a) => a.nest_id === nest.id && a.node_id === task.id)).toBe(false);
    //   await expectBadgeMatchesServer(() => page.reload());

    //   await myWork.openFromRail();

    //   await expect(page).toHaveURL(/\/my-work$/);
    //   await expect(myWork.pageTitle).toContainText('My Work');
    //   await expect(myWork.pageTitle).toContainText(
    //     'Tasks, reviews and requests waiting on you, and what you handed off.'
    //   );
    //   await expect(myWork.railItem).toHaveAttribute('aria-current', 'page');
    // });

    test('CN-WORK-021: a failed inbox load shows an error with Retry, not "all caught up" (EX-34)', async ({
      primary_user,
    }) => {
      await primary_user.initialize();
      const { page, myWorkPage: myWork } = primary_user;
      await page.route('**/me/work**', (route) => route.abort());

      await myWork.goto();
      await expect(myWork.loadError).toBeVisible();
      await expect(myWork.loadError).toContainText("Couldn't load your work.");
      await expect(myWork.emptyState).toHaveCount(0);

      // The server is back: Retry reads the inbox again.
      await page.unroute('**/me/work**');
      await myWork.retry.click();
      await expect(myWork.loadError).toHaveCount(0, WRITE);
      await expect(myWork.loader).toHaveCount(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Notifications strip
  // ══════════════════════════════════════════════════════════════════════════
  test.describe('Notifications', () => {
    test('CN-WORK-003: the notifications strip lists unread notifications with dates', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      const { page, myWork, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      // Flagging a document tells the nest's owner about it.
      const title = commonFunction.generateEntityName('notify-list');
      const reason = uniqueText('listed');
      await seedDocumentDeletion(author, nest, title, reason);

      const work = await myWork.gotoAndReadWork();
      await myWork.openTab('notifications');
      const mine = work.notifications.find((n) => n.message.includes(title));
      expect(mine, 'the deletion request should have raised a notification').toBeTruthy();

      // Unread only, counted in the header, previewed eight at a time.
      expect(work.notifications.every((n) => n.read_at === null)).toBe(true);
      await expect(myWork.notificationsStrip).toBeVisible();
      await expect(myWork.notificationsStrip).toContainText('Notifications');
      await expect(myWork.notificationsCount).toHaveText(`(${work.notifications.length})`);
      await expect(myWork.notificationRows).toHaveCount(Math.min(work.notifications.length, 8));

      // The row says what happened, who asked and why — and when.
      const row = myWork.notificationRow(title);
      await expect(row).toBeVisible();
      await expect(row).toContainText(
        `"${title}" was flagged for deletion by ${secondaryRole.email} — "${reason}"`
      );
      await expect(row).toContainText(await asShownDate(page, mine.created_at));
      await expect(myWork.notificationMarkRead(title)).toBeVisible();
    });

    test('CN-WORK-004: clicking a notification opens its document (or nest) and marks it read', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      const { page, myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      // One notification about a document, one about a folder — which has no
      // document to open, so it leads to the nest.
      const folder = `mw-open-${Date.now().toString(36)}`;
      const title = commonFunction.generateEntityName('notify-open');
      const folderReason = uniqueText('folder ask');
      const { doc } = await seedDocumentDeletion(author, nest, title, uniqueText('doc ask'), {
        folder,
      });
      await seedNestRequest(author, nest, 'folder', folderReason, folder);

      let work = await myWork.gotoAndReadWork();
      const aboutDocument = work.notifications.find((n) => n.message.includes(title));
      const aboutFolder = work.notifications.find((n) => n.message.includes(folderReason));
      expect(aboutDocument?.node_id).toBe(doc.id);
      expect(aboutFolder?.node_id).toBeNull();

      await myWork.openTab('notifications');
      await myWork.notificationOpen(title).click();

      // Straight into the document, and no longer unread.
      await expect.poll(() => openDocument(page)).toBe(doc.id);
      expect(new URL(page.url()).pathname).toContain(`/nest/${nest.id}`);
      await expect.poll(() => api.isNotificationUnread(aboutDocument.id)).toBe(false);

      work = await myWork.gotoAndReadWork();
      expect(work.notifications.some((n) => n.id === aboutDocument.id)).toBe(false);
      await myWork.openTab('notifications');
      await expect(myWork.notificationRow(title)).toHaveCount(0);

      await myWork.notificationOpen(folderReason).click();

      // The nest itself — there is no document behind a folder request.
      await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}`));
      expect(openDocument(page)).toBeNull();
      await expect.poll(() => api.isNotificationUnread(aboutFolder.id)).toBe(false);
    });

    test('CN-WORK-005: the per-row "Mark as read" button removes the notification', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      const { page, myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const kept = commonFunction.generateEntityName('notify-keep');
      const dismissed = commonFunction.generateEntityName('notify-dismiss');
      await seedDocumentDeletion(author, nest, kept, uniqueText('kept'));
      await seedDocumentDeletion(author, nest, dismissed, uniqueText('dismissed'));

      const work = await myWork.gotoAndReadWork();
      const target = work.notifications.find((n) => n.message.includes(dismissed));
      expect(target).toBeTruthy();
      await myWork.openTab('notifications');
      await expect(myWork.notificationRow(kept)).toBeVisible();

      await myWork.notificationMarkRead(dismissed).click();

      // Only that row goes, and the page stays where it is.
      await expect(myWork.notificationRow(dismissed)).toHaveCount(0);
      await expect(myWork.notificationRow(kept)).toBeVisible();
      // One fewer than the page loaded with — or, if the strip refetched
      // while other suites raised notifications, the server's own count.
      const unreadNow = (await api.myWork()).notifications.length;
      await expect(myWork.notificationsCount).toHaveText(
        new RegExp(`^\\((${work.notifications.length - 1}|${unreadNow})\\)$`)
      );
      await expect(page).toHaveURL(/\/my-work$/);
      expect(await api.isNotificationUnread(target.id)).toBe(false);

      // Read on the server, so it does not come back.
      await page.reload();
      await expect(myWork.loader).toHaveCount(0);
      await myWork.openTab('notifications');
      await expect(myWork.notificationRow(kept)).toBeVisible();
      await expect(myWork.notificationRow(dismissed)).toHaveCount(0);
    });

    test('CN-WORK-006: "Mark all read" clears the entire notifications strip', async ({
      primary_user,
    }) => {
      // Forced strip, intercepted write: for real, "Mark all read" would clear
      // every unread notification the account holds — its genuine ones, and
      // the pending invites the dashboard suite is counting at the same time.
      await primary_user.initialize();
      const { page, myWorkPage: myWork } = primary_user;
      const serveNotifications = await stubNotifications(page, [
        notificationRow({ message: 'Stub notification one' }),
        notificationRow({ message: 'Stub notification two' }),
        notificationRow({ message: 'Stub notification three' }),
      ]);
      const readCalls = await captureNotificationsRead(page);

      await myWork.goto();
      await myWork.openTab('notifications');
      await expect(myWork.notificationsCount).toHaveText('(3)');
      await expect(myWork.notificationRows).toHaveCount(3);

      await myWork.markAllRead.click();
      // What the server would now answer. The inbox re-reads on live signals
      // (PO-1681), and in the full suite other suites' writes send them: a
      // stub still serving the three would put them back.
      serveNotifications([]);

      // One call for the lot, and the strip is gone — not left empty.
      await expect(myWork.notificationsStrip).toHaveCount(0);
      await expect(myWork.notificationRows).toHaveCount(0);
      expect(readCalls).toEqual([{ ids: 'all' }]);
    });

    test('CN-WORK-007: the strip previews 8 notifications with Show all / Show less', async ({
      primary_user,
    }) => {
      // Forced strip: a dozen unread notifications takes a dozen real requests
      // to raise, for a rule that is entirely client-side.
      await primary_user.initialize();
      const { page, myWorkPage: myWork } = primary_user;
      const messages = Array.from(
        { length: 12 },
        (_, i) => `Stub notification ${String(i + 1).padStart(2, '0')}`
      );
      const setNotifications = await stubNotifications(
        page,
        messages.map((message) => notificationRow({ message }))
      );

      await myWork.goto();
      await myWork.openTab('notifications');

      // The first eight, with the rest one click away.
      await expect(myWork.notificationsCount).toHaveText('(12)');
      await expect(myWork.notificationRows).toHaveCount(8);
      await expect(myWork.notificationRow(messages[7])).toBeVisible();
      await expect(myWork.notificationRow(messages[8])).toHaveCount(0);
      await expect(myWork.showAllNotifications).toHaveText('Show all (12)');

      await myWork.showAllNotifications.click();
      await expect(myWork.notificationRows).toHaveCount(12);
      await expect(myWork.notificationRow(messages[11])).toBeVisible();
      await expect(myWork.showLessNotifications).toBeVisible();
      await expect(myWork.showAllNotifications).toHaveCount(0);

      await myWork.showLessNotifications.click();
      await expect(myWork.notificationRows).toHaveCount(8);
      await expect(myWork.showAllNotifications).toHaveText('Show all (12)');

      // Exactly eight fits the preview, so there is nothing to toggle.
      setNotifications(messages.slice(0, 8).map((message) => notificationRow({ message })));
      await page.reload();
      await myWork.openTab('notifications');
      await expect(myWork.notificationRows).toHaveCount(8);
      await expect(myWork.showAllNotifications).toHaveCount(0);
      await expect(myWork.showLessNotifications).toHaveCount(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Rows waiting on the caller
  // ══════════════════════════════════════════════════════════════════════════
  test.describe('Inbox rows', () => {
    test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);

    test('CN-WORK-008: queue rows display title (no path), requester, time and nest; a request its kind badge and reason', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const reviewTitle = commonFunction.generateEntityName('row-review');
      const flaggedTitle = commonFunction.generateEntityName('row-flagged');
      const reason = uniqueText('no longer accurate');
      const review = await seedReview(author, nest, reviewTitle);
      await seedDocumentDeletion(author, nest, flaggedTitle, reason);
      await waitForReviews(api, [review]);

      await myWork.goto();
      const who = await requesterLabel(primary_user.page, review.id);

      // A review: which document (by its title, never its id: #768 W-5), who
      // asked, when and in which nest. Reviews carry no kind badge — only
      // requests do.
      await expect(myWork.rowTitle(reviewTitle)).toHaveText(reviewTitle);
      await expect(myWork.workRow(reviewTitle)).not.toContainText(review.id);
      await expect(myWork.rowOpen(reviewTitle)).toContainText(
        new RegExp(`${who} · (just now|\\d+m ago) · ${nest.name}`)
      );
      await expect(myWork.workRow(reviewTitle).locator('span.uppercase')).toHaveCount(0);
      await expect(myWork.rowApprove(reviewTitle)).toHaveAttribute('aria-label', `Publish ${reviewTitle}`);

      // A request reads the same way under its kind badge; its reason is in the pane.
      await expect(myWork.rowKind(flaggedTitle)).toHaveText(/^deletion$/i);
      await expect(myWork.rowTitle(flaggedTitle)).toHaveText(flaggedTitle);
      await expect(myWork.rowOpen(flaggedTitle)).toContainText(
        new RegExp(`${who} · (just now|\\d+m ago) · ${nest.name}`)
      );
      await expect(myWork.rowApprove(flaggedTitle)).toHaveCount(0);
      await myWork.openRow(flaggedTitle);
      await expect(myWork.requestPane).toContainText(flaggedTitle);
      await expect(myWork.requestPane).toContainText(new RegExp(`${who} asked to delete this`));
      await expect(myWork.requestPane).toContainText(reason);
    });

    test('CN-WORK-009: reviews are listed before requests in the Needs your decision queue', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      // Raised request-first, so newest-first ordering alone would put the
      // review underneath it.
      const flaggedTitle = commonFunction.generateEntityName('order-flagged');
      await seedDocumentDeletion(author, nest, flaggedTitle, uniqueText('order'));
      const review = await seedReview(
        author,
        nest,
        commonFunction.generateEntityName('order-review')
      );
      await waitForReviews(api, [review]);

      const work = await myWork.gotoAndReadWork();
      const reviews = work.items.filter((i) => i.type === 'review').length;
      const requests = work.items.length - reviews;
      expect(reviews).toBeGreaterThan(0);
      expect(requests).toBeGreaterThan(0);

      // Every review, then every request. (The old count divider is gone.)
      const layout = await myWork.inboxLayout();
      expect(layout.slice(0, reviews)).toEqual(Array(reviews).fill('Review'));
      const requestRows = layout.slice(reviews);
      expect(requestRows).toHaveLength(requests);
      // Requests are deletion, archive and access asks (the last raised by other
      // suites on the same account) — never a review.
      expect(requestRows.every((kind) => ['Deletion', 'Archive', 'Access'].includes(kind))).toBe(true);

      await expect(myWork.workRow(review.title)).toBeVisible();
      await expect(myWork.rowKind(flaggedTitle)).toHaveText(/^deletion$/i);
    });

    test('CN-WORK-010: a review can be approved with an optional note', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const plain = await seedReview(author, nest, commonFunction.generateEntityName('approve'));
      const noted = await seedReview(
        author,
        nest,
        commonFunction.generateEntityName('approve-note')
      );
      const note = uniqueText('Looks right');
      await waitForReviews(api, [plain, noted]);

      await myWork.goto();

      // The row's own Approve: the batch confirm for that one row, a comment
      // offered, never demanded.
      await myWork.rowApprove(plain.title).click();
      const confirm = myWork.reasonDialog('Publish 1 document?');
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText(`${plain.title}.`);
      await expect(myWork.reasonLabel).toHaveText('Comment (optional)');
      await expect(myWork.reasonInput).toHaveValue('');
      await expect(myWork.reasonConfirm).toBeEnabled();
      await myWork.reasonConfirm.click();

      await expect(myWork.toast('1 document published')).toBeVisible(WRITE);
      await expect(myWork.workRow(plain.title)).toHaveCount(0);
      await expect
        .poll(async () => (await api.latestReview(nest.id, plain.id))?.status ?? null, WRITE)
        .toBe('approved');

      // In the pane, with a comment: it travels with the verdict.
      await myWork.openRow(noted.title);
      await expect(myWork.reviewPane).toContainText(noted.title);
      await myWork.paneAddComment.click();
      await myWork.paneNote.fill(note);
      await expect(myWork.paneApprove).toHaveText('Post comment & publish');
      await myWork.paneApprove.click();

      await expect(myWork.toast('Published')).toBeVisible(WRITE);
      await expect(myWork.workRow(noted.title)).toHaveCount(0);
      const verdict = await api.latestReview(nest.id, noted.id);
      expect(verdict.status).toBe('approved');
      expect(verdict.resolvedBy).toBe(primaryRole.email);
      expect(verdict.resolutionNote).toBe(note);
    });

    test('CN-WORK-026: a steward of one document decides it from My Work, and sees only that one (walk-through 2 B-2)', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      // The secondary is a reviewer on ONE document of a nest it is not added
      // to: it reaches the nest like a share holder (red team R-2). The pane
      // used to read the nest's queue, which answered it 404, so the row said
      // Publish and the pane said "Not waiting for review".
      await primary_user.initialize();
      await secondary_user.initialize();
      const owner = primary_user.myWorkApi;
      const nest = await owner.createNest(commonFunction.generateEntityName('doc-steward'), 'B-2');
      const mine = await owner.createDocument(nest.id, { title: commonFunction.generateEntityName('stewarded') });
      const other = await owner.createDocument(nest.id, { title: commonFunction.generateEntityName('not-stewarded') });
      await owner.expectOk('POST', `/nests/${nest.id}/stewards`, {
        email: secondaryRole.email,
        role: 'reviewer',
        scope: 'document',
        nodePattern: mine.id,
      });
      await owner.submitForReview(nest.id, mine.id);
      await owner.submitForReview(nest.id, other.id);
      cleanups.push(() => owner.cancelReview(nest.id, other.id));
      cleanups.push(() => owner.settleNotificationsFor(nest.id));
      const steward = secondary_user.myWorkApi;
      cleanups.push(() => steward.settleNotificationsFor(nest.id));
      await steward.waitForWork((w) => w.items.some((i) => i.type === 'review' && i.node_id === mine.id), {
        what: `the review row for ${mine.title}`,
      });

      const myWork = secondary_user.myWorkPage;
      await myWork.goto();
      await expect(myWork.workRow(mine.title)).toBeVisible();
      await expect(myWork.workRow(other.title)).toHaveCount(0);

      await myWork.openRow(mine.title);
      await expect(myWork.paneApprove).toBeEnabled(WRITE);
      await expect(myWork.paneNotInReview).toHaveCount(0);

      // The row's Publish goes through the batch route: it decides this one.
      await myWork.rowApprove(mine.title).click();
      await expect(myWork.reasonDialog('Publish 1 document?')).toBeVisible();
      await myWork.reasonConfirm.click();
      await expect(myWork.toast('1 document published')).toBeVisible(WRITE);
      await expect
        .poll(async () => (await owner.latestReview(nest.id, mine.id))?.status ?? null, WRITE)
        .toBe('approved');
      // The other document is still waiting for the owner.
      expect((await owner.latestReview(nest.id, other.id))?.status).toBe('pending');
    });

    test('CN-WORK-011: rejecting a review requires feedback', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const doc = await seedReview(author, nest, commonFunction.generateEntityName('reject'));
      const feedback = uniqueText('Needs a source');
      await waitForReviews(api, [doc]);

      await myWork.goto();
      await myWork.openRow(doc.title);
      await expect(myWork.reviewPane).toContainText(doc.title);
      // The first click on Reject asks for the reason; the second sends it.
      await myWork.paneReject.click();
      await expect(myWork.paneNote).toBeVisible();
      await expect(myWork.paneNote).toHaveAttribute('placeholder', 'Why is this being rejected? (required)');
      await expect(myWork.paneReject).toHaveText('Reject with reason');

      // Nothing typed: refused in place, and nothing is sent.
      await myWork.paneReject.click();
      await expect(myWork.paneError).toHaveText('Add a reason so the author knows what to change.');

      // Whitespace is not feedback either.
      await myWork.paneNote.fill('   ');
      await myWork.paneReject.click();
      await expect(myWork.paneError).toBeVisible();
      expect((await api.latestReview(nest.id, doc.id)).status).toBe('pending');

      await myWork.paneNote.fill(feedback);
      await myWork.paneReject.click();

      await expect(myWork.toast('Rejected')).toBeVisible(WRITE);
      await expect(myWork.workRow(doc.title)).toHaveCount(0);
      const verdict = await api.latestReview(nest.id, doc.id);
      expect(verdict.status).toBe('rejected');
      expect(verdict.resolutionNote).toBe(feedback);
      expect(await api.nodeStatus(nest.id, doc.id)).toBe('rejected');
    });

    test('CN-WORK-012: a change withdrawn while open says Not waiting for review instead of offering Approve', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const first = await seedReview(author, nest, commonFunction.generateEntityName('stale-a'));
      const second = await seedReview(author, nest, commonFunction.generateEntityName('stale-b'));
      await waitForReviews(api, [first, second]);

      await myWork.goto();
      await expect(myWork.workRow(first.title)).toBeVisible();
      await expect(myWork.workRow(second.title)).toBeVisible();

      // The pane loads each change, then the author withdraws it behind the
      // reviewer's back. PO-1683: the pane never leaves Approve on a change the
      // server no longer has in review. My Work may refresh first; if not, the
      // server's NOT_IN_REVIEW answer switches the pane. Either way the pane
      // says so and offers Open document, never "No pending review for this node".
      await myWork.openRow(first.title);
      await expect(myWork.paneApprove).toBeEnabled();
      await author.cancelReview(nest.id, first.id);
      await myWork.paneApprove.click({ timeout: 3000 }).catch(() => {});
      await expect(myWork.paneNotInReview).toBeVisible(WRITE);
      await expect(myWork.paneNotInReview).toContainText('Not waiting for review');
      await expect(myWork.paneOpenDocument).toBeVisible();
      await expect(myWork.paneApprove).toHaveCount(0);
      await expect(myWork.reviewPane).not.toContainText('No pending review for this node');

      await myWork.openRow(second.title);
      await expect(myWork.paneApprove).toBeEnabled();
      // A newly opened change starts clean.
      await expect(myWork.paneError).toHaveCount(0);
      await expect(myWork.paneNotInReview).toHaveCount(0);
      await author.cancelReview(nest.id, second.id);
      await myWork.paneReject.click({ timeout: 3000 }).catch(() => {});
      await myWork.paneNote.fill('Not ready', { timeout: 3000 }).catch(() => {});
      await myWork.paneReject.click({ timeout: 3000 }).catch(() => {});

      await expect(myWork.paneNotInReview).toBeVisible(WRITE);
      await expect(myWork.paneReject).toHaveCount(0);
    });

    test('CN-WORK-022: Approve is refused when the author saved after the reviewer opened it, and the pane shows the new text (PO-1736)', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const doc = await seedReview(author, nest, commonFunction.generateEntityName('seen'));
      await waitForReviews(api, [doc]);

      await myWork.goto();
      await myWork.openRow(doc.title);
      await expect(myWork.paneApprove).toBeEnabled();
      await expect(myWork.reviewPane).toContainText('Seeded by the My Work suite.');

      // The author saves again while the reviewer has the change open.
      await author.editDocument(nest.id, doc.id, `# ${doc.title}\n\nRewritten after the reviewer opened it.\n`);
      await myWork.paneApprove.click();

      // Refused in place: nothing is published, the review is still pending,
      // and the pane now shows what the author saved.
      await expect(myWork.paneError).toContainText('changed since you opened it', WRITE);
      // The refusal names the button's own verb (#768 W-1).
      await expect(myWork.paneError).toContainText('then publish');
      expect((await api.latestReview(nest.id, doc.id)).status).toBe('pending');
      await expect(myWork.reviewPane).toContainText('Rewritten after the reviewer opened it.', WRITE);

      // Having been shown the new text, the reviewer can approve it.
      await myWork.paneApprove.click();
      await expect(myWork.toast('Published')).toBeVisible(WRITE);
      expect((await api.latestReview(nest.id, doc.id)).status).toBe('approved');
    });

    // #768 walk-through W-3, W-5, W-6, W-10: the author of a sent-back change
    // crosses My Work → the document page. One word for the state on both
    // screens, the document by its title, and no owner controls for someone
    // who does not own the nest (the server refuses them too).
    test('CN-WORK-023: a sent-back change reads Sent back from My Work to the document page, and the author gets no owner controls', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { api, author, nest } = await withAuthor(primary_user, secondary_user, commonFunction);
      const doc = await seedReview(author, nest, commonFunction.generateEntityName('sent-back'));
      await waitForReviews(api, [doc]);
      const back = await api.request('POST', `/nests/${nest.id}/nodes/${doc.id}/reject`, { note: 'Tighten the intro.' });
      expect(back.status, JSON.stringify(back.data)).toBe(200);

      const myWork = secondary_user.myWorkPage;
      const work = await myWork.gotoAndReadWork();
      // W-10: with nothing waiting on the author, My Work opens on Sent back.
      if (!work.items.some((i) => i.type === 'review')) {
        await expect(myWork.queueTab('sent_back')).toHaveAttribute('aria-selected', 'true', WRITE);
      } else {
        await myWork.queueTab('sent_back').click();
      }
      await expect(myWork.workRow(doc.title)).toBeVisible(WRITE);
      await expect(myWork.workRow(doc.title)).not.toContainText(doc.id);
      await myWork.openRow(doc.title);
      await expect(myWork.reviewPane).toContainText('Sent back');
      await expect(myWork.reviewPane).toContainText('Tighten the intro.');

      // Edit draft opens the document page for its author.
      await myWork.reviewPane.getByRole('button', { name: 'Edit draft' }).click();
      const page = secondary_user.page;
      // A send-back is a draft whose review ended "changes" (PO-1723 EX-1).
      const badge = page.getByTestId('document-status-draft');
      await expect(badge).toHaveText(/Sent back/, WRITE);
      await expect(badge).not.toHaveText(/Rejected/);
      const read = await author.request('GET', `/nests/${nest.id}/nodes/${doc.id}`);
      const node = read.data?.node ?? read.data;
      expect(node.status).toBe('draft');
      expect(node.resolutionKind).toBe('changes');
      // W-6: Share and Prime are the owner's; they are absent, not refused.
      await expect(page.getByTestId('document-editor-share')).toHaveCount(0);
      await expect(page.getByRole('switch', { name: /Prime document/ })).toHaveCount(0);
      // ...and the server still refuses the write the control would make.
      const prime = await author.request('PATCH', `/nests/${nest.id}/nodes/${doc.id}`, { prime: true });
      expect(prime.status).toBe(403);
    });

    // #768 walk-through W-4: a bulk Publish with one item changed after the
    // list loaded. The toast names the one that failed, and the pane moves on
    // instead of showing a "Not waiting for review" card about nothing.
    test('CN-WORK-024: after a bulk Publish the pane moves to the change still waiting and the toast names the one that changed', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(primary_user, secondary_user, commonFunction);
      const kept = await seedReview(author, nest, commonFunction.generateEntityName('bulk-ok'));
      const changed = await seedReview(author, nest, commonFunction.generateEntityName('bulk-changed'));
      await waitForReviews(api, [kept, changed]);

      await myWork.goto();
      await myWork.openRow(kept.title);
      await expect(myWork.paneApprove).toBeEnabled();
      await myWork.rowCheckbox(kept.title).click();
      await myWork.rowCheckbox(changed.title).click();
      // The author saves one of them after the list loaded.
      await author.editDocument(nest.id, changed.id, `# ${changed.title}\n\nSaved again.\n`);
      await myWork.bulkApprove.click();
      await myWork.reasonConfirm.click();

      const toast = myWork.toasts.filter({ hasText: 'could not be' });
      await expect(toast).toBeVisible(WRITE);
      await expect(toast).toContainText(changed.title);
      expect((await api.latestReview(nest.id, kept.id)).status).toBe('approved');
      expect((await api.latestReview(nest.id, changed.id)).status).toBe('pending');
      // The open change was published: the pane left it.
      await expect(myWork.paneNotInReview).toHaveCount(0);
      await expect(myWork.reviewPane).not.toContainText('Someone already');
    });

    // #768 third walk-through W3-1, W3-7, W3-9: the author's document page
    // names who submitted by name; the reviewer's bulk Reject says it closes
    // the review for good (not "goes back to them"); on the author's My Drafts
    // a send-back is amber and a reject is red.
    test('CN-WORK-025: bulk Reject says for good; Sent back is amber and Rejected red on My Drafts; the in-review badge names the submitter', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      const { myWork, api, author, nest } = await withAuthor(primary_user, secondary_user, commonFunction);
      const first = await seedReview(author, nest, commonFunction.generateEntityName('w3-reject-a'));
      const second = await seedReview(author, nest, commonFunction.generateEntityName('w3-reject-b'));
      const sent = await seedReview(author, nest, commonFunction.generateEntityName('w3-sent-back'));
      await waitForReviews(api, [first, second, sent]);

      // W3-9: the badge's hover names the submitter by display name, not the email.
      const authorPage = secondary_user.page;
      await authorPage.goto(`/nest/${nest.id}?doc=${encodeURIComponent(first.id)}`);
      const badge = authorPage.getByTestId('document-status-pending_review');
      await expect(badge).toBeVisible(WRITE);
      const hover = await badge.getAttribute('title');
      expect(hover).toMatch(/^Submitted for review by /);
      expect(hover).not.toContain('@');

      // W3-1: Reject in bulk closes the reviews for good.
      await myWork.goto();
      await myWork.rowCheckbox(first.title).click();
      await myWork.rowCheckbox(second.title).click();
      await myWork.bulkReject.click();
      const dialog = myWork.reasonDialog('Reject 2 documents?');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('for good');
      await expect(dialog).not.toContainText('goes back to them');
      await myWork.reasonInput.fill(uniqueText('Not this quarter'));
      await myWork.reasonConfirm.click();
      await expect(myWork.toast('2 documents rejected')).toBeVisible(WRITE);

      // A send-back of the third.
      const back = await api.request('POST', `/nests/${nest.id}/nodes/${sent.id}/reject`, { note: 'Tighten the intro.' });
      expect(back.status, JSON.stringify(back.data)).toBe(200);

      // W3-7: on the author's My Drafts, Sent back is amber and Rejected is red.
      const drafts = secondary_user.myDraftsPage;
      await drafts.goto();
      await expect(drafts.rowBadge(sent.title)).toHaveText(/Sent back/i, WRITE);
      await expect(drafts.rowBadge(sent.title)).toHaveClass(/amber/);
      await expect(drafts.rowBadge(first.title)).toHaveText(/Rejected/i, WRITE);
      await expect(drafts.rowBadge(first.title)).toHaveClass(/red/);
    });

    test('CN-WORK-013: a deletion request opens in the pane with Delete/Reject and a reason dialog', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const honoured = commonFunction.generateEntityName('delete-honour');
      const refused = commonFunction.generateEntityName('delete-refuse');
      const honouredReason = uniqueText('superseded');
      const refusedReason = uniqueText('duplicate');
      const toDelete = await seedDocumentDeletion(author, nest, honoured, honouredReason);
      const toKeep = await seedDocumentDeletion(author, nest, refused, refusedReason);
      const note = uniqueText('Still referenced');

      await myWork.goto();

      // A request is decided one way or the other — it is not a review.
      await expect(myWork.rowKind(honoured)).toHaveText(/^deletion$/i);
      await expect(myWork.rowApprove(honoured)).toHaveCount(0);
      await myWork.openRow(honoured);
      await expect(myWork.requestPane).toContainText(honouredReason);
      await expect(myWork.requestDelete).toBeVisible();
      await expect(myWork.requestReject).toBeVisible();
      await expect(myWork.requestApprove).toHaveCount(0);

      // Delete: a confirmation that names the asker and their reason, no note.
      await myWork.requestDelete.click();
      const deleteDialog = myWork.reasonDialog(`Delete "${honoured}"?`);
      await expect(deleteDialog).toBeVisible();
      await expect(deleteDialog).toContainText(
        new RegExp(`${await requesterLabel(primary_user.page)} asked for this: "${honouredReason}"\\.`)
      );
      await expect(deleteDialog).toContainText('It cannot be undone.');
      await expect(myWork.reasonInput).toHaveCount(0);
      await expect(myWork.reasonConfirm).toHaveText('Delete document');
      await myWork.reasonConfirm.click();

      await expect(deleteDialog).toHaveCount(0, WRITE);
      await expect(myWork.workRow(honoured)).toHaveCount(0);
      expect((await api.getNode(nest.id, toDelete.doc.id)).status).toBe(404);

      // Reopen My Work before the next decision. Known issue (not asserted):
      // a decision made while the previous one's list refresh is still
      // loading reuses that older read, and the decided row comes back.
      await myWork.goto();
      await myWork.openRow(refused);
      await expect(myWork.requestReject).toBeVisible();

      // Reject: the document stays, and the requester is owed a reason.
      await myWork.requestReject.click();
      const rejectDialog = myWork.reasonDialog('Reject this deletion request');
      await expect(rejectDialog).toBeVisible();
      await expect(rejectDialog).toContainText(
        new RegExp(`${await requesterLabel(primary_user.page)} asked for this: "${refusedReason}"\\.`)
      );
      await expect(rejectDialog).toContainText('The document stays');
      await expect(myWork.reasonLabel).toHaveText('Why are you rejecting?');
      await expect(myWork.reasonConfirm).toHaveText('Reject');
      await expect(myWork.reasonConfirm).toBeDisabled();
      await myWork.reasonInput.fill('   ');
      await expect(myWork.reasonConfirm).toBeDisabled();

      await myWork.reasonInput.fill(note);
      await expect(myWork.reasonConfirm).toBeEnabled();
      await myWork.reasonConfirm.click();

      await expect(rejectDialog).toHaveCount(0, WRITE);
      await expect(myWork.workRow(refused)).toHaveCount(0);
      expect((await api.getNode(nest.id, toKeep.doc.id)).status).toBe(200);
      const declined = (await api.deletionRequests(nest.id, 'declined')).find(
        (r) => r.id === toKeep.request.id
      );
      expect(declined?.resolutionNote).toBe(note);
    });

    test('CN-WORK-015: a request opens in the pane, and its Open goes to the nest (folder/nest) or the document', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      const { page, myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const folder = `mw-rows-${Date.now().toString(36)}`;
      const review = await seedReview(author, nest, commonFunction.generateEntityName('open-review'), {
        folder,
      });
      const flagged = await seedDocumentDeletion(
        author,
        nest,
        commonFunction.generateEntityName('open-flagged'),
        uniqueText('document ask')
      );
      const folderReason = uniqueText('folder ask');
      const nestReason = uniqueText('nest ask');
      await seedNestRequest(author, nest, 'folder', folderReason, folder);
      await seedNestRequest(author, nest, 'nest', nestReason);
      await waitForReviews(api, [review]);

      // A review opens beside the queue, not in the editor.
      await myWork.goto();
      await myWork.openRow(review.title);
      await expect(myWork.reviewPane).toContainText(review.title);
      await expect(myWork.paneApprove).toBeVisible();
      expect(openDocument(page)).toBeNull();

      // A folder path and a nest id are not documents — those go to the nest.
      // Rows carry no reason, so they are found by path (a folder) or title (the nest) and kind.
      await myWork.requestRow(folder, 'Deletion').locator('button.text-left').click();
      await expect(myWork.requestPane).toContainText(folderReason);
      await myWork.requestOpen.click();
      await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}`));
      expect(openDocument(page)).toBeNull();

      await myWork.goto();
      const nestRow = myWork.nestRequestRow(nest.name, 'Deletion');
      await expect(nestRow.locator('span.text-sm.font-medium')).toHaveText(nest.name);
      await nestRow.locator('button.text-left').click();
      await expect(myWork.requestPane).toContainText(nestReason);
      await myWork.requestOpen.click();
      await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}`));
      expect(openDocument(page)).toBeNull();

      // A flagged document's Open goes to the document itself.
      await myWork.goto();
      await myWork.openRow(flagged.doc.title);
      await myWork.requestOpen.click();
      await expect.poll(() => openDocument(page)).toBe(flagged.doc.id);
      expect(new URL(page.url()).pathname).toContain(`/nest/${nest.id}`);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Batch decisions
  // ══════════════════════════════════════════════════════════════════════════
  test.describe('Bulk review', () => {
    test('CN-WORK-016: select-all and per-row checkboxes work (disabled on request rows)', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const first = await seedReview(author, nest, commonFunction.generateEntityName('pick-a'));
      const second = await seedReview(author, nest, commonFunction.generateEntityName('pick-b'));
      const flaggedTitle = commonFunction.generateEntityName('pick-flagged');
      await seedDocumentDeletion(author, nest, flaggedTitle, uniqueText('pick'));
      await waitForReviews(api, [first, second]);

      const work = await myWork.gotoAndReadWork();
      // Select all takes only up-to-date reviews; an Outdated one is decided in the pane.
      const reviews = work.items.filter((i) => i.type === 'review' && i.up_to_date !== false).length;

      // Nothing selected: the bar offers the lot and no decision yet.
      await expect(myWork.selectAllLabel).toHaveText(`Select all up-to-date on this page (${reviews})`);
      await expect(myWork.selectAll).toHaveAttribute('aria-checked', 'false');
      await expect(myWork.bulkApprove).toHaveCount(0);
      await expect(myWork.bulkReject).toHaveCount(0);

      // One row: counted, and the header reads "some", not "none" or "all".
      await myWork.rowCheckbox(first.title).click();
      await expect(myWork.rowCheckbox(first.title)).toHaveAttribute('aria-checked', 'true');
      await expect(myWork.rowCheckbox(second.title)).toHaveAttribute('aria-checked', 'false');
      await expect(myWork.selectedLabel).toHaveText('1 selected');
      await expect(myWork.selectAll).toHaveAttribute('aria-checked', 'mixed');
      await expect(myWork.bulkApprove).toHaveText('Publish 1');
      await expect(myWork.bulkReject).toHaveText('Reject 1');

      // Unticking it takes it back out.
      await myWork.rowCheckbox(first.title).click();
      await expect(myWork.rowCheckbox(first.title)).toHaveAttribute('aria-checked', 'false');
      await expect(myWork.selectAllLabel).toBeVisible();

      // Select all: every review, and only reviews.
      await myWork.selectAll.click();
      await expect(myWork.selectedLabel).toHaveText(`${reviews} selected`);
      await expect(myWork.selectAll).toHaveAttribute('aria-checked', 'true');
      await expect(myWork.reviewCheckboxes).toHaveCount(reviews);
      await expect(myWork.inboxRows.locator('button[role="checkbox"][aria-checked="true"]')).toHaveCount(
        reviews
      );
      await expect(myWork.bulkApprove).toHaveText(`Publish ${reviews}`);

      // A request row holds the column but cannot be ticked or batch-decided.
      const requestCheckbox = myWork.rowCheckbox(flaggedTitle);
      await expect(requestCheckbox).toBeDisabled();
      await expect(requestCheckbox).toBeHidden();
      await expect(requestCheckbox).toHaveAttribute('aria-checked', 'false');

      // Select all again clears; so does Clear.
      await myWork.selectAll.click();
      await expect(myWork.selectAll).toHaveAttribute('aria-checked', 'false');
      await expect(myWork.bulkApprove).toHaveCount(0);

      await myWork.rowCheckbox(second.title).click();
      await expect(myWork.selectedLabel).toHaveText('1 selected');
      // With a selection, the rows' own Approve steps aside for the batch bar.
      await expect(myWork.rowApprove(first.title)).toHaveCount(0);
      await myWork.clearSelection.click();
      await expect(myWork.rowCheckbox(second.title)).toHaveAttribute('aria-checked', 'false');
      await expect(myWork.selectAllLabel).toHaveText(`Select all up-to-date on this page (${reviews})`);

      // A row's own Approve selects just that row; dismissing its confirm undoes it.
      await myWork.rowApprove(first.title).click();
      const confirm = myWork.reasonDialog('Publish 1 document?');
      await expect(confirm).toBeVisible();
      await expect(myWork.rowCheckbox(first.title)).toHaveAttribute('aria-checked', 'true');
      await myWork.page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      await expect(myWork.rowCheckbox(first.title)).toHaveAttribute('aria-checked', 'false');
      await expect(myWork.selectAllLabel).toBeVisible();
    });

    test('CN-WORK-017: bulk approve/reject enforces the 50-per-nest cap with a warning', async ({
      primary_user,
    }) => {
      // Forced rows: the cap only bites at 51 pending reviews in one nest.
      await primary_user.initialize();
      const { page, myWorkPage: myWork } = primary_user;
      const crowded = reviewItems(51, {
        nestId: 'stub-nest-a',
        nestName: 'Stub Nest A',
        prefix: 'Crowded review',
      });
      const lone = reviewItem({
        nest_id: 'stub-nest-b',
        nest_name: 'Stub Nest B',
        node_id: 'nodes/stub-nest-b-doc',
        title: 'Lone review',
      });
      const items = [...crowded, lone];
      await stubMyWork(page, ({ limit, offset }) =>
        emptyWork({
          items: limit === 1 ? items.slice(0, 1) : items,
          pagination: { total: items.length, limit, offset, has_more: false },
        })
      );

      await myWork.goto();
      await expect(myWork.selectAllLabel).toHaveText('Select all up-to-date on this page (52)');
      await expect(myWork.capWarning).toHaveCount(0);

      await myWork.selectAll.click();

      // One over in one nest: said where the selection is made, and neither
      // decision can be sent.
      await expect(myWork.selectedLabel).toHaveText('52 selected');
      await expect(myWork.capWarning).toHaveText('Up to 50 per nest — deselect 1.');
      await expect(myWork.bulkApprove).toBeDisabled();
      await expect(myWork.bulkReject).toBeDisabled();

      // The cap is per nest: dropping the other nest's row changes nothing.
      await myWork.rowCheckbox('Lone review').click();
      await expect(myWork.selectedLabel).toHaveText('51 selected');
      await expect(myWork.capWarning).toHaveText('Up to 50 per nest — deselect 1.');
      await expect(myWork.bulkApprove).toBeDisabled();

      // Dropping one from the crowded nest does.
      await myWork.rowCheckbox('Crowded review 51').click();
      await expect(myWork.selectedLabel).toHaveText('50 selected');
      await expect(myWork.capWarning).toHaveCount(0);
      await expect(myWork.bulkApprove).toBeEnabled();
      await expect(myWork.bulkReject).toBeEnabled();

      // And 51 selected is fine when no single nest is over.
      await myWork.rowCheckbox('Lone review').click();
      await expect(myWork.selectedLabel).toHaveText('51 selected');
      await expect(myWork.capWarning).toHaveCount(0);
      await expect(myWork.bulkApprove).toHaveText('Publish 51');
      await expect(myWork.bulkApprove).toBeEnabled();
    });

    test('CN-WORK-018: bulk result toasts distinguish full success from partial failure', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      // Four reviews seeded and two bulk decisions on a shared server: more than the default 2 minutes.
      test.slow();
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const approveA = await seedReview(author, nest, commonFunction.generateEntityName('bulk-ok-a'));
      const approveB = await seedReview(author, nest, commonFunction.generateEntityName('bulk-ok-b'));
      const rejected = await seedReview(author, nest, commonFunction.generateEntityName('bulk-part-a'));
      const withdrawn = await seedReview(author, nest, commonFunction.generateEntityName('bulk-part-b'));
      const reason = uniqueText('Batch feedback');
      await waitForReviews(api, [approveA, approveB, rejected, withdrawn]);

      await myWork.goto();

      // ── Everything goes through: one plain success line ──
      await myWork.rowCheckbox(approveA.title).click();
      await myWork.rowCheckbox(approveB.title).click();
      await expect(myWork.bulkApprove).toHaveText('Publish 2');
      await myWork.bulkApprove.click();

      const approveDialog = myWork.reasonDialog('Publish 2 documents?');
      await expect(approveDialog).toBeVisible();
      await expect(myWork.reasonLabel).toHaveText('Comment (optional)');
      await expect(myWork.reasonConfirm).toHaveText('Publish all');
      // An approval comment is offered, never demanded.
      await expect(myWork.reasonConfirm).toBeEnabled();
      await myWork.reasonConfirm.click();

      const success = myWork.toast('2 documents published');
      await expect(success).toBeVisible(WRITE);
      await expect(success).toHaveAttribute('data-type', 'success');
      await expect(approveDialog).toHaveCount(0);
      await expect(myWork.workRow(approveA.title)).toHaveCount(0);
      await expect(myWork.workRow(approveB.title)).toHaveCount(0);
      // On a loaded shared server the verdict can land a moment after the toast.
      for (const doc of [approveA, approveB]) {
        await expect
          .poll(async () => (await api.latestReview(nest.id, doc.id))?.status ?? null, { timeout: 30_000 })
          .toBe('approved');
      }

      // ── One of two is refused: a warning that says how many and why ──
      // From a freshly loaded inbox, as a second sitting would be. The live
      // stream (PO-1681) is held off here: with it, the withdrawal below
      // reaches this inbox at once and the row is gone before the click, so
      // the server-side refusal this step checks never happens. Without it
      // the inbox is a snapshot, as on another instance or a dropped stream.
      await myWork.page.route('**/me/events', (route) => route.abort());
      await myWork.goto();
      await myWork.rowCheckbox(rejected.title).click();
      await myWork.rowCheckbox(withdrawn.title).click();
      // Withdrawn by its author after the inbox loaded, so the server refuses it.
      await author.cancelReview(nest.id, withdrawn.id);
      await expect(myWork.bulkReject).toHaveText('Reject 2');
      await myWork.bulkReject.click();

      const rejectDialog = myWork.reasonDialog('Reject 2 documents?');
      await expect(rejectDialog).toBeVisible();
      await expect(myWork.reasonLabel).toHaveText('Why?');
      // A batch rejection owes a reason exactly as a single one does.
      await expect(myWork.reasonConfirm).toBeDisabled();
      await myWork.reasonInput.fill(reason);
      await expect(myWork.reasonConfirm).toHaveText('Reject all');
      await myWork.reasonConfirm.click();

      const warning = myWork.toast('1 rejected, 1 could not be');
      await expect(warning).toBeVisible(WRITE);
      await expect(warning).toContainText("isn't waiting for review");
      await expect(warning).toHaveAttribute('data-type', 'warning');

      // The one that could be decided was; the other is the author's again.
      await expect
        .poll(async () => (await api.latestReview(nest.id, rejected.id))?.status ?? null, { timeout: 30_000 })
        .toBe('rejected');
      const verdict = await api.latestReview(nest.id, rejected.id);
      expect(verdict.resolutionNote).toBe(reason);
      await expect
        .poll(async () => (await api.latestReview(nest.id, withdrawn.id))?.status ?? null, { timeout: 30_000 })
        .toBe('cancelled');
      await expect(myWork.workRow(rejected.title)).toHaveCount(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // What the caller handed off, and paging
  // ══════════════════════════════════════════════════════════════════════════
  test.describe('Waiting on others and paging', () => {
    test('CN-WORK-019: the Mine queue ("Waiting on others") lists own submissions and Withdraw returns them to Draft', async ({
      primary_user,
      commonFunction,
    }) => {
      const { myWork, api, nest } = await asReviewer(primary_user, commonFunction);
      const doc = await api.createDocument(nest.id, {
        title: commonFunction.generateEntityName('handed-off'),
      });
      await api.submitForReview(nest.id, doc.id);
      cleanups.push(() => api.cancelReview(nest.id, doc.id));
      expect(await api.nodeStatus(nest.id, doc.id)).toBe('pending_review');

      const work = await myWork.gotoAndReadWork();

      // The caller's own submission is a hand-off, not something to decide.
      await expect(myWork.workRow(doc.title)).toHaveCount(0);
      await expect(myWork.queueCount('mine')).toHaveText(String(work.waiting.length));
      await myWork.queueTab('mine').click();
      const row = myWork.workRow(doc.title);
      await expect(row).toBeVisible();
      await expect(row).toContainText(new RegExp(`${nest.name} · (just now|\\d+m ago)`));
      await expect(myWork.rowApprove(doc.title)).toHaveCount(0);

      // In the pane: no decision, only Withdraw.
      await myWork.openRow(doc.title);
      await expect(myWork.reviewPane).toContainText('You submitted this, so someone else reviews it.');
      await expect(myWork.paneApprove).toHaveCount(0);
      await myWork.paneWithdraw.click();

      await expect(myWork.toast('Submission withdrawn — back to Draft')).toBeVisible(WRITE);
      await expect(myWork.workRow(doc.title)).toHaveCount(0);
      await expect(myWork.page).toHaveURL(/\/my-work$/);
      // Back with its author as a draft — not deleted, not still pending.
      expect(await api.nodeStatus(nest.id, doc.id)).toBe('draft');
      expect((await api.latestReview(nest.id, doc.id)).status).toBe('cancelled');
      expect((await api.myWork()).waiting.some((w) => w.node_id === doc.id)).toBe(false);
    });

    test('CN-WORK-020: pagination controls work and disable correctly at the ends', async ({
      primary_user,
    }) => {
      // Forced rows: a second page takes more than 50 pending reviews.
      await primary_user.initialize();
      const { page, myWorkPage: myWork } = primary_user;
      const all = reviewItems(120, {
        nestId: 'stub-nest-a',
        nestName: 'Stub Nest A',
        prefix: 'Paged review',
      });
      const paged = (rows) => ({ limit, offset }) =>
        emptyWork({
          items: rows.slice(offset, offset + limit),
          pagination: {
            total: rows.length,
            limit,
            offset,
            has_more: offset + limit < rows.length,
          },
        });
      const setWork = await stubMyWork(page, paged(all));
      const title = (text) => myWork.root.getByText(text, { exact: true });

      await myWork.goto();

      // First page: nowhere to go back to.
      await expect(myWork.pageIndicator).toHaveText('Page 1 of 3');
      await expect(myWork.prevPage).toBeDisabled();
      await expect(myWork.nextPage).toBeEnabled();
      await expect(myWork.inboxRows).toHaveCount(50);
      await expect(title('Paged review 01')).toBeVisible();
      await expect(title('Paged review 51')).toHaveCount(0);

      // A middle page: both directions open.
      await myWork.nextPage.click();
      await expect(myWork.pageIndicator).toHaveText('Page 2 of 3');
      await expect(myWork.prevPage).toBeEnabled();
      await expect(myWork.nextPage).toBeEnabled();
      await expect(title('Paged review 51')).toBeVisible();
      await expect(title('Paged review 01')).toHaveCount(0);

      // Last page: the remainder, and nowhere further.
      await myWork.nextPage.click();
      await expect(myWork.pageIndicator).toHaveText('Page 3 of 3');
      await expect(myWork.nextPage).toBeDisabled();
      await expect(myWork.prevPage).toBeEnabled();
      await expect(myWork.inboxRows).toHaveCount(20);
      await expect(title('Paged review 120')).toBeVisible();

      // And back again.
      await myWork.prevPage.click();
      await expect(myWork.pageIndicator).toHaveText('Page 2 of 3');
      await expect(title('Paged review 100')).toBeVisible();
      await myWork.prevPage.click();
      await expect(myWork.pageIndicator).toHaveText('Page 1 of 3');
      await expect(myWork.prevPage).toBeDisabled();

      // A single page needs no pager at all.
      setWork(paged(all.slice(0, 50)));
      await page.reload();
      await expect(myWork.inboxRows).toHaveCount(50);
      await expect(myWork.pageIndicator).toHaveCount(0);
      await expect(myWork.prevPage).toHaveCount(0);
      await expect(myWork.nextPage).toHaveCount(0);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Archive requests — last, because honouring one archives the shared nest
  // ══════════════════════════════════════════════════════════════════════════
  test.describe('Archive requests', () => {
    test('CN-WORK-014: an archive request opens in the pane with Approve (archive) and Reject', async ({
      primary_user,
      secondary_user,
      commonFunction,
    }) => {
      test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
      const { myWork, api, author, nest } = await withAuthor(
        primary_user,
        secondary_user,
        commonFunction
      );
      const refusedReason = uniqueText('out of the way');
      const refused = await seedNestRequest(author, nest, 'nest_archive', refusedReason);
      const note = uniqueText('Still in use');

      await myWork.goto();

      // An archive ask is reversible and targets the nest, so the row says
      // Archive and the pane Approve — never Deletion and Delete. Rows carry no
      // reason, so the row is found by its title (the nest's name) and kind.
      const archiveRow = myWork.nestRequestRow(nest.name, 'Archive');
      await expect(archiveRow.locator('span.text-sm.font-medium')).toHaveText(nest.name);
      await archiveRow.locator('button.text-left').click();
      await expect(myWork.requestPane).toContainText(refusedReason);
      await expect(myWork.requestPane).toContainText('asked to archive this nest');
      await expect(myWork.requestApprove).toBeVisible();
      await expect(myWork.requestReject).toBeVisible();
      await expect(myWork.requestDelete).toHaveCount(0);

      // Reject: the nest stays where it is, with a reason for the requester.
      await myWork.requestReject.click();
      const rejectDialog = myWork.reasonDialog('Reject this archive request');
      await expect(rejectDialog).toBeVisible();
      await expect(rejectDialog).toContainText(
        new RegExp(`${await requesterLabel(primary_user.page)} asked for this: "${refusedReason}"\\.`)
      );
      await expect(rejectDialog).toContainText('The nest stays where it is');
      await expect(myWork.reasonConfirm).toBeDisabled();
      await myWork.reasonInput.fill(note);
      await myWork.reasonConfirm.click();

      await expect(rejectDialog).toHaveCount(0, WRITE);
      await expect(archiveRow).toHaveCount(0);
      const declined = (await api.deletionRequests(nest.id, 'declined')).find(
        (r) => r.id === refused.id
      );
      expect(declined?.resolutionNote).toBe(note);
      expect((await api.listNests()).some((n) => n.id === nest.id)).toBe(true);

      // Approve: asked again, and this time honoured — the nest is archived.
      const honouredReason = uniqueText('really done with it');
      await seedNestRequest(author, nest, 'nest_archive', honouredReason);
      await myWork.goto();
      await archiveRow.locator('button.text-left').click();
      await expect(myWork.requestPane).toContainText(honouredReason);
      await myWork.requestApprove.click();

      const archiveDialog = myWork.reasonDialog(`Archive "${nest.name}"?`);
      await expect(archiveDialog).toBeVisible();
      await expect(archiveDialog).toContainText(
        new RegExp(`${await requesterLabel(primary_user.page)} asked for this: "${honouredReason}"\\.`)
      );
      await expect(archiveDialog).toContainText(
        'The nest goes read-only and leaves the dashboard; nothing is deleted and you can restore it.'
      );
      await expect(myWork.reasonInput).toHaveCount(0);
      await expect(myWork.reasonConfirm).toHaveText('Archive nest');
      await myWork.reasonConfirm.click();

      await expect(archiveDialog).toHaveCount(0, WRITE);
      await expect(archiveRow).toHaveCount(0);
      // Archived, not deleted: gone from the live list, present in the archive.
      expect((await api.listNests()).some((n) => n.id === nest.id)).toBe(false);
      expect((await api.listNests({ archived: true })).some((n) => n.id === nest.id)).toBe(true);
    });
  });
});
