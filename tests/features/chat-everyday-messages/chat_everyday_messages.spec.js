/**
 * Everyday messages in the chat (PO-1540)
 *
 * Pages under test: the nest chat (/nest/<id>/chat) and Chat across nests
 * (/chat). What a person writes is sent once, in the order it was written,
 * or it says what happened; a draft waits where it was written; a lost
 * connection is said; new messages are read out; Up edits the last one.
 *
 *   EX-A  sent once, and a failure says what to do   EX-F  no connection is said
 *   EX-B  a draft is kept                            EX-G  new messages are read out
 *   EX-C  quick messages keep their order            EX-H  Up edits the last message
 *
 * Conventions
 * -----------
 * - primary_user is Olivia (owns Fernhill and Juniper), secondary_user is Ed
 *   (a writer on both). Each test has a channel of its own, made over REST.
 * - A lost answer is made in the browser: the server saves the message and
 *   the answer is dropped. That a repeat makes nothing new on the server is
 *   the server's own test (test/annotations-client-nonce.test.ts); here the
 *   repeat is answered as it would be.
 * - Signing out ends the session on the server, so those tests sign in anew
 *   in a browser of their own.
 * - The rules are unit tests: ui/src/lib/chat-drafts, chat-send, chat-announce.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import AppShellPage from '../../src/page_factory/app/app_shell_page.js';
import EverydayChatPage from '../../src/page_factory/app/everyday_chat_page.js';
import LoginPage from '../../src/page_factory/auth/login_page.js';

const olivia = samples.primary_user ?? null;
const ed = samples.secondary_user ?? null;
const LOAD = { timeout: 30_000 };
/** What browsers say when a request fails; never words for a person. */
const BROWSER_WORDS = /Failed to fetch|Load failed|NetworkError/;

test.describe('Chat: everyday messages', { tag: ['@regression', '@area-agent-team-stream-and-chat'] }, () => {
  test.skip(!olivia || !ed, 'primary_user and secondary_user must be configured. See tests/env.template.');

  /** @type {{ fernhill: any, juniper: any, edName: string } | null} */
  let seeded = null;
  let skipReason = null;

  test.beforeAll(async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(180_000);
    await primary_user.initialize();
    await secondary_user.initialize();
    const api = primary_user.chatApi;
    const fernhill = await api.createNest(commonFunction.generateEntityName('fernhill'), 'Everyday chat suite (safe to delete)');
    const juniper = await api.createNest(commonFunction.generateEntityName('juniper'), 'Everyday chat suite (safe to delete)');
    const me = (await secondary_user.chatApi.adminStatus()).me;
    seeded = { fernhill, juniper, edName: me.name || me.email.split('@')[0] };
    if (!(await api.chatOn(fernhill.id))) {
      if (process.env.CN_EXPECT_TEAM_CHAT === '1') throw new Error('Team chat is off on the server under test (TEAM_CHAT_ENABLED).');
      skipReason = 'Team chat is off on the server under test (TEAM_CHAT_ENABLED).';
      return;
    }
    for (const nest of [fernhill, juniper]) {
      const share = await api.grant(nest.id, ed.email, 'write');
      if (share.status === 402) {
        skipReason = 'No free Editor seat on this server.';
        return;
      }
      expect(share.ok, `share: HTTP ${share.status}`).toBe(true);
      await api.ensureChannel(nest.id, 'general');
      await api.ensureChannel(nest.id, 'garden');
    }
  });

  test.afterAll(async ({ primary_user }) => {
    if (!seeded) return;
    // A role of its own: the one that made the nests closed with beforeAll.
    await primary_user.initialize();
    for (const nest of [seeded.fernhill, seeded.juniper]) await primary_user.chatApi.deleteNest(nest.id).catch(() => {});
  });

  test.beforeEach(() => {
    test.skip(!!skipReason, skipReason ?? '');
  });

  /** Olivia's chat page, and a new channel in Fernhill. */
  const start = async (user, channel) => {
    await user.initialize();
    if (channel) await user.chatApi.ensureChannel(seeded.fernhill.id, channel);
    return new EverydayChatPage(user.page, 'olivia');
  };
  /** What people wrote in the channel, on the server, oldest first. */
  const onServer = async (user, channel) => {
    const { posts } = await user.chatApi.timeline(seeded.fernhill.id, channel);
    return posts.filter((p) => !p.nest_agent).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((p) => p.body);
  };
  /** Somebody signs in at a browser of their own. */
  const signIn = async (page, who) => {
    const login = new LoginPage(page);
    await login.login(who.email, who.password);
    await login.waitForLoginSuccess();
  };

  // ── A: sent once, and a failure says what to do ─────────────────────────

  test('CN-EVERYDAY-001 EX-A1 the answer to a message is lost: the page asks again by itself, and the message is there once', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'lost-answer');
    const said = await chat.listenFor(/Not sent|Failed to fetch|Load failed|NetworkError/);
    const sent = await chat.loseFirstAnswer();
    await chat.enter(seeded.fernhill.id, 'lost-answer');
    await chat.say('Lunch at 12?');
    await expect.poll(() => sent.length, { message: 'the page sends the message again', ...LOAD }).toBeGreaterThan(1);
    expect(sent[0].client?.nonce, 'the message has a name of its own').toBeTruthy();
    expect(new Set(sent.map((s) => s.client?.nonce)).size, 'the same name each time').toBe(1);
    await expect(chat.postByText('Lunch at 12?')).toHaveCount(1);
    await expect(chat.unsent).toHaveCount(0);
    expect(await chat.shown(['Lunch at 12'])).toHaveLength(1);
    await expect(chat.box).toHaveValue('');
    expect(await onServer(primary_user, 'lost-answer')).toEqual(['Lunch at 12?']);
    expect(said, 'it was sent, so nothing says it was not').toEqual([]);
  });

  test('CN-EVERYDAY-002 EX-A6 the same in a direct message', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user);
    const node = await primary_user.chatApi.conversation(seeded.fernhill.id, [ed.email]);
    const sent = await chat.loseFirstAnswer();
    await chat.enterConversation(seeded.fernhill.id, node);
    await chat.say('Are you in today?');
    await expect.poll(() => sent.length, { message: 'the page sends the message again', ...LOAD }).toBeGreaterThan(1);
    expect(new Set(sent.map((s) => s.client?.nonce ?? null))).toEqual(new Set([sent[0].client.nonce]));
    await expect(chat.postByText('Are you in today?')).toHaveCount(1);
    await expect(chat.unsent).toHaveCount(0);
  });

  test('CN-EVERYDAY-003 EX-A6 the same in a thread', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    const chat = await start(primary_user, 'lost-reply');
    await secondary_user.initialize();
    const post = await secondary_user.chatApi.post(seeded.fernhill.id, 'lost-reply', 'Who has the projector?');
    const sent = await chat.loseFirstAnswer();
    await chat.enter(seeded.fernhill.id, 'lost-reply');
    await chat.clickReply(post.id);
    await chat.say('It is in the shed', chat.replyInput(seeded.edName));
    await expect.poll(() => sent.length, { message: 'the page sends the reply again', ...LOAD }).toBeGreaterThan(1);
    expect(new Set(sent.map((s) => s.client?.nonce ?? null))).toEqual(new Set([sent[0].client.nonce]));
    await expect(chat.replies(post.id).filter({ hasText: 'It is in the shed' })).toHaveCount(1);
    await expect(chat.unsent).toHaveCount(0);
    const { replies } = await primary_user.chatApi.thread(seeded.fernhill.id, 'lost-reply', post.id);
    expect(replies.map((r) => r.body)).toEqual(['It is in the shed']);
  });

  test('CN-EVERYDAY-004 EX-A the same words written twice are two messages', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'twice');
    const sent = await chat.onSend((route) => route.continue());
    await chat.enter(seeded.fernhill.id, 'twice');
    await chat.say('Yes');
    await expect(chat.postByText('Yes')).toHaveCount(1);
    await chat.say('Yes');
    await expect(chat.postByText('Yes')).toHaveCount(2);
    expect(new Set(sent.map((s) => s.client?.nonce ?? null)).size, 'each message has its own name').toBe(2);
    expect(await onServer(primary_user, 'twice')).toEqual(['Yes', 'Yes']);
  });

  test('CN-EVERYDAY-005 EX-A4 without a connection the message says "Not sent"; Retry posts it once', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'offline');
    const { context } = primary_user;
    const said = await chat.listenFor(BROWSER_WORDS);
    await chat.enter(seeded.fernhill.id, 'offline');
    await context.setOffline(true);
    try {
      await chat.say('The gate is open');
      await expect(chat.unsentWith('The gate is open')).toContainText('Not sent', LOAD);
      await expect(chat.remove('The gate is open')).toBeVisible();
      await expect(chat.box, 'the words are on the message, not in the box too').toHaveValue('');
    } finally {
      await context.setOffline(false);
    }
    // It waits for her: a message from an hour ago is not sent behind her back.
    await chat.retry('The gate is open').click();
    await expect(chat.postByText('The gate is open')).toHaveCount(1, LOAD);
    await expect(chat.unsent).toHaveCount(0);
    expect(await onServer(primary_user, 'offline')).toEqual(['The gate is open']);
    expect(said).toEqual([]);
  });

  test('CN-EVERYDAY-006 EX-A4 Delete drops a message that was not sent, for good', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'dropped');
    const { context } = primary_user;
    await chat.enter(seeded.fernhill.id, 'dropped');
    await context.setOffline(true);
    try {
      await chat.say('Never mind this');
      await chat.remove('Never mind this').click(LOAD);
      await expect(chat.unsent).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    // The next one goes through, and the dropped one did not go with it.
    await chat.say('This one counts');
    await expect(chat.postByText('This one counts')).toHaveCount(1, LOAD);
    expect(await chat.shown(['Never mind this'])).toEqual([]);
    expect(await onServer(primary_user, 'dropped')).toEqual(['This one counts']);
  });

  test('CN-EVERYDAY-007 EX-A5 the server refuses a message: its reason is on the message', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'refused');
    const said = await chat.listenFor(BROWSER_WORDS);
    const sent = await chat.onSend((route) => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'This channel is closed this evening.' }) }));
    await chat.enter(seeded.fernhill.id, 'refused');
    await chat.say('Is anyone here?');
    const row = chat.unsentWith('Is anyone here?');
    await expect(row).toContainText('Not sent', LOAD);
    await expect(row).toContainText('This channel is closed this evening.');
    await expect(chat.remove('Is anyone here?')).toBeVisible();
    expect(sent, 'a clear no is not asked again').toHaveLength(1);
    await chat.sendsGoThrough();
    await chat.retry('Is anyone here?').click();
    await expect(chat.postByText('Is anyone here?')).toHaveCount(1, LOAD);
    await expect(chat.unsent).toHaveCount(0);
    expect(said).toEqual([]);
  });

  test('CN-EVERYDAY-008 EX-A no answer comes at all: the page does not say it was not sent, and Retry posts it once', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'no-answer');
    const said = await chat.listenFor(/Not sent|Failed to fetch|Load failed|NetworkError/);
    const sent = await chat.onSend((route) => route.abort('connectionreset'));
    await chat.enter(seeded.fernhill.id, 'no-answer');
    await chat.say('Did this reach you?');
    await expect(chat.retry('Did this reach you?')).toBeVisible(LOAD);
    expect(said, 'the page cannot know that').toEqual([]);
    await chat.sendsGoThrough();
    const after = await chat.onSend((route) => route.continue());
    await chat.retry('Did this reach you?').click();
    await expect(chat.postByText('Did this reach you?')).toHaveCount(1, LOAD);
    await expect(chat.unsent).toHaveCount(0);
    expect(after[0].client?.nonce, 'Retry asks about the same message').toBe(sent[0].client?.nonce);
    expect(sent[0].client?.nonce).toBeTruthy();
    expect(await onServer(primary_user, 'no-answer')).toEqual(['Did this reach you?']);
  });

  // ── B: a draft is kept ──────────────────────────────────────────────────

  test('CN-EVERYDAY-009 EX-B1 a draft waits while she is in another nest, in Mentions and at Hootie', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user);
    const { fernhill, juniper } = seeded;
    // The server keeps the list of Chat across nests for 30 seconds.
    await expect.poll(() => primary_user.chatApi.chatNests(), { message: 'Chat lists the two new nests', timeout: 60_000, intervals: [500, 3_000] }).toEqual(expect.arrayContaining([fernhill.id, juniper.id]));
    await primary_user.page.goto('/chat');
    await chat.choose(fernhill.name, 'general');
    await chat.box.fill('About the fence');
    const back = async (where) => {
      await chat.choose(fernhill.name, 'general');
      await expect(chat.box, `after ${where}`).toHaveValue('About the fence');
    };
    await chat.choose(juniper.name, 'garden');
    await expect(chat.box, 'the other nest has no draft').toHaveValue('');
    await back('another nest');
    await chat.mentions.click();
    await expect(chat.title).toHaveCount(0);
    await back('Mentions');
    await chat.hootie.click();
    await expect(chat.title).toHaveCount(0);
    await back('Hootie');
  });

  test('CN-EVERYDAY-010 EX-B2 a draft is there after a reload, on this device only', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    const chat = await start(primary_user, 'reload');
    const words = 'Still thinking about the roof';
    const told = chat.requestsWith(words);
    await chat.enter(seeded.fernhill.id, 'reload');
    await chat.box.fill(words);
    await primary_user.page.reload();
    await expect(chat.box).toHaveValue(words, LOAD);
    // She is signed in on another device too.
    const other = await browser.newContext({ baseURL, storageState: { cookies: await primary_user.context.cookies(), origins: [] } });
    try {
      const there = new EverydayChatPage(await other.newPage(), 'olivia elsewhere');
      await there.enter(seeded.fernhill.id, 'reload');
      await expect(there.box).toHaveValue('');
    } finally {
      await other.close();
    }
    expect(told, 'a draft is not sent anywhere').toEqual([]);
  });

  test('CN-EVERYDAY-011 EX-B3 a channel, a direct message and two threads each keep their own draft', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    const chat = await start(primary_user, 'own-drafts');
    await secondary_user.initialize();
    const { fernhill, edName } = seeded;
    const first = await secondary_user.chatApi.post(fernhill.id, 'own-drafts', 'Paint or paper?');
    const second = await secondary_user.chatApi.post(fernhill.id, 'own-drafts', 'Red or blue?');
    const node = await primary_user.chatApi.conversation(fernhill.id, [ed.email]);
    const drafts = { channel: 'For the channel', first: 'Paper', second: 'Blue', direct: 'For Ed only' };

    await chat.enter(fernhill.id, 'own-drafts');
    await chat.box.fill(drafts.channel);
    for (const [post, words] of [[first, drafts.first], [second, drafts.second]]) {
      await chat.inlineThread(post.id).getByTestId('post-reply').click();
      await chat.inlineThread(post.id).getByRole('textbox', { name: `Reply to ${edName}` }).fill(words);
    }
    await chat.enterConversation(fernhill.id, node);
    await expect(chat.box).toHaveValue('');
    await chat.box.fill(drafts.direct);

    // Each page above was loaded anew, so all of this comes from what was kept.
    await chat.enter(fernhill.id, 'own-drafts');
    await expect(chat.box).toHaveValue(drafts.channel);
    for (const [post, words] of [[first, drafts.first], [second, drafts.second]]) {
      const reply = chat.inlineThread(post.id).getByRole('textbox', { name: `Reply to ${edName}` });
      // A thread with a draft may open its box by itself; else Reply does.
      if (!(await reply.isVisible())) await chat.inlineThread(post.id).getByTestId('post-reply').click();
      await expect(reply).toHaveValue(words);
      await reply.press('Escape');
    }
    await chat.enterConversation(fernhill.id, node);
    await expect(chat.box).toHaveValue(drafts.direct);
    await chat.box.fill('');
  });

  test('CN-EVERYDAY-012 EX-B4 her session ends while she writes: after signing in again the words are there', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'session');
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const chat = new EverydayChatPage(page, 'olivia');
      await chat.openChannel(seeded.fernhill.id, 'session');
      await signIn(page, olivia);
      await chat.enter(seeded.fernhill.id, 'session');
      await chat.box.fill('Half a sentence about');
      await context.clearCookies({ name: 'cnst_session' });
      await page.reload();
      await expect(new LoginPage(page).emailInput).toBeVisible(LOAD);
      await signIn(page, olivia);
      await chat.enter(seeded.fernhill.id, 'session');
      await expect(chat.box).toHaveValue('Half a sentence about');
    } finally {
      await context.close();
    }
  });

  test('CN-EVERYDAY-013 EX-B4 her session ends as she presses Enter: the words are not lost', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'session-enter');
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const chat = new EverydayChatPage(page, 'olivia');
      await chat.openChannel(seeded.fernhill.id, 'session-enter');
      await signIn(page, olivia);
      await chat.enter(seeded.fernhill.id, 'session-enter');
      await chat.box.fill('See you at noon');
      await context.clearCookies({ name: 'cnst_session' });
      await page.keyboard.press('Enter');
      await expect(new LoginPage(page).emailInput).toBeVisible(LOAD);
      await signIn(page, olivia);
      await chat.enter(seeded.fernhill.id, 'session-enter');
      await expect(chat.box).toHaveValue('See you at noon');
      expect(await onServer(primary_user, 'session-enter')).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('CN-EVERYDAY-014 EX-B5 after she signs out nothing of her drafts is left, also in storage', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'sign-out');
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const chat = new EverydayChatPage(page, 'olivia');
      await chat.openChannel(seeded.fernhill.id, 'sign-out');
      await signIn(page, olivia);
      await chat.enter(seeded.fernhill.id, 'sign-out');
      await chat.box.fill('A surprise for Ed');
      await page.reload();
      await expect(chat.box, 'the draft is kept until she signs out').toHaveValue('A surprise for Ed', LOAD);
      const shell = new AppShellPage(page);
      await shell.logout();
      await page.getByRole('button', { name: 'Log out', exact: true }).click();
      await expect(new LoginPage(page).emailInput).toBeVisible(LOAD);
      expect(await chat.storedWith('A surprise for Ed')).toEqual([]);
      await signIn(page, ed);
      await chat.enter(seeded.fernhill.id, 'sign-out');
      await expect(chat.box).toHaveValue('');
      expect(await chat.storedWith('A surprise for Ed')).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('CN-EVERYDAY-015 EX-B5 her session ran out and Ed signs in on that browser: no trace of her draft', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'next-person');
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const chat = new EverydayChatPage(page, 'olivia');
      await chat.openChannel(seeded.fernhill.id, 'next-person');
      await signIn(page, olivia);
      await chat.enter(seeded.fernhill.id, 'next-person');
      await chat.box.fill('Not for Ed to read');
      await page.reload();
      await expect(chat.box, 'the draft is kept while she is here').toHaveValue('Not for Ed to read', LOAD);
      await context.clearCookies({ name: 'cnst_session' });
      await page.reload();
      await expect(new LoginPage(page).emailInput).toBeVisible(LOAD);
      await signIn(page, ed);
      await chat.enter(seeded.fernhill.id, 'next-person');
      await expect(chat.box).toHaveValue('');
      expect(await chat.storedWith('Not for Ed to read')).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('CN-EVERYDAY-016 EX-B6 a draft that was sent, or emptied, does not come back', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'gone');
    const { page } = primary_user;
    await chat.enter(seeded.fernhill.id, 'gone');
    await chat.box.fill('Sent in a moment');
    await page.reload();
    await expect(chat.box, 'the draft was kept').toHaveValue('Sent in a moment', LOAD);
    await chat.box.press('Enter');
    await expect(chat.postByText('Sent in a moment')).toHaveCount(1);
    await page.reload();
    await expect(chat.postByText('Sent in a moment')).toHaveCount(1, LOAD);
    await expect(chat.box).toHaveValue('');
    await chat.box.fill('On second thought');
    await chat.box.fill('');
    await page.reload();
    await expect(chat.box).toBeEditable(LOAD);
    await expect(chat.box).toHaveValue('');
    expect(await chat.storedWith('On second thought')).toEqual([]);
  });

  // ── C: quick messages keep their order ──────────────────────────────────

  test('CN-EVERYDAY-017 EX-C1 three quick messages on a slow server: all three show at once and arrive in order', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'quick');
    let answer;
    const slow = new Promise((resolve) => (answer = resolve));
    const sent = await chat.onSend(async (route) => {
      await slow;
      return route.continue();
    });
    await chat.enter(seeded.fernhill.id, 'quick');
    for (const word of ['one', 'two', 'three']) await chat.say(word);
    // Nothing was answered yet.
    await expect.poll(() => chat.shown(['one', 'two', 'three'])).toEqual(['one', 'two', 'three']);
    await expect(chat.box).toHaveValue('');
    expect(sent.map((s) => s.body), 'the next one waits for the one before it').toEqual(['one']);
    answer();
    await expect(chat.said).toHaveCount(3, LOAD);
    await expect(chat.unsent).toHaveCount(0);
    expect(await chat.shown(['one', 'two', 'three'])).toEqual(['one', 'two', 'three']);
    expect(await onServer(primary_user, 'quick')).toEqual(['one', 'two', 'three']);
  });

  test('CN-EVERYDAY-018 EX-C2 the second of three is refused: the others are sent, and it says why it was not', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'one-refused');
    await chat.onSend((route, body) =>
      body.body === 'two' ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'That word is not allowed here.' }) }) : route.continue(),
    );
    await chat.enter(seeded.fernhill.id, 'one-refused');
    for (const word of ['one', 'two', 'three']) await chat.say(word);
    await expect(chat.said).toHaveCount(2, LOAD);
    await expect(chat.unsentWith('two')).toContainText('That word is not allowed here.');
    await expect(chat.unsent).toHaveCount(1);
    await expect(chat.box).toHaveValue('');
    expect(await onServer(primary_user, 'one-refused')).toEqual(['one', 'three']);
  });

  test('CN-EVERYDAY-019 EX-C3 (as today) Enter held down sends one message', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'held-enter');
    const { page } = primary_user;
    const sent = await chat.onSend((route) => route.continue());
    await chat.enter(seeded.fernhill.id, 'held-enter');
    await chat.box.fill('Just once');
    // A key that is down again without coming up is the keyboard repeating it.
    for (let i = 0; i < 8; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(chat.postByText('Just once')).toHaveCount(1, LOAD);
    await expect(chat.box).toHaveValue('');
    expect(sent).toHaveLength(1);
  });

  test('CN-EVERYDAY-020 EX-C she moves on while messages wait: they arrive where they were written', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'moved-on');
    await primary_user.chatApi.ensureChannel(seeded.fernhill.id, 'elsewhere');
    let answer;
    const slow = new Promise((resolve) => (answer = resolve));
    await chat.onSend(async (route) => {
      await slow;
      return route.continue();
    });
    await chat.enter(seeded.fernhill.id, 'moved-on');
    await chat.say('one');
    await chat.say('two');
    await chat.switchTo('elsewhere');
    await expect(chat.unsent, 'they are not shown in another channel').toHaveCount(0);
    answer();
    await expect.poll(() => onServer(primary_user, 'moved-on'), LOAD).toEqual(['one', 'two']);
    expect(await onServer(primary_user, 'elsewhere')).toEqual([]);
    await expect(chat.box).toHaveValue('');
  });

  // ── F: no connection is said ────────────────────────────────────────────

  test('CN-EVERYDAY-021 EX-F1 EX-F2 the connection goes: a line says so within 10 seconds; it is back: the line goes, and what was missed is there once', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    const chat = await start(primary_user, 'connection');
    await secondary_user.initialize();
    const eds = secondary_user.chatApi;
    await eds.post(seeded.fernhill.id, 'connection', 'The van is here');
    await chat.enter(seeded.fernhill.id, 'connection');
    await expect(chat.postByText('The van is here')).toHaveCount(1);
    await expect(chat.noConnection).toHaveCount(0);
    await primary_user.context.setOffline(true);
    try {
      await expect(chat.noConnection).toBeVisible({ timeout: 10_000 });
      await expect(chat.postByText('The van is here')).toBeVisible();
      await eds.post(seeded.fernhill.id, 'connection', 'The van has left');
    } finally {
      await primary_user.context.setOffline(false);
    }
    await expect(chat.noConnection).toHaveCount(0, { timeout: 15_000 });
    await expect(chat.postByText('The van has left')).toHaveCount(1, { timeout: 15_000 });
    await expect(chat.said).toHaveCount(2);
  });

  // ── G: new messages are read out ────────────────────────────────────────

  test('CN-EVERYDAY-022 EX-G1 a message from Ed is read out once, with his name, politely; her own is not', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    const chat = await start(primary_user, 'read-out');
    await secondary_user.initialize();
    const eds = secondary_user.chatApi;
    await chat.listenAsScreenReader();
    await chat.enter(seeded.fernhill.id, 'read-out');
    await chat.say('Mine to say');
    await expect(chat.postByText('Mine to say')).toHaveCount(1);
    const first = await eds.post(seeded.fernhill.id, 'read-out', 'The kettle is on');
    await expect.poll(() => chat.heard('The kettle is on'), LOAD).toHaveLength(1);
    // A reply in the open channel is a new message as well.
    await eds.reply(seeded.fernhill.id, 'read-out', first.id, 'Milk is in the fridge');
    await expect.poll(() => chat.heard('Milk is in the fridge'), LOAD).toHaveLength(1);
    const kettle = await chat.heard('The kettle is on');
    expect(kettle, 'still once').toHaveLength(1);
    expect(kettle[0].text).toContain(seeded.edName);
    expect((await chat.heard('Milk is in the fridge'))[0].text).toContain(seeded.edName);
    expect(await chat.heard('Mine to say'), 'her own words').toEqual([]);
    expect((await chat.heard()).filter((h) => h.how !== 'polite'), 'nothing interrupts').toEqual([]);
  });

  test('CN-EVERYDAY-023 EX-G2 older messages, and another channel, are not read out', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    test.setTimeout(180_000);
    const chat = await start(primary_user, 'long');
    await primary_user.chatApi.ensureChannel(seeded.fernhill.id, 'other-room');
    await secondary_user.initialize();
    const eds = secondary_user.chatApi;
    // One page of the timeline is 50 posts.
    for (let i = 1; i <= 55; i++) await eds.post(seeded.fernhill.id, 'long', `Plank ${i} is cut`);
    await eds.post(seeded.fernhill.id, 'other-room', 'Plank store is locked');
    await chat.listenAsScreenReader();
    await chat.enter(seeded.fernhill.id, 'long');
    await expect(chat.said).toHaveCount(50, LOAD);
    await chat.loadOlder.click();
    await expect(chat.said).toHaveCount(55, LOAD);
    await chat.switchTo('other-room');
    await expect(chat.postByText('Plank store is locked')).toBeVisible(LOAD);
    // What comes now is read, so the silence before it was not a deaf test.
    await eds.post(seeded.fernhill.id, 'other-room', 'The saw is free');
    await expect.poll(() => chat.heard('The saw is free'), LOAD).toHaveLength(1);
    expect(await chat.heard('Plank')).toEqual([]);
  });

  test('CN-EVERYDAY-024 EX-G3 an answer that is still being written is read when it is done', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    const chat = await start(primary_user, 'answering');
    await secondary_user.initialize();
    const eds = secondary_user.chatApi;
    // Ed's message plays the answer: marked as being written until the last edit.
    let writing = true;
    const mark = (v) => {
      if (Array.isArray(v)) v.forEach(mark);
      else if (v && typeof v === 'object') {
        if (typeof v.body === 'string' && v.body.startsWith('The beans')) v.streaming = true;
        Object.values(v).forEach(mark);
      }
      return v;
    };
    await primary_user.page.route(/\/channels\/answering(\?|$)/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      if (!writing || !res.ok()) return route.fulfill({ response: res });
      return route.fulfill({ response: res, json: mark(await res.json()) });
    });
    await chat.listenAsScreenReader();
    await chat.enter(seeded.fernhill.id, 'answering');
    const m = await eds.post(seeded.fernhill.id, 'answering', 'The beans');
    await expect(chat.postByText('The beans')).toHaveCount(1, LOAD);
    const edit = async (body) => {
      await eds.expectOk('PATCH', `/nests/${seeded.fernhill.id}/channels/answering/messages/${m.message_id}`, { body });
      // The page reads the channel anew when its window comes to the front.
      await primary_user.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    };
    await edit('The beans are');
    await expect(chat.postByText('The beans are')).toHaveCount(1, LOAD);
    expect(await chat.heard('The beans')).toEqual([]);
    writing = false;
    await edit('The beans are ripe');
    await expect(chat.postByText('The beans are ripe')).toHaveCount(1, LOAD);
    await expect.poll(() => chat.heard('The beans').then((h) => h.length), LOAD).toBe(1);
    expect((await chat.heard('The beans'))[0].text).toContain('The beans are ripe');
  });

  // ── H: Up edits the last message ────────────────────────────────────────

  test('CN-EVERYDAY-025 EX-H1 Up in an empty box opens her newest message for editing; Escape brings her back', { tag: ['@po-1540'] }, async ({ primary_user, secondary_user }) => {
    const chat = await start(primary_user, 'edit-last');
    await secondary_user.initialize();
    const { page } = primary_user;
    await primary_user.chatApi.post(seeded.fernhill.id, 'edit-last', 'Older words of mine');
    await primary_user.chatApi.post(seeded.fernhill.id, 'edit-last', 'Meet at the bran');
    await secondary_user.chatApi.post(seeded.fernhill.id, 'edit-last', 'On my way');
    await chat.enter(seeded.fernhill.id, 'edit-last');
    await expect(chat.said).toHaveCount(3);
    await chat.box.press('ArrowUp');
    await expect(chat.editBox).toHaveValue('Meet at the bran');
    await expect(chat.editBox).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(chat.editBox).toHaveCount(0);
    await expect(chat.box).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await chat.editBox.fill('Meet at the barn');
    await page.keyboard.press('Enter');
    await expect(chat.postByText('Meet at the barn')).toHaveCount(1);
    await expect(chat.editBox).toHaveCount(0);
    expect(await onServer(primary_user, 'edit-last')).toEqual(['Older words of mine', 'Meet at the barn', 'On my way']);
  });

  test('CN-EVERYDAY-026 EX-H2 (as today) with text in the box, or the @ list open, Up edits nothing', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'up-as-today');
    await primary_user.chatApi.post(seeded.fernhill.id, 'up-as-today', 'Leave me as I am');
    await chat.enter(seeded.fernhill.id, 'up-as-today');
    await expect(chat.said).toHaveCount(1);
    await chat.box.fill('Some words');
    await chat.box.press('ArrowUp');
    await expect(chat.editBox).toHaveCount(0);
    await expect(chat.box).toHaveValue('Some words');
    await chat.box.fill('');
    await chat.box.pressSequentially('@');
    await expect(chat.mentionPicker).toBeVisible();
    const chosen = chat.mentionPicker.getByRole('option', { selected: true });
    const before = await chosen.innerText();
    await chat.box.press('ArrowUp');
    await expect(chosen, 'Up moves in the list').not.toHaveText(before);
    await expect(chat.editBox).toHaveCount(0);
  });
});
