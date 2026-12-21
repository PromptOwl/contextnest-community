/**
 * Plan in a Document Page Object Model (PO-1854, PO-1855)
 *
 * Under test, on the document page (ui/src/components/DocumentEditor.tsx):
 *   - the editor's selection menu (MarkdownEditor's TipTap BubbleMenu) and its
 *     "Make N tasks" / "Make document" buttons, the "Made 3 tasks · Undo"
 *     toast, and checklist lines that link a task (PO-1854);
 *   - the + beside every [[link]], in the read view and the editor, and the
 *     collapsible embed it opens under the line (PO-1855).
 *
 * The menu buttons and the messages are found by the words the tickets give
 * them. The + and the embed are found by the test ids below (listed in
 * tests/TEST_IDS.md, to be added with the feature):
 *   wiki-embed-toggle   the + / − beside a link: data-wiki-target="<node id>",
 *                       aria-expanded="true" while its embed is open
 *   wiki-embed          the embed under the line: data-wiki-target="<node id>"
 *   wiki-embed-header   its header (collapse chevron, title, type, chips, Open)
 *   wiki-embed-collapse its chevron
 *   wiki-embed-body     its body (the node's text; contenteditable when the
 *                       person may edit the node)
 *   wiki-embed-status   the line under the body ("Saved to the task", …)
 *
 * A link is found by the attributes the editor and the read view already put
 * on it: `.wiki-link` with `data-wiki-id` / `data-wiki-title` (editor) or
 * `data-wiki-target` (read view).
 *
 * The UI's convert request is recognised by "convert" in its URL (the one
 * server operation the ticket adds); EX-14 and EX-15 hold or fail it.
 */

import logger from '../../helper/logger/logger.js';

class PlanInDocPage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;
    this.main = page.locator('main');

    // ── Document page ─────────────────────────────────────────────────────
    this.title = page.getByTestId('document-editor-title').first();
    this.startEditButton = page.getByTestId('document-editor-start-edit');
    this.editor = this.main.locator('[contenteditable="true"]').first();

    // ── Selection menu (PO-1854) ──────────────────────────────────────────
    // The menu that formats a selection: its Bold button, outside the toolbar.
    this.selectionMenuBold = page.locator('button[title="Bold (Ctrl+B)"]:not([data-testid="markdown-editor-toolbar"] *)');
    this.anyMakeTasksButton = page.getByRole('button', { name: /^Make \d+ tasks?$/ });
    this.makeDocumentButton = page.getByRole('button', { name: 'Make document', exact: true });

    // ── Embeds (PO-1855) ──────────────────────────────────────────────────
    this.toggles = this.main.getByTestId('wiki-embed-toggle');
    this.embeds = this.main.getByTestId('wiki-embed');
    this.cantOpen = this.main.getByText("1 item you can't open");

    // Sonner toasts (mounted at the app root in ui/src/main.tsx)
    this.toasts = page.locator('[data-sonner-toast]');
  }

  _log(msg) {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}${msg}`);
  }

  // ── Navigation ──────────────────────────────────────────────────────────

  /** Open a document by its id and wait for its title. */
  async gotoDocument(nestId, nodeId) {
    this._log(`Opening ${nodeId} in nest ${nestId}`);
    await this.page.goto(`/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`, { waitUntil: 'domcontentloaded' });
    await this.title.waitFor({ state: 'visible', timeout: 60_000 });
  }

  /** Open the nest's Board. */
  async gotoBoard(nestId) {
    this._log(`Opening the Board of nest ${nestId}`);
    await this.page.goto(`/nest/${nestId}/board`, { waitUntil: 'domcontentloaded' });
  }

  /** A Board card by its node id. */
  boardCard(nodeId) {
    return this.page.locator(`[data-testid="board-card"][data-card-id="${nodeId}"]`);
  }

  /** Switch the open document into the editor, if it opened in the read view. */
  async startEditing() {
    if (await this.startEditButton.isVisible().catch(() => false)) {
      this._log('Edit');
      await this.startEditButton.click();
    }
    await this.editor.waitFor({ state: 'visible', timeout: 30_000 });
  }

  // ── Lines and links ─────────────────────────────────────────────────────

  /** A checklist line (editor or read view) by the text it shows. */
  taskLine(text, scope = this.main) {
    return scope.locator('li:has(input[type="checkbox"])').filter({ hasText: text }).last();
  }

  /** The checkbox of a checklist line. */
  checkbox(text, scope = this.main) {
    return this.taskLine(text, scope).locator('input[type="checkbox"]').first();
  }

  /** A [[link]] to this node id. */
  link(nodeId, scope = this.main) {
    return scope
      .locator(
        `.wiki-link[data-wiki-id="${nodeId}"], .wiki-link[data-wiki-title="${nodeId}"], .wiki-link[data-wiki-target="${nodeId}"]`
      )
      .first();
  }

  /** The text of the editor, as a person reads it. */
  async editorText() {
    return (await this.editor.innerText()).replace(/ /g, ' ');
  }

  /**
   * Select from the start of `from`'s text to the end of `to`'s text, as a
   * person does by dragging across the lines. The selection is set on the
   * page's text itself (the editor follows the browser's selection), because
   * a mouse drag here lands unreliably: the selection menu opens over the
   * lines mid-drag. `from` / `to` are locators of the first and last line.
   */
  async dragSelect(from, to) {
    await from.scrollIntoViewIfNeeded();
    const start = await from.elementHandle();
    const end = await to.elementHandle();
    await this.page.evaluate(
      ([s, e]) => {
        const visibleText = (el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const nodes = [];
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const p = n.parentElement;
            if (n.textContent && !(p && p.closest('.wiki-bracket-hidden'))) nodes.push(n);
          }
          return nodes;
        };
        const first = visibleText(s)[0];
        const lastNodes = visibleText(e);
        const last = lastNodes[lastNodes.length - 1];
        const root = s.closest('[contenteditable="true"]');
        if (root) root.focus();
        window.getSelection().setBaseAndExtent(first, 0, last, last.textContent.length);
        document.dispatchEvent(new Event('selectionchange'));
      },
      [start, end]
    );
  }

  /**
   * The editor's paragraph of the line that shows `text`. Matched as a
   * substring: a line that holds a [[link]] also carries its hidden
   * `[[<id>|` and `]]` brackets.
   */
  lineText(text) {
    return this.editor.locator('p').filter({ hasText: text }).first();
  }

  /** Select the editor lines from the one showing `firstText` to the one showing `lastText`. */
  async selectLines(firstText, lastText = firstText) {
    this._log(`Selecting "${firstText}" … "${lastText}"`);
    await this.dragSelect(this.lineText(firstText), this.lineText(lastText));
  }

  /** Select a heading and the paragraph under it. */
  async selectSection(heading, lastText) {
    this._log(`Selecting the section "${heading}"`);
    await this.dragSelect(this.editor.getByRole('heading', { name: heading }).first(), this.lineText(lastText));
  }

  /** "Make N tasks" in the selection menu (exact count). */
  makeTasksButton(n) {
    return this.page.getByRole('button', { name: `Make ${n} ${n === 1 ? 'task' : 'tasks'}`, exact: true });
  }

  /** A toast with this text. */
  toast(text) {
    return this.toasts.filter({ hasText: text });
  }

  // ── Embeds ──────────────────────────────────────────────────────────────

  /** The + / − beside the link to this node. */
  toggle(nodeId, scope = this.main) {
    return scope.locator(`[data-testid="wiki-embed-toggle"][data-wiki-target="${nodeId}"]`).first();
  }

  /** The embed of this node. */
  embed(nodeId, scope = this.main) {
    return scope.locator(`[data-testid="wiki-embed"][data-wiki-target="${nodeId}"]`).first();
  }

  embedHeader(nodeId, scope = this.main) {
    return this.embed(nodeId, scope).getByTestId('wiki-embed-header').first();
  }

  embedBody(nodeId, scope = this.main) {
    return this.embed(nodeId, scope).getByTestId('wiki-embed-body').first();
  }

  embedEditable(nodeId, scope = this.main) {
    return this.embedBody(nodeId, scope).locator('[contenteditable="true"]').or(
      this.embedBody(nodeId, scope).and(this.page.locator('[contenteditable="true"]'))
    ).first();
  }

  embedStatus(nodeId, scope = this.main) {
    return this.embed(nodeId, scope).getByTestId('wiki-embed-status').first();
  }

  embedCollapse(nodeId, scope = this.main) {
    return this.embed(nodeId, scope).getByTestId('wiki-embed-collapse').first();
  }

  /** Click the + beside the link to this node. */
  async openEmbed(nodeId, scope = this.main) {
    this._log(`+ beside ${nodeId}`);
    await this.toggle(nodeId, scope).click();
  }

  /** Type at the end of an embed's body. */
  async typeInEmbed(nodeId, text, scope = this.main) {
    this._log(`Typing in the embed of ${nodeId}`);
    const body = this.embedEditable(nodeId, scope);
    await body.click();
    await this.page.keyboard.press('ControlOrMeta+End');
    await this.page.keyboard.press('Enter');
    await this.page.keyboard.type(text);
  }

  /** The window regains focus (embeds refresh on focus, decision 8). */
  async refocus() {
    await this.page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  /**
   * Record the body of every JSON or HTML response the page gets from here
   * on, to prove a hidden node's fields never reach the browser.
   */
  captureResponses() {
    const bodies = [];
    this.page.on('response', async (res) => {
      const type = res.headers()['content-type'] ?? '';
      if (!/json|html|text|event-stream/.test(type)) return;
      try {
        bodies.push(await res.text());
      } catch {
        // A response the page dropped (navigation) has no body to read.
      }
    });
    return bodies;
  }
}

export default PlanInDocPage;
