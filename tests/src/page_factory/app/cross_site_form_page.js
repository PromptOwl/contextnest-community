/**
 * Cross-Site Form Page Object Model
 *
 * Page location: none in the product. A page on another site (served by the
 * test through page.route, so no second server is needed) that holds one
 * form posting to the server under test, the way a forged-request attack
 * does. Route: http://attacker.test/po1811-form.html by default.
 *
 * Used by the PO-1811 CSRF spec (tests/features/self-host-security/csrf_form_post.spec.js).
 */

import logger from '../../helper/logger/logger.js';

/** Escape text for an HTML attribute value. */
const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

class CrossSiteFormPage {
  /**
   * @param {import('@playwright/test').Page} page - the signed-in person's page
   * @param {string} [origin] - the other site's origin
   */
  constructor(page, origin = 'http://attacker.test') {
    this.page = page;
    this.origin = origin;
    this.url = `${origin}/po1811-form.html`;
    this.submitButton = page.getByRole('button', { name: 'See the offer', exact: true });
  }

  /**
   * Serve the other site's page with one form.
   * @param {{action: string, enctype: string, fields: Array<[string, string]>}} form
   */
  async serve({ action, enctype, fields }) {
    const inputs = fields.map(([name, value]) => `<input type="hidden" name="${attr(name)}" value="${attr(value)}">`).join('');
    const body = `<!doctype html><html><head><title>An offer</title></head><body>
<form method="POST" action="${attr(action)}" enctype="${attr(enctype)}">${inputs}<button type="submit">See the offer</button></form>
</body></html>`;
    // Only the page itself is served by the test; the form's POST goes to the real server.
    await this.page.unroute(this.url).catch(() => {});
    await this.page.route(this.url, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body }));
  }

  /** Open the other site's page. */
  async open() {
    logger.info(`Opening the cross-site page ${this.url}`);
    await this.page.goto(this.url);
    await this.submitButton.waitFor({ state: 'visible' });
  }
}

export default CrossSiteFormPage;
