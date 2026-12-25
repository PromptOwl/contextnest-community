/**
 * Who gets the comment box on a document they cannot edit (PO-1347).
 *
 * - A read collaborator comments and replies, and still cannot edit.
 * - Someone who reaches the nest only through its visibility reads the
 *   document, with no comment controls and none of the team's threads (PO-26).
 *
 * primary_user owns each nest; secondary_user (an ordinary member, never a
 * server admin) is the reader. Nests have no stewards, so a new document is
 * published at once.
 */
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import DocumentCommentsPage from '../../src/page_factory/app/document_comments_page.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };
const DOC_TITLE = 'Harbour Notes';
const DOC_BODY = 'The harbour opens at dawn for the fishing boats.';
const OWNER_COMMENT = 'Is dawn still right in winter?';

test.describe('Comments for people who can only read', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');
  test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /** The owner's nest with one published document, and secondary_user signed in with no access to it. */
  async function setUp(owner, reader, commonFunction, suffix) {
    await owner.initialize();
    await reader.initialize();
    const ownerApi = owner.collaboratorsApi;
    const readerApi = reader.collaboratorsApi;
    test.skip(!(await ownerApi.canCreateNests()), 'This account may not create nests here.');
    test.skip(await readerApi.isServerAdmin(), 'secondary_user is a server admin on this server, so never read-only.');

    const nest = await ownerApi.createNest(commonFunction.generateEntityName(suffix), 'Annotations suite (safe to delete)');
    cleanups.push(() => ownerApi.deleteCreatedNests());
    cleanups.push(() => ownerApi.settleNotificationsFor(nest.id));
    cleanups.push(() => readerApi.settleNotificationsFor(nest.id));
    const doc = await ownerApi.createDoc(nest.id, { title: DOC_TITLE, content: `# ${DOC_TITLE}\n\n${DOC_BODY}\n` });

    return { ownerApi, readerApi, nest, doc, comments: new DocumentCommentsPage(reader.page) };
  }

  /** Add secondary_user to the nest as a read collaborator. */
  async function shareToRead({ ownerApi, readerApi, nest }) {
    const res = await ownerApi.grant(nest.id, secondaryRole.email, 'read');
    test.skip(res.status === 402, 'No free Viewer seat on this server.');
    expect(res.ok, `share as read: HTTP ${res.status} ${res.data?.error ?? ''}`).toBe(true);
    await readerApi.settleInvitesFor(nest.id).catch(() => {});
  }

  /** Every stored comment on the document, a list per thread, as the owner reads them. */
  async function storedThreads({ ownerApi, nest, doc }) {
    const { threads } = await ownerApi.expectOk('GET', `/nests/${nest.id}/nodes/${doc.id}/annotations`);
    return threads.map((t) => t.comments.map((c) => ({ author: c.author.toLowerCase(), body: c.body })));
  }

  test('CN-ANNO-006 EX-1 a read collaborator sees the comment box, posts a comment that shows in the panel, and still cannot edit the document', { tag: ['@po-1347'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    const ctx = await setUp(primary_user, secondary_user, commonFunction, 'read-comment');
    await shareToRead(ctx);
    const { comments, nest, doc, readerApi } = ctx;
    const text = 'The winter timetable says seven.';

    await comments.open(nest.id, doc.id);
    await expect(comments.commentBox, 'a read collaborator sees the comment box').toBeVisible();
    await comments.postComment(text);

    await expect(comments.thread(text)).toBeVisible(WRITE);
    expect(await storedThreads(ctx)).toEqual([[{ author: secondaryRole.email.toLowerCase(), body: text }]]);

    await expect(comments.body).toContainText(DOC_BODY);
    await expect(comments.editButton).toHaveCount(0);
    await expect(comments.editingSurface).toHaveCount(0);
    const edit = await readerApi.request('PATCH', `/nests/${nest.id}/nodes/${doc.id}`, { content: 'Changed by a reader.' });
    expect(edit.status, 'the server refuses their edit').toBe(403);
  });

  test('CN-ANNO-007 EX-2 a read collaborator replies to an open thread and the reply shows in the thread', { tag: ['@po-1347'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    const ctx = await setUp(primary_user, secondary_user, commonFunction, 'read-reply');
    await shareToRead(ctx);
    const { comments, nest, doc, ownerApi } = ctx;
    await ownerApi.addComment(nest.id, doc.id, OWNER_COMMENT);
    const text = 'No, it opens at seven in winter.';

    await comments.open(nest.id, doc.id);
    const thread = comments.thread(OWNER_COMMENT);
    await expect(thread).toBeVisible();
    await expect(comments.replyButtons, 'a read collaborator can reply').toHaveCount(1);
    await comments.postReply(thread, text);

    await expect(comments.reply(thread, text)).toBeVisible(WRITE);
    expect(await storedThreads(ctx)).toEqual([
      [
        { author: primaryRole.email.toLowerCase(), body: OWNER_COMMENT },
        { author: secondaryRole.email.toLowerCase(), body: text },
      ],
    ]);
  });

  test('CN-ANNO-008 EX-3 someone who reaches a nest only because it is Public or Organization reads the document and gets no comment box, Reply or Resolve', { tag: ['@po-1347'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    const ctx = await setUp(primary_user, secondary_user, commonFunction, 'visibility-reader');
    const { comments, nest, doc, ownerApi, readerApi } = ctx;
    await ownerApi.addComment(nest.id, doc.id, OWNER_COMMENT);
    expect(await readerApi.openStatus(nest.id), 'not added to the nest: closed while it is private').not.toBe(200);

    for (const visibility of ['public', 'org']) {
      await test.step(visibility, async () => {
        await ownerApi.setVisibility(nest.id, visibility);
        await expect.poll(() => readerApi.openStatus(nest.id), WRITE).toBe(200);

        await comments.open(nest.id, doc.id);
        await expect(comments.body).toContainText(DOC_BODY);
        // This line shows only once the panel has loaded, so a missing control is really hidden.
        await expect(comments.panel.getByText('No comments yet.')).toBeVisible();
        await expect(comments.thread(OWNER_COMMENT), "the team's thread is not shown (PO-26)").toHaveCount(0);
        await expect(comments.commentBox).toHaveCount(0);
        await expect(comments.replyButtons).toHaveCount(0);
        await expect(comments.resolveButtons).toHaveCount(0);
      });
    }
  });
});
