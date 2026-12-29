/**
 * Dark theme, EX-4: every screen can be read in Dark, and nothing light is left.
 *
 * One test per part of the web app. Each opens its screens one after another
 * (tests/src/lib/dark_screens.js has the list, with a name for each), measures
 * what is on screen (tests/src/lib/contrast_probe.js: text 4.5, controls and the
 * mark of what is chosen 3, no light areas) and goes on to the next, so one run lists everything there is
 * to fix, by screen. A screen that cannot be opened is on the list too.
 *
 * What failed is in the test's message, and as files next to the report:
 * tests/test-results/dark-sweep/<screen>.png and .txt.
 *
 *   npx playwright test --project=dark-theme -g "Chat"
 *
 * Dark is chosen as a person's earlier choice on this device (the stored
 * value); choosing it is dark_theme.spec.js. While nothing puts Dark on the
 * page, the test says so once per part and puts the class on itself, so the
 * list is there from the first day.
 */

import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { trackNetwork } from '../../src/lib/network_quiet.js';
import { probePage, readable, SWATCHES } from '../../src/lib/contrast_probe.js';
import { RAIL, SCREENS, arrangeWorld, openScreen, readUnread, serveUnread } from '../../src/lib/dark_screens.js';
import ThemePage from '../../src/page_factory/app/theme_page.js';

const OUT = 'tests/test-results/dark-sweep';
const LINES = 40;
/** As tall as a page needs to be measured whole, as wide as a laptop. */
const WINDOW = { width: 1440, height: 1800 };

// The sweep keeps its own picture of each screen; Playwright's own would be one of every page it opened.
test.use({ screenshot: 'off', trace: 'off' });

test.describe('Dark theme: every screen', { tag: ['@regression', '@area-agent-team-stream-and-chat', '@area-boards-and-tasks', '@area-content-documents-tables-and-views', '@area-first-run-and-self-host'] }, () => {
  // The parts at the same time; each worker arranges nests of its own.
  test.describe.configure({ mode: 'parallel' });
  test.skip(!samples.primary_user || !samples.secondary_user, 'primary_user and secondary_user must be configured. See tests/env.template.');

  let w = null;

  test.beforeAll(async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(180_000);
    w = await arrangeWorld(primary_user, secondary_user, commonFunction);
    w.unread = await readUnread(w.api, [w.fernhill.id, w.juniper.id]);
  });

  test.afterAll(async () => {
    await w?.api.deleteCreatedNests().catch(() => {});
  });

  /** Every screen of one part: open, measure, list. */
  async function sweep(group, browser, testInfo) {
    const screens = SCREENS[group];
    test.setTimeout(30_000 + screens.length * 25_000);
    const problems = [];
    let forced = false;
    for (const screen of screens) {
      if (screen.needs && !screen.needs(w)) continue;
      await test.step(screen.name, async () => {
        const context = await browser.newContext({
          viewport: { ...WINDOW, width: screen.width ?? WINDOW.width },
          reducedMotion: 'reduce',
          ...(screen.as === 'nobody' ? {} : { storageState: samples[screen.as ?? 'primary_user'].path }),
        });
        const file = path.join(OUT, screen.name.replace(/[^\w]+/g, '-').toLowerCase());
        fs.mkdirSync(OUT, { recursive: true });
        fs.rmSync(`${file}.txt`, { force: true });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(20_000);
          if (!screen.as) await serveUnread(page, w.unread);
          const theme = new ThemePage(page);
          await theme.chosenBefore('dark');
          const network = trackNetwork(page);
          await openScreen(page, screen, w, () => network.quiet({ quietMs: 250 }));
          if (!(await theme.isDark())) {
            forced = true;
            await theme.force();
          }
          const { measured, found } = await steady(page, { ...screen.probe, ignore: [...SWATCHES, ...(screen.probe?.ignore ?? [RAIL])] });
          await page.screenshot({ path: `${file}.png` });
          const lines = readable(found);
          // A page that measured nothing did not pass; it was not looked at.
          if (!measured.text) lines.unshift('nothing to read was found on the screen: it was not measured');
          if (lines.length) {
            fs.writeFileSync(`${file}.txt`, lines.join('\n') + '\n');
            problems.push({ name: screen.name, lines });
          }
        } catch (err) {
          problems.push({ name: screen.name, lines: [`could not be opened: ${String(err.message).split('\n')[0]}`] });
        } finally {
          await context.close();
        }
      });
    }
    const list = problems.map((p) => [`${p.name}: ${p.lines.length} to fix`, ...p.lines.slice(0, LINES).map((l) => `    ${l}`), ...(p.lines.length > LINES ? [`    … and ${p.lines.length - LINES} more, in the screen's .txt`] : [])].join('\n')).join('\n\n');
    if (list) await testInfo.attach('to-fix.txt', { body: list, contentType: 'text/plain' });
    expect.soft(forced, 'Dark was chosen on this device, and the page is not dark (<html> has no class "dark"); measured with the class put on by the test').toBe(false);
    if (problems.length) throw new Error(`${problems.length} of ${screens.length} screens are not right in Dark\n\n${list}\n`);
  }

  test('CN-DARK-001 EX-4 Sign in: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Sign in', browser, testInfo));
  test('CN-DARK-002 EX-4 Chat: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Chat', browser, testInfo));
  test('CN-DARK-003 EX-4 Home: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Home', browser, testInfo));
  test('CN-DARK-004 EX-4 Documents: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Documents', browser, testInfo));
  test('CN-DARK-005 EX-4 Boards: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Boards', browser, testInfo));
  test('CN-DARK-006 EX-4 A nest: Stream, Setup and people: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('A nest: Stream, Setup and people', browser, testInfo));
  test('CN-DARK-007 EX-4 My work: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('My work', browser, testInfo));
  test('CN-DARK-008 EX-5 The rail and a color of your own: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('The rail and a color of your own', browser, testInfo));
  test('CN-DARK-009 EX-4 Settings: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Settings', browser, testInfo));
  test('CN-DARK-010 EX-4 Control room: in Dark every text and control can be read, and nothing is light', { tag: ['@po-2140'] }, async ({ browser }, testInfo) => sweep('Control room', browser, testInfo));
});

/** Measure until two measures in a row agree: a late image or list does not decide the result. */
async function steady(page, options) {
  let last = null;
  for (let i = 0; ; i++) {
    const now = await page.evaluate(probePage, options);
    const same = last && JSON.stringify(last.found) === JSON.stringify(now.found);
    if (same || i === 8) return now;
    last = now;
    await page.waitForTimeout(100);
  }
}
