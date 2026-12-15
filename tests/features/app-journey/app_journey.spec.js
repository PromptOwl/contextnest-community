/**
 * The whole-app journey — PO-1818 EX-1 … EX-6
 *
 * One recorded walk through the main flows, as an owner and then as a reader,
 * for the regression stage (stage 9): sign in, Home, All nests, a nest's Chat,
 * Documents and Stream, a new document, an edit, Submit for review, Publish
 * from the Stream, My Work's Needs your decision, Setup, a pin, an app, Hootie,
 * a channel, the reader's view and a denied write, sign out.
 *
 * The feature suites under tests/features/ each pin their own screen; this one
 * checks that the screens still connect. It does not repeat their detail.
 *
 * Conventions
 * -----------
 * - The tests run in order and share one AUTO_ nest (serial suite: a failed
 *   step skips the rest, so the report names the first broken step). EX-1
 *   creates the nest through REST; EX-5 deletes it. The entity registry and
 *   the orphan sweep remove it if the run dies in between.
 * - EX-1 signs in through the login form in its own browser, so its Sign out
 *   ends that session only. The stored sessions the other suites reuse stay
 *   signed in.
 * - Every step runs through `step()`, which names the example and the step in
 *   the failure message (EX-6). The video is on for every browser the journey
 *   opens, and the trace is kept on failure (playwright.config.js).
 * - JOURNEY_BREAK=publish hides the Stream's Publish button before EX-2 uses
 *   it: the QA check that a broken step fails the run and names the step.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import NewDocumentPage from '../../src/page_factory/app/new_document_page.js';

const owner = samples.primary_user ?? null;
const reader = samples.secondary_user ?? null;

const VIEWPORT = { width: 1440, height: 900 };
const SLOW = { timeout: 20_000 };
/** A decision or a publish commits to the vault: allow it time. */
const WRITE = { timeout: 30_000 };

// Every browser the journey opens, the role fixtures' included, is recorded:
// contextOptions reach contexts made with browser.newContext() as well.
test.use({
  viewport: VIEWPORT,
  video: 'on',
  contextOptions: async ({}, use, testInfo) => {
    await use({ recordVideo: { dir: testInfo.outputPath('video'), size: VIEWPORT } });
  },
});

/** What the walk shares from one example to the next (ids only, no pages). */
const journey = {
  nestId: '',
  nestName: '',
  docId: '',
  docTitle: '',
  channel: null,
};

/**
 * One named step. A failure inside says which example and step broke, in the
 * message every reporter prints (EX-6).
 */
async function step(title, body) {
  return test.step(title, async () => {
    try {
      return await body();
    } catch (err) {
      if (err instanceof Error && !err.message.startsWith('Journey step')) {
        const first = err.message;
        err.message = `Journey step "${title}" failed: ${first}`;
        if (err.stack) err.stack = err.stack.replace(first, err.message);
      }
      throw err;
    }
  });
}

/** The selected one of a tablist's tabs, by test id prefix. */
function selected(page, prefix) {
  return page.locator(`[data-testid^="${prefix}"][aria-selected="true"]`);
}

/**
 * Whether My Work lists the document in a queue: `review` is Needs your
 * decision (what waits on you), `mine` is Mine (what you sent, waiting on
 * others). Read by the document's title, not by the queue's count: the two
 * accounts are shared with suites that run at the same time.
 */
async function inMyWork(page, queue, title) {
  await page.goto('/my-work');
  const button = page.getByTestId(`my-work-queue-${queue}`);
  await expect(button).toBeVisible(SLOW);
  await button.click();
  await expect(button).toHaveAttribute('aria-selected', 'true');
  // The queue has loaded once it shows rows or says it is empty.
  const root = page.getByTestId('my-work');
  await expect(root.getByTestId('my-work-row').or(root.getByTestId('my-work-no-approvals')).first()).toBeVisible(SLOW);
  return (await page.getByTestId('my-work').getByTestId('my-work-row').filter({ hasText: title }).count()) > 0;
}

test.describe('The whole-app journey', { tag: ['@regression', '@area-quality-rails-e2e-and-ci'] }, () => {
  // One walk: a failed step skips the examples after it.
  test.describe.configure({ mode: 'serial' });
  test.skip(!owner || !reader, 'primary_user and secondary_user must be configured. See tests/env.template.');

  test('EX-1: the owner signs in and opens Home, All nests, and a nest\'s Chat, Documents and Stream, each with its heading', async ({
    page,
    loginPage,
    appShellPage,
    primary_user,
    commonFunction,
  }) => {
    test.slow();

    await step('EX-1 › seed the journey nest', async () => {
      await primary_user.initialize();
      const api = primary_user.myWorkApi;
      const nest = await api.createNest(commonFunction.generateEntityName('journey'), 'The whole-app journey (PO-1818), safe to delete');
      await api.expectOk('PATCH', `/nests/${nest.id}/settings`, { stewardship_enabled: true, allow_self_approve: true });
      journey.nestId = nest.id;
      journey.nestName = nest.name;
      await primary_user.close();
    });

    await step('EX-1 › sign in', async () => {
      await loginPage.goto();
      await loginPage.login(owner.email, owner.password);
      await expect(page.getByTestId('user-menu-trigger')).toBeVisible(SLOW);
    });

    await step('EX-1 › Home', async () => {
      await page.getByTestId('document-sidebar-home').click();
      await expect(page.getByTestId('home')).toBeVisible(SLOW);
      const rail = page.getByTestId('home-rail');
      await expect(rail.getByRole('heading', { name: 'Needs your decision' })).toBeVisible();
      await expect(rail.getByRole('heading', { name: 'My tasks' })).toBeVisible();
    });

    await step('EX-1 › All nests', async () => {
      await page.getByTestId('document-sidebar-all-nests').click();
      await expect(page).toHaveURL(/\/all-nests$/, SLOW);
      await expect(page.getByRole('heading', { name: 'All nests', level: 1 })).toBeVisible(SLOW);
      await expect(page.getByRole('heading', { name: journey.nestName })).toBeVisible();
    });

    await step('EX-1 › open the nest from All nests', async () => {
      await page.getByRole('heading', { name: journey.nestName }).click();
      await expect(page).toHaveURL(new RegExp(`/nest/${journey.nestId}`), SLOW);
      await expect(page.getByTestId('nest-view-switch')).toBeVisible(SLOW);
    });

    await step('EX-1 › the nest\'s Chat', async () => {
      await page.getByTestId('nest-view-chat').click();
      await expect(page.getByTestId('chat-page')).toBeVisible(SLOW);
      await expect(page.getByRole('heading', { name: 'Channels' })).toBeVisible();
    });

    await step('EX-1 › the nest\'s Documents', async () => {
      await page.getByTestId('nest-view-documents').click();
      await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-documents', SLOW);
      // A new nest has no documents: the empty state offers the owner New document.
      await expect(page.getByTestId('nest-empty')).toBeVisible(SLOW);
      await expect(page.getByTestId('nest-empty-new')).toBeVisible();
    });

    await step('EX-1 › the nest\'s Stream', async () => {
      await page.getByTestId('nest-view-stream').click();
      await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-stream', SLOW);
      await expect(page.getByTestId('nest-stream')).toBeVisible(SLOW);
      await expect(page.getByTestId('nest-stream-filter-needs')).toContainText('Needs your decision');
      await expect(page.getByTestId('header-breadcrumb')).toContainText('Stream');
    });

    await step('EX-1 › sign out', async () => {
      await appShellPage.logout();
      const confirm = page.getByRole('dialog', { name: 'Log out?' });
      await confirm.getByRole('button', { name: 'Log out', exact: true }).click();
      await expect(loginPage.emailInput).toBeVisible(SLOW);
    });
  });

  test('EX-2: the owner creates a document, edits it, submits it for review and publishes it from the Stream; My Work lists it only while it waits', async ({
    primary_user,
    commonFunction,
  }) => {
    test.slow();
    await primary_user.initialize();
    const page = primary_user.page;
    const editor = new NewDocumentPage(page, 'primary_user');
    journey.docTitle = commonFunction.generateEntityName('journey-doc');
    await step('EX-2 › create a document and publish it', async () => {
      await page.goto(`/nest/${journey.nestId}?tab=documents`);
      await editor.openNewDocument();
      await editor.fillDocument(journey.docTitle, 'The first version, written by the journey.');
      const save = page.getByTestId('document-editor-save');
      await expect(save).toHaveText('Publish');
      await save.click();
      await expect(page.getByText(`"${journey.docTitle}" published`)).toBeVisible(WRITE);
      const docs = await primary_user.newDocumentApi.listDocuments(journey.nestId);
      const doc = docs.find((d) => d.title === journey.docTitle);
      expect(doc, `${journey.docTitle} in GET /nests/:id/nodes`).toBeTruthy();
      journey.docId = doc.id;
    });

    await step('EX-2 › edit it as a Prime document, which needs review', async () => {
      await page.goto(`/nest/${journey.nestId}?doc=${encodeURIComponent(journey.docId)}`);
      // Whoever may edit a document lands in its editor (no Edit click).
      const save = page.getByTestId('document-editor-save');
      await expect(page.getByTestId('document-editor-prime')).toBeVisible(SLOW);
      await page.getByTestId('document-editor-prime').click();
      await editor.typeBody(' An edit that needs a decision.');
      await expect(save).toHaveText('Save draft');
      await save.click();
      await expect(save).toHaveText('Saved', WRITE);
    });

    await step('EX-2 › submit it for review', async () => {
      await page.getByTestId('document-editor-submit').click();
      const dialog = page.getByRole('dialog', { name: /for review$/ });
      await expect(dialog).toBeVisible(SLOW);
      await dialog.getByRole('button', { name: 'Submit for review', exact: true }).click();
      await expect(dialog).toHaveCount(0, WRITE);
    });

    // Separation of duties: your own submission waits under Mine, never
    // under your Needs your decision (src/me/my-work.ts).
    await step('EX-2 › My Work lists it under Mine, not Needs your decision', async () => {
      await expect.poll(() => inMyWork(page, 'mine', journey.docTitle), WRITE).toBe(true);
      expect(await inMyWork(page, 'review', journey.docTitle), 'own submission under Needs your decision').toBe(false);
    });

    await step('EX-2 › Publish from the Stream', async () => {
      await page.goto(`/nest/${journey.nestId}?tab=stream`);
      await expect(selected(page, 'nest-stream-filter-')).toHaveAttribute('data-testid', 'nest-stream-filter-needs', SLOW);
      if (process.env.JOURNEY_BREAK === 'publish') {
        await page.addStyleTag({ content: '[data-testid="nest-stream-accept"]{display:none!important}' });
      }
      const item = page.getByTestId('nest-stream-pending').filter({ hasText: journey.docTitle });
      await expect(item).toBeVisible(SLOW);
      const publish = item.getByTestId('nest-stream-accept');
      await expect(publish).toBeVisible();
      await expect(publish).toHaveText(/Publish/);
      await publish.click();
      await expect(item).toHaveCount(0, WRITE);
    });

    await step('EX-2 › the Stream shows it under Earlier', async () => {
      await page.getByTestId('nest-stream-filter-everything').click();
      await expect(page.getByRole('heading', { name: 'Earlier', exact: true })).toBeVisible(SLOW);
      const decided = page.getByTestId('nest-stream-decided').filter({ hasText: journey.docTitle });
      await expect(decided.first()).toBeVisible();
      await expect(decided.first()).toContainText('Published');
    });

    await step('EX-2 › My Work no longer lists it: nothing waits on it', async () => {
      await expect.poll(() => inMyWork(page, 'mine', journey.docTitle), WRITE).toBe(false);
      expect(await inMyWork(page, 'review', journey.docTitle), 'published document under Needs your decision').toBe(false);
    });
  });

  test('EX-3: the owner opens Setup, pins a view to Home, opens it as an app and asks Hootie for a change', async ({
    primary_user,
  }) => {
    test.slow();
    await primary_user.initialize();
    const page = primary_user.page;
    const api = primary_user.appPinsApi;
    let view;

    await step('EX-3 › Setup loads its sections', async () => {
      await page.goto(`/nest/${journey.nestId}`);
      await page.getByTestId('nest-setup').click();
      await expect(page.getByTestId('nest-setup-page')).toBeVisible(SLOW);
      await expect(page.getByRole('heading', { name: 'Setup', level: 1 })).toBeVisible();
      await expect(page.locator('[data-testid^="nest-setup-section-"]')).toHaveCount(5, SLOW);
      await expect(page.getByTestId('nest-setup-section-access').locator('h2')).toHaveText('Who can read it, and how changes are reviewed');
    });

    await step('EX-3 › pin a view to Home', async () => {
      test.skip(!(await api.docPinsOn()), 'Document pins are off on the server under test.');
      view = await api.createAppView(journey.nestId, 'Journey app');
      await page.goto(`/nest/${journey.nestId}?doc=${encodeURIComponent(view.id)}`);
      await page.getByTestId('document-pin-control').click(SLOW);
      await page.getByRole('menuitem', { name: 'Pin to my Home' }).click();
      await expect.poll(async () => (await api.homeApps()).map((a) => a.node_id), WRITE).toContain(view.id);
    });

    await step('EX-3 › the pin shows on Home', async () => {
      await page.goto('/');
      // A view's id is its path in the nest, so a tile is told apart by its nest.
      const tile = page.getByTestId('home-apps').getByTestId(`app-tile-${view.id}`).filter({ hasText: journey.nestName });
      await expect(tile).toBeVisible(SLOW);
      await expect(tile).toContainText('Journey app');
      await expect(tile).toContainText(journey.nestName);
    });

    await step('EX-3 › open the app from its tile', async () => {
      await page.getByTestId('home-apps').getByTestId(`app-tile-${view.id}`).filter({ hasText: journey.nestName }).getByRole('link').click();
      await expect(page).toHaveURL(/[?&]app=1(&|$)/, SLOW);
      await expect(page).toHaveURL(new RegExp(`/nest/${journey.nestId}`));
    });

    await step('EX-3 › ask Hootie for a change', async () => {
      await page.goto('/');
      await page.getByTestId('one-chat-hootie').click();
      const panel = page.getByTestId('hootie-panel');
      await expect(panel).toBeVisible(SLOW);
      const input = panel.getByTestId('hootie-input');
      const noKey = panel.getByText(/needs an API key/);
      await expect(input.or(noKey).first()).toBeVisible(SLOW);
      if (await noKey.isVisible()) {
        // The e2e server runs no model, so Hootie says what it needs instead
        // of a box that cannot answer. The Confirm card is not covered here.
        await expect(panel).toContainText('Server settings');
        test.info().annotations.push({
          type: 'not covered',
          description: 'EX-3 Hootie change and Confirm card: the e2e server has no model key, and the confirm card is not on development yet.',
        });
        return;
      }
      const ask = `Add a page called Journey notes to ${journey.nestName}`;
      await input.fill(ask);
      await input.press('Enter');
      await expect(panel.getByTestId('hootie-user').filter({ hasText: ask })).toBeVisible(SLOW);
      await expect(panel.getByTestId('hootie-assistant').last()).toBeVisible(WRITE);
      test.info().annotations.push({
        type: 'not covered',
        description: 'EX-3 Confirm card: not on development yet; the step checks only that Hootie answers.',
      });
    });
  });

  test('EX-4: the owner posts in a channel and replies in its thread; the unread badge clears', async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    test.slow();
    await primary_user.initialize();
    const page = primary_user.page;
    const name = `journey-${Date.now().toString(36)}`;
    const post = `Kickoff from the journey ${commonFunction.generateEntityName('msg')}`;
    const reply = 'A reply in the thread.';
    const chat = primary_user.chatPage;
    let postId = '';

    await step('EX-4 › seed two channels and share the nest with the reader', async () => {
      for (const n of [`${name}-general`, name]) {
        const created = await primary_user.myWorkApi.expectOk('POST', `/nests/${journey.nestId}/channels`, { name: n, purpose: 'The whole-app journey' });
        if (n === name) journey.channel = created.channel;
      }
      const share = await primary_user.collaboratorsApi.grant(journey.nestId, reader.email, 'read');
      test.skip(share.status === 402, 'No free Viewer seat on this server.');
      expect(share.ok, `share as read: HTTP ${share.status}`).toBe(true);
    });

    await step('EX-4 › a message from the reader shows as unread on the other channel', async () => {
      // The owner reads another channel, so the reader's message is unread.
      await page.goto(`/nest/${journey.nestId}/chat`);
      await page.getByTestId('channel-row').filter({ hasText: `${name}-general` }).click(SLOW);
      await expect(page.getByRole('heading', { name: `${name}-general`, level: 2 })).toBeVisible(SLOW);
      await secondary_user.initialize();
      const res = await secondary_user.page.request.post(`/nests/${journey.nestId}/nodes/${journey.channel.id}/annotations`, {
        data: { body: 'Hello from the reader.', anchor: null },
      });
      expect(res.status(), `the reader's post: HTTP ${res.status()}`).toBe(201);
      await page.reload();
      await expect(page.getByRole('heading', { name: `${name}-general`, level: 2 })).toBeVisible(SLOW);
      const row = page.getByTestId('channel-row').filter({ hasText: new RegExp(`^\\W*${name}\\W*\\d*$`) });
      // The reader's message, plus the nest agent's opener when it lands after
      // the owner looked: a count, not an exact number.
      await expect(row.getByTestId('channel-unread')).toHaveText(/^[1-9]\d*$/, SLOW);
    });

    await step('EX-4 › open the channel: the unread badge clears', async () => {
      const row = page.getByTestId('channel-row').filter({ hasText: new RegExp(`^\\W*${name}\\W*\\d*$`) });
      await row.click();
      await expect(page.getByTestId('chat-conversation')).toContainText('Hello from the reader.', SLOW);
      await expect(row.getByTestId('channel-unread')).toHaveCount(0, SLOW);
    });

    await step('EX-4 › post a message', async () => {
      const composer = page.getByTestId('chat-conversation').getByTestId('chat-composer');
      await composer.locator('textarea').fill(post);
      await composer.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-conversation').getByText(post)).toBeVisible(WRITE);
    });

    // Replies sit under their post (PO-1790): a Reply button opens a box in place.
    await step('EX-4 › reply to it under the post', async () => {
      postId = await chat.postByText(post).last().getAttribute('data-message');
      expect(postId, 'the post carries its id').toBeTruthy();
      await chat.clickReply(postId);
      const box = chat.anyReplyBox.getByRole('textbox');
      await expect(box).toBeFocused(SLOW);
      await box.fill(reply);
      await box.press('Enter');
      await expect(chat.replies(postId).filter({ hasText: reply })).toHaveCount(1, WRITE);
    });

    await step('EX-4 › both show in the channel after a reload', async () => {
      await page.reload();
      const conversation = page.getByTestId('chat-conversation');
      await expect(conversation.getByText(post)).toBeVisible(SLOW);
      await expect(chat.replies(postId).filter({ hasText: reply })).toHaveCount(1, SLOW);
    });
  });

  test('EX-5: a reader sees the published document, has no New document, Setup or Publish, and a direct write gets 403', async ({
    primary_user,
    secondary_user,
  }) => {
    test.slow();
    await secondary_user.initialize();
    const page = secondary_user.page;

    try {
      await step('EX-5 › the reader opens the nest on Documents and sees the published document', async () => {
        await page.goto(`/nest/${journey.nestId}?tab=documents`);
        await expect(page.getByTestId('nest-view-switch')).toBeVisible(SLOW);
        const link = page.getByRole('main').getByText(journey.docTitle).first();
        await expect(link).toBeVisible(SLOW);
        await link.click();
        await expect(page.getByTestId('document-editor-title')).toContainText(journey.docTitle, SLOW);
        await expect(page.getByText('An edit that needs a decision.')).toBeVisible();
      });

      await step('EX-5 › no New document, Setup or Publish controls', async () => {
        // The document opens read-only: no Edit, no Publish.
        await expect(page.getByTestId('document-editor-start-edit')).toHaveCount(0);
        await expect(page.getByTestId('document-editor-save')).toHaveCount(0);
        await expect(page.getByTestId('document-editor-prime')).toHaveCount(0);
        // The nest has no New document and no Setup for a reader.
        await page.goto(`/nest/${journey.nestId}?tab=documents`);
        await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-documents', SLOW);
        await expect(page.getByRole('main').getByText(journey.docTitle).first()).toBeVisible(SLOW);
        await expect(page.getByTestId('top-bar-new-document')).toHaveCount(0);
        await expect(page.getByTestId('nest-setup')).toHaveCount(0);
        // The Stream shows the decided document and offers no Publish.
        await page.getByTestId('nest-view-stream').click();
        await expect(page.getByTestId('nest-stream')).toBeVisible(SLOW);
        await expect(page.getByTestId('nest-stream-accept')).toHaveCount(0);
      });

      await step('EX-5 › a direct write gets 403', async () => {
        const create = await page.request.post(`/nests/${journey.nestId}/nodes`, {
          data: { title: 'Written by a reader', content: 'Should be refused.' },
        });
        expect(create.status(), 'POST /nests/:id/nodes as a reader').toBe(403);
        const edit = await page.request.patch(`/nests/${journey.nestId}/nodes/${journey.docId}`, {
          data: { content: 'Changed by a reader.' },
        });
        expect(edit.status(), 'PATCH /nests/:id/nodes/:node as a reader').toBe(403);
      });
    } finally {
      await primary_user.initialize();
      await primary_user.myWorkApi.settleNotificationsFor(journey.nestId).catch(() => {});
      await secondary_user.myWorkApi.settleNotificationsFor(journey.nestId).catch(() => {});
      await primary_user.myWorkApi.deleteNest(journey.nestId).catch(() => {});
    }
  });
});
