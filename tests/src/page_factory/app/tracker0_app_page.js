/**
 * Tracker 0 App Page Object Model
 *
 * Page under test: a view shown as its app inside the document page,
 * /nest/<nestId>?doc=<view id>. The document page embeds the view page
 * (…/view/hosted?mode=app), which embeds the html block's sandboxed frame
 * (…/view/blocks/h/hosted). The frame is the app; its messages go to the view
 * page's write bridge.
 */

import { expect } from '@playwright/test';
import logger from '../../helper/logger/logger.js';

const UI = { timeout: 30_000 };

class Tracker0AppPage {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {string} roleAlias - Optional role alias for logging
   */
  constructor(page, roleAlias = null) {
    this.page = page;
    this.roleAlias = roleAlias;
    this.viewFrame = page.frameLocator('iframe[src*="/view/hosted"]').first();
    this.appFrame = this.viewFrame.frameLocator('iframe[data-cn-block="h"]');
    this.result = this.appFrame.locator('#result');
  }

  docUrl(nestId, nodeId) {
    return `/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`;
  }

  async open(nestId, viewId) {
    logger.info(`[Tracker0AppPage] Opening ${viewId} as the app (${this.roleAlias ?? 'role'})`);
    await this.page.goto(this.docUrl(nestId, viewId));
    await expect(this.rowButton('Fix login')).toBeVisible(UI);
  }

  /** The app's button for the row titled `title`. */
  rowButton(title) {
    return this.appFrame.getByRole('button', { name: title, exact: true });
  }

  /** The app frame as a Frame (for posting without a user gesture). */
  async appFrameHandle() {
    await expect(this.rowButton('Fix login')).toBeVisible(UI);
    const frame = this.page.frames().find((f) => f.url().includes('/view/blocks/h/hosted'));
    if (!frame) throw new Error('app frame not found');
    return frame;
  }

  /** Post a message from the app frame with no user gesture (script, not a click). */
  async postWithoutGesture(message) {
    const frame = await this.appFrameHandle();
    await frame.evaluate((msg) => {
      const tok = JSON.parse(document.getElementById('nest-write-token').textContent);
      parent.postMessage({ ...msg, token: tok }, '*');
    }, message);
  }

  /** The last result message the app received, parsed. */
  async lastResult() {
    await expect(this.result).not.toBeEmpty(UI);
    await expect(this.result).toBeVisible(UI);
    return JSON.parse((await this.result.textContent()) ?? 'null');
  }
}

export default Tracker0AppPage;
