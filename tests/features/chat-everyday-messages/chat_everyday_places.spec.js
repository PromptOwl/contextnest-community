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
const ed = samples.secondary_user ?? null;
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
  test.skip(!olivia || !ed, 'primary_user and secondary_user must be configured. See tests/env.template.');

  let nest = null;

  test.beforeAll(async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const api = primary_user.chatApi;
    nest = await api.createNest(commonFunction.generateEntityName('fernhill'), 'Everyday chat suite (safe to delete)');
    expect((await api.grant(nest.id, ed.email, 'write')).ok, 'Ed is a writer').toBe(true);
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
    // The header knows which nests have a chat from a read that the server
    // keeps for 30 seconds, and refuses past 60 a minute for the account that
    // all suites share. Until it has this nest, its button opens Hootie.
    const openBeside = () =>
      expect(async () => {
        const [read] = await Promise.all([page.waitForResponse(/\/me\/chat\/unread/), page.goto(`/nest/${nest.id}`)]);
        expect(read.status()).toBe(200);
        expect((await read.json()).nests.map((n) => n.nest_id)).toContain(nest.id);
        await page.getByTestId('header-chat').click();
        await expect(beside.getByTestId('chat-composer')).toBeVisible();
      }).toPass({ timeout: 90_000, intervals: [1_000, 5_000] });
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
      // The page learns it from its live stream, so that has to be open.
      const live = chat.page.waitForResponse('**/me/events', LOAD);
      await chat.enter(nest.id, 'server-gone');
      await live;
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

  /** What people wrote in a channel, on the server: who and what. */
  const onServer = async (user, channel) => (await user.chatApi.timeline(nest.id, channel)).posts.filter((p) => !p.nest_agent).map((p) => `${p.author}: ${p.body}`);

  /** Olivia signed in at a browser of her own, in this channel. */
  const ownBrowser = async (browser, baseURL, channel) => {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    const chat = new EverydayChatPage(page, 'olivia');
    const signIn = async () => {
      const login = new LoginPage(page);
      await login.login(olivia.email, olivia.password);
      await login.waitForLoginSuccess();
    };
    await chat.openChannel(nest.id, channel);
    await signIn();
    await chat.enter(nest.id, channel);
    return { context, page, chat, signIn };
  };

  /** Ed signs in in another window while her message is not sent yet. */
  const twoWindows = async (primary_user, browser, baseURL, how) => {
    const channel = `two-windows-${how.split(' ').pop().toLowerCase()}`;
    await start(primary_user, channel);
    const { context, page, chat } = await ownBrowser(browser, baseURL, channel);
    try {
      const tries = [];
      page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/annotations') && tries.push(r));
      if (how === 'Retry') await context.setOffline(true);
      else await chat.onSend((route, _body, nth) => (nth === 1 ? route.abort('connectionreset') : route.continue()));
      await chat.say('For Ed to find later');
      if (how === 'Retry') await expect(chat.unsentWith('For Ed to find later')).toContainText('Not sent');
      await context.setOffline(false);
      // As SSO does it: the cookie changes and no window hears of it.
      const window2 = await context.newPage();
      await window2.goto('/health');
      const status = await window2.evaluate(async (who) => (await fetch('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(who) })).status, { email: ed.email, password: ed.password });
      expect(status).toBe(200);
      if (how === 'Retry') await chat.retry('For Ed to find later').click();
      await expect.poll(() => tries.length, LOAD).toBeGreaterThan(1);
      // The page starts anew for Ed, so it can be read only once it has loaded.
      await expect(async () => {
        await expect(page.getByRole('main').first()).toBeVisible();
        await expect(page.getByText('For Ed to find later'), 'Ed does not see it').toHaveCount(0);
        expect(await chat.storedWith('For Ed to find later')).toEqual([]);
      }).toPass(LOAD);
      expect(await onServer(primary_user, channel)).toEqual([]);
    } finally {
      await context.close();
    }
  };

  test('CN-EVERYDAY-031 EX-B5 Ed signs in in another window, which tells nobody: the second try of her page does not post her message as his', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await twoWindows(primary_user, browser, baseURL, 'second try');
  });

  test('CN-EVERYDAY-032 EX-B5 the same with Retry', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await twoWindows(primary_user, browser, baseURL, 'Retry');
  });

  test('CN-EVERYDAY-033 EX-A5 a message is refused after she moved on: a notice says which, where and why', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'moved-away');
    await primary_user.chatApi.ensureChannel(nest.id, 'somewhere-else');
    let answer;
    const slow = new Promise((resolve) => (answer = resolve));
    await chat.onSend(async (route) => {
      await slow;
      return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'This channel is closed this evening.' }) });
    });
    await chat.enter(nest.id, 'moved-away');
    await chat.say('Shall I lock up?');
    await chat.switchTo('somewhere-else');
    answer();
    const notice = primary_user.page.locator('[data-sonner-toast]').filter({ hasText: 'moved-away' });
    await expect(notice).toContainText('was not sent', LOAD);
    await expect(notice).toContainText('Shall I lock up?');
    await expect(notice).toContainText('This channel is closed this evening.');
    await chat.switchTo('moved-away');
    await chat.remove('Shall I lock up?').click();
    await expect(notice).toHaveCount(0);
  });

  test('CN-EVERYDAY-034 EX-A the message was sent and the next read fails: it stays on the page, and is there once when a read succeeds', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'read-fails');
    const { page } = primary_user;
    await page.route('**/me/events', () => {});
    await chat.enter(nest.id, 'read-fails');
    let down = false;
    await page.route(/\/channels\/read-fails(\?|$)/, (route) => (down && route.request().method() === 'GET' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }) : route.fallback()));
    await chat.onSend(async (route) => {
      const response = await route.fetch();
      down = true;
      return route.fulfill({ response });
    });
    await chat.say('Am I still here?');
    await expect.poll(() => down).toBe(true);
    // Longer than the read and its two repeats take.
    await page.waitForTimeout(7_000);
    expect(await chat.shown(['Am I still here'])).toHaveLength(1);
    down = false;
    await expect(chat.postByText('Am I still here?')).toHaveCount(1, LOAD);
    await expect(chat.unsent).toHaveCount(0);
  });

  test('CN-EVERYDAY-035 EX-B4 a lost answer, then her session ends: the message is there after signing in, says it may be sent, and Retry makes no second one', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    await start(primary_user, 'lost-then-out');
    const { context, page, chat, signIn } = await ownBrowser(browser, baseURL, 'lost-then-out');
    try {
      let saved = null;
      let answers = false;
      // As the server does it: a repeat under the same name gets the first answer.
      const sent = await chat.onSend(async (route, body) => {
        if (saved && body.client?.nonce === saved.nonce && answers) return route.fulfill({ status: 200, contentType: 'application/json', body: saved.body });
        if (saved && !answers) return (await context.cookies()).some((c) => c.name === 'cnst_session') ? route.abort('connectionreset') : route.continue();
        const response = await route.fetch();
        saved = { nonce: body.client?.nonce, body: await response.text() };
        return answers ? route.fulfill({ response }) : route.abort('connectionreset');
      });
      await chat.say('The key is under the pot');
      await expect(chat.retry('The key is under the pot')).toBeVisible(LOAD);
      await context.clearCookies({ name: 'cnst_session' });
      await chat.retry('The key is under the pot').click();
      await expect(new LoginPage(page).emailInput).toBeVisible(LOAD);
      await signIn();
      answers = true;
      // Signing in leads to Home; she goes back to the channel, without a page load.
      await page.getByRole('button', { name: new RegExp(`^${nest.name}`) }).click();
      await page.getByRole('main').getByText('Chat', { exact: true }).click();
      await chat.switchTo('lost-then-out');
      await expect(chat.unsentWith('The key is under the pot')).toContainText('may or may not have been sent', LOAD);
      await chat.retry('The key is under the pot').click();
      await expect(chat.unsent).toHaveCount(0, LOAD);
      expect(new Set(sent.map((s) => s.client.nonce)).size, 'one name').toBe(1);
      await expect(chat.box).toHaveValue('');
      expect(await onServer(primary_user, 'lost-then-out')).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test('CN-EVERYDAY-036 EX-H1 Up right after sending opens that message once it is there, not an older one', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'up-at-once');
    const { page } = primary_user;
    await primary_user.chatApi.post(nest.id, 'up-at-once', 'Yesterday words');
    let answer;
    const slow = new Promise((resolve) => (answer = resolve));
    await chat.onSend(async (route) => {
      await slow;
      return route.continue();
    });
    await chat.enter(nest.id, 'up-at-once');
    await chat.say('Just sent with a tpyo');
    await chat.box.press('ArrowUp');
    await page.waitForTimeout(500);
    await expect(chat.editBox).toHaveCount(0);
    answer();
    await expect(chat.editBox).toHaveValue('Just sent with a tpyo', LOAD);
  });

  test('CN-EVERYDAY-037 EX-F1 the server refuses the reads: that is not "no connection"', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'too-many');
    const { page } = primary_user;
    await chat.enter(nest.id, 'too-many');
    for (const status of [429, 404, 503]) {
      const read = page.waitForResponse((r) => r.url().includes('/channels?archived=1') && r.status() === status, LOAD);
      await page.route('**/channels?archived=1', (route) => route.fulfill({ status, contentType: 'application/json', body: '{"error":"no"}' }));
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
      await read;
      await page.waitForTimeout(500);
      await expect(chat.noConnection, `HTTP ${status}`).toHaveCount(status === 503 ? 1 : 0);
      await page.unroute('**/channels?archived=1');
    }
  });

  test('CN-EVERYDAY-038 the read of who has a chat is refused for asking too often: Chat lists the nests a moment later', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'general');
    const { page } = primary_user;
    // No live signal, so that only the page's own second try can bring the list.
    await page.route('**/me/events', () => {});
    // Refused for 3 s, longer than the parts of the page take to ask one after another.
    let until = 0;
    await page.route('**/me/chat/unread', (route) =>
      Date.now() < (until ||= Date.now() + 3_000)
        ? route.fulfill({ status: 429, json: { error: 'Too many requests' } })
        : // Not the server's own answer: it keeps one for 30 s, from before this nest.
          route.fulfill({ json: { total: 0, mentions: 0, nests: [{ nest_id: nest.id, nest_name: nest.name, unread: 0, mentions: 0, channels: [{ id: 'nodes/channels/general', name: 'general', unread: 0, private: false }], conversations: [] }] } }),
    );
    await page.goto('/chat');
    await expect(chat.places.getByRole('heading', { name: nest.name, exact: true })).toBeVisible(LOAD);
  });

  test('CN-EVERYDAY-039 EX-B5 her session ends, whatever ended it: the notice about a message not sent goes, and its words are nowhere on the sign-in page', { tag: ['@po-1540'] }, async ({ primary_user, browser, baseURL }) => {
    test.setTimeout(180_000);
    await start(primary_user, 'notice');
    await primary_user.chatApi.ensureChannel(nest.id, 'notice-elsewhere');
    const ends = {
      'the server answers 401': async ({ context, chat }) => {
        await context.clearCookies({ name: 'cnst_session' });
        // Typing tells the server, which answers 401.
        await chat.box.fill('Anyone here?');
      },
      'found out on coming back to the tab': async ({ context, page }) => {
        await context.clearCookies({ name: 'cnst_session' });
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
      },
      'signed out in another tab': async ({ context }) => {
        const tab = await context.newPage();
        await tab.goto('/health');
        await tab.evaluate(async () => {
          await fetch('/auth/logout', { method: 'POST' });
          localStorage.setItem('cnst_auth_tick', String(Date.now()));
        });
      },
    };
    for (const [how, end] of Object.entries(ends)) {
      const own = await ownBrowser(browser, baseURL, 'notice');
      const { context, page, chat } = own;
      try {
        let answer;
        const slow = new Promise((resolve) => (answer = resolve));
        await chat.onSend(async (route) => {
          await slow;
          return route.fulfill({ status: 403, json: { error: 'This channel is closed this evening.' } });
        });
        await chat.say('Not for the next person');
        await chat.switchTo('notice-elsewhere');
        answer();
        const notice = page.locator('[data-sonner-toast]').filter({ hasText: 'Not for the next person' });
        await expect(notice).toBeVisible(LOAD);
        await end(own);
        await expect(new LoginPage(page).emailInput, how).toBeVisible(LOAD);
        await expect.poll(() => page.content(), how).not.toContain('Not for the next person');
      } finally {
        await context.close();
      }
    }
  });

  test('CN-EVERYDAY-040 EX-F1 one outage is one line, said once, also when each read takes a while to fail, until an answer comes', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'one-outage');
    const { page } = primary_user;
    // No live stream: what it brings is an answer too, and in an outage there is none.
    await page.route('**/events*', () => {});
    await chat.enter(nest.id, 'one-outage');
    await page.waitForTimeout(1_000);
    await page.evaluate(() => {
      window.linesSaid = 0;
      const line = '[data-testid="chat-lag"]';
      new MutationObserver((changes) => {
        for (const n of changes.flatMap((c) => [...c.addedNodes])) if (n instanceof Element && (n.matches(line) || n.querySelector(line))) window.linesSaid++;
      }).observe(document.body, { childList: true, subtree: true });
    });
    const read = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    let failed = 0;
    const gone = async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.abort('connectionrefused').catch(() => {});
      if (route.request().url().includes('/channels?archived=1')) failed++;
    };
    await page.route(/\/(nests|me)\//, gone);
    await expect(async () => {
      await read();
      expect(failed).toBeGreaterThan(8);
    }).toPass({ timeout: 60_000, intervals: [700] });
    await expect(chat.noConnection).toBeVisible();
    expect(await page.evaluate(() => window.linesSaid)).toBe(1);
    await page.unroute(/\/(nests|me)\//, gone);
    await expect(async () => {
      await read();
      await expect(chat.noConnection).toHaveCount(0, { timeout: 1_000 });
    }).toPass(LOAD);
  });

  test('CN-EVERYDAY-041 EX-H1 Up beside a message that was not sent, then Retry: no edit box opens by itself', { tag: ['@po-1540'] }, async ({ primary_user }) => {
    const chat = await start(primary_user, 'up-not-sent');
    await chat.enter(nest.id, 'up-not-sent');
    await chat.onSend((route) => route.fulfill({ status: 403, json: { error: 'This channel is closed this evening.' } }));
    await chat.say('Second time lucky');
    await expect(chat.unsentWith('Second time lucky')).toContainText('Not sent');
    await chat.box.press('ArrowUp');
    await chat.sendsGoThrough();
    await chat.retry('Second time lucky').click();
    await expect(chat.unsent).toHaveCount(0, LOAD);
    await primary_user.page.waitForTimeout(1_000);
    await expect(chat.editBox).toHaveCount(0);
  });
});
