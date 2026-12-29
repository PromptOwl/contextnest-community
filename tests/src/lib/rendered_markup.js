/**
 * What a reader sees of rendered markdown, and whether any of its script ran.
 *
 * Used by the PO-1811 rendering specs (document_rendering, share_link_rendering)
 * to compare one corpus (tests/src/lib/markdown_corpus.js) across the reader,
 * the Rich editor and the public page, without restating any renderer's HTML.
 *
 * - `summarize(locator)` reads the rendered element: its headings (any level,
 *   since a page may demote the body's title under its own), the own text
 *   of each list item, table cells, code blocks, quotes, links (text and the
 *   href as written), and anything executable (script elements, `on*`
 *   attributes, `javascript:` hrefs).
 * - `armXssProbe(page)` listens for dialogs before the page loads and reads
 *   the corpus's sentinel global afterwards. The corpus's payloads set the
 *   sentinel and call alert(), so a payload that ran shows up in one or both.
 */

import { XSS_SENTINEL } from './markdown_corpus.js';

/**
 * @param {import('@playwright/test').Locator} root - the rendered element
 * @returns {Promise<{headings: string[], items: string[], cells: string[],
 *   code: string[], quotes: string[], links: {text: string, href: string}[],
 *   scripts: number, handlers: string[], scriptHrefs: string[], text: string}>}
 */
export async function summarize(root) {
  return root.evaluate((el) => {
    const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
    const texts = (sel) => [...el.querySelectorAll(sel)].map((e) => clean(e.textContent));
    // A list item's own words, without the nested list under it.
    const ownText = (li) => {
      const copy = li.cloneNode(true);
      copy.querySelectorAll('ul, ol').forEach((n) => n.remove());
      return clean(copy.textContent);
    };
    const handlers = [];
    for (const node of el.querySelectorAll('*')) {
      for (const attr of node.attributes) {
        if (/^on/i.test(attr.name)) handlers.push(`${node.tagName.toLowerCase()}[${attr.name}]`);
      }
    }
    return {
      headings: texts('h1, h2, h3, h4, h5, h6'),
      items: [...el.querySelectorAll('li')].map(ownText),
      cells: texts('th, td'),
      code: [...el.querySelectorAll('pre')].map((e) => e.textContent ?? ''),
      quotes: texts('blockquote'),
      links: [...el.querySelectorAll('a[href]')].map((a) => ({ text: clean(a.textContent), href: a.getAttribute('href') ?? '' })),
      scripts: el.querySelectorAll('script').length,
      handlers,
      scriptHrefs: [...el.querySelectorAll('[href], [src], [action], [formaction]')]
        .flatMap((n) => ['href', 'src', 'action', 'formaction'].map((a) => n.getAttribute(a)))
        .filter((v) => v && /^\s*javascript:/i.test(v)),
      text: el.innerText ?? '',
    };
  });
}

/**
 * Start listening for dialogs on `page` (call before the page loads).
 * @param {import('@playwright/test').Page} page
 */
export function armXssProbe(page) {
  /** @type {string[]} */
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    dialog.dismiss().catch(() => {});
  });
  return {
    dialogs,
    /** The sentinel a payload sets when it runs, or null. */
    async sentinel() {
      return page.evaluate((name) => /** @type {any} */ (window)[name] ?? null, XSS_SENTINEL);
    },
  };
}
