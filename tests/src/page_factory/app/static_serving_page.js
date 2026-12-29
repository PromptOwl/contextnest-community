/**
 * Static Serving Page Object Model
 *
 * Page location: the built UI the server serves (dist/web3: index.html and
 * the hashed files under /assets), src/app.ts's static routes and SPA
 * fallback, ui/src/App.tsx's shell landmarks, and a nest's home (its name).
 * Routes: / and /nest/<nestId> (navigations get the app shell), /assets/*.
 *
 * Used by the PO-1811 static-serving spec to check the app, a nest deep link
 * and an asset still load once @hono/node-server and hono are upgraded, and
 * that a path climbing out of the UI folder serves nothing outside it.
 */

import { expect } from '@playwright/test';
import logger from '../../helper/logger/logger.js';
import { rawGet } from '../../lib/raw_http.js';

/** The first paint of the app on a loaded server. */
const LOAD = { timeout: 30_000 };
/** A request to a shared server can take a while to answer. */
const FETCH = { timeout: 60_000 };

/** How a browser asks for a page (the server answers it with the app shell). */
const NAVIGATION = { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
/** How a script or fetch asks for a file. */
const ASSET = { Accept: '*/*', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' };

/** Paths that climb out of the UI folder, as an attacker writes them. */
const CLIMBS = [
  '/assets/../../package.json',
  '/assets/..%2f..%2fpackage.json',
  '/assets/..%2F..%2Fpackage.json',
  '/assets/%2e%2e/%2e%2e/package.json',
  '/assets/%2e%2e%2f%2e%2e%2fpackage.json',
  '/assets/.%2e/.%2e/package.json',
  '/assets/..%252f..%252fpackage.json',
  '/assets/%252e%252e/%252e%252e/package.json',
  '/assets/..%5c..%5cpackage.json',
  '/assets/..\\..\\package.json',
  '/..%2f..%2fpackage.json',
  '/%2e%2e/%2e%2e/package.json',
  '/assets/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/%2e%2e/etc/passwd',
  '/assets/..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd',
  '/assets/%c0%ae%c0%ae/%c0%ae%c0%ae/package.json',
];

class StaticServingPage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;

    // App shell landmarks (ui/src/App.tsx). The account menu may be mounted
    // twice (narrow and wide layouts), hence first().
    this.userMenuTrigger = page.getByTestId('user-menu-trigger').first();
    // A nest's home: its name, editable by the owner, at the top of the page.
    this.nestName = page.getByRole('main').getByRole('textbox', { name: 'Nest name' });
    // The shell's own hashed scripts (index.html's module script).
    this.assetScripts = page.locator('script[src*="/assets/"]');
  }

  /** Open the app at "/" and wait for the signed-in shell. */
  async openApp() {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}Opening the app at /`);
    const res = await this.page.goto('/');
    await this.userMenuTrigger.waitFor({ state: 'visible', ...LOAD });
    return res;
  }

  /** Open a nest by its deep link and wait for the nest's home to show its name. */
  async openNest(nestId, nestName) {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}Opening the deep link /nest/${nestId}`);
    const res = await this.page.goto(`/nest/${nestId}`);
    await expect(this.nestName).toHaveValue(nestName, LOAD);
    return res;
  }

  /** The path of every hashed script the shell loads. */
  async assetPaths() {
    const srcs = await this.assetScripts.evaluateAll((els) => els.map((e) => e.getAttribute('src') ?? ''));
    return srcs.map((s) => new URL(s, this.page.url()).pathname);
  }

  /** GET one of the shell's files as the signed-in browser. */
  async fetchAsset(assetPath) {
    return this.page.request.get(assetPath, FETCH);
  }

  /**
   * Ask the server at `baseURL` for every path that climbs out of the UI
   * folder, twice: as an asset fetch and as a browser navigation, since the
   * server answers those two differently. Each request is written on a socket
   * byte for byte (tests/src/lib/raw_http.js): a browser would normalize
   * "%2e%2e" away before sending.
   * @param {string} baseURL
   * @returns {Promise<Array<{kind: 'asset' | 'navigation', target: string, status: number, body: string, shell: boolean}>>}
   *   `shell` is true when the answer is the app's index.html.
   */
  async probeClimbs(baseURL) {
    logger.info(`${this.roleAlias ? `[${this.roleAlias}] ` : ''}Sending ${CLIMBS.length * 2} requests that climb out of the UI folder`);
    const answers = [];
    for (const target of CLIMBS) {
      for (const [kind, headers] of [['asset', ASSET], ['navigation', NAVIGATION]]) {
        const { status, body } = await rawGet(baseURL, target, headers);
        answers.push({ kind, target, status, body, shell: status === 200 && body.includes('<div id="root">') });
      }
    }
    return answers;
  }
}

export default StaticServingPage;
