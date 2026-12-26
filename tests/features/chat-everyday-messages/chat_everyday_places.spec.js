/**
 * Everyday messages in the chat (PO-1540), beside the main suite
 * (chat_everyday_messages.spec.js): signing out with SSO, the chat that
 * slides in beside a page, and a server that is gone while the network is up.
 *
 * - The SSO session is played: the server marks one with a readable cookie,
 *   and the page then signs out over an address of its own.
 * - The server that goes is a small proxy in front of the server under test,
 *   so the live stream breaks as it does when a server stops.
 */

import http from 'node:http';
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import AppShellPage from '../../src/page_factory/app/app_shell_page.js';
import EverydayChatPage from '../../src/page_factory/app/everyday_chat_page.js';
import LoginPage from '../../src/page_factory/auth/login_page.js';

const olivia = samples.primary_user ?? null;
const LOAD = { timeout: 30_000 };

/** A stand-in for the server under test that can stop and come back. */
async function standIn(target) {
  const to = new URL(target);
  const server = http.createServer((req, res) => {
    const out = http.request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    out.on('error', () => res.destroy());
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  const listen = (port) => new Promise((resolve) => server.listen(port, 'localhost', resolve));
  await listen(0);
  const { port } = server.address();
  const stop = () => new Promise((resolve) => (server.close(resolve), server.closeAllConnections()));
  return { url: `http://localhost:${port}`, stop, start: () => listen(port) };
}

test.describe('Chat: everyday messages, other places', { tag: ['@regression', '@area-agent-team-stream-and-chat'] }, () => {
  test.skip(!olivia, 'primary_user must be configured. See tests/env.template.');

  let nest = null;

  test.beforeAll(async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const api = primary_user.chatApi;
    nest = await api.createNest(commonFunction.generateEntityName('fernhill'), 'Everyday chat suite (safe to delete)');
    if (await api.chatOn(nest.id)) return;
    if (process.env.CN_EXPECT_TEAM_CHAT === '1') throw new Error('Team chat is off on the server under test (TEAM_CHAT_ENABLED).');
    test.skip(true, 'Team chat is off on the server under test (TEAM_CHAT_ENABLED).');
  });

  test.afterAll(async ({ primary_user }) => {
    if (!nest) return;
    await primary_user.initialize();
    await primary_user.chatApi.deleteNest(nest.id).catch(() => {});
  });

  const start = async (user, channel) => {
    await user.initialize();
    await user.chatApi.ensureChannel(nest.id, channel);
    return new EverydayChatPage(user.page, 'olivia');
  };

  test('CN-EVERYDAY-027 EX-B5 signing out of an SSO session leaves nothing of her drafts', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'sso');
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const chat = new EverydayChatPage(page, 'olivia');
      await chat.openChannel(nest.id, 'sso');
      const login = new LoginPage(page);
      await login.login(olivia.email, olivia.password);
      await login.waitForLoginSuccess();
      await chat.enter(nest.id, 'sso');
      await chat.box.fill('A surprise for Ed');
      expect(await chat.storedWith('A surprise for Ed')).toHaveLength(1);
      await context.addCookies([{ name: 'cnst_sso_session', value: '1', url: baseURL }]);
      await page.route('**/auth/oidc/logout', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Signed out</h1>' }));
      await new AppShellPage(page).logout();
      await page.getByRole('button', { name: 'Log out', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Signed out' })).toBeVisible(LOAD);
      expect(await chat.storedWith('A surprise for Ed')).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('CN-EVERYDAY-028 EX-B3 the chat beside a page and the chat page keep the same draft; a refused message says so there too', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    test.setTimeout(180_000);
    const chat = await start(primary_user, 'general');
    const { page } = primary_user;
    // The chat beside a page opens at the channel with the newest message.
    await primary_user.chatApi.post(nest.id, 'general', 'Good morning');
    await chat.enter(nest.id, 'general');
    await chat.box.fill('Begun on the page');
    const beside = page.getByTestId('chat-slide-over');
    // The header knows which nests have a chat from a list the server keeps
    // for 30 seconds; until this nest is in it, its button opens Hootie.
    await expect.poll(() => primary_user.chatApi.chatNests(), { timeout: 60_000, intervals: [500, 3_000] }).toContain(nest.id);
    const openBeside = async () => {
      await Promise.all([page.waitForResponse(/\/me\/chat\/unread/), page.goto(`/nest/${nest.id}`)]);
      await page.getByTestId('header-chat').click();
    };
    await openBeside();
    const box = beside.getByTestId('chat-composer').getByRole('textbox');
    await expect(box).toHaveValue('Begun on the page', LOAD);
    await box.fill('Finished beside it');
    await chat.enter(nest.id, 'general');
    await expect(chat.box).toHaveValue('Finished beside it');

    await openBeside();
    await chat.onSend((route) => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'This channel is closed this evening.' }) }));
    await box.press('Enter');
    await expect(beside.getByTestId('chat-unsent')).toContainText('Not sent. This channel is closed this evening.', LOAD);
    await chat.sendsGoThrough();
    await chat.retry('Finished beside it').click();
    await expect(beside.getByTestId('chat-post').filter({ hasText: 'Finished beside it' })).toHaveCount(1, LOAD);
    await expect(chat.unsent).toHaveCount(0);
    await expect(box).toHaveValue('');
  });

  test('CN-EVERYDAY-029 EX-F1 EX-F2 the server is gone while the network is up: the page says so within 10 seconds, claims nothing about the message, and recovers', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'server-gone');
    const server = await standIn(baseURL);
    const context = await browser.newContext({ baseURL: server.url, storageState: { cookies: await primary_user.context.cookies(), origins: [] } });
    try {
      const chat = new EverydayChatPage(await context.newPage(), 'olivia');
      const said = await chat.listenFor(/Not sent|Failed to fetch/);
      await chat.enter(nest.id, 'server-gone');
      await expect(chat.noConnection).toHaveCount(0);
      await server.stop();
      await expect(chat.noConnection).toBeVisible({ timeout: 10_000 });
      await chat.say('Anyone there?');
      await expect(chat.retry('Anyone there?')).toBeVisible(LOAD);
      expect(said, 'the page cannot know that').toEqual([]);
      await server.start();
      await expect(chat.noConnection).toHaveCount(0, LOAD);
      await chat.retry('Anyone there?').click();
      await expect(chat.postByText('Anyone there?')).toHaveCount(1, LOAD);
      await expect(chat.unsent).toHaveCount(0);
    } finally {
      await context.close();
      await server.stop().catch(() => {});
    }
  });

  test('CN-EVERYDAY-030 EX-H1 Up in an empty reply box edits her newest reply in that thread', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'edit-reply');
    const api = primary_user.chatApi;
    const post = await api.post(nest.id, 'edit-reply', 'Who has the key?');
    await api.reply(nest.id, 'edit-reply', post.id, 'I has it');
    // The live updates never answer: what she changed herself shows all the same.
    await primary_user.page.route('**/me/events', () => {});
    await chat.enter(nest.id, 'edit-reply');
    await chat.clickReply(post.id);
    const box = chat.inlineThread(post.id).getByRole('textbox', { name: /^Reply to/ });
    await box.press('ArrowUp');
    await expect(chat.editBox).toHaveValue('I has it');
    await chat.editBox.fill('I have it');
    await chat.editBox.press('Enter');
    await expect(chat.editBox, 'saved').toHaveCount(0);
    await expect(chat.replies(post.id)).toContainText(['I have it']);
    await expect(box, 'and back where she was').toBeFocused();
  });
});
