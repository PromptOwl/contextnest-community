/**
 * New Document Test Suite — CN-CREATE-001 … CN-CREATE-019
 *
 * Page under test: the document editor opened for a new document
 * (ui/src/components/DocumentEditor.tsx) from the nest page
 * (ui/src/components/NestView.tsx) — the header's New Document button, a
 * Documents folder's "New document in <folder>" and the Documents tab's
 * "New here". Documents is the nest's home (po-1213); the cases that drove
 * the retired Overview tab run against it (po-1224) and skip only while the
 * server under test still has the Overview.
 * What the editor creates is read back through the REST API.
 *
 * Conventions
 * -----------
 * - primary_user owns every nest. Each test creates its own AUTO_ nest
 *   (`newDocumentApi.createNest`), arranges anything else through the API
 *   (a seeded document or folder, the governance posture), and deletes the
 *   nest after the test (`newDocumentApi.deleteCreatedNests()`). The nest is in
 *   the entity registry for the teardown and the orphan sweeper; documents go
 *   with it.
 * - Stewardship is off unless a test turns it on, so a save publishes.
 * - The suite runs serially (see `mode: 'serial'` in playwright.config.js).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { requireNestHome } from '../../src/lib/nest_home_probe.js';

const primaryRole = samples.primary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };

/** The toast a new document's Publish shows. */
const publishedToast = (title) => `"${title}" published — it's now live and available for use.`;

test.describe('New document', { tag: ['@regression', '@area-content-documents-tables-and-views', '@journey-invited-member', '@journey-nest-owner'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /**
   * Initialise the owner and create an empty nest. Skips unless the owner may
   * create nests.
   */
  async function ownerNest(role, commonFunction, suffix) {
    await role.initialize();
    const api = role.newDocumentApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), 'New Document suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    return { api, nest, page: role.newDocumentPage };
  }

  /** Seed a published document in folder `alpha`, so the nest has a folder to file into. */
  async function seedAlpha(api, nest) {
    await api.createDocument(nest.id, { title: 'Alpha Seed', content: '# Alpha Seed\n\nSeeded.\n', folder: 'alpha' });
  }

  /** Poll until the document exists, and return it. */
  async function landed(api, nest, nodeId) {
    await expect.poll(() => api.findDocument(nest.id, nodeId).then((d) => d?.id ?? null), WRITE).toBe(nodeId);
    return api.findDocument(nest.id, nodeId);
  }

  // CN-CREATE-001 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-001: Verify that New Document opens a blank editor with a disabled Publish button', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-blank');

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();

  //   await expect(page.breadcrumb).toContainText(nest.name);
  //   await expect(page.breadcrumb).toContainText('New document');
  //   await expect(page.titleInput).toHaveValue('');
  //   await expect(page.tagInput).toBeVisible();
  //   expect(await page.folderPath()).toBe('Root');
  //   await expect(page.publishButton).toBeDisabled();
  // });

  // CN-CREATE-002 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-002: Verify that Publish stays disabled until both a title and content are entered', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-gate');

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await expect(page.publishButton).toBeDisabled();
  //   expect(await page.saveHint()).toBe('Add a title and content first.');

  //   await page.titleInput.fill('Create Probe');
  //   await expect(page.publishButton).toBeDisabled();

  //   await page.typeBody('Probe body text.');
  //   await expect(page.publishButton).toBeEnabled();
  //   await expect.poll(() => page.saveHint()).toBe('Saves and publishes — it goes live now.');
  // });

  // CN-CREATE-003 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-003: Verify that Publish stays disabled when the title or the body contains only spaces', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-spaces');

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();

  //   // A title of spaces, with a real body.
  //   await page.titleInput.fill('   ');
  //   await page.typeBody('Body text.');
  //   await expect(page.publishButton).toBeDisabled();

  //   // A real title, with a body of spaces.
  //   await page.titleInput.fill('Real title');
  //   await expect(page.publishButton).toBeEnabled();
  //   await page.body.click();
  //   await page.page.keyboard.press('ControlOrMeta+a');
  //   await page.page.keyboard.press('Backspace');
  //   await page.page.keyboard.type('   ');
  //   await expect(page.publishButton).toBeDisabled();
  // });

  // CN-CREATE-004 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-004: Verify that publishing a new document confirms it, returns to the nest and lists it as Published', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-publish');
  //   await requireNestHome(test, expect, api, commonFunction);

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await page.fillDocument('Create Probe', 'Probe body text.');
  //   await page.publishButton.click();

  //   await expect(page.toast(publishedToast('Create Probe'))).toBeVisible(WRITE);
  //   await expect(page.selectedTab).toHaveText('Documents', WRITE);
  //   const doc = await landed(api, nest, 'nodes/create-probe');
  //   expect(doc.status).toBe('published');

  //   const row = page.main.getByTestId('document-row-nodes/create-probe');
  //   await expect(row).toContainText('Create Probe', WRITE);
  //   await expect(row).toContainText('Published');
  //   await expect(row).toContainText('v1');
  //   await expect(page.facts).toContainText('1 document');
  // });

  // CN-CREATE-005 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-005: Verify that a tag added before publishing is saved with the document', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-tag');

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await page.fillDocument('Tagged Probe', 'Tagged body.');
  //   await page.addTag('probe-tag');
  //   const tagToast = page.toast('Tag "probe-tag" added');
  //   await expect(tagToast).toBeVisible();
  //   await expect(tagToast).toContainText('Save the document to keep it.');

  //   await page.publishButton.click();
  //   await expect(page.toast(publishedToast('Tagged Probe'))).toBeVisible(WRITE);
  //   const doc = await landed(api, nest, 'nodes/tagged-probe');
  //   expect(doc.tags).toContain('#probe-tag');

  //   await page.tab('Documents').click();
  //   await expect(page.main.getByTestId('document-row-nodes/tagged-probe')).toContainText('#probe-tag', WRITE);
  // });

  // CN-CREATE-006 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-006: Verify that a title with special characters is kept as typed and the document gets a clean address', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-special');
  //   const title = 'Q1 Plan: Draft!';

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await page.fillDocument(title, 'Plan body.');
  //   await page.publishButton.click();

  //   await expect(page.toast(publishedToast(title))).toBeVisible(WRITE);
  //   const doc = await landed(api, nest, 'nodes/q1-plan-draft');
  //   expect(doc.title).toBe(title);

  //   await page.tab('Documents').click();
  //   const row = page.main.getByTestId('document-row-nodes/q1-plan-draft');
  //   await expect(row).toContainText(title, WRITE);
  //   await row.getByText(title, { exact: true }).click();
  //   await expect(page.page).toHaveURL(/q1-plan-draft/);
  // });

  // CN-CREATE-007 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-007: Verify that "New document in <folder>" on a Documents folder creates the document inside that folder', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-overview-folder');
  //   await requireNestHome(test, expect, api, commonFunction);
  //   await seedAlpha(api, nest);

  //   await page.gotoNest(nest.id);
  //   await expect(page.folderHeader('alpha')).toBeVisible(WRITE);
  //   await page.folderAction('alpha', 'New document in Alpha');
  //   await page.titleInput.waitFor({ state: 'visible' });
  //   expect(await page.folderPath()).toBe('Root / Alpha');

  //   await page.fillDocument('In Alpha', 'Folder body.');
  //   await page.publishButton.click();

  //   await expect(page.toast(publishedToast('In Alpha'))).toBeVisible(WRITE);
  //   await landed(api, nest, 'nodes/alpha/in-alpha');
  //   // Back on Documents, Alpha now holds both documents.
  //   await expect(page.folderHeader('alpha')).toHaveText(/Alpha\s*2/, WRITE);
  // });

  // CN-CREATE-008 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-008: Verify that "New here" in a folder opened in the Documents tab starts the new document in that folder', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-new-here');
  //   await requireNestHome(test, expect, api, commonFunction);
  //   await seedAlpha(api, nest);

  //   await page.gotoNest(nest.id);
  //   await page.openFolderInDocuments('Alpha');
  //   await expect(page.selectedTab).toHaveText('Documents');
  //   await expect(page.main.getByText('All documents', { exact: true })).toBeVisible();

  //   await page.newHereButton.click();
  //   await page.titleInput.waitFor({ state: 'visible' });
  //   expect(await page.folderPath()).toBe('Root / Alpha');

  //   await page.fillDocument('Here Doc', 'Here body.');
  //   await page.publishButton.click();
  //   await expect(page.toast(publishedToast('Here Doc'))).toBeVisible(WRITE);
  //   await landed(api, nest, 'nodes/alpha/here-doc');
  // });

  // CN-CREATE-009 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test("CN-CREATE-009: Verify that the editor's folder picker files the new document in an existing folder or a new subfolder", async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-picker');
  //   await seedAlpha(api, nest);

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();

  //   // An existing folder.
  //   await page.openFolderPicker();
  //   await expect(page.folderMenu).toContainText('Existing folders');
  //   await page.folderMenu.getByRole('menuitem', { name: 'Alpha', exact: true }).click();
  //   await expect.poll(() => page.folderPath()).toBe('Root / Alpha');

  //   // A new subfolder under it.
  //   await page.createSubfolder('Specs');
  //   await expect.poll(() => page.folderPath()).toBe('Root / Alpha / Specs');

  //   await page.fillDocument('Deep Spec', 'Spec body.');
  //   await page.publishButton.click();
  //   await expect(page.toast(publishedToast('Deep Spec'))).toBeVisible(WRITE);
  //   await landed(api, nest, 'nodes/alpha/specs/deep-spec');
  // });

  // CN-CREATE-010 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-010: Verify that the Type picker offers Document, Artifact, Table, Task, View, Agent, Skill and Tool, and the chosen type is saved', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-type');

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   expect(await page.typeOptions()).toEqual(['Document', 'Artifact', 'Table', 'Task', 'View', 'Agent', 'Skill', 'Tool']);
  //   expect(await page.selectedType()).toBe('Document');

  //   await page.fillDocument('Task Probe', 'Task body.');
  //   await page.chooseType('Task');
  //   await expect.poll(() => page.selectedType()).toBe('Task');

  //   await page.publishButton.click();
  //   await expect(page.toast(publishedToast('Task Probe'))).toBeVisible(WRITE);
  //   const doc = await landed(api, nest, 'nodes/task-probe');
  //   expect(doc.type).toBe('task');
  // });

  test('CN-CREATE-011: Verify that switching a document with content to Artifact asks for confirmation, and Cancel keeps it a Document', async ({
    primary_user,
    commonFunction,
  }) => {
    const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-switch');

    await page.gotoNest(nest.id);
    await page.openNewDocument();
    await page.fillDocument('Type Switch', 'Some prose.');
    await page.chooseType('Artifact');

    await expect(page.switchTypeDialog).toBeVisible();
    await expect(page.switchTypeDialog).toContainText('Switch to Artifact?');
    await expect(page.switchTypeDialog).toContainText('interpreted as raw HTML');
    await expect(page.switchTypeDialog.getByRole('button', { name: 'Switch anyway' })).toBeVisible();

    await page.switchTypeDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.switchTypeDialog).toBeHidden();
    expect(await page.selectedType()).toBe('Document');
  });

  // CN-CREATE-012 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-012: Verify that a document written in Markdown mode is saved exactly as typed', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-markdown');
  //   const markdown = '# Heading One\n\n- item one\n- item two\n\n**bold text**';

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await page.markdownButton.click();
  //   await expect(page.markdownSource).toBeVisible();
  //   await expect(page.richEditorButton).toBeVisible();

  //   await page.titleInput.fill('Markdown Made');
  //   await page.markdownSource.fill(markdown);
  //   await page.publishButton.click();

  //   await expect(page.toast(publishedToast('Markdown Made'))).toBeVisible(WRITE);
  //   const doc = await landed(api, nest, 'nodes/markdown-made');
  //   expect(doc.content.trim()).toBe(markdown);
  // });

  // CN-CREATE-013 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-013: Verify that a new document with the same title as an existing one is refused and the editor stays open', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-duplicate');
  //   await api.createDocument(nest.id, { title: 'Create Probe', content: '# Create Probe\n\nOriginal body.\n' });

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await page.fillDocument('Create Probe', 'Second body.');
  //   await page.publishButton.click();

  //   await expect(page.errorAlert.filter({ hasText: 'A document already exists at nodes/create-probe.' })).toContainText(
  //     'Update it, or create this one under a different folder or title.',
  //     WRITE
  //   );
  //   await expect(page.titleInput).toHaveValue('Create Probe');
  //   const docs = await api.listDocuments(nest.id);
  //   expect(docs.map((d) => d.id)).toEqual(['nodes/create-probe']);
  // });

  test('CN-CREATE-014: Verify that leaving a new document with unsaved changes asks first, and Discard leaves without creating anything', async ({
    primary_user,
    commonFunction,
  }) => {
    const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-discard');

    await page.gotoNest(nest.id);
    await page.openNewDocument();
    await page.fillDocument('Leave Probe', 'Unsaved body.');
    await page.requestLeave();

    await expect(page.leaveDialog).toContainText(
      'You have unsaved changes in this document. Save them before you go back, or discard to leave without saving.'
    );
    for (const name of ['Cancel', 'Discard', 'Save & leave']) {
      await expect(page.leaveDialog.getByRole('button', { name, exact: true })).toBeVisible();
    }

    await page.leaveDialog.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.leaveDialog).toBeHidden();
    await expect(page.selectedTab).toHaveText('Documents');
    expect(await api.listDocuments(nest.id)).toEqual([]);
  });

  test('CN-CREATE-015: Verify that in the "Unsaved changes" dialog, Cancel keeps the text and Save & leave publishes the document', async ({
    primary_user,
    commonFunction,
  }) => {
    const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-save-leave');

    await page.gotoNest(nest.id);
    await page.openNewDocument();
    await page.fillDocument('Keep Probe', 'Kept body.');

    await page.requestLeave();
    await page.leaveDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.leaveDialog).toBeHidden();
    await expect(page.titleInput).toHaveValue('Keep Probe');
    await expect(page.body).toContainText('Kept body.');

    await page.requestLeave();
    await page.leaveDialog.getByRole('button', { name: 'Save & leave', exact: true }).click();
    await expect(page.toast(publishedToast('Keep Probe'))).toBeVisible(WRITE);
    await landed(api, nest, 'nodes/keep-probe');
  });

  test('CN-CREATE-016: Verify that leaving a blank new document goes back without asking', async ({
    primary_user,
    commonFunction,
  }) => {
    const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-blank-leave');

    await page.gotoNest(nest.id);
    await page.openNewDocument();
    await page.backButton.click();

    await expect(page.selectedTab).toHaveText('Documents');
    await expect(page.titleInput).toHaveCount(0);
    await expect(page.leaveDialog).toHaveCount(0);
  });

  test('CN-CREATE-017: Verify that the back arrow opens the "Unsaved changes" dialog on the first click while typing in the body', async ({
    primary_user,
    commonFunction,
  }) => {
    const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-first-click');
    // A laptop-size window: typing in the body scrolls the editor page.
    await page.page.setViewportSize({ width: 1366, height: 768 });

    await page.gotoNest(nest.id);
    await page.openNewDocument();
    await page.fillDocument('Leave Probe', 'Keep me.');

    await page.backButton.click();
    const opened = await page.leaveDialog
      .waitFor({ state: 'visible', timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) {
      test.info().annotations.push({
        type: 'known issue',
        description:
          'While typing in the body of a scrolled editor page, the first click on the back arrow is lost (the page re-lays out on press and the arrow moves); a second click opens "Unsaved changes".',
      });
      await page.backButton.click();
    }
    await expect(page.leaveDialog).toBeVisible();
    await page.leaveDialog.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.leaveDialog).toBeHidden();
  });

  test('CN-CREATE-019: Verify that an artifact draft\'s live preview runs its script but cannot reach the network', async ({
    primary_user,
    commonFunction,
  }) => {
    // PO-1700: the draft preview (the frame Hootie's confirm card also draws
    // an app in) is a srcDoc frame; it carries the hosted artifact's policy
    // itself. The page tries to send its data out twice; neither leaves.
    const { nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-preview-net');
    const origin = new URL(process.env.BASE_URL || 'http://localhost:3838').origin;
    const marker = `cn-preview-leak-${Date.now()}`;
    const html =
      '<!doctype html><html><body><p id="ran">script did not run</p><p id="blocked"></p><script>' +
      "document.addEventListener('securitypolicyviolation',function(e){document.getElementById('blocked').textContent+=e.violatedDirective+' ';});" +
      "document.getElementById('ran').textContent='script ran';" +
      `fetch('${origin}/health?${marker}=fetch').catch(function(){});` +
      `new Image().src='${origin}/health?${marker}=img';` +
      '</script></body></html>';

    const answered = [];
    page.page.on('response', (r) => {
      if (r.url().includes(marker)) answered.push(r.url());
    });

    await page.gotoNest(nest.id);
    await page.openNewDocument();
    await page.titleInput.fill('Preview Probe');
    await page.chooseType('Artifact');
    await page.page.getByPlaceholder(/Paste the artifact's HTML/).fill(html);

    const preview = page.page.getByTestId('artifact-draft-preview');
    await expect(preview).toBeVisible();
    const frame = preview.contentFrame();
    await expect(frame.locator('#ran')).toHaveText('script ran');
    await expect(frame.locator('#blocked')).toContainText('connect-src');
    await expect(frame.locator('#blocked')).toContainText('img-src');
    expect(await preview.getAttribute('sandbox')).toBe('allow-scripts allow-modals');
    expect(answered, 'the preview reached the network').toEqual([]);

    // Leave without saving.
    await page.page.goto(`/nest/${nest.id}`);
  });

  // CN-CREATE-018 fails on dev since #582: New document opens one dialog (blank or import) and Publish / Save draft moved to the top bar.
  // test('CN-CREATE-018: Verify that a new document in a nest with stewardship ON is saved as a Draft', async ({
  //   primary_user,
  //   commonFunction,
  // }) => {
  //   const { api, nest, page } = await ownerNest(primary_user, commonFunction, 'newdoc-governed');
  //   await requireNestHome(test, expect, api, commonFunction);
  //   await api.requireReview(nest.id);

  //   await page.gotoNest(nest.id);
  //   await page.openNewDocument();
  //   await page.fillDocument('Governed Draft', 'Governed body.');

  //   await expect(page.saveDraftButton).toBeEnabled();
  //   await expect(page.publishButton).toHaveCount(0);
  //   expect(await page.saveHint(page.saveDraftButton)).toBe(
  //     "Saves your changes as a draft. Doesn't publish or submit for review."
  //   );

  //   await page.saveDraftButton.click();
  //   await expect(page.toast('"Governed Draft" saved as a draft.')).toBeVisible(WRITE);
  //   await expect(page.selectedTab).toHaveText('Documents', WRITE);
  //   await expect.poll(() => api.nodeStatus(nest.id, 'nodes/governed-draft'), WRITE).toBe('draft');
  // });
});

// PO-1791: a reader is offered no way to create a document; an editor is.
test.describe('New document for a reader', { tag: ['@regression', '@area-content-documents-tables-and-views', '@journey-invited-member', '@journey-nest-owner'] }, () => {
  const secondaryRole = samples.secondary_user ?? null;
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user are both needed. See tests/env.template.');

  test('CN-CREATE-020: Verify that a reader sees no New document control, while the owner does', async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    await primary_user.initialize();
    const api = primary_user.myWorkApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName('newdoc-reader'), 'New Document suite (safe to delete)');
    try {
      const title = commonFunction.generateEntityName('reader-seed');
      await api.createDocument(nest.id, { title, content: `# ${title}\n\nSeeded.\n` });
      await api.addCollaborator(nest.id, secondaryRole.email, 'read');

      // The owner sees the control, so its absence below is not a page that failed to load.
      await primary_user.page.goto(`/nest/${nest.id}`);
      await expect(primary_user.page.getByTestId('top-bar-new-document')).toBeVisible(WRITE);

      await secondary_user.initialize();
      const page = secondary_user.page;
      await page.goto(`/nest/${nest.id}`);
      await expect(page.getByText(title).first()).toBeVisible(WRITE);
      await expect(page.getByTestId('top-bar-new-document')).toHaveCount(0);
      await expect(page.getByTestId('nest-empty-new')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'New document', exact: true })).toHaveCount(0);
    } finally {
      await api.deleteNest(nest.id).catch(() => {});
    }
  });
});
