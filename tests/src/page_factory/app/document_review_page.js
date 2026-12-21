/**
 * Document Review Page Object Model
 *
 * Page location: ui/src/components/DocumentEditor.tsx (the document's top
 * bar) and ui/src/components/governance/ReviewActions.tsx (the reviewer's
 * decision: Publish / Request changes / Reject, and the confirmation dialog
 * each opens).
 * Route: the document's link, /nest/<nestId>?doc=<nodeId> (as the review
 * email links it), opened by a reviewer of a document awaiting review.
 *
 * Since #769 every review screen says Publish, never Approve. The stored
 * review status of a published change is still `approved`.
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
    // The reviewer's decision, in the top bar (the copy on screen, if mounted twice).
    this.publishButton = page.getByTestId('review-actions-publish').filter({ visible: true }).first();
    this.rejectButton = page.getByTestId('review-actions-reject').filter({ visible: true }).first();
    // The confirmation Publish opens.
    this.publishDialog = page.getByRole('dialog').filter({ hasText: 'Publish document' });
    this.publishConfirm = this.publishDialog.getByRole('button', { name: 'Publish', exact: true });
  }

  /** Open a link (e.g. from an email) and wait for the document. */
  async openLink(link) {
    await this.page.goto(link);
    await this.title.waitFor({ state: 'visible', ...LOAD });
  }

  /** Publish the change under review, confirming in the dialog. */
  async publish() {
    await this.publishButton.click();
    await this.publishDialog.waitFor({ state: 'visible' });
    await this.publishConfirm.click();
    await this.publishDialog.waitFor({ state: 'hidden', ...LOAD });
  }
}

export default DocumentReviewPage;
