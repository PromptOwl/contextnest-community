/**
 * Static Serving Page Object Model
 *
 * Page location: the built UI the server serves (dist/web3: index.html and
 * the hashed files under /assets), src/app.ts's static routes and SPA
 * fallback, ui/src/App.tsx's shell landmarks, and a nest's home (its name).
 * Routes: / and /nest/<nestId> (navigations get the app shell), /assets/*.
 *
 * Used by the PO-1811 static-serving spec to check the app, a nest deep link
 * and an asset still load once @hono/node-server and hono are upgraded.
 */

import { expect } from '@playwright/test';
import logger from '../../helper/logger/logger.js';

/** The first paint of the app on a loaded server. */
const LOAD = { timeout: 30_000 };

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
}

export default StaticServingPage;
