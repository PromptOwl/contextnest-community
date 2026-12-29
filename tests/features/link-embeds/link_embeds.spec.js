/**
 * Open Any [[link]] in Place — CN-EMBED-001 … CN-EMBED-022 (PO-1855, PO-2094)
 *
 * Page under test: the document page (ui/src/components/DocumentEditor.tsx):
 * the + beside every [[link]] in the read view and the editor
 * (ui/src/components/DocumentViewer.tsx, MarkdownEditor/extensions/WikiLink.ts),
 * and the one embed component it opens under the line: header (chevron,
 * title, type, a task's status, assignee and due, Open), the node's text
 * (editable when the person may edit the node), and the line under it.
 *
 * Conventions
 * -----------
 * - Nest Fernhill (an AUTO_ nest). primary_user is Priya, the owner.
 *   secondary_user is Dana, an editor (assigned "Send Juniper the renewal"),
 *   or Vic: a reader (CN-EMBED-008) or someone who reads only the `plans/`
 *   folder (CN-EMBED-009).
 * - "Q1 launch plan" (folder `plans/`) links the tasks "Book the venue for the
 *   launch event", "Send Juniper the renewal" and "Draft the press note"
 *   (`- [ ] [[<id>|<title>]]`) and the document "Launch day runbook", which
 *   links back to the plan. "Send Juniper the renewal" is due Feb 20 and
 *   links "Pricing plan", which links "Seat price history". The task
 *   "Pricing review" is in `finance/`.
 * - Preconditions go through the REST API (`planInDocApi`); the step under
 *   test goes through the UI; the outcome is read back through the UI and the
 *   API.
 * - EX-18 (MCP include_links) is in test/wiki-embed-links.test.ts, EX-19
 *   (public reader) in test/publish-embed-hidden-links.test.ts.
 * - The server-under-test check: the suite skips while `context_get` has no
 *   `include_links`, and runs (and fails on the missing part) when
 *   CN_EXPECT_PLAN_IN_DOC is 1.
 * - The suite runs serially.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };

const DESCRIPTION = 'Link embeds suite (safe to delete)';
const PLAN = 'Q1 launch plan';
const VENUE = 'Book the venue for the launch event';
const JUNIPER = 'Send Juniper the renewal';
const PRESS = 'Draft the press note';
const RUNBOOK = 'Launch day runbook';
const JUNIPER_BODY = 'Send the renewal to Juniper before the end of the month.';
const RUNBOOK_BODY = 'Doors open at nine.';
const HIDDEN_TITLE = 'Pricing review';
const HIDDEN_BODY = 'Raise the seat price by twelve percent in Q2.';
const NEW_LINE = 'Ask for a signed copy by Feb 25';

test.describe('Open any link in place', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await Promise.resolve().then(cleanups.pop()).catch(() => {});
    }
  });

  /**
   * Priya's Fernhill with the plan, its linked tasks and documents. `person`
   * shares it with secondary_user first (`write` = Dana, `read` = Vic, `none`
   * = not shared). Skips unless the owner may create nests, and while the
   * server under test has no include_links (unless CN_EXPECT_PLAN_IN_DOC is 1).
   */
  async function fernhill(role, commonFunction, suffix, { person = 'none', secondary = null, extraPlanLines = [] } = {}) {
    await role.initialize();
    const api = role.planInDocApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), DESCRIPTION);
    cleanups.push(() => api.deleteCreatedNests());
    cleanups.push(() => api.settleNotificationsFor(nest.id));
    if (process.env.CN_EXPECT_PLAN_IN_DOC !== '1') {
      const ships = await api.shipsPlanInDoc(nest.id);
      test.skip(!ships.embeds, 'The server under test does not ship link embeds yet (PO-1855).');
    }
    let other = null;
    if (person !== 'none') {
      test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
      await api.addCollaborator(nest.id, secondaryRole.email, person);
      await secondary.initialize();
      other = { api: secondary.planInDocApi, page: secondary.planInDocPage };
      await other.api.settleInvitesFor(nest.id);
      cleanups.push(() => other.api.settleNotificationsFor(nest.id));
    }
    await api.setDefaultStage(nest.id, 'stage:todo');
    const seat = await api.createDocIn(nest.id, { title: 'Seat price history', content: '2025: 40. 2026: 45.' });
    const pricing = await api.createDocIn(nest.id, { title: 'Pricing plan', content: `Seat prices. See [[${seat.id}|Seat price history]].` });
    const venue = await api.createTaskIn(nest.id, { title: VENUE, content: 'Two rooms.' });
    const juniper = await api.createTaskIn(nest.id, {
      title: JUNIPER,
      content: `${JUNIPER_BODY}\n\nPricing: [[${pricing.id}|Pricing plan]]`,
      due: '2027-02-20',
      ...(person === 'write' ? { assignee: secondaryRole.email } : {}),
    });
    const press = await api.createTaskIn(nest.id, { title: PRESS, content: 'Three paragraphs.' });
    const plan = await api.createPlan(nest.id, { content: `# ${PLAN}\n` });
    const runbook = await api.createDocIn(nest.id, { title: RUNBOOK, content: `${RUNBOOK_BODY} Back to [[${plan.id}|${PLAN}]].` });
    await api.updateDocument(nest.id, plan.id, {
      content: [
        `# ${PLAN}`,
        '',
        `- [ ] [[${venue.id}|${VENUE}]]`,
        `- [ ] [[${juniper.id}|${JUNIPER}]]`,
        `- [ ] [[${press.id}|${PRESS}]]`,
        ...extraPlanLines,
        '',
        `[[${runbook.id}|${RUNBOOK}]]`,
        '',
      ].join('\n'),
    });
    return { api, nest, plan, venue, juniper, press, runbook, pricing, seat, page: role.planInDocPage, other };
  }

  test('CN-EMBED-001 EX-1 each of the plan\'s 4 links has a + right after it', { tag: ['@po-1855'] }, async ({ primary_user, commonFunction }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-plus');

    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await expect(f.page.toggles).toHaveCount(4);
    for (const node of [f.venue, f.juniper, f.press, f.runbook]) {
      const link = f.page.link(node.id);
      const plus = f.page.toggle(node.id);
      await expect(plus).toBeVisible();
      await expect(plus).toHaveAttribute('aria-expanded', 'false');
      const l = await link.boundingBox();
      const p = await plus.boundingBox();
      expect(p.x).toBeGreaterThanOrEqual(l.x + l.width - 4);
      expect(p.x).toBeLessThan(l.x + l.width + 40);
      expect(Math.abs(p.y + p.height / 2 - (l.y + l.height / 2))).toBeLessThan(l.height);
    }
  });

  test('CN-EMBED-002 EX-2 clicking the words of a link still opens its page', { tag: ['@po-1855'] }, async ({ primary_user, commonFunction }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-navigate');
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await expect(f.page.toggle(f.juniper.id)).toBeVisible();

    await f.page.link(f.juniper.id).click();

    await expect(f.page.page).toHaveURL(new RegExp(`doc=${encodeURIComponent(f.juniper.id)}`), WRITE);
    await expect(f.page.title).toHaveValue(JUNIPER);
  });

  test('CN-EMBED-003 EX-3 + opens an embed under the line with title, Task, To do, Dana Cole, Due Feb 20, Open and the task\'s text; + is now −; the plan has no new version', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-open', { person: 'write', secondary: secondary_user });
    const danaName = (await f.api.displayNameOf(f.nest.id, secondaryRole.email)) ?? secondaryRole.email;
    const versions = await f.api.versionCount(f.nest.id, f.plan.id);
    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await f.page.openEmbed(f.juniper.id);

    const embed = f.page.embed(f.juniper.id);
    await expect(embed).toBeVisible(WRITE);
    const header = f.page.embedHeader(f.juniper.id);
    for (const words of [JUNIPER, 'Task', 'To do', danaName, 'Due Feb 20']) await expect(header).toContainText(words);
    await expect(header.getByRole('button', { name: 'Open' }).or(header.getByRole('link', { name: 'Open' }))).toBeVisible();
    await expect(f.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY);
    await expect(f.page.toggle(f.juniper.id)).toHaveAttribute('aria-expanded', 'true');
    // Under the line: below the link.
    expect((await embed.boundingBox()).y).toBeGreaterThan((await f.page.link(f.juniper.id).boundingBox()).y);
    expect(await f.api.versionCount(f.nest.id, f.plan.id)).toBe(versions);
  });

  test('CN-EMBED-004 EX-4 − or the chevron closes the embed, and every embed is closed when the plan is opened again', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-close');
    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await f.page.openEmbed(f.juniper.id);
    await expect(f.page.embed(f.juniper.id)).toBeVisible(WRITE);
    await f.page.toggle(f.juniper.id).click();
    await expect(f.page.embed(f.juniper.id)).toHaveCount(0);

    await f.page.openEmbed(f.juniper.id);
    await expect(f.page.embed(f.juniper.id)).toBeVisible(WRITE);
    await f.page.embedCollapse(f.juniper.id).click();
    await expect(f.page.embed(f.juniper.id)).toHaveCount(0);
    await expect(f.page.toggle(f.juniper.id)).toHaveAttribute('aria-expanded', 'false');

    await f.page.openEmbed(f.juniper.id);
    await f.page.openEmbed(f.runbook.id);
    await expect(f.page.embeds).toHaveCount(2, WRITE);
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await expect(f.page.toggles).toHaveCount(4);
    await expect(f.page.embeds).toHaveCount(0);
  });

  test('CN-EMBED-005 EX-5 Dana\'s line typed in the embed is saved to the task as its next version, the embed says so, and the plan has no new version', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-edit', { person: 'write', secondary: secondary_user });
    const dana = f.other;
    const taskVersions = await f.api.versionCount(f.nest.id, f.juniper.id);
    const planVersions = await f.api.versionCount(f.nest.id, f.plan.id);
    await dana.page.gotoDocument(f.nest.id, f.plan.id);
    await dana.page.openEmbed(f.juniper.id);
    await expect(dana.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY, WRITE);

    await dana.page.typeInEmbed(f.juniper.id, NEW_LINE);

    await expect.poll(() => f.api.bodyOf(f.nest.id, f.juniper.id), WRITE).toContain(NEW_LINE);
    expect(await f.api.versionCount(f.nest.id, f.juniper.id)).toBe(taskVersions + 1);
    await expect(dana.page.embedStatus(f.juniper.id)).toContainText(/Saved to the task/, WRITE);
    expect(await f.api.versionCount(f.nest.id, f.plan.id)).toBe(planVersions);
    expect(await f.api.bodyOf(f.nest.id, f.plan.id)).not.toContain(NEW_LINE);
  });

  test('CN-EMBED-006 EX-6 Dana\'s new line shows in the embed of the same task in "Juniper account notes", on the Board and in her My Work', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-same-task', { person: 'write', secondary: secondary_user });
    await f.other.api.updateDocument(f.nest.id, f.juniper.id, { content: `${JUNIPER_BODY}\n\n${NEW_LINE}` });
    const notes = await f.api.createDocIn(f.nest.id, { title: 'Juniper account notes', content: `Renewal: [[${f.juniper.id}|${JUNIPER}]]` });

    await f.page.gotoDocument(f.nest.id, notes.id);
    await f.page.openEmbed(f.juniper.id);

    await expect(f.page.embedBody(f.juniper.id)).toContainText(NEW_LINE, WRITE);
    await f.page.gotoBoard(f.nest.id);
    await expect(f.page.boardCard(f.juniper.id)).toBeVisible(WRITE);
    expect(JSON.stringify(await f.other.api.myWork())).toContain(f.juniper.id);
  });

  test('CN-EMBED-007 EX-7 when Dana saves first, Priya\'s save is checked against Dana\'s version: rebased, or she is told the task changed', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-two-people', { person: 'write', secondary: secondary_user });
    const dana = f.other;
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await f.page.openEmbed(f.juniper.id);
    await expect(f.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY, WRITE);
    await dana.page.gotoDocument(f.nest.id, f.plan.id);
    await dana.page.openEmbed(f.juniper.id);
    await expect(dana.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY, WRITE);
    const before = await f.api.versionCount(f.nest.id, f.juniper.id);

    await dana.page.typeInEmbed(f.juniper.id, 'Dana: renewal sent');
    await expect.poll(() => f.api.bodyOf(f.nest.id, f.juniper.id), WRITE).toContain('Dana: renewal sent');
    await f.page.typeInEmbed(f.juniper.id, 'Priya: call them Monday');

    const toldChanged = f.page.embed(f.juniper.id).getByText(/changed/i);
    await expect
      .poll(
        async () => {
          const body = await f.api.bodyOf(f.nest.id, f.juniper.id);
          const rebased = body.includes('Dana: renewal sent') && body.includes('Priya: call them Monday');
          return rebased || (await toldChanged.isVisible().catch(() => false));
        },
        WRITE
      )
      .toBe(true);
    // Dana's save is never lost.
    expect(await f.api.bodyOf(f.nest.id, f.juniper.id)).toContain('Dana: renewal sent');
    expect(await f.api.versionCount(f.nest.id, f.juniper.id)).toBeGreaterThan(before);
  });

  test('CN-EMBED-008 EX-8 Vic\'s embed is read only: "Read only · you can view this task", no caret, and the task\'s checkbox is greyed', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-reader', { person: 'read', secondary: secondary_user });
    const vic = f.other;
    await vic.page.gotoDocument(f.nest.id, f.plan.id);

    await vic.page.openEmbed(f.juniper.id);

    const embed = vic.page.embed(f.juniper.id);
    await expect(embed).toBeVisible(WRITE);
    await expect(embed).toContainText('Read only · you can view this task');
    await expect(vic.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY);
    await expect(embed.locator('[contenteditable="true"]')).toHaveCount(0);
    await expect(vic.page.checkbox(JUNIPER)).toBeDisabled();
  });

  test('CN-EMBED-009 EX-9 a linked task Vic can\'t open shows "1 item you can\'t open" with no title, no + and no preview, like a made-up id, and the page gets no field of it', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    const f = await fernhill(primary_user, commonFunction, 'embed-hidden', {
      extraPlanLines: ['- [ ] [[nodes/finance/pricing-review]]', '- [ ] [[nodes/finance/no-such-item]]'],
    });
    const hidden = await f.api.createTaskIn(f.nest.id, { title: HIDDEN_TITLE, content: HIDDEN_BODY, folder: 'finance' });
    expect(hidden.id).toBe('nodes/finance/pricing-review');
    // Vic reads the plans folder only.
    await f.api.shareFolder(f.nest.id, { email: secondaryRole.email, folder: 'nodes/plans' });
    await secondary_user.initialize();
    const vic = secondary_user.planInDocPage;
    cleanups.push(() => secondary_user.planInDocApi.settleNotificationsFor(f.nest.id));
    const seen = vic.captureResponses();

    await vic.gotoDocument(f.nest.id, f.plan.id);

    // Control: a task he can open has its +.
    await expect(vic.toggle(f.juniper.id)).toBeVisible(WRITE);
    await expect(vic.cantOpen).toHaveCount(2);
    await expect(vic.toggle(hidden.id)).toHaveCount(0);
    await expect(vic.toggle('nodes/finance/no-such-item')).toHaveCount(0);
    await expect(vic.toggles).toHaveCount(4);
    await vic.cantOpen.first().hover();
    await expect(vic.page.getByText(HIDDEN_TITLE)).toHaveCount(0);
    await expect(vic.page.getByText(HIDDEN_BODY)).toHaveCount(0);
    const all = seen.join('\n');
    expect(all).not.toContain(HIDDEN_TITLE);
    expect(all).not.toContain(HIDDEN_BODY);
  });

  test('CN-EMBED-010 EX-10 Dana\'s embed of her document in review shows her draft, labelled "Your draft · In review", and her edits go into that draft', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    // Tasks publish on every save (board work skips review), so the node holding a waiting draft is a linked document.
    const f = await fernhill(primary_user, commonFunction, 'embed-own-draft', { person: 'write', secondary: secondary_user });
    const dana = f.other;
    const runbookBody = await f.api.bodyOf(f.nest.id, f.runbook.id);
    await f.api.governNest(f.nest.id);
    await dana.api.updateDocument(f.nest.id, f.runbook.id, { content: `${runbookBody}\n\nDraft: open the doors at eight.` });
    await dana.api.submitForReview(f.nest.id, f.runbook.id);
    await dana.page.gotoDocument(f.nest.id, f.plan.id);

    await dana.page.openEmbed(f.runbook.id);

    const embed = dana.page.embed(f.runbook.id);
    await expect(embed).toContainText('Your draft · In review', WRITE);
    await expect(dana.page.embedBody(f.runbook.id)).toContainText('Draft: open the doors at eight.');
    await dana.page.typeInEmbed(f.runbook.id, NEW_LINE);
    await expect.poll(() => dana.api.bodyOf(f.nest.id, f.runbook.id), WRITE).toContain(NEW_LINE);
    expect(await f.api.approvedBodyOf(f.nest.id, f.runbook.id)).not.toContain(NEW_LINE);
  });

  test('CN-EMBED-011 EX-11 while Dana\'s draft is in review, Priya\'s embed shows the published version, labelled "Published · version N"', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    // Tasks publish on every save (board work skips review), so the node holding a waiting draft is a linked document.
    const f = await fernhill(primary_user, commonFunction, 'embed-others-draft', { person: 'write', secondary: secondary_user });
    const runbookBody = await f.api.bodyOf(f.nest.id, f.runbook.id);
    // Two more published versions before review is on.
    await f.api.updateDocument(f.nest.id, f.runbook.id, { content: `${runbookBody}\n\nDoors v2.` });
    await f.api.updateDocument(f.nest.id, f.runbook.id, { content: `${runbookBody}\n\nDoors v3.` });
    await f.api.governNest(f.nest.id);
    await f.other.api.updateDocument(f.nest.id, f.runbook.id, { content: `${runbookBody}\n\nDraft: open the doors at eight.` });
    await f.other.api.submitForReview(f.nest.id, f.runbook.id);
    const published = await f.api.approvedVersion(f.nest.id, f.runbook.id);
    expect(published).not.toBeNull();
    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await f.page.openEmbed(f.runbook.id);

    const embed = f.page.embed(f.runbook.id);
    await expect(embed).toContainText(`Published · version ${published}`, WRITE);
    await expect(f.page.embedBody(f.runbook.id)).toContainText('Doors v3.');
    await expect(f.page.embedBody(f.runbook.id)).not.toContainText('Draft: open the doors at eight.');
  });

  test('CN-EMBED-012 EX-12 a deleted task\'s open embed says "This item was deleted" and closes; its link is broken with no +, and its checkbox ticks as plain text', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-deleted');
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await f.page.openEmbed(f.press.id);
    await expect(f.page.embedBody(f.press.id)).toContainText('Three paragraphs.', WRITE);

    await f.api.deleteNode(f.nest.id, f.press.id);
    expect(await f.api.nodeStatusCode(f.nest.id, f.press.id)).toBe(404);
    await f.page.refocus();

    await expect(f.page.main.getByText('This item was deleted')).toBeVisible(WRITE);
    await expect(f.page.embed(f.press.id)).toHaveCount(0, WRITE);
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await expect(f.page.toggle(f.juniper.id)).toBeVisible(WRITE);
    await expect(f.page.link(f.press.id)).toHaveClass(/wiki-link-broken/);
    await expect(f.page.toggle(f.press.id)).toHaveCount(0);
    await f.page.checkbox(PRESS).click();
    await expect(f.page.checkbox(PRESS)).toBeChecked();
    await expect.poll(() => f.api.bodyOf(f.nest.id, f.plan.id), WRITE).toContain(`- [x] [[${f.press.id}|${PRESS}]]`);
  });

  test('CN-EMBED-013 EX-13 inside the embed of Pricing plan (level 2), "Seat price history" has no +, and clicking it opens its page', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-depth');
    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await f.page.openEmbed(f.juniper.id);
    const level1 = f.page.embed(f.juniper.id);
    await expect(level1).toBeVisible(WRITE);
    await f.page.openEmbed(f.pricing.id, level1);
    const level2 = f.page.embed(f.pricing.id, level1);
    await expect(level2).toBeVisible(WRITE);

    await expect(f.page.link(f.seat.id, level2)).toBeVisible();
    await expect(f.page.toggle(f.seat.id, level2)).toHaveCount(0);
    await f.page.link(f.seat.id, level2).click();
    await expect(f.page.page).toHaveURL(new RegExp(`doc=${encodeURIComponent(f.seat.id)}`), WRITE);
  });

  test('CN-EMBED-014 EX-14 inside the embed of "Launch day runbook", its link back to the plan has no +', { tag: ['@po-1855'] }, async ({ primary_user, commonFunction }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-loop');
    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await f.page.openEmbed(f.runbook.id);

    const embed = f.page.embed(f.runbook.id);
    await expect(f.page.embedBody(f.runbook.id)).toContainText(RUNBOOK_BODY, WRITE);
    await expect(f.page.link(f.plan.id, embed)).toBeVisible();
    await expect(f.page.toggle(f.plan.id, embed)).toHaveCount(0);
  });

  test('CN-EMBED-015 EX-15 + beside "Launch day runbook" opens the same embed with "Document" in its header and the runbook\'s text, editable by Priya', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-document');
    await f.page.gotoDocument(f.nest.id, f.plan.id);

    await f.page.openEmbed(f.runbook.id);

    await expect(f.page.embedHeader(f.runbook.id)).toContainText('Document', WRITE);
    await expect(f.page.embedHeader(f.runbook.id)).toContainText(RUNBOOK);
    await expect(f.page.embedBody(f.runbook.id)).toContainText(RUNBOOK_BODY);
    await expect(f.page.embedEditable(f.runbook.id)).toBeVisible();
  });

  test('CN-EMBED-016 EX-16 before the task has loaded, the embed shows one line "Opening…" at a fixed height, then the task', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-loading');
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await expect(f.page.toggle(f.juniper.id)).toBeVisible(WRITE);
    let release;
    const answered = new Promise((resolve) => {
      release = resolve;
    });
    const slug = f.juniper.id.split('/').pop();
    await f.page.page.route(
      (url) => decodeURIComponent(url.toString()).includes(slug),
      async (route) => {
        await answered;
        await route.continue();
      }
    );
    cleanups.push(() => f.page.page.unrouteAll({ behavior: 'ignoreErrors' }));
    cleanups.push(() => release());

    await f.page.openEmbed(f.juniper.id);

    const embed = f.page.embed(f.juniper.id);
    await expect(embed.getByText('Opening…')).toBeVisible();
    const first = (await embed.boundingBox()).height;
    await f.page.page.evaluate(() => new Promise((r) => {
      let n = 0;
      const tick = () => (++n >= 10 ? r() : requestAnimationFrame(tick));
      requestAnimationFrame(tick);
    }));
    expect((await embed.boundingBox()).height).toBe(first);
    await expect(f.page.embedBody(f.juniper.id)).toHaveCount(0);
    release();
    await expect(f.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY, WRITE);
    await expect(embed.getByText('Opening…')).toHaveCount(0);
  });

  test('CN-EMBED-017 EX-17 when the server fails to send the task, the embed says "Couldn\'t open this item" with Try again, and the plan is not affected', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-error');
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await expect(f.page.toggle(f.juniper.id)).toBeVisible(WRITE);
    const planBody = await f.api.bodyOf(f.nest.id, f.plan.id);
    const slug = f.juniper.id.split('/').pop();
    const fail = (url) => decodeURIComponent(url.toString()).includes(slug);
    await f.page.page.route(fail, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Server error' }) })
    );
    cleanups.push(() => f.page.page.unrouteAll({ behavior: 'ignoreErrors' }));

    await f.page.openEmbed(f.juniper.id);

    const embed = f.page.embed(f.juniper.id);
    await expect(embed).toContainText("Couldn't open this item", WRITE);
    const retry = embed.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeVisible();
    await expect(f.page.title).toHaveValue(PLAN);
    await expect(f.page.link(f.venue.id)).toBeVisible();
    expect(await f.api.bodyOf(f.nest.id, f.plan.id)).toBe(planBody);
    await f.page.page.unroute(fail);
    await retry.click();
    await expect(f.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY, WRITE);
  });

  test('CN-EMBED-018 PO-1855 review B5: a line typed in an open embed and closed with − at once (inside the 800 ms save delay) is saved', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-quick-close');
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await f.page.openEmbed(f.juniper.id);
    await expect(f.page.embedBody(f.juniper.id)).toContainText(JUNIPER_BODY, WRITE);

    await f.page.typeInEmbed(f.juniper.id, NEW_LINE);
    const typed = Date.now();
    await f.page.embedCollapse(f.juniper.id).click();
    expect(Date.now() - typed, 'closed inside the save delay').toBeLessThan(800);
    await expect(f.page.embed(f.juniper.id)).toHaveCount(0);

    await expect.poll(() => f.api.bodyOf(f.nest.id, f.juniper.id), { timeout: 15_000 }).toContain(NEW_LINE);
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await f.page.openEmbed(f.juniper.id);
    await expect(f.page.embedBody(f.juniper.id)).toContainText(NEW_LINE, WRITE);
  });

  test('CN-EMBED-019 PO-1855 walk W-B2: in a loose list (blank lines between items, as the editor saves it), a folder grantee sees "1 item you can\'t open" for a [[id|title]] line and a bare-id line, never the title or the id (tight list: the same)', { tag: ['@po-1855'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    const f = await fernhill(primary_user, commonFunction, 'embed-loose');
    const hidden = await f.api.createTaskIn(f.nest.id, { title: HIDDEN_TITLE, content: HIDDEN_BODY, folder: 'finance' });
    const bands = await f.api.createTaskIn(f.nest.id, { title: 'Salary bands', content: 'Band C moves up.', folder: 'finance' });
    const items = [
      `- [ ] [[${f.venue.id}|${VENUE}]]`,
      `- [ ] [[${hidden.id}|${HIDDEN_TITLE}]]`,
      `- [ ] [[${bands.id}]]`,
      `- [ ] [[${f.juniper.id}|${JUNIPER}]]`,
    ];
    const planWith = (sep) => `# ${PLAN}\n\n${items.join(sep)}\n`;
    // Gail (secondary_user) reads the plans folder only.
    await f.api.shareFolder(f.nest.id, { email: secondaryRole.email, folder: 'nodes/plans' });
    await secondary_user.initialize();
    const gail = secondary_user.planInDocPage;
    cleanups.push(() => secondary_user.planInDocApi.settleNotificationsFor(f.nest.id));
    const unseen = async (layout) => {
      await expect(gail.toggle(f.juniper.id), `${layout}: control, a task she can open`).toBeVisible(WRITE);
      await expect.soft(gail.cantOpen, `${layout}: "1 item you can't open" per hidden line`).toHaveCount(2);
      await expect.soft(gail.main.getByText(HIDDEN_TITLE), layout).toHaveCount(0);
      await expect.soft(gail.main.getByText(hidden.id), layout).toHaveCount(0);
      await expect.soft(gail.main.getByText(bands.id), layout).toHaveCount(0);
      await expect.soft(gail.main.locator('.wiki-link-broken'), `${layout}: no broken link`).toHaveCount(0);
    };

    // Control: a tight list.
    await f.api.updateDocument(f.nest.id, f.plan.id, { content: planWith('\n') });
    await gail.gotoDocument(f.nest.id, f.plan.id);
    await unseen('tight list');

    // A loose list.
    await f.api.updateDocument(f.nest.id, f.plan.id, { content: planWith('\n\n') });
    await gail.gotoDocument(f.nest.id, f.plan.id);
    await unseen('loose list');
  });

  test('CN-EMBED-020 PO-1855 walk W-P2: in the editor, an open embed whose task is deleted closes, or shows only the deleted notice with no editor', { tag: ['@po-1855'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-deleted-editor');
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await f.page.startEditing();
    await f.page.openEmbed(f.press.id);
    await expect(f.page.embedBody(f.press.id)).toContainText('Three paragraphs.', WRITE);

    await f.api.deleteNode(f.nest.id, f.press.id);
    expect(await f.api.nodeStatusCode(f.nest.id, f.press.id)).toBe(404);
    await f.page.refocus();

    await expect(f.page.main.getByText('This item was deleted')).toBeVisible(WRITE);
    await expect
      .poll(
        async () => {
          if ((await f.page.embed(f.press.id).count()) === 0) return 'closed';
          return (await f.page.embedEditable(f.press.id).count()) === 0 ? 'notice only' : 'still an editor';
        },
        { timeout: 10_000 }
      )
      .not.toBe('still an editor');
    await expect(f.page.main.getByText('Three paragraphs.')).toHaveCount(0);
  });

  test('CN-EMBED-021 PO-2094: a folder grantee sees "1 item you can\'t open" for a hidden task in a sentence and on its own line, never its title, also while the page loads', { tag: ['@po-2094'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    const f = await fernhill(primary_user, commonFunction, 'embed-sentence');
    const hidden = await f.api.createTaskIn(f.nest.id, { title: HIDDEN_TITLE, content: HIDDEN_BODY, folder: 'finance' });
    await f.api.updateDocument(f.nest.id, f.plan.id, {
      content: [
        `# ${PLAN}`,
        `Prices are in [[${hidden.id}|${HIDDEN_TITLE}]] for now.`,
        `[[${hidden.id}|${HIDDEN_TITLE}]]`,
        `The room is in [[${f.venue.id}#Rooms|${VENUE}]] too.`,
      ].join('\n\n'),
    });
    await f.api.shareFolder(f.nest.id, { email: secondaryRole.email, folder: 'nodes/plans' });
    await secondary_user.initialize();
    const vic = secondary_user.planInDocPage;
    cleanups.push(() => secondary_user.planInDocApi.settleNotificationsFor(f.nest.id));
    // Hold the nest's list, to see the page before it arrives.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await vic.page.route(/\/nests\/[^/]+\/nodes(\?.*)?$/, async (route) => { await held; await route.fallback(); });
    try {
      await vic.gotoDocument(f.nest.id, f.plan.id);
      await expect(vic.main.getByText('Prices are in … for now.')).toBeVisible(WRITE);
      await expect(vic.main.getByText(HIDDEN_TITLE)).toHaveCount(0);
    } finally {
      release();
    }

    await expect(vic.main.getByText("Prices are in 1 item you can't open for now.")).toBeVisible(WRITE);
    await expect(vic.cantOpen).toHaveCount(2);
    await expect(vic.main.getByText(HIDDEN_TITLE)).toHaveCount(0);
    await expect(vic.toggle(hidden.id)).toHaveCount(0);
    await expect(vic.toggle(f.venue.id), 'a link to a section of a task he can open').toBeVisible();
  });

  test('CN-EMBED-022 PO-2094: in Preview, the owner sees a link to a document that does not exist as broken, with its name', { tag: ['@po-2094'] }, async ({
    primary_user,
    commonFunction,
  }) => {
    const f = await fernhill(primary_user, commonFunction, 'embed-preview');
    await f.api.updateDocument(f.nest.id, f.plan.id, { content: `# ${PLAN}\n\nNext is [[Budget 2027]].\n` });
    await f.page.gotoDocument(f.nest.id, f.plan.id);
    await expect(f.page.editor).toBeVisible(WRITE);
    await f.page.page.getByTitle(/^Preview/).first().click();

    const link = f.page.main.locator('button.wiki-link[data-wiki-target="Budget 2027"]');
    await expect(link).toHaveText('«Budget 2027»');
    await expect(link).toHaveClass(/wiki-link-broken/);
    await expect(f.page.cantOpen).toHaveCount(0);
  });
});
