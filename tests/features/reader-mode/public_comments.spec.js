/**
 * Public reader comments (PO-26) — CN-READER-007, CN-READER-008
 *
 * The Discussion section of the in-app docs reader (ReaderDiscussion.tsx) and
 * My Work → Reader comments (ReaderCommentRows.tsx).
 *
 * primary_user owns each nest; secondary_user reaches it only because it is
 * Public. A signed-out visitor is normally sent to the docs site, which has no
 * Discussion; `app=1` keeps them in the app.
 */
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };
const DOC_BODY = 'Public docs page for comment testing.';

test.describe('Public reader comments', { tag: ['@regression', '@area-public-links-and-reader', '@journey-invited-member', '@journey-nest-owner'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');
  test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /** A Public nest in Reader mode with one published page, and its two people signed in. */
  async function setUp(owner, reader, commonFunction, publicComments) {
    await owner.initialize();
    await reader.initialize();
    const ownerApi = owner.readerModeApi;
    const readerApi = reader.readerModeApi;
    test.skip(!(await ownerApi.canCreateNests()), 'This account may not create nests here.');
    test.skip(await readerApi.isServerAdmin(), 'secondary_user is a server admin on this server, so never a public reader.');

    const nest = await ownerApi.createNest(commonFunction.generateEntityName('reader-comments'), 'Reader comments suite (safe to delete)');
    cleanups.push(() => ownerApi.deleteCreatedNests());
    cleanups.push(() => ownerApi.settleNotificationsFor(nest.id));
    const doc = await ownerApi.createDoc(nest.id, { title: 'Welcome', content: `# Welcome\n\n${DOC_BODY}\n` });
    await ownerApi.setVisibility(nest.id, 'public');
    const saved = await ownerApi.expectOk('PATCH', `/nests/${nest.id}/reader-mode`, { enabled: true, public_comments: publicComments });
    expect(saved.public_comments).toBe(publicComments);
    return { ownerApi, readerApi, nest, doc, notes: `/nests/${nest.id}/nodes/${doc.id}/annotations`, path: `/nest/${nest.id}?doc=${encodeURIComponent(doc.id)}` };
  }

  /** Open the page in the docs reader, and its Discussion section. */
  async function openReader(page, path) {
    await page.goto(path);
    await expect(page.getByText(DOC_BODY)).toBeVisible(WRITE);
    return page.getByRole('region', { name: 'Discussion' });
  }

  test('CN-READER-007 off: a public reader gets no Discussion and their comments are refused', { tag: ['@po-26'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    const { readerApi, nest, doc, notes, path } = await setUp(primary_user, secondary_user, commonFunction, 'off');

    const loaded = secondary_user.page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/annotations'));
    const discussion = await openReader(secondary_user.page, path);
    // The section decides whether to show from this answer.
    expect((await (await loaded).json()).public_comments).toBe('off');
    await expect(discussion).toHaveCount(0);

    expect((await readerApi.request('POST', notes, { body: 'Refused' })).status).toBe(403);
    expect((await readerApi.request('POST', `/nests/${nest.id}/nodes/${doc.id}/comments`, { body: 'Refused' })).status).toBe(403);
    expect((await readerApi.request('GET', `/nests/${nest.id}/mentionable`)).status).toBe(403);
  });

  test('CN-READER-008 on: a reader comment waits for the owner, who approves it in My Work, and shows a name but no email', { tag: ['@po-26'] }, async ({ primary_user, secondary_user, commonFunction, browser }) => {
    const { readerApi, nest, notes, path } = await setUp(primary_user, secondary_user, commonFunction, 'moderated');
    const text = `Does this work offline? @${primaryRole.email}`;

    const discussion = await openReader(secondary_user.page, path);
    await discussion.getByLabel('Add a comment').fill(text);
    await discussion.getByRole('button', { name: 'Post comment' }).click();
    const mine = discussion.getByRole('listitem').filter({ hasText: text });
    await expect(mine).toContainText('Awaiting steward review', WRITE);

    const [thread] = (await readerApi.expectOk('GET', notes)).threads;
    expect((await readerApi.request('POST', `${notes}/${thread.id}/resolve`, {})).status, 'a reader cannot resolve').toBe(403);

    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    cleanups.push(() => context.close());
    const visitor = await context.newPage();
    const seen = await openReader(visitor, `${path}&app=1`);
    await expect(seen.getByRole('link', { name: 'Sign in' })).toBeVisible(WRITE);
    await expect(seen.getByText(text)).toHaveCount(0);

    const owner = primary_user.page;
    await owner.goto('/my-work');
    await owner.getByTestId('my-work-tab-reader_comments').click(WRITE);
    const row = owner.getByTestId('my-work-reader-comment').filter({ hasText: nest.name });
    await expect(row).toContainText(text);
    await row.getByTestId('my-work-reader-comment-approve').click();
    await expect(row).toHaveCount(0, WRITE);

    const published = (await openReader(visitor, `${path}&app=1`)).getByRole('listitem').filter({ hasText: text });
    await expect(published).toBeVisible(WRITE);
    await expect(published).not.toContainText('Awaiting steward review');
    await expect(published).not.toContainText(secondaryRole.email);
    const stored = (await (await context.request.get(notes)).json()).threads;
    expect(stored).toHaveLength(1);
    expect(stored[0].comments[0].author).not.toContain('@');
  });
});
