/**
 * Public Reader Comments E2E Suite — CU-wdqcq01xc2
 *
 * Verifies both `nests.public_comments` settings (`off`, `moderated`), anonymous sign-in CTA, pending comment moderation via steward
 * APIs, email masking, and that public readers cannot resolve/reopen threads
 * or enumerate the roster via `/mentionable`.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe(
  'Public reader comments', { tag: ['@regression', '@area-public-links-and-reader', '@journey-invited-member', '@journey-nest-owner'] }, () => {
    test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user are required.');

    const cleanups = [];
    test.afterEach(async () => {
      while (cleanups.length > 0) {
        await cleanups.pop()().catch(() => {});
      }
    });

    async function setupPublicReaderNest(commonFunction) {
      await primaryRole.initialize();
      await secondaryRole.initialize();

      const ownerApi = primaryRole.readerModeApi;
      const readerApi = secondaryRole.readerModeApi;
      test.skip(!(await ownerApi.canCreateNests()), 'Owner cannot create nests.');

      const nest = await ownerApi.createNest(
        commonFunction.generateEntityName('PublicComments'),
        'Public reader comment model E2E (safe to delete)',
      );
      cleanups.push(() => ownerApi.deleteCreatedNests());
      cleanups.push(() => ownerApi.settleNotificationsFor(nest.id));

      const doc = await ownerApi.createDoc(nest.id, {
        title: 'Welcome',
        content: '# Welcome\n\nPublic docs page for comment testing.\n',
      });
      await ownerApi.setVisibility(nest.id, 'public');
      await ownerApi.setReaderMode(nest.id, true);

      return { ownerApi, readerApi, nest, doc };
    }

    test('CN-READER-007 off mode blocks public-reader writes and hides Discussion in ReaderView', { tag: ['@po-26'] }, async ({
      browser,
      commonFunction,
    }) => {
      const { ownerApi, readerApi, nest, doc } = await setupPublicReaderNest(commonFunction);

      // Default mode is off
      const patchRes = await ownerApi.patch(`/nests/${nest.id}/reader-mode`, {
        enabled: true,
        public_comments: 'off',
      });
      expect(patchRes.ok).toBe(true);
      expect(patchRes.data?.public_comments).toBe('off');

      // Reader cannot post annotation or legacy comment, nor see /mentionable
      const postRes = await readerApi.post(`/nests/${nest.id}/nodes/${doc.id}/annotations`, {
        body: 'Should be refused',
      });
      expect(postRes.status).toBe(403);

      const legacyRes = await readerApi.post(`/nests/${nest.id}/nodes/${doc.id}/comments`, {
        body: 'Should also be refused',
      });
      expect(legacyRes.status).toBe(403);

      const mentionRes = await readerApi.get(`/nests/${nest.id}/mentionable`);
      expect(mentionRes.status).toBe(403);

      // Anonymous visitor sees no Discussion section
      const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      cleanups.push(() => ctx.close());
      const page = await ctx.newPage();
      await page.goto(`/?nest=${nest.id}&doc=${encodeURIComponent(doc.id)}`);
      await expect(page.locator('#reader-discussion')).toHaveCount(0);
    });

    test('CN-READER-008 moderated mode holds reader comments for steward approval and masks emails', { tag: ['@po-26'] }, async ({
      browser,
      commonFunction,
    }) => {
      const { ownerApi, readerApi, nest, doc } = await setupPublicReaderNest(commonFunction);

      await ownerApi.patch(`/nests/${nest.id}/reader-mode`, {
        enabled: true,
        public_comments: 'moderated',
      });

      // Logged-out visitor sees Discussion + sign-in prompt
      const anonCtx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      cleanups.push(() => anonCtx.close());
      const anonPage = await anonCtx.newPage();
      await anonPage.goto(`/?nest=${nest.id}&doc=${encodeURIComponent(doc.id)}`);
      await expect(anonPage.locator('#reader-discussion')).toBeVisible();
      await expect(anonPage.locator('#reader-discussion')).toContainText('Sign in');

      // Public reader posts a comment mentioning owner — mentions must be empty
      const createRes = await readerApi.post(`/nests/${nest.id}/nodes/${doc.id}/annotations`, {
        body: `Question from reader @${primaryRole.email}`,
      });
      expect(createRes.status).toBe(201);
      expect(createRes.data?.mentions).toEqual([]);
      expect(createRes.data?.thread?.moderationStatus).toBe('pending');

      const threadId = createRes.data.thread.id;
      const commentId = createRes.data.thread.comments[0].id;

      // Reader cannot resolve/reopen the thread
      const resolveRes = await readerApi.post(
        `/nests/${nest.id}/nodes/${doc.id}/annotations/${threadId}/resolve`,
        {},
      );
      expect(resolveRes.status).toBe(403);

      // Pending comment is hidden from anonymous readers
      const anonList = await anonCtx.request.get(
        `/nests/${nest.id}/nodes/${doc.id}/annotations`,
      );
      const anonBody = await anonList.json();
      expect(anonBody.threads ?? []).toHaveLength(0);

      // Owner sees it in /me/reader-comments and approves it
      const pendingRes = await ownerApi.get(`/me/reader-comments`);
      expect(pendingRes.ok).toBe(true);
      expect(pendingRes.data.comments.some((c) => c.id === commentId)).toBe(true);

      const modRes = await ownerApi.post(
        `/nests/${nest.id}/nodes/${doc.id}/annotations/${threadId}/comments/${commentId}/moderate`,
        { decision: 'approved', body: createRes.data.thread.comments[0].body },
      );
      expect(modRes.ok).toBe(true);

      // Now anonymous reader sees the approved comment with author email masked
      const afterList = await anonCtx.request.get(
        `/nests/${nest.id}/nodes/${doc.id}/annotations`,
      );
      const afterBody = await afterList.json();
      expect(afterBody.threads).toHaveLength(1);
      expect(afterBody.threads[0].comments[0].author).not.toContain('@');
    });
  },
);
