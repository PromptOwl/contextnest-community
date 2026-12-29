/**
 * Theme Page Object Model: Light, Dark, As my computer
 *
 * Page location: ui/src/pages/app/account/page.tsx, the row "Appearance" (route
 * /account, from the account menu). What it does to the page is on every page:
 * the class "dark" on <html>, which Tailwind's `dark:` styles and the color
 * tokens in ui/src/index.css follow.
 */

import { expect } from '@playwright/test';

const LOAD = { timeout: 30_000 };
/** Where this browser keeps the choice (THEME_KEY, ui/src/lib/theme.ts). */
export const THEME_KEY = 'cn.theme';
export const CHOICES = ['Light', 'Dark', 'As my computer'];

class ThemePage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    this.page = page;
    this.account = page.getByTestId('account-page');
    this.row = page.getByTestId('theme-setting');
    this.group = this.row.getByRole('group', { name: 'Appearance' }).or(this.row.getByRole('radiogroup', { name: 'Appearance' }));
  }

  // ── The setting ─────────────────────────────────────────────────────────

  async open() {
    await this.page.goto('/account');
    await expect(this.account).toBeVisible(LOAD);
  }

  choice(label) {
    return this.group.getByRole('button', { name: label, exact: true }).or(this.group.getByRole('radio', { name: label, exact: true }));
  }

  async choose(label) {
    await this.choice(label).click({ timeout: 5_000 });
  }

  /** `label` is the one that is chosen, and the only one. */
  async expectChosen(label) {
    for (const each of CHOICES) {
      await expect
        .poll(() => this.choice(each).evaluate((el) => (el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked') ?? String(!!el.checked)) === 'true', null, { timeout: 5_000 }), { message: `“${each}” is ${each === label ? '' : 'not '}the chosen one` })
        .toBe(each === label);
    }
  }

  // ── The page ────────────────────────────────────────────────────────────

  /** Before the page loads: an earlier choice on this device ("light", "dark", "system", or anything). */
  async chosenBefore(value) {
    await this.page.addInitScript(([key, v]) => { try { localStorage.setItem(key, v); } catch { /* a page without storage */ } }, [THEME_KEY, value]);
  }

  async isDark() {
    return this.page.evaluate(() => document.documentElement.classList.contains('dark'));
  }

  async force() {
    await this.page.evaluate(() => document.documentElement.classList.add('dark'));
  }

  /** How light the page itself is, 0 to 1, by the color behind everything. */
  async lightness() {
    return this.page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const pen = canvas.getContext('2d');
      pen.fillStyle = '#fff';
      pen.fillRect(0, 0, 1, 1);
      for (const el of [document.documentElement, document.body, document.querySelector('#root > *')]) {
        if (!el) continue;
        pen.fillStyle = getComputedStyle(el).backgroundColor;
        pen.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
      return (r + g + b) / 3 / 255;
    });
  }

  /** The page is dark (or light): what one sees, and the class the styles follow. */
  async expectLook(look, message = `the page is ${look}`) {
    await expect.poll(() => this.isDark(), { message: `${message}: <html class="dark">`, timeout: 5_000 }).toBe(look === 'dark');
    await expect.poll(() => this.lightness(), { message: `${message}: the color behind the page`, timeout: 5_000 })[look === 'dark' ? 'toBeLessThan' : 'toBeGreaterThan'](look === 'dark' ? 0.25 : 0.9);
    // The browser's own scroll bars and controls follow too.
    if (look === 'dark') expect(await this.page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), `${message}: color-scheme`).toContain('dark');
  }
}

export default ThemePage;
