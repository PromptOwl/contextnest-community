/**
 * Files on a chat message (PO-2017): EX-1, EX-3 and EX-5 as Dana sees them.
 * EX-5 (added by the user on 2026-12-30): given a message has a file, when a
 * member clicks it, then a preview dialog opens over the chat and no new tab opens.
 *
 * Page under test: the nest chat page (ui/src/components/chat), route
 * /nest/<id>/chat. The access table, EX-2, EX-4 and the server's half of EX-3
 * are API tests: test/chat-attachments.test.ts.
 *
 * Conventions
 * -----------
 * - primary_user is Priya (owns the nest); secondary_user is Dana, added with
 *   READ access: a reader may post in chat, so a reader may attach a file.
 * - One AUTO_ nest and one channel per test, arranged over REST.
 * - With team chat off on the server under test the suite skips;
 *   CN_EXPECT_TEAM_CHAT=1 (the PR build and the local run) fails instead. A
 *   deployed server whose messages have no `attachments` yet skips too.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { markDeleted } from '../../src/lib/entity_registry.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;
const EXPECTED = process.env.CN_EXPECT_TEAM_CHAT === '1';
const WRITE = 20_000;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');

/** A one-page PDF a viewer can draw: "Quarterly brief". */
const PDF = (() => {
  const text = 'BT /F1 24 Tf 40 100 Td (Quarterly brief) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${out}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
})();

test.describe('Chat: files on a message', { tag: ['@regression', '@area-agent-team-stream-and-chat'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must be configured. See tests/env.template.');

  /** @type {{ nestId: string } | null} */
  let seeded = null;
  let skipReason = null;

  test.beforeAll(async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(180_000);
    await primary_user.initialize();
    await secondary_user.initialize();
    const api = primary_user.chatApi;
    const nest = await api.createNest(commonFunction.generateEntityName('chat-files'), 'Chat attachments suite (safe to delete)');
    seeded = { nestId: nest.id };
    if (!(await api.chatOn(nest.id))) {
      skipReason = 'Team chat is off on the server under test (TEAM_CHAT_ENABLED).';
      if (EXPECTED) throw new Error(skipReason);
      return;
    }
    const share = await api.grant(nest.id, secondaryRole.email, 'read');
    expect(share.ok, `share: HTTP ${share.status}`).toBe(true);
    for (const name of ['ops', 'design', 'drafts', 'pictures', 'papers', 'clips']) await api.ensureChannel(nest.id, name);
    await api.post(nest.id, 'ops', 'Post the chart here please');
    const [first] = (await api.timeline(nest.id, 'ops')).posts;
    if (!EXPECTED && !Array.isArray(first.attachments)) skipReason = 'The server under test has no chat attachments yet (PO-2017).';
  });

  /** The channel's posts, without the nest agent's opening message. `api` is the running
   *  test's own role: a role from beforeAll has a closed page by then. */
  const posts = async (api, channel) => (await api.timeline(seeded.nestId, channel)).posts.filter((p) => !p.nest_agent);

  test.afterAll(async ({ primary_user }) => {
    if (!seeded) return;
    await primary_user.initialize();
    const res = await primary_user.chatApi.deleteNest(seeded.nestId);
    expect(res.ok, `delete the suite's nest: HTTP ${res.status}`).toBe(true);
    markDeleted('nests', seeded.nestId);
  });

  test.beforeEach(() => {
    test.skip(!!skipReason, skipReason ?? '');
  });

  test('CN-CHATFILE-001 EX-1 Dana, with read access, attaches a PNG and sends: #ops shows it under the message', { tag: ['@po-2017'] }, async ({ primary_user, secondary_user }) => {
    await primary_user.initialize();
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'ops');
    await expect(chat.composerInput).toBeVisible();
    await expect(chat.attachButton).toBeVisible();

    await chat.attach({ name: 'chart.png', mimeType: 'image/png', buffer: PNG });
    await expect(chat.attachChips).toHaveCount(1);
    await expect(chat.attachChips).toContainText('chart.png');
    await chat.composerInput.fill("Today's numbers");
    await expect(chat.sendButton).toBeEnabled({ timeout: WRITE });
    await chat.sendButton.click();

    await expect(chat.postByText("Today's numbers")).toHaveCount(1, { timeout: WRITE });
    await expect(chat.attachChips).toHaveCount(0);
    await expect(chat.composerInput).toHaveValue('');

    // Stored on that message.
    const stored = async () => (await posts(primary_user.chatApi, 'ops')).find((p) => p.body === "Today's numbers");
    await expect.poll(async () => (await stored())?.attachments?.map((a) => [a.name, a.type, a.size]), { timeout: WRITE }).toEqual([['chart.png', 'image/png', PNG.length]]);
    const { id } = await stored();

    // Under the message, as a picture that loads, for Dana and for Priya.
    for (const role of [secondary_user, primary_user]) {
      const page = role.chatPage;
      await page.openChannel(seeded.nestId, 'ops');
      await expect(page.post(id)).toBeVisible();
      await expect(page.sentAttachments).toHaveCount(1);
      await expect(page.sentAttachments).toBeVisible();
      expect(await page.isUnderPost(id, page.sentAttachments)).toBe(true);
      const picture = page.sentAttachments.locator('img');
      await expect(picture).toBeVisible();
      await expect.poll(() => picture.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
    }
  });

  test('CN-CHATFILE-002 EX-3 an SVG or a file over the limit is refused with the reason, and the typed text stays', { tag: ['@po-2017'] }, async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'design');
    await expect(chat.composerInput).toBeVisible();
    await expect(chat.attachButton).toBeVisible();
    await chat.composerInput.fill('Here is the new logo');

    for (const [file, reason] of [
      [{ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: SVG }, /svg/i],
      [{ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]) }, /10 MB/i],
    ]) {
      await chat.attach(file);
      await expect(chat.attachError).toBeVisible({ timeout: WRITE });
      await expect(chat.attachError).toContainText(reason);
      await expect(chat.attachError).toHaveAttribute('role', 'alert');
      await expect(chat.composerInput).toHaveValue('Here is the new logo');
      await expect(chat.attachChips).toHaveCount(0);
    }
    expect(await posts(secondary_user.chatApi, 'design')).toEqual([]);

    // The text is still there to send, without the refused files.
    await expect(chat.sendButton).toBeEnabled();
    await chat.sendButton.click();
    await expect(chat.postByText('Here is the new logo')).toHaveCount(1, { timeout: WRITE });
    await expect.poll(async () => (await posts(secondary_user.chatApi, 'design')).map((p) => [p.body, p.attachments])).toEqual([['Here is the new logo', []]]);
  });

  test('CN-CHATFILE-003 Remove takes a file off the message: only the other one is sent', { tag: ['@po-2017'] }, async ({ secondary_user }) => {
    await secondary_user.initialize();
    const chat = secondary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'drafts');
    await expect(chat.attachButton).toBeVisible();
    await chat.attach([
      { name: 'wrong.png', mimeType: 'image/png', buffer: PNG },
      { name: 'right.png', mimeType: 'image/png', buffer: PNG },
    ]);
    await expect(chat.attachChips).toHaveCount(2);
    // Both are uploaded, so the removed one could be sent.
    await expect(chat.sendButton).toBeEnabled({ timeout: WRITE });

    await chat.removeAttachment('wrong.png');
    await expect(chat.attachChips).toHaveCount(1);
    await expect(chat.attachChips).toContainText('right.png');
    await chat.composerInput.fill('The right one');
    await chat.sendButton.click();

    await expect(chat.postByText('The right one')).toHaveCount(1, { timeout: WRITE });
    await expect.poll(async () => (await posts(secondary_user.chatApi, 'drafts')).map((p) => [p.body, p.attachments.map((a) => a.name)])).toEqual([['The right one', ['right.png']]]);
    await expect(chat.sentAttachments).toHaveCount(1);
  });

  /** Send `file` in `channel`, then open and close its preview both ways. */
  async function checkPreview(role, { channel, file, element }) {
    const page = role.page;
    const chat = role.chatPage;
    await chat.openChannel(seeded.nestId, channel);
    await chat.attach(file);
    await expect(chat.sendButton).toBeEnabled({ timeout: WRITE });
    await chat.sendButton.click();
    await expect(chat.sentAttachments).toHaveCount(1, { timeout: WRITE });
    const [stored] = (await posts(role.chatApi, channel))[0].attachments;
    const address = new RegExp(`/chat/attachments/${stored.id}$`);

    const open = chat.previewButton(file.name);
    await expect(open).toHaveCount(1);
    await expect(chat.sentAttachments.getByRole('button')).toHaveCount(1);
    if (element === 'img') await expect(open.locator('img')).toBeVisible();

    const opened = [];
    page.context().on('page', (p) => opened.push(p.url()));
    const url = page.url();

    for (const close of ['Escape', 'Close']) {
      await page.setViewportSize({ width: close === 'Escape' ? 1280 : 390, height: 900 });
      await open.click();
      await expect(chat.preview).toBeVisible();
      await expect(chat.preview).toHaveAttribute('role', 'dialog');
      await expect(chat.preview).toContainText(file.name);
      const shown = chat.preview.locator(element);
      await expect(shown).toBeVisible();
      await expect(shown).toHaveAttribute('src', address);
      if (element === 'img') await expect.poll(() => shown.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
      await expect(chat.previewDownload).toBeVisible();
      await expect(chat.previewDownload).toHaveAttribute('href', address);
      await expect(chat.previewDownload).toHaveAttribute('download');
      // EX-6 / EX-7: metadata stays left, actions stay right, even on a phone.
      await expect(chat.previewTitle).toHaveText(file.name);
      await expect(chat.previewSize).toContainText(/\d/);
      const [dialog, title, size, download, dismiss] = await Promise.all(
        [chat.preview, chat.previewTitle, chat.previewSize, chat.previewDownload, chat.previewClose].map((locator) => locator.boundingBox()),
      );
      expect(title.x + title.width).toBeLessThanOrEqual(download.x);
      expect(size.x + size.width).toBeLessThanOrEqual(download.x);
      expect(download.x + download.width).toBeLessThanOrEqual(dismiss.x);
      expect(dismiss.x - download.x - download.width).toBeLessThanOrEqual(12);
      expect(dismiss.x + dismiss.width).toBeLessThanOrEqual(dialog.x + dialog.width);
      expect(dialog.x + dialog.width - dismiss.x - dismiss.width).toBeLessThanOrEqual(20);
      expect(Math.abs(download.y + download.height / 2 - dismiss.y - dismiss.height / 2)).toBeLessThan(2);

      if (close === 'Escape') await page.keyboard.press('Escape');
      else await chat.previewClose.click();
      await expect(chat.preview).toHaveCount(0);
      // Still on the same channel, with the message in view.
      expect(page.url()).toBe(url);
      await expect(open).toBeVisible();
    }
    expect(opened, 'pages opened by the clicks').toEqual([]);
  }

  test('CN-CHATFILE-004 EX-5 a click on a sent image opens a preview dialog over the chat, and no new tab opens', { tag: ['@po-2017'] }, async ({ secondary_user }) => {
    await secondary_user.initialize();
    await checkPreview(secondary_user, { channel: 'pictures', file: { name: 'a-long-photo-name-that-must-not-push-the-preview-actions-offscreen.png', mimeType: 'image/png', buffer: PNG }, element: 'img' });
  });

  test('CN-CHATFILE-005 EX-5 a click on a sent PDF opens a preview dialog over the chat, and no new tab opens', { tag: ['@po-2017'] }, async ({ secondary_user }) => {
    await secondary_user.initialize();
    await checkPreview(secondary_user, { channel: 'papers', file: { name: 'brief.pdf', mimeType: 'application/pdf', buffer: PDF }, element: 'iframe' });
  });

  test('CN-CHATFILE-006 EX-6 video preview keeps file details left and Download then Close right', { tag: ['@po-2017'] }, async ({ secondary_user }) => {
    await secondary_user.initialize();
    // Only the header layout is under test, not codec support or playback.
    await checkPreview(secondary_user, { channel: 'clips', file: { name: 'clip.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(64) }, element: 'video' });
  });
});
