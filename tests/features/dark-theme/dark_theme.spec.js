/**
 * Dark theme: the choice, and what it does and does not touch.
 *
 * Pages under test: Your Account (/account), the row "Appearance"; and what
 * the choice does on every page of the web app. Whether each screen can be
 * read in Dark is dark_sweep.spec.js.
 *
 * The choice is kept in this browser (localStorage, `cn.theme`) and never sent
 * to the server, so no case changes anything for another suite. The computer's
 * own setting is played with emulateMedia({ colorScheme }).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { probePage, readable } from '../../src/lib/contrast_probe.js';
import { PLAIN_ARTIFACT, docUrl, gardenOf, readUnread, serveUnread } from '../../src/lib/dark_screens.js';
import ThemePage, { CHOICES, THEME_KEY } from '../../src/page_factory/app/theme_page.js';

const LOAD = { timeout: 30_000 };
const EDGE = 12;
const FOLLOWS = '<!doctype html><html><head><title>Clock</title><style>body{font:20px sans-serif;background:#fff;color:#111}@media (prefers-color-scheme:dark){body{background:#111;color:#fff}}</style></head><body><h1>Clock</h1></body></html>';

test.describe('Dark theme', { tag: ['@regression', '@area-agent-team-stream-and-chat', '@area-boards-and-tasks', '@area-content-documents-tables-and-views', '@area-first-run-and-self-host'] }, () => {
  test.skip(!samples.primary_user, 'primary_user is not configured. See tests/env.template.');

  /** The nest, its documents and a public link: made once, read by the cases. */
  let w = null;
  const contexts = [];

  test.beforeAll(async ({ primary_user, commonFunction }) => {
    test.setTimeout(180_000);
    await primary_user.initialize();
    const api = primary_user.chatApi;
    const nest = await api.createNest(commonFunction.generateEntityName('dark'), 'Dark theme suite (safe to delete)');
    const make = (doc) => api.createDoc(nest.id, doc);
    w = {
      api,
      nest,
      plan: await make({ title: 'Launch plan', content: '# Launch plan\n\nThe plan, with `code` and a [map](https://example.com/map).\n\n> Doors open at nine.\n\n| Day | Who |\n| --- | --- |\n| Monday | Ada |\n' }),
      artifact: await make({ title: 'Floor plan', type: 'artifact', content: PLAIN_ARTIFACT }),
      follows: await make({ title: 'Clock', type: 'artifact', content: FOLLOWS }),
    };
    for (const c of ['general', 'garden']) await api.ensureChannel(nest.id, c);
    await api.post(nest.id, 'general', 'Lunch at 12?');
    await api.post(nest.id, 'garden', 'The beans are up');
    w.unread = await readUnread(api, [nest.id]);
    await api.expectOk('POST', `/nests/${nest.id}/publications`, { node_id: w.plan.id });
    w.link = (await api.expectOk('GET', `/nests/${nest.id}/publications`)).publishes[0].link;
  });

  test.afterEach(async () => {
    while (contexts.length) await contexts.pop().close().catch(() => {});
  });
  test.afterAll(async () => {
    await w?.api.deleteCreatedNests().catch(() => {});
  });

  /** A browser of its own, signed in, on a computer that is light or dark. */
  async function device(browser, { computer = 'light', signedIn = true } = {}) {
    const context = await browser.newContext({ colorScheme: computer, viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...(signedIn ? { storageState: samples.primary_user.path } : {}) });
    contexts.push(context);
    const page = await context.newPage();
    if (signedIn) await serveUnread(page, w.unread);
    return new ThemePage(page);
  }
  const stored = (page) => page.evaluate((key) => localStorage.getItem(key), THEME_KEY);
  const chat = (query = '') => `/nest/${w.nest.id}/chat?channel=general${query}`;
  const talk = (page, words = 'Lunch at 12?') => expect(page.getByTestId('chat-post').filter({ hasText: words })).toBeVisible(LOAD);
  const plan = (page) => expect(page.getByTestId('document-page').getByText('Doors open at nine.').first()).toBeVisible(LOAD);

  test('CN-DARK-020 EX-1: a person who never chose sees Light, on a dark computer too, and Your Account shows it as the choice', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser, { computer: 'dark' });
    await t.open();
    await t.expectLook('light');
    await expect(t.row).toBeVisible({ timeout: 5_000 });
    await expect(t.row).toContainText('Appearance');
    await expect(t.row).toContainText('How ContextNest looks on this device.');
    for (const label of CHOICES) await expect(t.choice(label)).toBeVisible();
    await t.expectChosen('Light');
    await t.page.goto(chat());
    await talk(t.page);
    await t.expectLook('light');
  });

  test('CN-DARK-021 EX-2: Dark is there at once without a reload, on the other screens, and after a reload', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser);
    await t.open();
    await t.page.evaluate(() => { window.__sameLoad = true; });
    await t.choose('Dark');
    await t.expectLook('dark', 'right after choosing Dark');
    await t.expectChosen('Dark');
    await t.page.getByTestId('document-sidebar-all-nests').click();
    await expect(t.account).toBeHidden(LOAD);
    await t.expectLook('dark', 'on All nests');
    expect(await t.page.evaluate(() => window.__sameLoad), 'the page did not load again').toBe(true);
    await t.page.reload();
    await t.expectLook('dark', 'after a reload');
    await t.open();
    await t.expectChosen('Dark');
    await t.choose('Light');
    await t.expectLook('light', 'back to Light');
  });

  test('CN-DARK-022 EX-2: the choice is this device\'s: nothing is sent to the server, and the same person elsewhere keeps Light', { tag: ['@po-2140'] }, async ({ browser }) => {
    const here = await device(browser);
    await here.open();
    const sent = [];
    here.page.on('request', (r) => { if (r.method() !== 'GET' && /dark|theme|appearance/i.test(`${r.url()} ${r.postData() ?? ''}`)) sent.push(`${r.method()} ${r.url()}`); });
    await here.choose('Dark');
    await here.expectLook('dark');
    expect(await stored(here.page)).toBe('dark');
    const there = await device(browser);
    await there.open();
    await there.expectLook('light', 'the other device');
    await there.expectChosen('Light');
    expect(sent, 'requests that carried the choice').toEqual([]);
  });

  test('CN-DARK-023 EX-2: a browser that keeps nothing shows Light, and Dark can still be chosen for as long as the page is open', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser, { computer: 'dark' });
    await t.page.addInitScript((key) => {
      for (const fn of ['getItem', 'setItem']) {
        const real = Storage.prototype[fn];
        Storage.prototype[fn] = function (k, ...rest) {
          if (k === key) throw new DOMException('blocked', 'SecurityError');
          return real.call(this, k, ...rest);
        };
      }
    }, THEME_KEY);
    await t.open();
    await t.expectLook('light');
    await t.choose('Dark');
    await t.expectLook('dark');
  });

  /**
   * How far apart two pictures are, 0 to 255: the biggest step in the red, green
   * or blue of any square of 10 by 10 (a letter's edge may be smoothed differently;
   * the color of the paper and the ink may not change).
   */
  async function apart(browser, a, b) {
    const { page } = await device(browser, { signedIn: false });
    return page.evaluate(async (both) => {
      const [x, y] = await Promise.all(both.map(async (data) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
        const pen = c.getContext('2d');
        pen.drawImage(img, 0, 0);
        const { data: px } = pen.getImageData(0, 0, c.width, c.height);
        const sums = new Float64Array(Math.ceil(c.width / 10) * Math.ceil(c.height / 10) * 3);
        for (let i = 0; i < px.length; i += 4) {
          const at = (Math.floor(i / 4 / c.width / 10) * Math.ceil(c.width / 10) + Math.floor(((i / 4) % c.width) / 10)) * 3;
          for (let k = 0; k < 3; k++) sums[at + k] += px[i + k] / 100;
        }
        return sums;
      }));
      if (x.length !== y.length) return 255;
      let most = 0;
      for (let i = 0; i < x.length; i++) most = Math.max(most, Math.abs(x[i] - y[i]));
      return most;
    }, [a, b].map((p) => p.toString('base64')));
  }

  /** Open `url` with the app's own script held back: what is on screen before it runs. */
  async function beforeTheApp(t, url) {
    const { page } = t;
    const html = await (await page.request.get('/', { headers: { accept: 'text/html' } })).text();
    const entries = [...html.matchAll(/<script\b[^>]*type="module"[^>]*>/g)].map((m) => m[0].match(/src="([^"]+)"/)?.[1]).filter(Boolean);
    expect(entries.length, 'the page has a module script to hold back').toBeGreaterThan(0);
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route((u) => entries.some((e) => u.pathname === new URL(e, 'http://x').pathname), async (route) => { await held; await route.continue().catch(() => {}); });
    // Every look the page has had, frame by frame.
    await page.addInitScript(() => {
      window.__looks = [];
      const watch = () => {
        const now = document.documentElement?.classList.contains('dark') ? 'dark' : 'light';
        if (document.body && window.__looks.at(-1) !== now) window.__looks.push(now);
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    });
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.readyState !== 'loading' && window.__looks.length > 0 && [...document.querySelectorAll('link[rel=stylesheet]')].every((l) => l.sheet));
    return release;
  }

  /** The look is right before the app has started, stays right when it has, and was never another one. */
  async function noFlash(browser, { choice = null, computer = 'light', query = '', look }) {
    const t = await device(browser, { computer });
    if (choice) await t.chosenBefore(choice);
    const release = await beforeTheApp(t, chat(query));
    await expect(t.page.locator('#root > *'), 'the app has not started').toHaveCount(0);
    await t.expectLook(look, 'the first thing on screen');
    release();
    await talk(t.page);
    await t.expectLook(look, 'with the app running');
    expect(await t.page.evaluate(() => window.__looks), 'every look this page had').toEqual([look]);
  }

  test('CN-DARK-024 EX-2: no flash: the page is dark before the app has started (Dark was chosen)', { tag: ['@po-2140'] }, async ({ browser }) => noFlash(browser, { choice: 'dark', look: 'dark' }));
  test('CN-DARK-025 EX-3: no flash: the page is dark before the app has started (As my computer, on a dark computer)', { tag: ['@po-2140'] }, async ({ browser }) => noFlash(browser, { choice: 'system', computer: 'dark', look: 'dark' }));
  test('CN-DARK-026 EX-3: no flash: the page is light before the app has started (As my computer, on a light computer)', { tag: ['@po-2140'] }, async ({ browser }) => noFlash(browser, { choice: 'system', look: 'light' }));
  test('CN-DARK-027 EX-7: no flash: the page is dark before the app has started (the address says theme=dark)', { tag: ['@po-2140'] }, async ({ browser }) => noFlash(browser, { query: '&theme=dark', look: 'dark' }));
  test('CN-DARK-028 EX-7: no flash: the page is light before the app has started (the address says theme=light and Dark was chosen)', { tag: ['@po-2140'] }, async ({ browser }) => noFlash(browser, { choice: 'dark', computer: 'dark', query: '&theme=light', look: 'light' }));

  test('CN-DARK-029 EX-3: As my computer changes when the computer does; Light and Dark do not', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser, { computer: 'light' });
    await t.open();
    await t.choose('As my computer');
    await t.expectChosen('As my computer');
    await t.expectLook('light');
    await t.page.emulateMedia({ colorScheme: 'dark' });
    await t.expectLook('dark', 'the computer went dark');
    await t.page.emulateMedia({ colorScheme: 'light' });
    await t.expectLook('light', 'the computer went light');
    await t.choose('Dark');
    await t.expectLook('dark');
    await t.page.emulateMedia({ colorScheme: 'dark' });
    await t.choose('Light');
    await t.expectLook('light', 'Light on a dark computer');
    await t.page.emulateMedia({ colorScheme: 'light' });
    await t.choose('As my computer');
    await t.page.emulateMedia({ colorScheme: 'dark' });
    await t.page.reload();
    await t.expectLook('dark', 'after a reload');
    await t.expectChosen('As my computer');
  });

  test('CN-DARK-030 EX-6: an artifact looks the same in Light and in Dark', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => {
    const pictures = {};
    for (const look of ['light', 'dark']) {
      const t = await device(browser);
      await t.chosenBefore(look);
      for (const key of ['artifact', 'follows']) {
        await t.page.goto(docUrl(w.nest.id, w[key].id));
        const frame = t.page.getByTestId('artifact-preview-frame');
        await expect(frame.contentFrame().getByRole('heading').first()).toBeVisible(LOAD);
        await t.expectLook(look);
        // Its middle: the frame's own border may follow the theme.
        const box = await frame.boundingBox();
        await expect(async () => {
          const shot = () => t.page.screenshot({ clip: { x: box.x + 12, y: box.y + 12, width: 500, height: 200 } });
          const one = await shot();
          expect(one.equals(await shot()), 'it stands still').toBe(true);
          pictures[`${key} ${look}`] = one;
        }).toPass({ timeout: 10_000 });
      }
    }
    for (const [name, body] of Object.entries(pictures)) await testInfo.attach(name, { body, contentType: 'image/png' });
    expect(await apart(browser, pictures['artifact light'], pictures['artifact dark']), 'an artifact without colors of its own').toBeLessThan(EDGE);
    expect(await apart(browser, pictures['follows light'], pictures['follows dark']), 'an artifact that follows the computer still follows the computer, not this choice').toBeLessThan(EDGE);
  });

  test('CN-DARK-031 EX-6: a public page looks the same whatever was chosen on this device', { tag: ['@po-2140'] }, async ({ browser }) => {
    const pictures = [];
    for (const look of ['light', 'dark']) {
      const t = await device(browser, { signedIn: false });
      await t.chosenBefore(look);
      await t.page.goto(w.link);
      await expect(t.page.getByText('Doors open at nine.').first()).toBeVisible(LOAD);
      pictures.push(await t.page.screenshot());
    }
    expect(await apart(browser, ...pictures)).toBeLessThan(EDGE);
  });

  test('CN-DARK-032 EX-7: theme=dark in the chat\'s address holds for that page and is not saved', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser);
    await t.page.goto(chat('&theme=dark'));
    await talk(t.page);
    await t.expectLook('dark');
    await t.page.getByTestId('chat-page').getByRole('button', { name: /garden/ }).first().click();
    await talk(t.page, 'The beans are up');
    await t.expectLook('dark', 'in another channel');
    await t.page.reload();
    await talk(t.page, 'The beans are up');
    await t.expectLook('dark', 'after a reload');
    expect(await stored(t.page), 'what this browser keeps').toBeNull();
    await t.page.goto('/chat?theme=dark');
    await t.expectLook('dark', 'the chat across nests');
    await gardenOf(t.page, w.nest.name);
    await expect(t.page.getByTestId('chat-title')).toContainText('garden', LOAD);
    await t.expectLook('dark', 'the chat across nests, another channel');
    await t.page.reload();
    await expect(t.page.getByTestId('chat-composer').last()).toBeVisible(LOAD);
    await t.expectLook('dark', 'the chat across nests, after a reload');
    await t.open();
    await t.expectLook('light', 'the next page, without it');
    await t.expectChosen('Light');
  });

  test('CN-DARK-033 EX-7: theme=light holds against a chosen Dark, and the choice stays; a value that is neither changes nothing', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser, { computer: 'dark' });
    await t.open();
    await t.choose('Dark');
    await t.page.goto(chat('&theme=light'));
    await talk(t.page);
    await t.expectLook('light');
    // The computer has no say over the address either.
    await t.page.emulateMedia({ colorScheme: 'light' });
    await t.page.emulateMedia({ colorScheme: 'dark' });
    await t.expectLook('light');
    expect(await stored(t.page)).toBe('dark');
    for (const junk of ['&theme=blue', '&theme=', '']) {
      await t.page.goto(chat(junk));
      await talk(t.page);
      await t.expectLook('dark', `with “${junk}”`);
    }
  });

  test('CN-DARK-034 EX-8: a document prints in Dark as it prints in Light, and the page is dark again after', { tag: ['@po-2140'] }, async ({ browser }) => {
    /** The color of every word, and of what is behind it, in the document as it goes to paper. */
    const inks = (page) =>
      page.evaluate(() => {
        const seen = [];
        for (const el of [document.documentElement, document.body, ...document.querySelectorAll('[data-testid="document-page"], [data-testid="document-page"] .ProseMirror, [data-testid="document-page"] .ProseMirror *')]) {
          const s = getComputedStyle(el);
          seen.push(`${el.tagName.toLowerCase()} ${s.color} on ${s.backgroundColor}`);
        }
        return seen;
      });
    const paper = {};
    for (const look of ['light', 'dark']) {
      const t = await device(browser);
      await t.chosenBefore(look);
      await t.page.goto(docUrl(w.nest.id, w.plan.id));
      await plan(t.page);
      await t.expectLook(look);
      // What the browser does when a person prints.
      await t.page.emulateMedia({ media: 'print' });
      await t.page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
      await expect.poll(() => t.lightness(), { message: `the paper, from ${look}`, timeout: 5_000 }).toBeGreaterThan(0.95);
      paper[look] = await inks(t.page);
      await t.page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await t.page.emulateMedia({ media: null });
      await t.expectLook(look, 'after printing');
    }
    expect(paper.light.length, 'words were found').toBeGreaterThan(8);
    expect(paper.dark).toEqual(paper.light);
  });

  test('CN-DARK-035: the measure itself: it finds each kind of fault on a made-up page, and nothing on a good one', { tag: ['@po-2140'] }, async ({ browser }) => {
    const { page } = await device(browser, { signedIn: false });
    const measure = async (body, options = {}) => {
      await page.setContent(`<html style="color-scheme:dark;background:#09090b"><body style="margin:20px;font:16px sans-serif;color:#fafafa">${body}</body></html>`);
      return (await page.evaluate(probePage, options)).found.map((f) => `${f.kind} ${f.what.match(/“(.*)”/)?.[1]}`);
    };
    const field = (edge) => `<input aria-label="Name" style="background:#09090b;color:#fafafa;border:1px solid ${edge};padding:6px">`;
    expect(await measure(`<p>Good words</p>${field('#8a8a94')}<button style="background:#1f1f23;color:#fafafa;border:0">Go</button><p style="color:#333;opacity:.05">not yet</p><button disabled style="color:#333">Off</button>`)).toEqual([]);
    expect(await measure('<p style="color:#52525b">Too dim</p>')).toEqual(['text Too dim']);
    expect(await measure('<div style="opacity:.5"><p style="color:#a1a1aa">Half there</p></div>'), 'opacity counts').toEqual(['text Half there']);
    expect(await measure('<p style="background:#fef3c7;color:#451a03;width:200px">Left light</p>')).toEqual(['light Left light']);
    expect(await measure('<div style="background:linear-gradient(#fff,#eee);width:300px;height:60px;color:#111">Fading</div>'), 'a gradient too').toEqual(['light Fading']);
    expect((await measure(field('#27272a'))).map((l) => l.split(' ')[0])).toEqual(['control']);
    expect(await measure('<div style="background:#fde68a;color:#111;width:200px" id="brand">Ours</div>', { lightIsFine: ['#brand'] })).toEqual([]);
    expect(await measure('<div style="background:#fde68a;color:#fff;width:200px" id="brand">Ours</div>', { lightIsFine: ['#brand'] }), 'its words are still measured').toEqual(['text Ours']);
    const choice = (on, others = '') => `<div role="group">${['Light', 'Dark'].map((n) => `<button aria-pressed="${n === 'Dark'}" style="color:#fafafa;border:0;background:#09090b;font-weight:400;${n === 'Dark' ? on : others}">${n}</button>`).join('')}</div>`;
    expect((await measure(choice('background:#27272a;font-weight:500'))).map((l) => l.split(' ')[0]), 'a chosen one that hardly differs').toEqual(['chosen']);
    expect((await measure(choice('border-bottom:2px solid #8ea3f6', 'border-bottom:2px solid #8a8a94'))).map((l) => l.split(' ')[0]), 'a line under each of them').toEqual(['chosen']);
    for (const mark of ['background:#8ea3f6;color:#111', 'border-bottom:2px solid #8ea3f6', 'box-shadow:inset 0 0 0 1px #8ea3f6', 'font-weight:700', 'text-decoration:underline']) expect(await measure(choice(mark)), mark).toEqual([]);
    expect(await measure('<button style="background:#09090b;color:#fafafa;border:1px solid #27272a">Reply</button>'), 'a button with words is known by them').toEqual([]);
  });

  test('CN-DARK-036 EX-4: what is chosen stands out from the rest in Dark: the open tab in My Work, the look in Your Account', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser);
    await t.chosenBefore('dark');
    const marks = async (within) => {
      const { measured, found } = await t.page.evaluate(probePage, { within });
      expect(measured.chosen, `${within}: a row with one chosen`).toBeGreaterThan(0);
      return readable(found.filter((f) => f.kind === 'chosen'));
    };
    await t.page.goto('/my-work');
    for (const tab of ['Reviews', 'Mentions']) {
      const one = t.page.getByTestId('my-work-tabs').getByRole('tab', { name: tab });
      await one.click(LOAD);
      await expect(one).toHaveAttribute('aria-selected', 'true');
      await t.page.mouse.move(0, 0);
      await t.expectLook('dark');
      expect(await marks('[data-testid="my-work-tabs"]'), `${tab} is open`).toEqual([]);
    }
    await t.open();
    await t.expectChosen('Dark');
    expect(await marks('[data-testid="theme-setting"]')).toEqual([]);
  });

  test('CN-DARK-037 EX-4: a switch that is off does not look like one that is on in Dark, and its knob shows in both', { tag: ['@po-2140'] }, async ({ browser }) => {
    const t = await device(browser);
    await t.chosenBefore('dark');
    await t.page.goto('/');
    await t.page.getByTestId('document-sidebar-all-nests').click(LOAD);
    const archived = t.page.getByTestId('nest-archived-switch');
    await expect(archived).toHaveAttribute('aria-checked', 'false', LOAD);
    await t.expectLook('dark');
    const look = async (on) => {
      if (on) await archived.click();
      await expect(archived).toHaveAttribute('aria-checked', String(on));
      const { switches } = await t.page.evaluate(probePage, {});
      const one = switches.find((s) => s.on === on);
      expect(one, `a switch that is ${on ? 'on' : 'off'}`).toBeTruthy();
      expect(one.apart, `the knob on its track, ${on ? 'on' : 'off'}`).toBeGreaterThanOrEqual(3);
      return one.track;
    };
    const [off, on] = [await look(false), await look(true)];
    expect(contrast(on, off), `the track when on (${on}) against off (${off})`).toBeGreaterThanOrEqual(3);
  });
});

/** Two colors, "#rrggbb" → 1 to 21. */
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
