/**
 * Chat in a pane Page Object Model
 *
 * Page location: ui/src/pages/app/chat/page.tsx and ui/src/pages/nest/channels/page.tsx,
 * drawn without the web app's own frame (ui/src/App.tsx) for a program that
 * shows the chat in a pane of its own window.
 * Routes: /chat?frame=none, /nest/<id>/chat?channel=<name>&frame=none, each
 *         also with analytics=off; /signed-out.
 */

import { expect } from '@playwright/test';
import logger from '../../helper/logger/logger.js';

/** The first paint of the app on a loaded server. */
const LOAD = { timeout: 30_000 };
/** A made-up analytics host: every request to it is answered here and counted. */
const ANALYTICS = 'https://analytics.example.test';

class ChatPanePage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;

    this.chat = page.getByTestId('one-chat');
    this.nestChat = page.getByTestId('chat-page');
    this.list = page.getByTestId('one-chat-list');
    this.composer = page.getByTestId('chat-composer').last();
    this.box = this.composer.getByRole('textbox');
    this.posts = page.getByTestId('chat-post');
    this.title = page.getByTestId('chat-title');
    this.mentions = page.getByTestId('one-chat-mentions');
    this.agents = page.getByTestId('one-chat-agents');
    this.hootie = page.getByTestId('one-chat-hootie');
    this.mentionRows = page.getByTestId('my-work-mention');
    this.openList = page.getByTestId('chat-open-sidebar').or(page.getByTestId('one-chat-open-list'));

    // Search (Ctrl+K, ui/src/components/QuickOpen.tsx).
    this.searchBox = page.getByTestId('quick-open-input');
    this.searchHits = page.locator('div:has(> div > [data-testid="quick-open-input"]) button');

    // The web app's own frame.
    this.header = page.getByRole('banner').getByTestId('header-breadcrumb');
    this.search = page.getByTestId('global-search-trigger');
    this.account = page.getByTestId('user-menu-trigger');
    this.rail = page.getByTestId('document-sidebar-docs');
    this.footer = page.getByText(/^ContextNest Community/);
    this.nestHeader = page.getByTestId('nest-chat-header');

    // The login form (ui/src/components/Login.tsx).
    this.loginForm = page.getByTestId('login-promptowl-button').or(page.getByTestId('login-email-input'));
  }

  // ── Navigation ──────────────────────────────────────────────────────────

  async open(query = 'frame=none') {
    logger.info(`[${this.roleAlias}] open /chat?${query}`);
    await this.page.goto(`/chat${query ? `?${query}` : ''}`);
  }

  async openNestChat(nestId, channel, query = 'frame=none') {
    await this.page.goto(`/nest/${nestId}/chat?channel=${encodeURIComponent(channel)}${query ? `&${query}` : ''}`);
  }

  /** A channel in the list across nests, by nest and name. */
  channel(nestName, name) {
    return this.list.locator('div', { has: this.page.getByRole('heading', { name: nestName, exact: true }) }).last().locator('..').getByTestId('one-chat-channel').filter({ hasText: name }).first();
  }

  async choose(nestName, name) {
    await this.channel(nestName, name).click();
    await expect(this.title).toContainText(name, LOAD);
  }

  post(text) {
    return this.posts.filter({ hasText: text });
  }

  // ── The frame ───────────────────────────────────────────────────────────

  /** Nothing of the web app's own frame is on screen. */
  async expectNoFrame() {
    for (const [what, part] of Object.entries({
      'the header': this.header,
      'the search in the header': this.search,
      'the account menu': this.account,
      'the rail': this.rail,
      'the footer': this.footer,
    })) {
      await expect(part.filter({ visible: true }), `${what} is not drawn`).toHaveCount(0);
    }
  }

  async expectFrame() {
    await expect(this.header.filter({ visible: true })).toHaveCount(1, LOAD);
    await expect(this.account.filter({ visible: true })).toHaveCount(1, LOAD);
  }

  /** How far each part of the chat sticks out of the window, in pixels; and the room left unused. */
  async fit(part) {
    return part.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const doc = document.documentElement;
      return {
        left: Math.round(r.left),
        top: Math.round(r.top),
        right: Math.round(window.innerWidth - r.right),
        bottom: Math.round(window.innerHeight - r.bottom),
        scrollsX: doc.scrollWidth - doc.clientWidth,
        scrollsY: doc.scrollHeight - doc.clientHeight,
      };
    });
  }

  /** The part is inside the window, with the document itself not scrolling. */
  async expectWhole(part, what) {
    await expect(async () => {
      const f = await this.fit(part);
      for (const side of ['left', 'top', 'right', 'bottom']) expect(f[side], `${what}: cut off at the ${side}`).toBeGreaterThanOrEqual(0);
      expect(f.scrollsX, 'the page scrolls sideways').toBeLessThanOrEqual(0);
      expect(f.scrollsY, 'the page scrolls down').toBeLessThanOrEqual(0);
    }).toPass({ timeout: 10_000 });
  }

  /** The chat takes the whole window: no strip left for a header that is gone. */
  async expectFillsWindow(part) {
    await expect(async () => {
      const { left, top, right, bottom } = await this.fit(part);
      expect({ left, top, right, bottom }, 'the chat fills the window').toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    }).toPass({ timeout: 10_000 });
  }

  // ── Signed out ──────────────────────────────────────────────────────────

  /**
   * Record, from now on, every page this tab asks the server for (a change of
   * the address by script asks for none), and whether a login form was ever
   * drawn, even for a moment.
   */
  async watch() {
    const seen = { pages: [], login: false };
    this.page.on('request', (r) => {
      if (r.isNavigationRequest() && r.frame() === this.page.mainFrame()) seen.pages.push(new URL(r.url()));
    });
    await this.page.exposeFunction('__loginSeen', () => {
      seen.login = true;
    });
    await this.page.addInitScript(() => {
      const look = () => {
        if (document.querySelector('[data-testid="login-promptowl-button"], [data-testid="login-email-input"], input[type="password"]')) window.__loginSeen();
      };
      new MutationObserver(look).observe(document, { childList: true, subtree: true });
    });
    return seen;
  }

  /** The session cookie goes, as when it ran out; the session of the role's saved login stays. */
  async loseSession() {
    await this.page.context().clearCookies({ name: 'cnst_session' });
  }

  // ── Documents ───────────────────────────────────────────────────────────

  /** The window that opens when `act` runs, on its final address. */
  async newWindow(act) {
    const [opened] = await Promise.all([this.page.context().waitForEvent('page', { timeout: 15_000 }), act()]);
    await opened.waitForLoadState('domcontentloaded');
    return opened;
  }

  // ── Analytics ───────────────────────────────────────────────────────────

  /**
   * The server under test sends no analytics key, so this browser is told
   * there is one, for a made-up host. Returns the requests that host got.
   * PostHog stays silent in a browser that a test drives, which would make
   * every silence here mean nothing: so this one looks like anybody's.
   */
  async withAnalytics() {
    const context = this.page.context();
    const sent = [];
    await context.addInitScript(() => {
      const plain = (text) => text.replace(/Headless/g, '');
      const { userAgent } = navigator;
      Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
      Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => plain(userAgent) });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
    });
    await context.route('**/health', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), posthog_key: 'phc_e2e', posthog_host: ANALYTICS } });
    });
    await context.route(`${ANALYTICS}/**`, (route) => {
      sent.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' });
    });
    return sent;
  }
}

export default ChatPanePage;
