/**
 * Nest Archive Page Object Model
 *
 * Page under test: the nest page (ui/src/components/NestView.tsx) at
 * /nest/<id>, and the document view inside it (/nest/<id>?doc=<docId>).
 *
 * Archiving lives in the nest's Settings tab → Danger zone (Delete nest, or
 * Request deletion for an editor):
 * - the owner gets the Delete nest dialog (ui/src/components/DeleteNestDialog.tsx),
 *   whose "Archive instead" archives without the type-to-confirm;
 * - an editor gets "Request removal of …" (ui/src/components/governance/ReasonDialog.tsx),
 *   whose "Request archive" raises an archive request for an owner or admin.
 * A pending request shows as the "Archive requested" badge in the header; the
 * requester withdraws it by clicking the badge. The owner decides it in the
 * My Work inbox (ui/src/pages/app/my-work/page.tsx), the one review queue
 * for every nest.
 *
 * An archived nest is read-only: the write actions, the governance tabs and
 * the Settings actions are withheld, and documents open without an editor.
 */

import logger from '../../helper/logger/logger.js';

class NestArchivePage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;
    this.main = page.locator('main');

    // ── Header (ui/src/components/NestPageHeader.tsx) ─────────────────────
    this.backToNests = page.getByTitle('Back to nests');
    // The innermost row holding the back button: name, badges and actions.
    this.header = this.main.locator('div.justify-between').filter({ has: this.backToNests }).last();
    // Settings tab (ui/src/components/NestView.tsx): the nest's own actions.
    this.settingsDelete = page.getByTestId('nest-settings-delete');
    this.settingsGovernance = page.getByTestId('nest-settings-governance');
    // A pending deletion or archive request on the nest.
    this.flagBadge = page.getByTestId('nest-deletion-flag');

    // ── Write actions (hidden on an archived nest) ────────────────────────
    this.connectButton = this.page.getByTestId('top-bar-connect');
    this.addWithAiButton = this.main.getByRole('button', { name: 'Add with AI', exact: true });
    this.shareButton = this.main.getByRole('button', { name: 'Invite', exact: true });
    this.newFolderButton = this.main.getByRole('button', { name: 'New Folder', exact: true });
    this.importButton = this.page.getByTestId('top-bar-new-document');
    this.newDocumentButton = this.page.getByTestId('top-bar-new-document');

    // ── Delete nest dialog (owner) ────────────────────────────────────────
    this.deleteDialog = page.getByRole('dialog', { name: 'Delete nest' });
    this.deleteConfirmInput = page.locator('#delete-nest-confirm');
    this.deleteSubmit = this.deleteDialog.getByRole('button', { name: 'Delete nest' });
    this.archiveInstead = page.getByTestId('archive-nest');

    // ── Reason dialogs (request removal, reject, approve) ─────────────────
    this.requestDialog = page.getByRole('dialog').filter({ hasText: 'Request removal of' });
    this.rejectDialog = page.getByRole('dialog').filter({ hasText: 'Reject this request' });
    this.reasonInput = page.getByTestId('reason-dialog-input');
    this.reasonConfirm = page.getByTestId('reason-dialog-confirm');
    this.reasonSecondary = page.getByTestId('reason-dialog-secondary');

    // ── My Work queue rows and the pane a row opens ───────────────────────
    this.requestRows = page.getByTestId('my-work-row');
    this.requestPane = page.getByTestId('my-work-request-pane');
    this.requestApprove = this.requestPane.getByRole('button', { name: 'Approve', exact: true });

    // ── Document view ─────────────────────────────────────────────────────
    this.editableContent = this.main.locator('[contenteditable="true"]');

    // Sonner toasts (mounted at the app root in ui/src/main.tsx)
    this.toasts = page.locator('[data-sonner-toast]');
  }

  _log(msg) {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}${msg}`);
  }

  // ── Navigation ──────────────────────────────────────────────────────────

  /** Open a nest's page. */
  async goto(nestId) {
    this._log(`Opening nest ${nestId}`);
    await this.page.goto(`/nest/${nestId}`);
    await this.backToNests.waitFor({ state: 'visible' });
  }

  /** Open one document inside a nest. */
  async gotoDocument(nestId, docId) {
    this._log(`Opening document ${docId} in nest ${nestId}`);
    await this.page.goto(`/nest/${nestId}?doc=${encodeURIComponent(docId)}`);
  }

  /** A nest tab, by the name it starts with . */
  tab(name) {
    return this.page.getByRole('tab', { name: new RegExp(`^${name}`) });
  }

  /** Text shown on the page (a document body, a document title). */
  text(value) {
    return this.main.getByText(value, { exact: true });
  }

  // ── Setup → Settings ────────────────────────────────────────────────────────

  /** Open the nest's Settings: More settings on the Setup page since One nest shape (PO-1627, PO-1635). */
  async openSettings() {
    this._log('Opening Setup → More settings');
    // Already on Setup (an old ?tab= link opens it), the header with the
    // Setup button is hidden: only click it from another view.
    if (!(await this.page.getByTestId('nest-setup-page').isVisible())) await this.page.getByTestId('nest-setup').click();
    const more = this.page.getByTestId('nest-setup-more');
    if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  }

  /**
   * The write actions the Settings tab offers right now, by name. Empty when
   * the nest has none (an archived nest, or an editor with a request pending).
   */
  async settingsActions() {
    if ((await this.page.getByTestId('nest-setup').count()) === 0) return [];
    await this.openSettings();
    const found = [];
    if (await this.settingsGovernance.count()) found.push('Edit review settings');
    if (await this.settingsDelete.count()) found.push('Delete');
    return found;
  }

  /** Start the delete / request-removal flow from the Danger zone. */
  async startDelete() {
    this._log('Settings → Delete');
    await this.openSettings();
    await this.settingsDelete.click();
  }

  // ── Archive / request ───────────────────────────────────────────────────

  /** Editor: Delete → "Request removal of …" → reason → Request archive. */
  async requestArchive(reason) {
    this._log('Requesting an archive of the nest');
    await this.startDelete();
    await this.requestDialog.waitFor({ state: 'visible' });
    await this.reasonInput.fill(reason);
    await this.reasonSecondary.click();
    await this.requestDialog.waitFor({ state: 'hidden', timeout: 60_000 });
  }

  // ── My Work ─────────────────────────────────────────────────────────────

  /** Open My Work, where every nest's requests are decided. */
  async openReviewQueue() {
    this._log('Opening My Work');
    await this.page.goto('/my-work');
    await this.page.getByTestId('my-work-filter-chips').waitFor({ state: 'visible' });
  }

  /** A nest's Archive request row. Rows carry no reason and no nest id, so it
   *  is found by its title (the nest's name) and its Archive badge. */
  requestRow(nestName) {
    return this.requestRows
      .filter({ has: this.page.locator('span.text-sm.font-medium').getByText(nestName, { exact: true }) })
      .filter({ has: this.page.locator('span.uppercase', { hasText: 'Archive' }) });
  }

  /** The confirm dialog that honouring an archive request opens. */
  approveDialog(nestName) {
    return this.page.getByRole('dialog').filter({ hasText: `Archive "${nestName}"?` });
  }
}

export default NestArchivePage;
