/**
 * Chat Page Object Model
 *
 * Page location: ui/src/components/chat/ChatPage.tsx (nest view "chat")
 * Route: /nest/<id>/chat?channel=<name>[&thread=<post id>&message=<reply id>]
 *        /nest/<id>/chat?conversation=<uuid> for a dm or group
 *
 * The channel is one column (ui/src/components/chat/Conversation.tsx): posts
 * oldest first, each a MessageRow (`chat-post`). Under each post, when the
 * reader may reply, a "Reply" button (`post-reply`) opens the reply box in
 * place (`inline-reply-composer`, wrapping a `chat-composer`). The replies sit
 * under their post in `inline-thread` (data-thread = post id), one
 * `chat-reply` row each (data-message = reply id), with a `thread-more`
 * toggle ("N more replies" / "Show fewer replies"). The post's hover toolbar
 * (`message-actions`) carries a Reply button (data-action="reply").
 */

import logger from '../../helper/logger/logger.js';

class ChatPage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;

    this.root = page.getByTestId('chat-page');
    this.conversation = page.getByTestId('chat-conversation');
    this.list = page.getByTestId('chat-list');
    this.posts = page.getByTestId('chat-post');
    /** The channel's own composer, at the bottom (not a reply box). */
    this.channelComposer = this.conversation.locator('> div').last().getByTestId('chat-composer');
    this.refusal = page.getByTestId('chat-post-refusal');
    this.error = page.getByTestId('chat-error');
    this.mentionPicker = page.getByTestId('mention-picker');

    // Attachments on the channel's own composer (PO-2017).
    this.composerInput = this.channelComposer.locator('textarea');
    this.sendButton = this.channelComposer.getByTestId('chat-send');
    this.attachButton = this.channelComposer.getByTestId('chat-attach');
    this.attachInput = this.channelComposer.getByTestId('chat-attach-input');
    this.attachChips = this.channelComposer.getByTestId('chat-attach-chip');
    this.attachError = this.channelComposer.getByTestId('chat-attach-error');
    /** Every sent file on screen, whichever message it is under. */
    this.sentAttachments = page.getByTestId('message-attachments').getByTestId('message-attachment');

    /** The dialog a click on a sent file opens. */
    this.preview = page.getByTestId('attachment-preview');
    this.previewDownload = this.preview.getByTestId('attachment-download');
    this.previewClose = this.preview.getByRole('button', { name: 'Close' });
    this.previewTitle = this.preview.getByRole('heading');
    this.previewSize = this.preview.locator('p');

    // What must be gone after PO-1790.
    this.threadPane = page.getByTestId('chat-thread');
    this.threadSheet = page.getByTestId('chat-thread-sheet');
    this.contextRail = page.getByTestId('context-rail');
  }

  // ── Navigation ──────────────────────────────────────────────────────────

  async openChannel(nestId, channel) {
    logger.info(`[${this.roleAlias}] open #${channel} in ${nestId}`);
    await this.page.goto(`/nest/${nestId}/chat?channel=${encodeURIComponent(channel)}`);
  }

  async openConversation(nestId, conversationNodeId) {
    const uuid = conversationNodeId.replace(/^nodes\/conversations\//, '');
    await this.page.goto(`/nest/${nestId}/chat?conversation=${encodeURIComponent(uuid)}`);
  }

  /** The address a copied reply link carries. */
  replyLink(nestId, channel, threadId, messageId) {
    const q = new URLSearchParams({ channel, thread: threadId, message: messageId });
    return `/nest/${nestId}/chat?${q.toString()}`;
  }

  async openReplyLink(nestId, channel, threadId, messageId) {
    await this.page.goto(this.replyLink(nestId, channel, threadId, messageId));
  }

  /**
   * Choose files in the channel's composer, without the system file dialog.
   * @param {{ name: string, mimeType: string, buffer: Buffer } | Array<{ name: string, mimeType: string, buffer: Buffer }>} files
   */
  async attach(files) {
    await this.attachInput.setInputFiles(files);
  }

  /** Take a chosen file off the message, before it is sent. */
  async removeAttachment(name) {
    await this.attachChips.filter({ hasText: name }).getByTestId('chat-attach-remove').click();
  }

  /** The button on a sent file that opens its preview. */
  previewButton(name) {
    return this.sentAttachments.getByRole('button', { name: `Preview ${name}`, exact: true });
  }

  // ── One post and its thread ────────────────────────────────────────────

  /** The post row by thread id. */
  post(threadId) {
    return this.page.locator(`[data-testid="chat-post"][data-message="${threadId}"]`);
  }

  /** The post by its text. */
  postByText(text) {
    return this.posts.filter({ hasText: text });
  }

  /** Thread ids of the posts on screen, top to bottom. */
  async postIds() {
    return this.posts.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-message')));
  }

  /**
   * The "Reply" button under a post: every post a reader may reply to has
   * exactly one, in post order, so the post's index picks it.
   */
  async replyButton(threadId) {
    await this.post(threadId).waitFor();
    const ids = await this.postIds();
    const i = ids.indexOf(threadId);
    if (i < 0) throw new Error(`post ${threadId} is not on screen`);
    return this.page.getByTestId('post-reply').nth(i);
  }

  /** The toolbar's Reply on a post (shown on hover / focus). */
  toolbarReply(threadId) {
    return this.post(threadId).getByTestId('message-actions').locator('[data-action="reply"]');
  }

  /** The replies under a post. */
  inlineThread(threadId) {
    return this.page.locator(`[data-testid="inline-thread"][data-thread="${threadId}"]`);
  }

  replies(threadId) {
    return this.inlineThread(threadId).getByTestId('chat-reply');
  }

  reply(messageId) {
    return this.page.locator(`[data-testid="chat-reply"][data-message="${messageId}"]`);
  }

  moreToggle(threadId) {
    return this.inlineThread(threadId).getByTestId('thread-more');
  }

  /** Any open reply box on the page. */
  get anyReplyBox() {
    return this.page.getByTestId('inline-reply-composer');
  }

  /**
   * Is the first element `locator` matches drawn under this post: inside its
   * row or after it, and before the next post's row?
   */
  async isUnderPost(threadId, locator) {
    const handle = await locator.first().elementHandle();
    if (!handle) return false;
    return handle.evaluate((el, id) => {
      const rows = [...document.querySelectorAll('[data-testid="chat-post"]')];
      const i = rows.findIndex((r) => r.getAttribute('data-message') === id);
      if (i < 0) return false;
      const row = rows[i];
      const next = rows[i + 1] ?? null;
      const after = row.contains(el) || !!(row.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      const beforeNext = !next || !!(el.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
      return after && beforeNext;
    }, threadId);
  }

  replyInput(authorName) {
    return this.page.getByRole('textbox', { name: `Reply to ${authorName}` });
  }

  async clickReply(threadId) {
    await (await this.replyButton(threadId)).click();
  }

  async replyWith(authorName, text) {
    const box = this.replyInput(authorName);
    await box.fill(text);
    await box.press('Enter');
  }

  /** Text of each reply row under a post, in order. */
  async replyTexts(threadId) {
    return this.replies(threadId).allInnerTexts();
  }

  /** document wider than the viewport? */
  async scrollsSideways() {
    return this.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  }
}

export default ChatPage;
