/**
 * Document Rendering Page Object Model
 *
 * Page location: ui/src/components/DocumentEditor.tsx (the reader surface and
 * the Edit button) and ui/src/components/MarkdownEditor/MarkdownEditor.tsx
 * (the Rich editor's content).
 * Route: /nest/<nestId>?doc=<nodeId>
 *
 * One document, read two ways: the reader (view mode, react-markdown; where a
 * viewer lands) and the Rich editor (edit mode, TipTap fed by markdown-it;
 * where an owner lands, or behind Edit). Used by the PO-1811 rendering spec to
 * check both show the same corpus formatted and inert.
 */

import logger from '../../helper/logger/logger.js';

/** The first paint of a document on a loaded server. */
const LOAD = { timeout: 30_000 };

class DocumentRenderingPage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;

    // The title renders once the document has loaded (it is mounted twice on
    // some layouts, hence first()).
    this.title = page.getByTestId('document-editor-title').first();
    // View mode: the rendered body.
    this.readerSurface = page.getByTestId('document-view-surface');
    // View mode → edit mode.
    this.editButton = page.getByTestId('document-editor-start-edit');
    // Edit mode: the Rich editor's content (TipTap).
    this.richEditor = page.getByTestId('markdown-editor-content');
    // Edit mode: Rich ↔ raw markdown, at the editor toolbar's end.
    this.markdownToggle = page.getByTestId('document-editor-markdown-toggle');
  }

  /** Open the document in the reader and wait until it has loaded. */
  async open(nestId, nodeId) {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}Opening document ${nodeId} in nest ${nestId}`);
    await this.page.goto(`/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`);
    await this.title.waitFor({ state: 'visible', ...LOAD });
  }

  /**
   * Show the open document in the Rich editor and wait for its content. An
   * editor may land in edit mode already; otherwise this clicks Edit.
   */
  async openRichEditor() {
    await this.richEditor.or(this.editButton).first().waitFor({ state: 'visible', ...LOAD });
    if (!(await this.richEditor.isVisible())) await this.editButton.click();
    await this.richEditor.waitFor({ state: 'visible', ...LOAD });
  }
}

export default DocumentRenderingPage;
