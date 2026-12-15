/**
 * Public Document Page Object Model
 *
 * Page location: src/nests/publish-render-routes.ts (server-rendered HTML;
 * markdown through src/site/markdown.ts).
 * Route: /p/<slug>, opened by a stranger with no session.
 *
 * The document's approved text sits in the page's <main>.
 */

import logger from '../../helper/logger/logger.js';

class PublicDocumentPage {
  /**
   * @param {import('@playwright/test').Page} page - a page with no session
   */
  constructor(page) {
    this.page = page;
    this.main = page.locator('main');
  }

  /**
   * Open a public link; resolves with the navigation response once the
   * document's body is in the page.
   * @param {string} link - absolute public link (GET /nests/:id/publications)
   * @param {{timeout?: number}} [opts]
   */
  async open(link, opts = {}) {
    logger.info(`Opening public link ${link}`);
    const res = await this.page.goto(link, { waitUntil: 'domcontentloaded', ...opts });
    await this.main.waitFor({ state: 'visible', ...opts });
    return res;
  }

  /**
   * Open a public link and time the server's answer: from the navigation to
   * the response arriving (the server renders the whole page before it
   * answers). Resolves with the response, the milliseconds it took, and the
   * span itself (`startedAt` when the page was asked for, `answeredAt` when
   * its answer arrived; ms since the epoch, as Date.now()).
   * @param {string} link
   * @param {{timeout?: number}} [opts]
   */
  async openTimed(link, opts = {}) {
    logger.info(`Opening public link ${link} (timed)`);
    const startedAt = Date.now();
    const res = await this.page.goto(link, { waitUntil: 'commit', ...opts });
    const answeredAt = Date.now();
    await this.main.waitFor({ state: 'visible', ...opts });
    return { res, ms: answeredAt - startedAt, startedAt, answeredAt };
  }
}

export default PublicDocumentPage;
