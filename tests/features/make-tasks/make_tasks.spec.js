/**
 * Make Tasks and Documents from a Selection — CN-PLAN-001 … CN-PLAN-019 (PO-1854)
 *
 * Page under test: the document page's editor selection menu
 * (ui/src/components/MarkdownEditor/MarkdownEditor.tsx, the TipTap
 * BubbleMenu) with its "Make N tasks" and "Make document" buttons, the
 * "Made 3 tasks · Undo" toast, and checklist lines that link a task (the
 * checkbox shows and writes the task's done state). The Board shows the
 * tasks the plan made.
 *
 * Conventions
 * -----------
 * - Nest Fernhill (an AUTO_ nest). primary_user is Priya, the owner.
 *   secondary_user is Dana, an editor (CN-PLAN-006, CN-PLAN-009), or Vic, a
 *   reader (CN-PLAN-012).
 * - "Q1 launch plan" is in folder `plans/`: five checklist lines under
 *   "Before launch" and a section "Launch day runbook" with one paragraph.
 *   Fernhill publishes edits directly. Its task rules put a new task in
 *   `stage:todo` (the Board's To do).
 * - Preconditions go through the REST API (`planInDocApi`); the step under
 *   test goes through the UI; the outcome is read back through the UI and the
 *   API. Rows that start "after EX-1" arrange EX-1's end state through REST
 *   (three tasks and the plan's lines `- [ ] [[<id>|<title>]]`, decision 1),
 *   except Undo, which needs the conversion itself.
 * - EX-13 (review on), EX-17 and EX-18 (MCP) are in
 *   test/task-convert-selection.test.ts.
 * - The server-under-test check: the suite skips while the server has no
 *   `context_convert`, and runs (and fails on the missing part) when
 *   CN_EXPECT_PLAN_IN_DOC is 1.
 * - The suite runs serially.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { PLAN_TASKS, RUNBOOK_PARAGRAPH, planBody, linkedIds } from '../../src/lib/plan_in_doc_api.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };

const DESCRIPTION = 'Make tasks suite (safe to delete)';
const [VENUE, JUNIPER, PRESS] = PLAN_TASKS;
const folderOf = (id) => id.slice(0, id.lastIndexOf('/'));
const bare = (tags) => (tags ?? []).map((t) => String(t).replace(/^#/, ''));

test.describe('Make tasks and documents from a selection', { tag: ['@regression', '@area-boards-and-tasks'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await Promise.resolve().then(cleanups.pop()).catch(() => {});
    }
  });

  /**
   * Priya's Fernhill with "Q1 launch plan". Skips unless the owner may create
   * nests, and while the server under test has no context_convert (unless
   * CN_EXPECT_PLAN_IN_DOC is 1).
   */
  async function fernhill(role, commonFunction, suffix, { content } = {}) {
    await role.initialize();
    const api = role.planInDocApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), DESCRIPTION);
    cleanups.push(() => api.deleteCreatedNests());
    cleanups.push(() => api.settleNotificationsFor(nest.id));
    if (process.env.CN_EXPECT_PLAN_IN_DOC !== '1') {
      const ships = await api.shipsPlanInDoc(nest.id);
      test.skip(!ships.convert, 'The server under test does not ship Make tasks yet (PO-1854).');
    }
    await api.setDefaultStage(nest.id, 'stage:todo');
    const plan = await api.createPlan(nest.id, content ? { content } : {});
    return { api, nest, plan, page: role.planInDocPage };
  }

  /** EX-1's end state through REST: three tasks, and the plan's lines link them. */
  async function afterEx1(owner) {
    const tasks = [];
    for (const title of [VENUE, JUNIPER, PRESS]) tasks.push(await owner.api.createTaskIn(owner.nest.id, { title }));
    const lines = PLAN_TASKS.map((t, i) => (i < 3 ? `- [ ] [[${tasks[i].id}|${t}]]` : `- [ ] ${t}`));
    await owner.api.updateDocument(owner.nest.id, owner.plan.id, { content: planBody({ lines }) });
    return tasks;
  }

  /** Share Fernhill with secondary_user (`write` = Dana, `read` = Vic) and open their session. */
  async function addPerson(owner, secondary, permission) {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    await owner.api.addCollaborator(owner.nest.id, secondaryRole.email, permission);
    await secondary.initialize();
    const api = secondary.planInDocApi;
    await api.settleInvitesFor(owner.nest.id);
    cleanups.push(() => api.settleNotificationsFor(owner.nest.id));
    return { api, page: secondary.planInDocPage };
  }

  /** Priya selects the first three lines and presses "Make 3 tasks"; returns the new task ids. */
  async function makeThreeTasks(owner) {
    const { page, api, nest, plan } = owner;
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    await page.selectLines(VENUE, PRESS);
    await page.makeTasksButton(3).click();
    await expect.poll(async () => linkedIds(await api.bodyOf(nest.id, plan.id)).length, WRITE).toBe(3);
    return linkedIds(await api.bodyOf(nest.id, plan.id));
  }

  test('CN-PLAN-001 EX-1 Make 3 tasks makes 3 unassigned tasks in To do, each line links its task by title, and a toast says "Made 3 tasks" with Undo', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-make');
    const { page, api, nest, plan } = owner;
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();

    await page.selectLines(VENUE, PRESS);
    await page.makeTasksButton(3).click();

    const toast = page.toast('Made 3 tasks');
    await expect(toast).toBeVisible(WRITE);
    await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect.poll(async () => linkedIds(await api.bodyOf(nest.id, plan.id)).length, WRITE).toBe(3);
    const body = await api.bodyOf(nest.id, plan.id);
    const ids = linkedIds(body);
    for (const [i, title] of [VENUE, JUNIPER, PRESS].entries()) {
      const node = await api.node(nest.id, ids[i]);
      expect(node.type).toBe('task');
      expect(node.title).toBe(title);
      expect(node.assignee ?? null).toBeNull();
      expect(node.completed_at ?? null).toBeNull();
      expect(bare(node.tags)).toContain('stage:todo');
      expect(folderOf(ids[i])).toBe(folderOf(plan.id));
      await expect(page.link(ids[i])).toBeVisible();
      await expect(page.link(ids[i])).toHaveText(title);
    }
    expect((await api.tasks(nest.id)).map((t) => t.id).sort()).toEqual([...ids].sort());
    // The two lines she didn't select are as typed.
    expect(body).toContain(`- [ ] ${PLAN_TASKS[3]}`);
    expect(body).toContain(`- [ ] ${PLAN_TASKS[4]}`);
  });

  test('CN-PLAN-002 EX-2 after Make 3 tasks, the Board shows the 3 tasks as cards in To do', { tag: ['@po-1854'] }, async ({ primary_user, commonFunction }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-board');
    const ids = await makeThreeTasks(owner);

    await owner.page.gotoBoard(owner.nest.id);

    for (const id of ids) {
      await expect(owner.page.boardCard(id)).toBeVisible(WRITE);
      expect(bare((await owner.api.node(owner.nest.id, id)).tags)).toContain('stage:todo');
    }
  });

  test('CN-PLAN-003 EX-3 a plain paragraph selection opens the menu with no Make task button', { tag: ['@po-1854'] }, async ({ primary_user, commonFunction }) => {
    const { page, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-paragraph');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    // Control: checklist lines do get the button.
    await page.selectLines(VENUE, JUNIPER);
    await expect(page.makeTasksButton(2)).toBeVisible();

    await page.selectLines(RUNBOOK_PARAGRAPH);

    await expect(page.selectionMenuBold).toBeVisible();
    await expect(page.anyMakeTasksButton).toHaveCount(0);
  });

  test('CN-PLAN-004 EX-4 2 checklist lines and 1 bullet line say "Make 2 tasks", and the bullet line is unchanged after', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const lines = PLAN_TASKS.map((t, i) => (i === 2 ? `- ${t}` : `- [ ] ${t}`));
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-mixed', { content: planBody({ lines }) });
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();

    await page.selectLines(VENUE, PRESS);

    await expect(page.makeTasksButton(2)).toBeVisible();
    await page.makeTasksButton(2).click();
    await expect.poll(async () => linkedIds(await api.bodyOf(nest.id, plan.id)).length, WRITE).toBe(2);
    expect(await api.bodyOf(nest.id, plan.id)).toContain(`- ${PRESS}\n`);
    expect(await api.tasks(nest.id)).toHaveLength(2);
  });

  test('CN-PLAN-005 EX-5 with 1 of 3 lines already a task the menu says "Make 2 tasks", and with every line a task there is no Make task button', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-already');
    const { page, api, nest, plan } = owner;
    const task = await api.createTaskIn(nest.id, { title: VENUE });
    const lines = PLAN_TASKS.map((t, i) => (i === 0 ? `- [ ] [[${task.id}|${t}]]` : `- [ ] ${t}`));
    await api.updateDocument(nest.id, plan.id, { content: planBody({ lines }) });
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();

    await page.dragSelect(page.link(task.id), page.lineText(PRESS));
    await expect(page.makeTasksButton(2)).toBeVisible();

    await page.dragSelect(page.link(task.id), page.link(task.id));
    await expect(page.selectionMenuBold).toBeVisible();
    await expect(page.anyMakeTasksButton).toHaveCount(0);
  });

  test('CN-PLAN-006 EX-6 Dana ticks "Send Juniper the renewal": the task gets the done tag and is Done on the Board, and the plan has no new version', { tag: ['@po-1854'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-tick');
    const tasks = await afterEx1(owner);
    const dana = await addPerson(owner, secondary_user, 'write');
    const versions = await owner.api.versionCount(owner.nest.id, owner.plan.id);
    await dana.page.gotoDocument(owner.nest.id, owner.plan.id);

    await dana.page.checkbox(JUNIPER).check();

    await expect.poll(() => owner.api.isDone(owner.nest.id, tasks[1].id), WRITE).toBe(true);
    expect(await owner.api.isDone(owner.nest.id, tasks[0].id)).toBe(false);
    expect(await owner.api.versionCount(owner.nest.id, owner.plan.id)).toBe(versions);
    await dana.page.gotoBoard(owner.nest.id);
    await expect(dana.page.boardCard(tasks[1].id)).toBeVisible(WRITE);
  });

  test('CN-PLAN-007 EX-7 a task moved to Done on the Board shows its line ticked when Priya opens the plan', { tag: ['@po-1854'] }, async ({ primary_user, commonFunction }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-board-done');
    const tasks = await afterEx1(owner);
    await owner.api.setTags(owner.nest.id, tasks[0].id, ['done']);
    expect(await owner.api.isDone(owner.nest.id, tasks[0].id)).toBe(true);

    await owner.page.gotoDocument(owner.nest.id, owner.plan.id);

    await expect(owner.page.checkbox(VENUE)).toBeChecked();
    await expect(owner.page.checkbox(JUNIPER)).not.toBeChecked();
  });

  test('CN-PLAN-008 EX-8 Undo in the toast, or Ctrl+Z as the next step, puts the 3 lines back as typed, removes the 3 tasks, and the Board shows none', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-undo');
    const { page, api, nest, plan } = owner;

    // Undo in the toast.
    let ids = await makeThreeTasks(owner);
    await page.toast('Made 3 tasks').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => api.bodyOf(nest.id, plan.id), WRITE).toBe(planBody());
    await expect.poll(async () => (await api.tasks(nest.id)).length, WRITE).toBe(0);
    await page.gotoBoard(nest.id);
    for (const id of ids) await expect(page.boardCard(id)).toHaveCount(0);

    // Ctrl+Z as her next step.
    ids = await makeThreeTasks(owner);
    await page.page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => api.bodyOf(nest.id, plan.id), WRITE).toBe(planBody());
    await expect.poll(async () => (await api.tasks(nest.id)).length, WRITE).toBe(0);
    await page.gotoBoard(nest.id);
    for (const id of ids) await expect(page.boardCard(id)).toHaveCount(0);
  });

  test('CN-PLAN-009 EX-9 Ctrl+Z after Dana changed one task puts 2 lines back, keeps her task linked, and says "Kept 1 task that Dana changed"', { tag: ['@po-1854'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-undo-kept');
    const dana = await addPerson(owner, secondary_user, 'write');
    const danaName = (await owner.api.displayNameOf(owner.nest.id, secondaryRole.email)) ?? '';
    const ids = await makeThreeTasks(owner);
    await dana.api.updateDocument(owner.nest.id, ids[2], { content: 'Three paragraphs, and a quote from Juniper.' });

    await owner.page.page.keyboard.press('ControlOrMeta+z');

    await expect(owner.page.toast(/Kept 1 task that .+ changed/)).toBeVisible(WRITE);
    if (danaName) await expect(owner.page.toast(`Kept 1 task that ${danaName} changed`)).toBeVisible();
    await expect.poll(async () => (await owner.api.tasks(owner.nest.id)).map((t) => t.id), WRITE).toEqual([ids[2]]);
    const body = await owner.api.bodyOf(owner.nest.id, owner.plan.id);
    expect(body).toContain(`- [ ] ${VENUE}\n`);
    expect(body).toContain(`- [ ] ${JUNIPER}\n`);
    expect(linkedIds(body)).toEqual([ids[2]]);
  });

  test('CN-PLAN-010 EX-10 Make document turns "Launch day runbook" into a document in the plan\'s folder, the section into one link line, with a "Made 1 document" toast', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-make-doc');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();

    await page.selectSection('Launch day runbook', RUNBOOK_PARAGRAPH);
    await page.makeDocumentButton.click();

    const toast = page.toast('Made 1 document');
    await expect(toast).toBeVisible(WRITE);
    await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect.poll(async () => (await api.bodyOf(nest.id, plan.id)).includes(RUNBOOK_PARAGRAPH), WRITE).toBe(false);
    const body = await api.bodyOf(nest.id, plan.id);
    expect(body).not.toContain('## Launch day runbook');
    const docLine = body.split('\n').find((l) => /^\[\[[^\]]+\]\]\s*$/.test(l));
    expect(docLine, body).toBeTruthy();
    const docId = docLine.match(/^\[\[([^\]|]+)/)[1];
    const doc = await api.node(nest.id, docId);
    expect(doc.title).toBe('Launch day runbook');
    expect(doc.type ?? 'document').toBe('document');
    expect(String(doc.content)).toContain(RUNBOOK_PARAGRAPH);
    expect(folderOf(docId)).toBe(folderOf(plan.id));
  });

  test('CN-PLAN-011 EX-11 a selection that does not start at a heading has no Make document button', { tag: ['@po-1854'] }, async ({ primary_user, commonFunction }) => {
    const { page, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-no-heading');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    // Control: heading and paragraph do get it.
    await page.selectSection('Launch day runbook', RUNBOOK_PARAGRAPH);
    await expect(page.makeDocumentButton).toBeVisible();

    await page.selectLines(RUNBOOK_PARAGRAPH);

    await expect(page.selectionMenuBold).toBeVisible();
    await expect(page.makeDocumentButton).toHaveCount(0);
  });

  test('CN-PLAN-012 EX-12 Vic, a reader, is offered no Make task or Make document and the task checkboxes are greyed', { tag: ['@po-1854'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-reader');
    const tasks = await afterEx1(owner);
    // Control: the owner is offered the menu button for the two lines left.
    await owner.page.gotoDocument(owner.nest.id, owner.plan.id);
    await expect(owner.page.checkbox(VENUE)).toBeEnabled();
    await owner.page.startEditing();
    await owner.page.selectLines(PLAN_TASKS[3], PLAN_TASKS[4]);
    await expect(owner.page.makeTasksButton(2)).toBeVisible();
    const vic = await addPerson(owner, secondary_user, 'read');

    await vic.page.gotoDocument(owner.nest.id, owner.plan.id);
    await expect(vic.page.startEditButton).toHaveCount(0);
    await vic.page.dragSelect(vic.page.taskLine(VENUE), vic.page.taskLine(PLAN_TASKS[4]));

    await expect(vic.page.anyMakeTasksButton).toHaveCount(0);
    await expect(vic.page.makeDocumentButton).toHaveCount(0);
    for (const title of [VENUE, JUNIPER, PRESS]) await expect(vic.page.checkbox(title)).toBeDisabled();
    for (const t of tasks) expect(await owner.api.isDone(owner.nest.id, t.id)).toBe(false);
  });

  test('CN-PLAN-013 EX-14 when the server fails, no task is made, no line changes, and the toast says "No tasks were made" with Try again', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-error');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    await page.page.route(
      (url) => url.pathname.includes('convert'),
      (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Server error' }) })
    );
    cleanups.push(() => page.page.unrouteAll({ behavior: 'ignoreErrors' }));

    await page.selectLines(VENUE, PRESS);
    await page.makeTasksButton(3).click();

    const toast = page.toast('No tasks were made');
    await expect(toast).toBeVisible(WRITE);
    await expect(toast.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(await api.tasks(nest.id)).toHaveLength(0);
    expect(await api.bodyOf(nest.id, plan.id)).toBe(planBody());
    expect(await page.editorText()).toContain(VENUE);
  });

  test('CN-PLAN-014 EX-15 while the server has not answered, the button reads "Making 3 tasks…" and the 3 lines can\'t be edited', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-loading');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    let release;
    const answered = new Promise((resolve) => {
      release = resolve;
    });
    await page.page.route(
      (url) => url.pathname.includes('convert'),
      async (route) => {
        await answered;
        await route.continue();
      }
    );
    cleanups.push(() => page.page.unrouteAll({ behavior: 'ignoreErrors' }));
    cleanups.push(() => release());

    await page.selectLines(VENUE, PRESS);
    await page.makeTasksButton(3).click();

    await expect(page.page.getByRole('button', { name: 'Making 3 tasks…' })).toBeVisible();
    await page.lineText(JUNIPER).click();
    await page.page.keyboard.type('ZZ');
    await expect(page.lineText(JUNIPER)).not.toContainText('ZZ');
    release();
    await expect(page.toast('Made 3 tasks')).toBeVisible(WRITE);
    expect(await api.bodyOf(nest.id, plan.id)).not.toContain('ZZ');
  });

  test('CN-PLAN-015 EX-16 3 checklist lines with one empty say "Make 2 tasks", and the empty line stays', { tag: ['@po-1854'] }, async ({ primary_user, commonFunction }) => {
    const lines = PLAN_TASKS.map((t, i) => (i === 1 ? '- [ ]' : `- [ ] ${t}`));
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-empty-line', { content: planBody({ lines }) });
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();

    await page.selectLines(VENUE, PRESS);

    await expect(page.makeTasksButton(2)).toBeVisible();
    await page.makeTasksButton(2).click();
    await expect.poll(async () => linkedIds(await api.bodyOf(nest.id, plan.id)).length, WRITE).toBe(2);
    expect((await api.bodyOf(nest.id, plan.id)).split('\n')).toContain('- [ ]');
    expect(await api.tasks(nest.id)).toHaveLength(2);
  });

  test('CN-PLAN-016 PO-1854 review P6: when the server refuses the conversion, the toast says the server\'s reason, not "No tasks were made"', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-refused');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    // A real refusal from the real server: the request names a line the plan
    // no longer has (as when someone else removed it), so it answers 400 with its reason.
    const GONE = '- [ ] Hire a DJ for the launch';
    await page.page.route(
      (url) => url.pathname.endsWith('/convert'),
      async (route) => {
        const sent = JSON.parse(route.request().postData() || '{}');
        await route.continue({ postData: JSON.stringify({ ...sent, lines: [GONE] }) });
      }
    );
    cleanups.push(() => page.page.unrouteAll({ behavior: 'ignoreErrors' }));
    const answered = page.page.waitForResponse((res) => new URL(res.url()).pathname.endsWith('/convert'));

    await page.selectLines(VENUE, PRESS);
    await page.makeTasksButton(3).click();

    const res = await answered;
    expect(res.status()).toBe(400);
    const reason = String((await res.json()).error ?? '');
    expect(reason).toContain('Hire a DJ for the launch');
    await expect(page.toast(reason)).toBeVisible(WRITE);
    await expect(page.toast('No tasks were made')).toHaveCount(0);
    expect(await api.tasks(nest.id)).toHaveLength(0);
  });

  test('CN-PLAN-017 PO-1854 walk W-B1: right after Make 1 task and after Make document (and after Undo then Make again), the new link is a normal link with its + within seconds, no reload, and its embed opens', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-fresh-link');
    const SOON = { timeout: 5_000 };
    /** The link to `id` is live in the page as it stands: not broken, its + shown, its embed opens. */
    const live = async (id, title) => {
      await expect(page.link(id)).toBeVisible(SOON);
      await expect(page.link(id)).not.toHaveClass(/wiki-link-broken/, SOON);
      await expect(page.toggle(id)).toBeVisible(SOON);
      await page.openEmbed(id);
      await expect(page.embedHeader(id)).toContainText(title, WRITE);
      await page.toggle(id).click();
      await expect(page.embed(id)).toHaveCount(0);
    };
    const docIdIn = (body) => body.split('\n').find((l) => /^\[\[[^\]]+\]\]\s*$/.test(l))?.match(/^\[\[([^\]|]+)/)?.[1];
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();

    // Make 1 task.
    await page.selectLines(PLAN_TASKS[3]);
    await page.makeTasksButton(1).click();
    await expect(page.toast('Made 1 task')).toBeVisible(WRITE);
    const [taskId] = linkedIds(await api.bodyOf(nest.id, plan.id));
    expect(taskId).toBeTruthy();
    await live(taskId, PLAN_TASKS[3]);

    // Make document.
    await page.selectSection('Launch day runbook', RUNBOOK_PARAGRAPH);
    await page.makeDocumentButton.click();
    const made = page.toast('Made 1 document');
    await expect(made).toBeVisible(WRITE);
    await expect.poll(async () => docIdIn(await api.bodyOf(nest.id, plan.id)), WRITE).toBeTruthy();
    const docId = docIdIn(await api.bodyOf(nest.id, plan.id));
    await live(docId, 'Launch day runbook');

    // Undo, then Make document again.
    await made.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => api.bodyOf(nest.id, plan.id), WRITE).toContain('## Launch day runbook');
    await page.selectSection('Launch day runbook', RUNBOOK_PARAGRAPH);
    await page.makeDocumentButton.click();
    await expect.poll(async () => docIdIn(await api.bodyOf(nest.id, plan.id)), WRITE).toBeTruthy();
    await live(docIdIn(await api.bodyOf(nest.id, plan.id)), 'Launch day runbook');
  });

  test('CN-PLAN-018 PO-1854 walk W-P1: after Dana\'s Make 2 tasks on a review-on nest, she is told the plan change is her draft and waits for review', { tag: ['@po-1854'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const owner = await fernhill(primary_user, commonFunction, 'plan-review-toast');
    const dana = await addPerson(owner, secondary_user, 'write');
    await owner.api.governNest(owner.nest.id);
    await dana.page.gotoDocument(owner.nest.id, owner.plan.id);
    await dana.page.startEditing();

    await dana.page.selectLines(VENUE, JUNIPER);
    await dana.page.makeTasksButton(2).click();

    await expect(dana.page.toast(/Made 2 tasks/)).toBeVisible(WRITE);
    await expect(dana.page.toasts.filter({ hasText: /draft/i }).filter({ hasText: /review/i })).toBeVisible(WRITE);
  });

  test('CN-PLAN-019 PO-1854 walk W-P7: after a keyboard selection (Shift+End), Tab reaches the menu\'s buttons and Enter on "Make 1 task" makes it', { tag: ['@po-1854'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const { page, api, nest, plan } = await fernhill(primary_user, commonFunction, 'plan-keyboard');
    await page.gotoDocument(nest.id, plan.id);
    await page.startEditing();
    await page.lineText(PLAN_TASKS[3]).click();
    await page.page.keyboard.press('Home');
    await page.page.keyboard.press('Shift+End');
    await expect(page.makeTasksButton(1)).toBeVisible(WRITE);

    const focused = () =>
      page.page.evaluate(() => {
        const el = document.activeElement;
        return el?.tagName === 'BUTTON' ? `BUTTON:${(el.getAttribute('aria-label') || el.textContent || '').trim()}` : el?.tagName ?? '';
      });
    await page.page.keyboard.press('Tab');
    expect(await focused(), 'Tab leaves the text for the menu').toMatch(/^BUTTON:/);
    for (let i = 0; i < 15 && (await focused()) !== 'BUTTON:Make 1 task'; i++) await page.page.keyboard.press('Tab');
    expect(await focused()).toBe('BUTTON:Make 1 task');
    await page.page.keyboard.press('Enter');

    await expect.poll(async () => linkedIds(await api.bodyOf(nest.id, plan.id)).length, WRITE).toBe(1);
  });
});
