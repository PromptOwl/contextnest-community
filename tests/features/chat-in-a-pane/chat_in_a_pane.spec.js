/**
 * Chat in a pane: EX-1 … EX-5 and EX-7
 *
 * Pages under test: /chat and /nest/<id>/chat with frame=none and
 * analytics=off, and /signed-out. A program that has its own window and its
 * own navigation shows the chat in a pane of that window: the web app's rail,
 * header and footer are gone, a lost session is said by one fixed address
 * instead of a login form, and everything that is not chat opens in a new
 * window.
 *
 * Conventions
 * -----------
 * - primary_user is Olivia (owns two nests, Fernhill and Juniper),
 *   secondary_user is Ed (a writer on both). All arranged over REST.
 * - The rules on an address are unit tests (ui/src/lib/page-frame.test.ts);
 *   the security headers are the server's (test/chat-in-a-pane-headers.test.ts).
 * - EX-6 (theme=dark) belongs to the dark theme's own suite.
 * - A test titled "(as today)" guards the web app without the parameters.
 */

import { createServer } from 'node:http';
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import ChatPanePage from '../../src/page_factory/app/chat_pane_page.js';

const olivia = samples.primary_user ?? null;
const ed = samples.secondary_user ?? null;
const LOAD = { timeout: 30_000 };

test.describe('Chat in a pane', { tag: ['@regression', '@area-agent-team-stream-and-chat'] }, () => {
  test.skip(!olivia || !ed, 'primary_user and secondary_user must be configured. See tests/env.template.');

  /** @type {{ fernhill: any, juniper: any, plan: any } | null} */
  let seeded = null;
  let skipReason = null;

  test.beforeAll(async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(180_000);
    await primary_user.initialize();
    await secondary_user.initialize();
    const api = primary_user.chatApi;
    const eds = secondary_user.chatApi;
    const fernhill = await api.createNest(commonFunction.generateEntityName('fernhill'), 'Chat in a pane suite (safe to delete)');
    const juniper = await api.createNest(commonFunction.generateEntityName('juniper'), 'Chat in a pane suite (safe to delete)');
    seeded = { fernhill, juniper, plan: null };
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
    seeded.plan = await api.createDoc(fernhill.id, { title: 'Launch plan' });
    await api.post(fernhill.id, 'general', 'Lunch at 12?');
    const linked = await eds.post(fernhill.id, 'general', `The dates are in [[${seeded.plan.id}]], and the map is [here](https://example.com/map).`);
    await eds.reply(fernhill.id, 'general', linked.id, 'Changed two of them');
    await eds.post(fernhill.id, 'garden', 'The beans are up');
    const beans = await eds.post(juniper.id, 'garden', 'Who waters on Friday?');
    await api.expectOk('POST', `/nests/${juniper.id}/channels/garden/messages/${beans.message_id}/save`);
    await expect.poll(() => api.chatNests(), { message: 'Chat lists the two new nests', timeout: 60_000, intervals: [500, 3_000] }).toEqual(expect.arrayContaining([fernhill.id, juniper.id]));
    // A comment on the document that names Olivia: a row in Mentions.
    await eds.addComment(fernhill.id, seeded.plan.id, `@${olivia.email} is the date right?`);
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

  const paneOf = async (user) => {
    await user.initialize();
    return new ChatPanePage(user.page, 'pane');
  };

  // ── EX-1: no frame, nothing cut off ─────────────────────────────────────

  /** The pane at one width: no frame, and nothing cut off in any of its places. */
  const wholeAt = async (primary_user, width) => {
    const pane = await paneOf(primary_user);
    await primary_user.page.setViewportSize({ width, height: 640 });
    await pane.open();
    await expect(pane.box).toBeVisible(LOAD);
    await pane.expectNoFrame();
    await pane.expectFillsWindow(pane.nestChat);
    await pane.expectWhole(pane.title, 'the name of the channel');
    await pane.expectWhole(pane.composer, 'the message box');
    if (width < 768) await pane.openList.click();
    await expect(pane.list).toBeVisible();
    await pane.expectWhole(pane.list, 'the list of channels');
    // The places that are not a conversation have their own layout.
    for (const place of [pane.mentions, pane.agents, pane.hootie]) {
      await place.click();
      await pane.expectFillsWindow(pane.chat);
      await pane.expectNoFrame();
      if (width < 768) await pane.openList.click();
    }
  };

  test('CN-PANE-001 EX-1 at 700 px there is no rail, header or footer, and nothing is cut off', async ({ primary_user }) => wholeAt(primary_user, 700));
  test('CN-PANE-002 EX-1 at 784 px there is no rail, header or footer, and nothing is cut off', async ({ primary_user }) => wholeAt(primary_user, 784));
  test('CN-PANE-003 EX-1 at 1040 px there is no rail, header or footer, and nothing is cut off', async ({ primary_user }) => wholeAt(primary_user, 1040));
  test('CN-PANE-004 EX-1 at 1200 px there is no rail, header or footer, and nothing is cut off', async ({ primary_user }) => wholeAt(primary_user, 1200));

  test("CN-PANE-005 EX-1 a nest's own chat has none either, nor the nest's row of views", async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    await primary_user.page.setViewportSize({ width: 900, height: 640 });
    await pane.openNestChat(seeded.fernhill.id, 'general');
    await expect(pane.post('Lunch at 12?')).toBeVisible(LOAD);
    await pane.expectNoFrame();
    await expect(pane.nestHeader.filter({ visible: true })).toHaveCount(0);
    await pane.expectFillsWindow(pane.nestChat);
    await pane.expectWhole(pane.composer, 'the message box');
  });

  test('CN-PANE-006 EX-1 (as today) without frame=none the web app draws its rail, header and account menu', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    await pane.open('');
    await expect(pane.box).toBeVisible(LOAD);
    await pane.expectFrame();
    await expect(pane.rail).toBeVisible();
    // Another value is no request to go without.
    await pane.open('frame=some');
    await expect(pane.box).toBeVisible(LOAD);
    await pane.expectFrame();
  });

  // ── EX-2: it lasts ──────────────────────────────────────────────────────

  test('CN-PANE-007 EX-2 another conversation, then a reload: still without the frame', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    await pane.open('frame=none&analytics=off');
    await expect(pane.box).toBeVisible(LOAD);
    await pane.choose(seeded.juniper.name, 'garden');
    await expect(pane.post('Who waters on Friday?')).toBeVisible(LOAD);
    await pane.expectNoFrame();
    await primary_user.page.reload();
    await expect(pane.post('Who waters on Friday?')).toBeVisible(LOAD);
    await pane.expectNoFrame();
  });

  test("CN-PANE-008 EX-2 in a nest's chat, through another channel, Back and a reload: still without the frame", async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    await pane.openNestChat(seeded.fernhill.id, 'general');
    await expect(pane.post('Lunch at 12?')).toBeVisible(LOAD);
    await pane.nestChat.getByRole('navigation').getByText('garden', { exact: true }).click();
    await expect(pane.post('The beans are up')).toBeVisible(LOAD);
    await expect(page).toHaveURL(/channel=garden/);
    await pane.expectNoFrame();
    await page.goBack();
    await expect(pane.post('Lunch at 12?')).toBeVisible(LOAD);
    await pane.expectNoFrame();
    await page.reload();
    await expect(pane.post('Lunch at 12?')).toBeVisible(LOAD);
    await pane.expectNoFrame();
  });

  test('CN-PANE-009 EX-2 a saved message from another nest opens in the pane, without the frame', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    await pane.openNestChat(seeded.fernhill.id, 'general');
    await page.getByTestId('chat-saved').getByRole('button').click(LOAD);
    await page.getByTestId('saved-row').filter({ hasText: 'Who waters on Friday?' }).getByRole('button').first().click();
    await expect(pane.post('Who waters on Friday?')).toBeVisible(LOAD);
    await expect(pane.box).toBeVisible();
    await pane.expectNoFrame();
  });

  // ── EX-3: signed out ────────────────────────────────────────────────────

  test('CN-PANE-010 EX-3 without a session the pane goes to /signed-out, and no login form shows, not for a moment', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
      const pane = new ChatPanePage(await context.newPage(), 'nobody');
      const seen = await pane.watch();
      for (const address of ['/chat?frame=none', `/nest/${seeded.fernhill.id}/chat?channel=general&frame=none&analytics=off`]) {
        seen.pages.length = 0;
        // The page moves on by itself, which may interrupt its own first load.
        await pane.page.goto(address).catch(() => {});
        await expect(pane.page).toHaveURL(new URL('/signed-out', baseURL).href, LOAD);
        // A page of its own, asked for from the server: a program around the
        // page is told of that, and not of an address changed by script.
        expect(seen.pages.map((u) => u.pathname), address).toContain('/signed-out');
      }
      await expect(pane.page.locator('body')).toHaveText(/\S/);
      expect(seen.login, 'a login form was drawn').toBe(false);
    } finally {
      await context.close();
    }
  });

  test('CN-PANE-011 EX-3 a session that ends while the chat is open: /signed-out, no login form', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const seen = await pane.watch();
    await pane.open();
    await expect(pane.box).toBeVisible(LOAD);
    await pane.loseSession();
    // Writing is enough for the server to say so; the box may be gone before Enter.
    await pane.box.fill('Anyone there?');
    await primary_user.page.keyboard.press('Enter');
    await expect(primary_user.page).toHaveURL(/\/signed-out$/, LOAD);
    expect(seen.pages.at(-1)?.pathname).toBe('/signed-out');
    expect(seen.login, 'a login form was drawn').toBe(false);
  });

  test('CN-PANE-012 EX-3 a server in trouble is not a lost session: the pane stays where it is', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    const seen = await pane.watch();
    await page.route('**/auth/admin-status', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Try again soon"}' }));
    await pane.open();
    await expect(page.getByText('Cannot connect to server')).toBeVisible(LOAD);
    expect(new URL(page.url()).pathname).toBe('/chat');
    expect(seen.pages.map((u) => u.pathname)).not.toContain('/signed-out');
    expect(seen.login).toBe(false);
  });

  test('CN-PANE-013 EX-3 (as today) without frame=none a person without a session gets the login form', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
      const pane = new ChatPanePage(await context.newPage(), 'nobody');
      const seen = await pane.watch();
      await pane.open('');
      await expect(pane.loginForm.first()).toBeVisible(LOAD);
      expect(seen.pages.map((u) => u.pathname)).not.toContain('/signed-out');
    } finally {
      await context.close();
    }
  });

  test("CN-PANE-014 EX-3 another person's session in the same pane: their chat, in the pane, and nothing of the first person's", async ({ primary_user, secondary_user }) => {
    const pane = await paneOf(primary_user);
    await secondary_user.initialize();
    const { page } = primary_user;
    const secret = `Only mine ${Date.now()}`;
    await pane.openNestChat(seeded.fernhill.id, 'garden');
    await expect(pane.post('The beans are up')).toBeVisible(LOAD);
    await pane.box.fill(secret);
    const theirs = (await secondary_user.context.cookies()).filter((c) => c.name === 'cnst_session');
    await pane.loseSession();
    await page.context().addCookies(theirs);
    // What the page does on its own when its window comes to the front.
    const reloaded = page.waitForEvent('load', LOAD);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await reloaded;
    await expect(pane.box).toBeVisible(LOAD);
    await expect(page).toHaveURL(/\/chat\?(.*&)?frame=none(&|$)/);
    await pane.expectNoFrame();
    expect(page.url(), "the first person's place").not.toContain(seeded.fernhill.id);
    await expect(page.getByText(secret)).toHaveCount(0);
    await expect(pane.box).toHaveValue('');
  });

  test('CN-PANE-015 EX-3 /signed-out shows nothing private and no login form, also to somebody who is signed in', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    await page.goto('/signed-out');
    const body = page.locator('body');
    await expect(body).toHaveText(/\S/, LOAD);
    // The web app would hold a stream open here and never be idle.
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    await expect(page).toHaveURL(/\/signed-out$/);
    await expect(pane.loginForm).toHaveCount(0);
    await pane.expectNoFrame();
    const me = (await primary_user.chatApi.adminStatus()).me;
    const shown = `${await body.innerText()} ${await page.title()}`;
    for (const mine of [me.email, me.name, seeded.fernhill.name, seeded.juniper.name].filter(Boolean)) expect(shown).not.toContain(mine);
    // They are signed in: the page may not tell them that they are not.
    expect(shown).not.toMatch(/(you are|you['’]re|you were|been) signed out|session (has )?(ended|expired|run out)|not signed in/i);
  });

  test('CN-PANE-016 EX-3 /signed-out takes no words and no address from its link, and leads only to this site', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const away = [];
      await context.route((url) => url.origin !== new URL(baseURL).origin, (route) => {
        away.push(route.request().url());
        return route.fulfill({ status: 200, contentType: 'text/html', body: 'elsewhere' });
      });
      await page.goto('/signed-out');
      const body = page.locator('body');
      await expect(body).toHaveText(/\S/, LOAD);
      await page.waitForLoadState('networkidle');
      const plain = await body.innerText();
      const links = () => page.locator('a[href], form[action]').evaluateAll((els) => els.map((e) => e.href ?? e.action));
      const own = await links();
      for (const to of own) expect(new URL(to).origin).toBe(new URL(baseURL).origin);

      const evil = 'https://elsewhere.test/login';
      for (const name of ['next', 'url', 'to', 'redirect', 'redirect_uri', 'return', 'return_to', 'returnTo', 'continue', 'message', 'error', 'reason']) {
        for (const value of [evil, '//elsewhere.test', '/\\elsewhere.test', 'javascript:document.title=1']) {
          await page.goto(`/signed-out?${name}=${encodeURIComponent(value)}#${value}`);
          await expect(body).toHaveText(/\S/, LOAD);
          expect(new URL(page.url()).pathname, name).toBe('/signed-out');
          expect(await body.innerText(), name).toBe(plain);
          expect(await links(), name).toEqual(own);
        }
      }
      expect(away, 'requests to another site').toEqual([]);
    } finally {
      await context.close();
    }
  });

  // ── EX-4: a document opens in a new window ──────────────────────────────

  /** The document opened as the web app, in a window that has no hold on the pane; the chat did not move. */
  const expectOpenedOutside = async (opened, pane) => {
    await expect.poll(() => new URL(opened.url()).pathname, LOAD).toBe(`/nest/${seeded.fernhill.id}`);
    const at = new URL(opened.url());
    expect(at.searchParams.get('doc')).toBe(seeded.plan.id);
    expect(at.searchParams.get('frame'), 'the document has the web app around it').toBeNull();
    await new ChatPanePage(opened, 'document').expectFrame();
    expect(await opened.evaluate(() => window.opener), 'the new window has no hold on the pane').toBeNull();
    await expect(pane.box).toBeVisible();
    await pane.expectNoFrame();
    return at;
  };

  test('CN-PANE-017 EX-4 a document linked in a message opens in a new window; the chat and what is typed stay', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    await pane.open();
    await pane.choose(seeded.fernhill.name, 'general');
    await pane.box.fill('Half a sentence');
    const link = pane.post('The dates are in').locator('[data-wikilink="link"]');
    const opened = await pane.newWindow(() => link.click());
    await expectOpenedOutside(opened, pane);
    await expect(pane.box).toHaveValue('Half a sentence');
  });

  test("CN-PANE-018 EX-4 the document's card under the message, in a nest's chat: the same", async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    await pane.openNestChat(seeded.fernhill.id, 'general', 'frame=none&analytics=off');
    const card = pane.post('The dates are in').getByRole('list', { name: 'Linked artifacts' }).getByRole('link', { name: 'Launch plan' });
    await expect(card).toBeVisible(LOAD);
    const opened = await pane.newWindow(() => card.click());
    const at = await expectOpenedOutside(opened, pane);
    expect(at.searchParams.get('analytics'), 'a no to analytics goes along').toBe('off');
  });

  test('CN-PANE-019 EX-4 a document from Mentions: the same, at its comment', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    await pane.open();
    await pane.mentions.click(LOAD);
    const row = pane.mentionRows.filter({ hasText: 'is the date right?' }).getByTitle('Open in thread');
    const opened = await pane.newWindow(() => row.click());
    await expect.poll(() => new URL(opened.url()).searchParams.get('doc'), LOAD).toBe(seeded.plan.id);
    expect(new URL(opened.url()).searchParams.get('thread')).toBeTruthy();
    expect(new URL(page.url()).pathname, 'the pane is still the chat').toBe('/chat');
    await pane.expectNoFrame();
  });

  test('CN-PANE-020 EX-4 a document found with the search (Ctrl+K): the same', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    await pane.openNestChat(seeded.fernhill.id, 'general');
    await expect(pane.box).toBeVisible(LOAD);
    await page.keyboard.press('Control+k');
    await pane.searchBox.fill('Launch plan');
    const hit = pane.searchHits.filter({ hasText: 'Launch plan' }).first();
    await expect(hit).toBeVisible(LOAD);
    const opened = await pane.newWindow(() => hit.click());
    await expectOpenedOutside(opened, pane);
  });

  test('CN-PANE-021 EX-4 (as today) without frame=none a document opens in the same window', async ({ primary_user }) => {
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    await pane.open('');
    await pane.choose(seeded.fernhill.name, 'general');
    await pane.post('The dates are in').locator('[data-wikilink="link"]').click();
    await expect(page).toHaveURL(new RegExp(`/nest/${seeded.fernhill.id}\\?doc=`), LOAD);
    expect(page.context().pages()).toHaveLength(1);
  });

  // ── EX-5: analytics ─────────────────────────────────────────────────────

  test('CN-PANE-022 EX-5 with analytics=off nothing goes to the analytics host, also after a reload and in another conversation', async ({ primary_user }) => {
    test.setTimeout(120_000);
    const pane = await paneOf(primary_user);
    const { page } = primary_user;
    const sent = await pane.withAnalytics();
    await pane.openNestChat(seeded.fernhill.id, 'general', 'frame=none&analytics=off');
    await expect(pane.post('Lunch at 12?')).toBeVisible(LOAD);
    await pane.nestChat.getByRole('navigation').getByText('garden', { exact: true }).click();
    await expect(pane.post('The beans are up')).toBeVisible(LOAD);
    await page.reload();
    await expect(pane.post('The beans are up')).toBeVisible(LOAD);
    // PostHog sends what it holds every 3 seconds, and when the page goes.
    await page.waitForTimeout(5_000);
    await page.goto('about:blank');
    expect(sent).toEqual([]);

    // The same browser without it: the host does hear of a page (as today), so the silence above means something.
    await pane.open('frame=none');
    await expect(pane.box).toBeVisible(LOAD);
    await expect.poll(() => sent.length, LOAD).toBeGreaterThan(0);
  });

  // ── EX-7: other sites ───────────────────────────────────────────────────

  test('CN-PANE-023 EX-7 (as today) another site that puts the pane or /signed-out in an iframe is refused', async ({ primary_user, baseURL }) => {
    await primary_user.initialize();
    const { page } = primary_user;
    // A real site at another address: a made-up one is stopped by the browser before the server is asked.
    const site = createServer((req, res) => {
      const framed = new URL(req.url, 'http://other').searchParams.get('framed');
      res.setHeader('Content-Type', 'text/html');
      res.end(`<h1>Another site</h1><iframe src="${framed}"></iframe>`);
    });
    await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
    try {
      for (const path of ['/chat?frame=none', '/chat?frame=none&analytics=off', '/signed-out']) {
        const refusals = [];
        const hear = (m) => /frame-ancestors/.test(m.text()) && refusals.push(m.text());
        page.on('console', hear);
        await page.goto(`http://127.0.0.1:${site.address().port}/?framed=${encodeURIComponent(new URL(path, baseURL).href)}`);
        await expect.poll(() => refusals.length, { message: `${path} is refused by frame-ancestors`, ...LOAD }).toBeGreaterThan(0);
        expect(page.frames().some((f) => f !== page.mainFrame() && f.url().startsWith(baseURL)), path).toBe(false);
        page.off('console', hear);
      }
    } finally {
      await new Promise((resolve) => site.close(resolve));
    }
  });
});
