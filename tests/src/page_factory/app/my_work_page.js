/**
 * My Work Page Object Model
 *
 * Page location: ui/src/pages/app/my-work/page.tsx
 * Route: /my-work (rail → Work → My Work)
 *
 * My Work is the cross-nest inbox. Section tabs (Reviews, Tasks, Mentions,
 * Notifications) sit along the top. The Reviews section is a workspace: four
 * queues (Review, Sent back, Drafts, Mine) on the left, each row a QueueRow
 * (ui/src/components/my-work/QueueRow.tsx), and a pane on the right that opens
 * the clicked row — the ReviewPane decision rail for a review
 * (ui/src/components/governance/ReviewPane.tsx, layout="workspace"), or the
 * request pane for a deletion / archive / access ask. Batch decisions, a row's
 * own Approve and every request decision confirm in the governance ReasonDialog.
 */

import logger from '../../helper/logger/logger.js';

/** Escape a string for use inside a RegExp. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class MyWorkPage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;

    // ── Rail entry (ui/src/components/DocumentSidebar.tsx) ────────────────
    this.railItem = page.getByTestId('document-sidebar-dashboard-my-work');
    // The count pill only renders when something is pending.
    this.railBadge = this.railItem.locator('span.rounded-full');

    // ── Page shell ────────────────────────────────────────────────────────
    this.pageTitle = page.getByTestId('page-title');
    // The page's own root — rows are scoped to it so the rail never matches.
    this.root = page.getByTestId('my-work');
    this.loader = page.getByText('Loading your work…');
    this.emptyState = page.getByText("You're all caught up — nothing waiting on you.");
    // EX-34: a failed /me/work read says so, with Retry, instead of "caught up".
    this.loadError = page.getByTestId('my-work-load-error');
    this.retry = this.loadError.getByRole('button', { name: 'Retry' });

    // ── Notifications tab ─────────────────────────────────────────────────
    this.markAllRead = page.getByRole('button', { name: 'Mark all read' });
    this.notificationsStrip = page.locator('div.rounded-lg').filter({ has: this.markAllRead });
    // "(N)" beside the heading — how many unread notifications were fetched.
    this.notificationsCount = this.notificationsStrip.locator('span.text-muted-foreground').first();
    this.notificationRows = this.notificationsStrip.locator('div.divide-y > div');
    this.showAllNotifications = this.notificationsStrip.getByRole('button', {
      name: /^Show all \(\d+\)$/,
    });
    this.showLessNotifications = this.notificationsStrip.getByRole('button', {
      name: 'Show less',
    });

    // ── Queue rows: reviews then requests (Review), or your own (Mine) ────
    this.inboxRows = this.root.getByTestId('my-work-row');

    // Batch bar
    this.selectAll = page.getByTestId('work-select-all');
    this.bulkApprove = page.getByTestId('work-bulk-approve');
    this.bulkReject = page.getByTestId('work-bulk-reject');
    this.clearSelection = this.root.getByRole('button', { name: 'Clear', exact: true });
    this.selectAllLabel = this.root.getByText(/^Select all up-to-date on this page \(\d+\)$/);
    this.selectedLabel = this.root.getByText(/^\d+ selected$/);
    this.capWarning = this.root.getByText(/^Up to \d+ per nest — deselect \d+\.$/);

    // ── Pager ─────────────────────────────────────────────────────────────
    this.prevPage = this.root.getByRole('button', { name: 'Prev' });
    this.nextPage = this.root.getByRole('button', { name: 'Next' });
    this.pageIndicator = this.root.getByText(/^Page \d+ of \d+$/);

    // ── Review pane: the decision rail for the open review ────────────────
    this.reviewPane = page.getByTestId('my-work-review-pane');
    this.paneApprove = this.reviewPane.getByTestId('review-pane-approve');
    this.paneReject = this.reviewPane.getByTestId('review-pane-reject');
    this.paneRequestChanges = this.reviewPane.getByTestId('review-pane-request-changes');
    this.paneSkip = this.reviewPane.getByTestId('review-pane-skip');
    this.paneCancel = this.reviewPane.getByTestId('review-pane-cancel');
    this.paneNote = this.reviewPane.getByTestId('review-pane-note-input');
    this.paneAddComment = this.reviewPane.getByRole('button', { name: 'Add a comment' });
    // The decision's error line has no test id of its own.
    this.paneError = this.reviewPane.locator('p.text-xs.text-destructive');
    // Mine: your own submission has Withdraw instead of a decision.
    this.paneWithdraw = this.reviewPane.getByRole('button', { name: 'Withdraw from review' });
    // A change that is no longer in review: what happened + Open document (PO-1683).
    this.paneNotInReview = this.reviewPane.getByTestId('review-pane-not-in-review').first();
    this.paneOpenDocument = this.reviewPane.getByTestId('review-pane-open-document').first();

    // ── Request pane: a deletion, archive or access ask ───────────────────
    this.requestPane = page.getByTestId('my-work-request-pane');
    this.requestDelete = this.requestPane.getByRole('button', { name: 'Delete', exact: true });
    this.requestApprove = this.requestPane.getByRole('button', { name: 'Approve', exact: true });
    this.requestReject = this.requestPane.getByRole('button', { name: 'Reject', exact: true });
    this.requestOpen = this.requestPane.getByRole('button', { name: 'Open', exact: true });

    // ── ReasonDialog (ui/src/components/governance/ReasonDialog.tsx) ──────
    this.reasonInput = page.getByTestId('reason-dialog-input');
    this.reasonConfirm = page.getByTestId('reason-dialog-confirm');
    this.reasonLabel = page.locator('label[for="reason-dialog-input"]');

    // Sonner toasts (mounted at the app root in ui/src/main.tsx)
    this.toasts = page.locator('[data-sonner-toast]');
  }

  // ── Navigation ──────────────────────────────────────────────────────────

  /**
   * Open My Work directly and wait for the inbox read to land.
   * @param {{settle?: boolean}} [opts] - `settle: false` returns as soon as
   *   the page heading renders, for observing the loading state.
   */
  async goto({ settle = true } = {}) {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}Navigating to My Work`);
    // A loaded shared server can abort the navigation; try once more.
    await this.page.goto('/my-work').catch(async (err) => {
      if (!String(err).includes('ERR_ABORTED')) throw err;
      await this.page.goto('/my-work');
    });
    await this.pageTitle.waitFor({ state: 'visible' });
    if (settle) await this.loader.waitFor({ state: 'hidden' });
  }

  /**
   * Open My Work and return the inbox body the page itself received — the
   * counts on screen are asserted against exactly what was rendered, not a
   * second read that another suite could have moved in between.
   * @returns {Promise<{items: any[], waiting: any[], notifications: any[], pagination: any}>}
   */
  async gotoAndReadWork() {
    const [response] = await Promise.all([
      this.page.waitForResponse((res) => {
        const url = new URL(res.url());
        // The page's own read — the rail badge asks for `?limit=1`, the chat
        // sidebar for `?sections=mentions`.
        // Only after the navigation commits: a refetch from the page we leave dies with it.
        return (
          new URL(this.page.url()).pathname === '/my-work' &&
          url.pathname === '/me/work' &&
          !url.searchParams.has('limit') &&
          !url.searchParams.has('sections')
        );
      }),
      this.goto({ settle: false }),
    ]);
    const work = await response.json();
    await this.loader.waitFor({ state: 'hidden' });
    return work;
  }

  /** Open My Work from the rail, the way a person gets there. */
  async openFromRail() {
    logger.info('Opening My Work from the rail');
    await this.railItem.click();
    await this.pageTitle.filter({ hasText: 'My Work' }).waitFor({ state: 'visible' });
  }

  // ── Section tabs and review queues ──────────────────────────────────────

  /** A section tab: reviews / tasks / mentions / notifications. */
  tab(key) {
    return this.page.getByTestId(`my-work-tab-${key}`);
  }

  async openTab(key) {
    logger.info(`Opening My Work tab: ${key}`);
    await this.tab(key).click();
    await this.page.locator(`[data-testid="my-work-tab-${key}"][aria-selected="true"]`).waitFor();
  }

  /** A review queue tab: review / sent_back / drafts / mine. */
  queueTab(key) {
    return this.page.getByTestId(`my-work-queue-${key}`);
  }

  /** The count pill on a queue tab. */
  queueCount(key) {
    return this.queueTab(key).locator('span');
  }

  // ── Notifications ───────────────────────────────────────────────────────

  /** One notification row, located by (part of) its message. */
  notificationRow(text) {
    return this.notificationRows.filter({ hasText: text });
  }

  /** The row's own button — opens the document (or nest) it is about. */
  notificationOpen(text) {
    return this.notificationRow(text).getByRole('button').first();
  }

  /** The per-row dismiss. */
  notificationMarkRead(text) {
    return this.notificationRow(text).getByRole('button', { name: 'Mark as read' });
  }

  // ── Queue rows ──────────────────────────────────────────────────────────

  /** One queue row, located by text it carries — its title or its path. */
  workRow(text) {
    return this.inboxRows.filter({ hasText: text });
  }

  /**
   * A request row of one kind (Deletion / Archive / Access). Every review-queue
   * row names its nest, so a nest-level ask is told apart by its badge.
   */
  requestRow(text, kind) {
    return this.workRow(text).filter({
      has: this.page.locator('span.uppercase', { hasText: kind }),
    });
  }

  /**
   * A request about the nest itself, of one kind. Its row shows no nest id
   * (#768 W-5), so it is found by its title, the nest's name, and its badge.
   */
  nestRequestRow(nestName, kind) {
    return this.inboxRows
      .filter({ has: this.page.locator('span.text-sm.font-medium').getByText(nestName, { exact: true }) })
      .filter({ has: this.page.locator('span.uppercase', { hasText: kind }) });
  }

  /** The row's badge: Deletion / Archive / Access on a request; Outdated or a priority on a review. */
  rowKind(text) {
    return this.workRow(text).locator('span.uppercase').first();
  }

  /** The row's title. */
  rowTitle(text) {
    return this.workRow(text).locator('span.text-sm.font-medium');
  }

  /** The row's own button — opens it in the pane. */
  rowOpen(text) {
    return this.workRow(text).locator('button.text-left');
  }

  async openRow(text) {
    logger.info(`Opening My Work row: ${text}`);
    await this.rowOpen(text).click();
  }

  /**
   * The row's selection checkbox. Located by CSS, not role: on a request row
   * it is kept in the column but hidden, and a role query skips hidden nodes.
   */
  rowCheckbox(text) {
    return this.workRow(text).locator('button[role="checkbox"]');
  }

  /** A review row's own Approve: selects that row and opens the batch confirm. */
  rowApprove(text) {
    return this.workRow(text).getByTestId('my-work-row-approve');
  }

  /** Every enabled (i.e. up-to-date review) checkbox in the queue. */
  get reviewCheckboxes() {
    return this.inboxRows.locator('button[role="checkbox"]:not([disabled])');
  }

  /**
   * The queue as it reads top to bottom: each row's kind — e.g.
   * ['Review', 'Review', 'Deletion']. A review's own badge (Outdated, a
   * priority) is not a kind.
   * @returns {Promise<string[]>}
   */
  async inboxLayout() {
    return this.inboxRows.evaluateAll((rows) =>
      rows.map((row) => {
        const badge = row.querySelector('span.uppercase')?.textContent.trim();
        return ['Deletion', 'Archive', 'Access'].includes(badge) ? badge : 'Review';
      })
    );
  }

  // ── ReasonDialog ────────────────────────────────────────────────────────

  /**
   * The ReasonDialog, located by its title (which names the subject).
   * @param {string|RegExp} title
   */
  reasonDialog(title) {
    return this.page.getByRole('dialog', {
      name: typeof title === 'string' ? new RegExp(`^${escapeRegExp(title)}$`) : title,
    });
  }

  // ── Toasts ──────────────────────────────────────────────────────────────

  /** A toast carrying the given text. */
  toast(text) {
    return this.toasts.filter({ hasText: text });
  }
}

export default MyWorkPage;
