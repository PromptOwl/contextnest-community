/**
 * Document Review Page Object Model
 *
 * Page location: ui/src/components/DocumentEditor.tsx (the document's top
 * bar) and ui/src/components/governance/ReviewActions.tsx (Approve / Reject
 * and their confirmation dialog).
 * Route: the document's link, /nest/<nestId>?doc=<nodeId> (as the review
 * email links it), opened by a reviewer of a document awaiting review.
 */

/** The first paint of a document on a loaded server. */
const LOAD = { timeout: 30_000 };

class DocumentReviewPage {
  /**
   * @param {import('@playwright/test').Page} page - the reviewer's page
   */
  constructor(page) {
    this.page = page;

    // The title renders once the document has loaded (mounted twice on some layouts).
    this.title = page.getByTestId('document-editor-title').first();
    // The reviewer's decision, in the top bar.
    this.approveButton = page.getByRole('button', { name: 'Approve', exact: true }).first();
    this.rejectButton = page.getByRole('button', { name: 'Reject', exact: true }).first();
    // The confirmation Approve opens.
    this.approveDialog = page.getByRole('dialog').filter({ hasText: 'Approve Document' });
    this.approveConfirm = this.approveDialog.getByRole('button', { name: 'Approve', exact: true });
  }

  /** Open a link (e.g. from an email) and wait for the document. */
  async openLink(link) {
    await this.page.goto(link);
    await this.title.waitFor({ state: 'visible', ...LOAD });
  }

  /** Approve, confirming in the dialog. */
  async approve() {
    await this.approveButton.click();
    await this.approveDialog.waitFor({ state: 'visible' });
    await this.approveConfirm.click();
    await this.approveDialog.waitFor({ state: 'hidden', ...LOAD });
  }
}

export default DocumentReviewPage;
