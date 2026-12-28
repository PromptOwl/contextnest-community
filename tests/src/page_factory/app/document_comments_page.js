/**
 * Document Comments Page Object Model
 *
 * Page location: ui/src/components/AnnotationsPanel.tsx, in the right rail of
 * the document page (ui/src/components/DocumentEditor.tsx).
 * Route: /nest/<nestId>?doc=<nodeId>. The rail starts closed; the top bar's
 * Comments button opens it and the browser remembers the choice.
 */
import { trackNetwork } from '../../lib/network_quiet.js';

/** The first paint of a document on a loaded server. */
const LOAD = { timeout: 30_000 };

class DocumentCommentsPage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    this.page = page;
    this.net = trackNetwork(page);

    this.body = page.getByTestId('document-view-surface');
    this.editButton = page.getByTestId('document-editor-start-edit');
    this.editingSurface = page.locator('[contenteditable="true"]');
    this.commentsToggle = page.getByTestId('document-editor-comments-toggle');

    this.rail = page.getByTestId('document-comments-rail');
    this.railHandle = page.getByTestId('document-comments-resize');
    this.panel = page.getByTestId('annotations-panel');
    this.commentBox = page.getByTestId('annotations-new');
    this.postButton = this.panel.getByRole('button', { name: 'Comment', exact: true });
    this.replyButtons = this.panel.getByRole('button', { name: 'Reply', exact: true });
    this.resolveButtons = this.panel.getByRole('button', { name: 'Resolve', exact: true });
  }

  /** Open a document with its comments, once every read (roles included) is done. */
  async open(nestId, nodeId) {
    await this.page.goto(`/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`);
    await this.body.waitFor({ state: 'visible', ...LOAD });
    await this.showComments();
  }

  /** As open(), for someone whose document opens in the editor, not the reading view. */
  async openRail(nestId, nodeId) {
    await this.page.goto(`/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`);
    await this.commentsToggle.waitFor({ state: 'visible', ...LOAD });
    await this.showComments();
  }

  async showComments() {
    await this.net.quiet();
    if ((await this.commentsToggle.getAttribute('aria-pressed')) !== 'true') await this.commentsToggle.click();
    await this.panel.waitFor({ state: 'visible' });
  }

  async railWidth() {
    return Math.round((await this.rail.boundingBox()).width);
  }

  /** Width of the document column beside the rail. */
  async documentWidth() {
    return this.rail.evaluate((el) => el.previousElementSibling.getBoundingClientRect().width);
  }

  /** Drag the rail's left edge by `dx` px; negative makes it wider. */
  async dragRail(dx) {
    const box = await this.railHandle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.move(x + dx, y, { steps: 5 });
    await this.page.mouse.up();
  }

  /** The thread whose first comment says `text`. */
  thread(text) {
    return this.panel.locator('li').filter({ hasText: text });
  }

  /** A posted reply in `thread` (never the text still in the reply box). */
  reply(thread, text) {
    return thread.locator('li').filter({ hasText: text });
  }

  /** Post a new comment. The first click on the box turns comment mode on. */
  async postComment(text) {
    await this.commentBox.click();
    await this.commentBox.fill(text);
    await this.postButton.click();
  }

  /** Reply in `thread`: open the reply box, type and send. */
  async postReply(thread, text) {
    const reply = thread.getByRole('button', { name: 'Reply', exact: true });
    await reply.click();
    await thread.getByPlaceholder(/^Reply/).fill(text);
    await reply.click();
  }
}

export default DocumentCommentsPage;
