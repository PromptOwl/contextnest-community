/**
 * Memory Page Object Model (Nest → Setup → Memory; Control room → Memory;
 * the Forget digest pane in My Work).
 *
 * Route: /nest/:nestId/setup/memory, /control-room?section=memory, /my-work
 *
 * Written by the blind test writer (stage 6a) before the screen exists. The
 * data-testids below are the contract the developer builds to; they are
 * listed in test/memory/TESTIDS.md.
 */

class MemoryPage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    this.page = page;
    this.root = page.getByTestId('memory-page');
    this.strip = page.getByTestId('memory-strip');
    this.stripCost = page.getByTestId('memory-strip-cost');
    this.stripBudget = page.getByTestId('memory-strip-budget');
    this.learnTable = page.getByTestId('memory-learn-table');
    this.forgetTable = page.getByTestId('memory-forget-table');
    this.learnEmpty = page.getByTestId('memory-learn-empty');
    this.forgetEmpty = page.getByTestId('memory-forget-empty');
    this.errorCallout = page.getByTestId('memory-error');
    this.retry = page.getByTestId('memory-error').getByRole('button', { name: 'Retry' });
    this.skeletonRows = (table) => page.getByTestId(`memory-${table}-table`).getByTestId('memory-skeleton-row');
    this.headers = (table) => page.getByTestId(`memory-${table}-table`).getByRole('columnheader');
    this.row = (name) => page.getByTestId('memory-rule-row').filter({ hasText: name });
    this.rowButton = (name, label) => this.row(name).getByRole('button', { name: label, exact: true });
    // Setup's nth section, counted from 1 (each section's test id is its name: nest-setup-section-agents, …).
    this.setupSection = (n) => page.locator('[data-testid^="nest-setup-section-"]').nth(n - 1);
    // Digest pane (My Work → a Forget digest row).
    this.digestPane = page.getByTestId('memory-digest-pane');
    this.digestSkeleton = page.getByTestId('memory-digest-skeleton');
    this.digestHeadline = page.getByTestId('memory-digest-headline');
    this.digestLines = page.getByTestId('memory-digest-line');
    this.digestLineCheckbox = (i) => page.getByTestId('memory-digest-line').nth(i).getByRole('checkbox');
    this.digestApprove = page.getByTestId('memory-digest-approve');
    this.digestUntickAll = page.getByRole('button', { name: 'Untick all', exact: true });
    this.digestError = page.getByTestId('memory-digest-error');
    // Control room → Memory.
    this.controlRoomTabs = page.getByRole('tab');
    this.controlRoomTable = page.getByTestId('control-room-memory-table');
    this.controlRoomError = page.getByTestId('control-room-memory-error');
  }

  async goto(nestId) {
    await this.page.goto(`/nest/${nestId}/setup/memory`);
  }

  async gotoControlRoom() {
    await this.page.goto('/control-room?section=memory');
  }
}

export default MemoryPage;
