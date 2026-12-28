/**
 * Everyday chat Page Object Model
 *
 * Page location: ui/src/components/chat/ (Conversation.tsx, ChatComposer.tsx),
 * on /nest/<id>/chat and, across nests, /chat (ui/src/pages/app/chat/page.tsx).
 *
 * What a person writes, from the first key to the message in the list: the box
 * and its draft, a message that is on its way or did not go (`chat-unsent`, a
 * row at the end of the list with what happened and its Retry and Delete), the
 * line that says there is no connection (`chat-lag`), and what a screen reader
 * is told.
 */

import { expect } from '@playwright/test';
import ChatPage from './chat_page.js';

/** The first paint of the app on a loaded server. */
const LOAD = { timeout: 30_000 };
/** POST of a message or a reply. */
const SENDS = /\/annotations(\/[^/]+\/comments)?$/;

class EverydayChatPage extends ChatPage {
  constructor(page, roleAlias = null) {
    super(page, roleAlias);
    this.box = page.getByTestId('chat-composer').last().getByRole('textbox');
    this.title = page.getByTestId('chat-title');
    /** What people wrote: a new channel starts with a post of the nest's agent. */
    this.said = this.posts.filter({ hasNot: page.getByTestId('nest-agent-mark') });
    this.unsent = page.getByTestId('chat-unsent');
    this.noConnection = page.getByTestId('chat-lag');
    this.loadOlder = page.getByTestId('channel-load-more');
    this.editBox = page.getByTestId('message-edit').getByRole('textbox');

    // Chat across nests (/chat).
    this.places = page.getByTestId('one-chat-list');
    this.mentions = page.getByTestId('one-chat-mentions');
    this.hootie = page.getByTestId('one-chat-hootie');
  }

  // ── Opening ─────────────────────────────────────────────────────────────

  async enter(nestId, channel) {
    await this.openChannel(nestId, channel);
    await expect(this.title).toContainText(channel, LOAD);
    await expect(this.box).toBeEditable(LOAD);
  }

  async enterConversation(nestId, node) {
    await this.openConversation(nestId, node);
    await expect(this.box).toBeEditable(LOAD);
  }

  /** Choose a channel in the list across nests. */
  async choose(nestName, channel) {
    const nest = this.places.locator('div', { has: this.page.getByRole('heading', { name: nestName, exact: true }) }).last().locator('..');
    await nest.getByTestId('one-chat-channel').filter({ hasText: channel }).first().click();
    await expect(this.title).toContainText(channel, LOAD);
  }

  /** Choose another channel of the nest that is open. */
  async switchTo(channel) {
    await this.root.getByRole('navigation').getByText(channel, { exact: true }).click();
    await expect(this.title).toContainText(channel, LOAD);
  }

  // ── Writing ─────────────────────────────────────────────────────────────

  async say(text, box = this.box) {
    await box.fill(text);
    await box.press('Enter');
  }

  unsentWith(text) {
    return this.unsent.filter({ hasText: text });
  }

  retry(text) {
    return this.unsentWith(text).getByRole('button', { name: 'Retry' });
  }

  remove(text) {
    return this.unsentWith(text).getByRole('button', { name: 'Delete' });
  }

  /** Which of these words the list shows, top to bottom, each as often as it is there. */
  async shown(words) {
    const text = await this.list.innerText();
    return [...text.matchAll(new RegExp(words.join('|'), 'g'))].map((m) => m[0]);
  }

  /**
   * Stand between this page and the server for every message it sends.
   * `answer(route, sent, nth)` decides; `sent` is the body, `nth` counts from 1.
   * Returns the bodies in the order they left the page.
   */
  async onSend(answer) {
    const sent = [];
    await this.page.route(SENDS, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON();
      sent.push(body);
      return answer(route, body, sent.length);
    });
    return sent;
  }

  /**
   * The server saves the first message, and its answer never arrives. A
   * repeat with the same `client.nonce` gets the first answer, as the server
   * gives it (test/annotations-client-nonce.test.ts); any other is a new message.
   */
  async loseFirstAnswer() {
    let first = null;
    return this.onSend(async (route, body, nth) => {
      if (nth === 1) {
        const res = await route.fetch();
        first = { nonce: body.client?.nonce, status: res.status(), body: await res.text() };
        return route.abort('connectionreset');
      }
      if (first.nonce && body.client?.nonce === first.nonce) {
        return route.fulfill({ status: first.status, contentType: 'application/json', body: first.body });
      }
      return route.continue();
    });
  }

  async sendsGoThrough() {
    await this.page.unroute(SENDS);
  }

  // ── What was on screen, also for a moment ───────────────────────────────

  /** Before the page opens: note every time these words are on it. */
  async listenFor(pattern) {
    const said = [];
    await this.page.exposeFunction('__said', (text) => {
      said.push(text);
    });
    await this.page.addInitScript((source) => {
      const words = new RegExp(source);
      const look = () => {
        const hit = document.body?.innerText.match(words);
        if (hit) window.__said(hit[0]);
      };
      new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true });
    }, pattern.source);
    return said;
  }

  // ── What is kept in this browser ────────────────────────────────────────

  /** Where in this browser's storage these words are; empty when nowhere. */
  async storedWith(text) {
    return this.page.evaluate(async (needle) => {
      const at = [];
      for (const [name, store] of Object.entries({ localStorage, sessionStorage })) {
        for (let i = 0; i < store.length; i++) {
          const key = store.key(i);
          if (`${key} ${store.getItem(key)}`.includes(needle)) at.push(`${name}: ${key}`);
        }
      }
      const done = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
      for (const { name } of await indexedDB.databases()) {
        const db = await done(indexedDB.open(name));
        for (const s of db.objectStoreNames) {
          if (JSON.stringify(await done(db.transaction(s).objectStore(s).getAll())).includes(needle)) at.push(`indexedDB: ${name}/${s}`);
        }
        db.close();
      }
      return at;
    }, text);
  }

  /** Every request from now on whose address or body has these words. */
  requestsWith(text) {
    const hits = [];
    this.page.on('request', (r) => {
      if (decodeURIComponent(r.url()).includes(text) || (r.postData() ?? '').includes(text)) hits.push(`${r.method()} ${new URL(r.url()).pathname}`);
    });
    return hits;
  }

  // ── A screen reader ─────────────────────────────────────────────────────

  /**
   * Before the page opens: note what a screen reader is told on its own, by
   * the rules of live regions. A change is read when it happens inside a
   * region that was already there; a region that is off or busy is silent; a
   * `status` is read as a whole, a `log` only what was added.
   */
  async listenAsScreenReader() {
    await this.page.addInitScript(() => {
      window.__heard = [];
      const LIVE = '[aria-live], [role="status"], [role="log"], [role="alert"]';
      new MutationObserver((changes) => {
        const born = changes.flatMap((c) => [...c.addedNodes]);
        const whole = new Set();
        for (const c of changes) {
          const el = c.target.nodeType === 1 ? c.target : c.target.parentElement;
          const region = el?.closest(LIVE);
          if (!region || el.closest('[aria-busy="true"]') || born.some((n) => n.contains(region))) continue;
          const role = region.getAttribute('role');
          const how = region.getAttribute('aria-live') ?? (role === 'alert' ? 'assertive' : 'polite');
          if (how === 'off') continue;
          const atomic = region.getAttribute('aria-atomic') ?? String(role === 'status' || role === 'alert');
          if (atomic === 'true') {
            if (whole.has(region)) continue;
            whole.add(region);
            if (region.textContent.trim()) window.__heard.push({ how, text: region.textContent.trim() });
          } else {
            const added = c.type === 'characterData' ? [c.target] : [...c.addedNodes];
            const text = added.map((n) => n.textContent).join(' ').trim();
            if (text) window.__heard.push({ how, text });
          }
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
  }

  /** What was read out so far; with `words`, only what has them. */
  async heard(words = '') {
    return (await this.page.evaluate(() => window.__heard)).filter((h) => h.text.includes(words));
  }
}

export default EverydayChatPage;
