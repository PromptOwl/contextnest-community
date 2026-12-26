/**
 * Inline chat replies (PO-1790) — EX-1 … EX-17
 *
 * Page under test: the nest chat page (ui/src/components/chat/ChatPage.tsx,
 * Conversation.tsx), route /nest/<id>/chat. Replying used to mean hovering a
 * post, "Reply in thread" and a side pane; now a visible "Reply" under every
 * post opens the reply box in place, and the replies sit under their post
 * (the latest two, "N more replies" expanding in place).
 *
 * Conventions
 * -----------
 * - primary_user is Priya (owns the nest), secondary_user is Dana (added as
 *   a writer). Everything is arranged over REST in beforeAll: an AUTO_ nest
 *   (registered for cleanup), #general with one post per case, an archived
 *   #old, a private #leads Dana is not in, a dm.
 * - Team chat is a server switch (TEAM_CHAT_ENABLED, or its alias
 *   EXPERIMENTAL_AGENT_STREAM, which the PR-build server sets). With chat off
 *   on the server under test the suite skips; CN_EXPECT_TEAM_CHAT=1 turns
 *   that skip into a failure.
 * - EX-10 (open the mention from My Work) lands on the same address as EX-9;
 *   the My Work link itself is unit-tested (ui/src/lib/channel-deep-link).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe('Chat: inline replies', { tag: ['@regression', '@area-agent-team-stream-and-chat'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must be configured. See tests/env.template.');

  /**
   * @type {{
   *   api: any, nestId: string, priyaName: string, danaName: string,
   *   posts: Record<string, string>, five: { id: string, replies: string[] },
   *   old: string, leads: { id: string, reply: string }, dm: { node: string, post: string },
   * } | null}
   */
  let seeded = null;
  let skipReason = null;

  test.beforeAll(async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(180_000);
    await primary_user.initialize();
    await secondary_user.initialize();
    const api = primary_user.chatApi;
    const dana = secondary_user.chatApi;
    const nest = await api.createNest(commonFunction.generateEntityName('chat-inline'), 'Chat inline replies suite (safe to delete)');
    seeded = { api, nestId: nest.id };

    if (!(await api.chatOn(nest.id))) {
      if (process.env.CN_EXPECT_TEAM_CHAT === '1') throw new Error('Team chat is off on the server under test (TEAM_CHAT_ENABLED).');
      skipReason = 'Team chat is off on the server under test (TEAM_CHAT_ENABLED).';
      return;
    }
    const share = await api.grant(nest.id, secondaryRole.email, 'write');
    if (share.status === 402) {
      skipReason = 'No free Editor seat on this server.';
      return;
    }
    expect(share.ok, `share: HTTP ${share.status}`).toBe(true);

    await api.ensureChannel(nest.id, 'general');
    const posts = {};
    for (const [key, body] of [
      ['lunch', 'Lunch at 12?'],
      ['live', 'Pizza or tacos?'],
      ['toolbar', 'Who has the projector?'],
      ['mention', 'Can someone check the deck?'],
      ['refused', 'Booking the room for Friday'],
      ['phone', 'Offsite agenda is up'],
    ]) {
      posts[key] = (await api.post(nest.id, 'general', body)).id;
    }
    const five = (await api.post(nest.id, 'general', "Who's bringing the cake?")).id;
    const fiveReplies = [];
    for (let i = 1; i <= 5; i++) fiveReplies.push(await (i % 2 ? dana : api).reply(nest.id, 'general', five, `R${i}`));

    const timeline = await api.timeline(nest.id, 'general');
    const priyaName = timeline.posts.find((p) => p.id === five).author_name;
    const danaName = (await api.thread(nest.id, 'general', five)).replies[0].author_name;

    // #old: a post with a reply, then archived.
    await api.ensureChannel(nest.id, 'old');
    const old = (await api.post(nest.id, 'old', 'Old news')).id;
    await dana.reply(nest.id, 'old', old, 'noted');
    await api.archiveChannel(nest.id, 'old');

    // #leads: private, Priya only.
    await api.ensureChannel(nest.id, 'leads', { private: true });
    const leadsPost = (await api.post(nest.id, 'leads', 'Acme is ready to sign')).id;
    const leadsReply = await api.reply(nest.id, 'leads', leadsPost, 'Draft the order form');

    // A dm between Dana and Priya.
    const dmNode = await dana.conversation(nest.id, [primaryRole.email]);
    const dmPost = (await dana.postIn(nest.id, dmNode, 'Coffee later?')).id;
    await api.replyIn(nest.id, dmNode, dmPost, 'Sure, 3pm');

    Object.assign(seeded, {
      priyaName,
      danaName,
      posts,
      five: { id: five, replies: fiveReplies },
      old,
      leads: { id: leadsPost, reply: leadsReply },
      dm: { node: dmNode, post: dmPost },
    });
  });

  test.afterAll(async () => {
    await seeded?.api.deleteCreatedNests().catch(() => {});
  });

  test.beforeEach(() => {
    test.skip(!!skipReason, skipReason ?? '');
  });

  // ── EX-1 … EX-4: Reply, the box in place, Enter, Escape ─────────────────

  test('EX-1 a visible Reply button under the post, reached with Tab', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    const post = chat.post(seeded.posts.lunch);
    await expect(post).toBeVisible();
    await secondary_user.page.mouse.move(0, 0); // nothing hovered
    const reply = await chat.replyButton(seeded.posts.lunch);
    await expect(reply).toBeVisible();
    await expect(reply).toHaveText('Reply');
    expect(await chat.isUnderPost(seeded.posts.lunch, reply)).toBe(true);
    // Keyboard: from the post, Tab reaches its Reply.
    await post.focus();
    let reached = false;
    for (let i = 0; i < 15 && !reached; i++) {
      await secondary_user.page.keyboard.press('Tab');
      reached = await reply.evaluate((el) => el === document.activeElement);
    }
    expect(reached, 'Tab reaches the Reply button').toBe(true);
  });

  test('EX-2 Reply opens a box labelled "Reply to Priya" under the post, focused, with no side pane', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await chat.clickReply(seeded.posts.lunch);
    const input = chat.replyInput(seeded.priyaName);
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(chat.anyReplyBox).toHaveCount(1);
    expect(await chat.isUnderPost(seeded.posts.lunch, chat.anyReplyBox)).toBe(true);
    await expect(chat.threadPane).toHaveCount(0);
    await expect(chat.threadSheet).toHaveCount(0);
    await expect(chat.contextRail).toHaveCount(0);
  });

  test("EX-3 Enter posts \"I'm in\" under Priya's post; the box empties and stays open", async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await chat.clickReply(seeded.posts.lunch);
    await chat.replyWith(seeded.priyaName, "I'm in");
    await expect(chat.replies(seeded.posts.lunch).filter({ hasText: "I'm in" })).toHaveCount(1);
    await expect(chat.replies(seeded.posts.lunch).filter({ hasText: "I'm in" })).toContainText(seeded.danaName);
    const input = chat.replyInput(seeded.priyaName);
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('');
    // Stored as a reply in that thread.
    const thread = await secondary_user.chatApi.thread(seeded.nestId, 'general', seeded.posts.lunch);
    expect(thread.replies.map((r) => r.body)).toContain("I'm in");
  });

  test("EX-4 Escape closes the box and focus goes back to the post's Reply", async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await chat.clickReply(seeded.posts.lunch);
    const input = chat.replyInput(seeded.priyaName);
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect(chat.anyReplyBox).toHaveCount(0);
    await expect(await chat.replyButton(seeded.posts.lunch)).toBeFocused();
  });

  // ── EX-5: live, on the other person's screen ─────────────────────────────

  test("EX-5 Dana's reply appears under the post on Priya's open channel without a reload", async ({ primary_user, secondary_user }) => {
    test.setTimeout(90_000);
    await primary_user.initialize();
    await secondary_user.initialize();
    const priya = primary_user.chatPage;
    const dana = secondary_user.chatPage;
    await priya.openChannel(seeded.nestId, 'general');
    await expect(priya.post(seeded.posts.live)).toBeVisible();
    const before = primary_user.page.url();
    await dana.openChannel(seeded.nestId, 'general');
    await dana.clickReply(seeded.posts.live);
    await dana.replyWith(seeded.priyaName, 'Tacos, obviously');
    await expect(priya.replies(seeded.posts.live).filter({ hasText: 'Tacos, obviously' })).toHaveCount(1, { timeout: 45_000 });
    expect(primary_user.page.url()).toBe(before);
  });

  // ── EX-6 / EX-7: the latest two, then all in place ──────────────────────

  test('EX-6 R4 then R5 under the post, with a "3 more replies" button above them', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    const replies = chat.replies(seeded.five.id);
    await expect(replies).toHaveCount(2);
    await expect(replies.nth(0)).toContainText('R4');
    await expect(replies.nth(1)).toContainText('R5');
    const more = chat.moreToggle(seeded.five.id);
    await expect(more).toHaveText('3 more replies');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
  });

  test('EX-7 "3 more replies" shows R1 to R5 in place; the button reads "Show fewer replies"', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await chat.moreToggle(seeded.five.id).click();
    const replies = chat.replies(seeded.five.id);
    await expect(replies).toHaveCount(5);
    for (let i = 0; i < 5; i++) await expect(replies.nth(i)).toContainText(`R${i + 1}`);
    await expect(chat.moreToggle(seeded.five.id)).toHaveText('Show fewer replies');
    await expect(chat.moreToggle(seeded.five.id)).toHaveAttribute('aria-expanded', 'true');
    await expect(chat.threadPane).toHaveCount(0);
    await expect(chat.threadSheet).toHaveCount(0);
    await expect(chat.contextRail).toHaveCount(0);
    // And back.
    await chat.moreToggle(seeded.five.id).click();
    await expect(replies).toHaveCount(2);
  });

  // ── EX-8: the toolbar's Reply ────────────────────────────────────────────

  test("EX-8 the post toolbar's Reply opens the same box under the post", async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    const post = chat.post(seeded.posts.toolbar);
    await post.hover();
    const reply = chat.toolbarReply(seeded.posts.toolbar);
    await expect(reply).toHaveAttribute('aria-label', 'Reply');
    await reply.click();
    const input = chat.replyInput(seeded.priyaName);
    await expect(input).toBeFocused();
    expect(await chat.isUnderPost(seeded.posts.toolbar, chat.anyReplyBox)).toBe(true);
    await expect(chat.threadPane).toHaveCount(0);
  });

  // ── EX-9: a link to a reply ──────────────────────────────────────────────

  test('EX-9 a link to R2 opens #general with the thread expanded and R2 highlighted', async ({ primary_user }) => {
    await primary_user.initialize();
    const chat = primary_user.chatPage;
    const r2 = seeded.five.replies[1];
    await chat.openReplyLink(seeded.nestId, 'general', seeded.five.id, r2);
    await expect(chat.replies(seeded.five.id)).toHaveCount(5);
    const row = chat.reply(r2);
    await expect(row).toBeVisible();
    await expect(row).toContainText('R2');
    await expect(row).toHaveClass(/\banchor-flash\b/);
    await expect(row).toBeInViewport();
    await expect(chat.threadPane).toHaveCount(0);
    await expect(chat.threadSheet).toHaveCount(0);
  });

  // ── EX-11 / EX-12: mentions and a refused reply ──────────────────────────

  test('EX-11 typing @ in the reply box offers Priya; the sent reply mentions her', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await chat.clickReply(seeded.posts.mention);
    const input = chat.replyInput(seeded.priyaName);
    await input.pressSequentially(`@${seeded.priyaName.slice(0, 3)}`);
    await expect(chat.mentionPicker).toBeVisible();
    await chat.mentionPicker.getByText(seeded.priyaName, { exact: false }).first().click();
    await input.pressSequentially(' have a look');
    await input.press('Enter');
    await expect(chat.replies(seeded.posts.mention)).toHaveCount(1);
    const thread = await secondary_user.chatApi.thread(seeded.nestId, 'general', seeded.posts.mention);
    const mentions = thread.replies[0]?.mentions ?? [];
    expect(mentions.some((m) => m.kind === 'person' && m.display_name === seeded.priyaName)).toBe(true);
  });

  // Since PO-1540 what was refused is a row of its own under the post, with its
  // reason, and no longer text that is back in the box.
  test('EX-12 a refused reply says why on the reply itself; nothing is posted', { tag: ['@po-1540'] }, async ({ secondary_user }) => {
    await secondary_user.initialize();
    const page = secondary_user.page;
    const chat = secondary_user.chatPage;
    await page.route('**/annotations/*/comments', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'You may not reply here right now.' }) })
        : route.fallback(),
    );
    try {
      await chat.openChannel(seeded.nestId, 'general');
      await chat.clickReply(seeded.posts.refused);
      await chat.replyWith(seeded.priyaName, 'Count me in');
      const unsent = page.getByTestId('chat-unsent').filter({ hasText: 'Count me in' });
      await expect(unsent).toContainText('You may not reply here right now.');
      await expect(unsent.getByRole('button', { name: 'Delete' })).toBeVisible();
      expect(await chat.isUnderPost(seeded.posts.refused, unsent), 'under the post it answers').toBe(true);
      await expect(chat.replyInput(seeded.priyaName)).toHaveValue('');
      await expect(chat.replies(seeded.posts.refused)).toHaveCount(0);
    } finally {
      await page.unroute('**/annotations/*/comments');
    }
  });

  // ── EX-14 / EX-15: denied ────────────────────────────────────────────────

  test('EX-14 (denied) archived #old: the replies show, no Reply button and no reply box anywhere', async ({ primary_user }) => {
    await primary_user.initialize();
    const chat = primary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'old');
    await expect(chat.post(seeded.old)).toBeVisible();
    await expect(chat.replies(seeded.old)).toHaveCount(1);
    await expect(chat.replies(seeded.old)).toContainText('noted');
    await expect(primary_user.page.getByTestId('post-reply')).toHaveCount(0);
    await chat.post(seeded.old).hover();
    await expect(chat.toolbarReply(seeded.old)).toHaveCount(0);
    await expect(chat.anyReplyBox).toHaveCount(0);
  });

  test("EX-15 (denied) Dana opens a link to a reply in private #leads: \"There is no #leads here, or you can't open it\", no message text", async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openReplyLink(seeded.nestId, 'leads', seeded.leads.id, seeded.leads.reply);
    await expect(secondary_user.page.getByText("There is no #leads here, or you can't open it")).toBeVisible();
    await expect(secondary_user.page.getByText('Acme is ready to sign')).toHaveCount(0);
    await expect(secondary_user.page.getByText('Draft the order form')).toHaveCount(0);
    await expect(chat.anyReplyBox).toHaveCount(0);
  });

  // ── EX-16: a dm ──────────────────────────────────────────────────────────

  test('EX-16 in a dm, Reply is under the message and the reply shows under it', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openConversation(seeded.nestId, seeded.dm.node);
    await expect(chat.post(seeded.dm.post)).toBeVisible();
    await expect(chat.replies(seeded.dm.post)).toHaveCount(1);
    await expect(chat.replies(seeded.dm.post)).toContainText('Sure, 3pm');
    await expect(await chat.replyButton(seeded.dm.post)).toBeVisible();
  });

  // ── EX-17: a 390 px phone ────────────────────────────────────────────────

  test('EX-17 at 390 px: expand and reply with no sideways scroll and no sheet', async ({ secondary_user }) => {
    await secondary_user.initialize();
    const page = secondary_user.page;
    const chat = secondary_user.chatPage;
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await chat.openChannel(seeded.nestId, 'general');
      await expect(chat.replies(seeded.five.id)).toHaveCount(2);
      await chat.moreToggle(seeded.five.id).click();
      await expect(chat.replies(seeded.five.id)).toHaveCount(5);
      await chat.clickReply(seeded.posts.phone);
      await chat.replyWith(seeded.priyaName, 'See you there');
      await expect(chat.replies(seeded.posts.phone).filter({ hasText: 'See you there' })).toHaveCount(1);
      await expect(chat.threadSheet).toHaveCount(0);
      await expect(chat.threadPane).toHaveCount(0);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(390);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });
});
