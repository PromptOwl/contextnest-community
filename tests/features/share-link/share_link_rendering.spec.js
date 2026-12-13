/**
 * Public link rendering (PO-1811) — CN-SHARE-009, CN-SHARE-010
 *
 * Under test: the public page a document's link opens (`/p/<slug>`,
 * src/nests/publish-render-routes.ts), whose markdown goes through
 * src/site/markdown.ts (markdown-it, raw HTML off, linkify on).
 *
 * PO-1811 upgrades markdown-it and linkify-it. A stranger who opens the link
 * sees the document formatted, its links go where they say and none of its
 * script runs (EX-4). A document of the inputs that made linkify-it
 * super-linear opens in the limit, and the server keeps answering everyone
 * else while it renders (EX-5): today a long "mailto:" run holds the event
 * loop for seconds, so CN-SHARE-010 fails before the upgrade.
 *
 * Conventions
 * -----------
 * - primary_user owns every nest. Each test creates its own AUTO_ nest, seeds
 *   the document and publishes it over REST (POST /nests/:id/publications);
 *   the link is read back from GET /nests/:id/publications. Nests are deleted
 *   after each test, and their links with them.
 * - The public page is opened in a fresh browser context with no session, the
 *   way a stranger opens it.
 * - /health is polled from the test process, outside the browser, as any
 *   other client of the server would.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import PublicDocumentPage from '../../src/page_factory/app/public_document_page.js';
import { EX4_DOCUMENT, EX4_VISIBLE, EX5_DOCUMENT, EX5_CASES } from '../../src/lib/markdown_corpus.js';
import { summarize, armXssProbe } from '../../src/lib/rendered_markup.js';

const primaryRole = samples.primary_user ?? null;

/** A write (publish) may take a few seconds on a deployed server. */
const WRITE = { timeout: 30_000 };

/**
 * EX-5 limits. The server renders the whole page before it answers, so the
 * time to its answer is the render. After the upgrade that is about 0.2 s
 * (the "mailto:" run in 52 ms, the other three in about 130 ms), and the
 * event loop is never held longer than that. Each limit keeps a 10x margin
 * over it; today the run alone holds the loop for about 6 s. (Laying out
 * 700 KB of text in the browser adds about 0.6 s whatever the server does,
 * so the time until the whole document shows is not what is limited.)
 */
const PAGE_LIMIT_MS = 2_000;
const HEALTH_LIMIT_MS = 2_000;
/** How often /health is asked while the page loads (a sampling period, not a wait). */
const HEALTH_EVERY_MS = 50;

test.describe('Public link rendering', { tag: ['@regression', '@area-public-links-and-reader', '@journey-invited-member', '@journey-nest-owner'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /** An owner's AUTO_ nest with one document holding `content`, published. */
  async function publishedDocument(role, commonFunction, suffix, title, content) {
    await role.initialize();
    const api = role.newDocumentApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), 'Public link rendering suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    const doc = await api.createDocument(nest.id, { title, content });
    await api.expectOk('POST', `/nests/${nest.id}/publications`, { node_id: doc.id });
    // Stored: one public link to this document.
    const links = (await api.expectOk('GET', `/nests/${nest.id}/publications`)).publishes ?? [];
    expect(links, 'the nest has one public link').toHaveLength(1);
    expect(links[0].access_mode).toBe('public');
    return { api, nest, doc, link: links[0].link };
  }

  /** A page with no session or cookies. */
  async function asStranger(browser) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    cleanups.push(() => context.close());
    return context.newPage();
  }

  test('CN-SHARE-009 EX-4 the document on its public link renders formatted, links work, no script runs', { tag: ['@po-1811'] }, async ({
    primary_user,
    commonFunction,
    browser,
  }) => {
    // Given a published document holding headings, lists, a table, code, links and three script payloads.
    const title = 'PO1811 public rendering';
    const { link } = await publishedDocument(primary_user, commonFunction, 'po1811-public', title, EX4_DOCUMENT);
    const stranger = await asStranger(browser);
    const probe = armXssProbe(stranger);
    const pub = new PublicDocumentPage(stranger);

    // When a stranger opens its public link.
    const res = await pub.open(link, WRITE);
    expect(res?.status(), 'the public page answers').toBe(200);
    await expect(pub.main).toContainText(EX4_VISIBLE.lastLine, WRITE);

    // Then it is formatted.
    const seen = await summarize(pub.main);
    for (const heading of [EX4_VISIBLE.heading, ...EX4_VISIBLE.subheadings]) {
      expect(seen.headings, `the heading "${heading}"`).toContain(heading);
    }
    for (const item of EX4_VISIBLE.listItems) expect(seen.items, `the list item "${item}"`).toContain(item);
    for (const cell of EX4_VISIBLE.tableCells) expect(seen.cells, `the table cell "${cell}"`).toContain(cell);
    expect(seen.code.join('\n'), 'the code block').toContain(EX4_VISIBLE.code);
    expect(seen.quotes, 'the quote').toContain('Quoted guidance stays a quote.');

    // And its links work: the bare URL links to itself, the mailto link keeps its address.
    expect(seen.links, 'the bare URL is a link').toContainEqual({ text: EX4_VISIBLE.bareUrl, href: EX4_VISIBLE.bareUrl });
    expect(seen.links, 'the mailto link').toContainEqual({ text: EX4_VISIBLE.mailtoText, href: EX4_VISIBLE.mailtoHref });

    // And no script runs: nothing executable in the page, no dialog, no sentinel.
    expect(seen.scripts, 'script elements in the document body').toBe(0);
    expect(seen.handlers, 'event-handler attributes').toEqual([]);
    expect(seen.scriptHrefs, 'javascript: links').toEqual([]);
    expect(seen.links.map((l) => l.text), 'the javascript: link is not a link').not.toContain('Click here');
    expect(probe.dialogs, 'dialogs opened by the document').toEqual([]);
    expect(await probe.sentinel(), 'the sentinel a payload sets').toBeNull();
  });

  test('CN-SHARE-010 EX-5 a public link to the pathological document loads within the limit and /health keeps answering', { tag: ['@po-1811'] }, async ({
    primary_user,
    commonFunction,
    browser,
  }) => {
    test.setTimeout(3 * 60_000);
    // Given a published document of the inputs that made linkify-it super-linear.
    const { link } = await publishedDocument(primary_user, commonFunction, 'po1811-slow-public', 'PO1811 pathological input', EX5_DOCUMENT);
    const health = new URL('/health', test.info().project.use.baseURL).href;
    const stranger = await asStranger(browser);
    const pub = new PublicDocumentPage(stranger);

    // While a stranger opens the link, another client keeps asking /health.
    /** @type {{ms: number, status: number}[]} */
    const waits = [];
    let loading = true;
    const poller = (async () => {
      while (loading) {
        const started = Date.now();
        const status = await fetch(health).then((r) => r.status, () => 0);
        waits.push({ ms: Date.now() - started, status });
        await new Promise((resolve) => setTimeout(resolve, HEALTH_EVERY_MS));
      }
    })();

    // When the stranger opens the public link.
    let res;
    let pageMs;
    try {
      ({ res, ms: pageMs } = await pub.openTimed(link, { timeout: 60_000 }));
      await expect(pub.main).toContainText('Last readable line.', { timeout: 60_000 });
    } finally {
      loading = false;
      await poller;
    }

    // Then the page loads within the limit, whole.
    expect(res?.status(), 'the public page answers').toBe(200);
    expect(pageMs, `the public page took ${pageMs} ms to answer (limit ${PAGE_LIMIT_MS} ms)`).toBeLessThan(PAGE_LIMIT_MS);
    await expect(pub.main).toContainText('First readable line.');

    // And /health kept answering while it rendered.
    const slowest = Math.max(...waits.map((w) => w.ms));
    expect(waits.length, '/health was asked while the page loaded').toBeGreaterThan(0);
    expect(slowest, `/health took up to ${slowest} ms while the page rendered (limit ${HEALTH_LIMIT_MS} ms); waits: ${waits.map((w) => w.ms).join(', ')}`).toBeLessThan(HEALTH_LIMIT_MS);
    expect(waits.filter((w) => w.status !== 200), '/health answers other than 200').toEqual([]);

    // And the "mailto:" run is shown as text, not turned into links.
    const seen = await summarize(pub.main);
    expect(seen.links.filter((l) => l.href.startsWith('mailto:')), 'links made from the "mailto:" run').toEqual([]);
    expect(seen.text).toContain(EX5_CASES['mailto-run'].slice(0, 70));
  });
});
