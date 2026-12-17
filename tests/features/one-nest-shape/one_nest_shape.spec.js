/**
 * One nest shape — CN-SHAPE-001 … CN-SHAPE-006 (PR #771, rollup 1/12)
 *
 * The flows that run across screens in One nest shape: a decision from Home
 * to the nest's Stream and back, where a nest opens, Setup by role, the old
 * tab links, and getting around (breadcrumb, Views menu, My tasks › All).
 *
 * Components under test: ui/src/components/NestView.tsx (the three views and
 * Setup), nest/NestStream.tsx, nest/NestSetupPage.tsx, nest/NestOpensOnPicker.tsx,
 * nest/NestViewSwitch.tsx, TopBarTools.tsx, HomeRail.tsx, and App.tsx (the
 * breadcrumb and the retired ?tab= links).
 *
 * Each example's own rule is pinned by its unit or server test (named in each
 * case). These cases check that the screens agree with each other, which is
 * where the walkthrough of this rollup found its bugs.
 *
 * Conventions
 * -----------
 * - A nest per test, created through REST, deleted after it (as CN-HOME-003).
 * - The two accounts are shared with suites that run at the same time, so no
 *   case counts across the whole account. Each one reads its own nest and the
 *   rows it seeded.
 * - Not here: an edit made outside the app (Stream › Made outside the app, and
 *   My Work's outside-edits line). Seeding one writes a file into the
 *   server's data folder, which this harness cannot reach. The line is pinned
 *   by ui/src/lib/review-queues.test.ts.
 * - Whether a nest offers Chat depends on the server's flags (team chat, or the
 *   agent stream for a member). Where Chat matters, the case reads GET
 *   /nests/:id's `chat`, the flag the UI uses, and checks the matching view.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

const NEEDS_SECOND_ACCOUNT = 'secondary_user is not configured. See tests/env.template.';
const SLOW = { timeout: 20_000 };
/** A decision commits to the vault: allow it time on a busy shared server. */
const WRITE = { timeout: 30_000 };

const SETUP_TITLES = {
  template: 'Template',
  sources: 'Sources: what fills this nest',
  agents: 'Metacognition agents',
  access: 'Who can read it, and how changes are reviewed',
  'opens-on': 'Where it opens',
};

/** Undo steps for what a test seeded, run after it, last in first out. */
const cleanups = [];
test.afterEach(async () => {
  while (cleanups.length) await cleanups.pop()().catch(() => {});
});

// ── Helpers ─────────────────────────────────────────────────────────────────

/** A fresh nest owned by the primary, with stewardship on. */
async function seedNest(primary_user, commonFunction, suffix) {
  await primary_user.initialize();
  const api = primary_user.myWorkApi;
  const nest = await api.createNest(commonFunction.generateEntityName(suffix), 'Seeded by the One nest shape suite');
  cleanups.push(() => api.deleteNest(nest.id));
  await api.expectOk('PATCH', `/nests/${nest.id}/settings`, { stewardship_enabled: true, allow_self_approve: true });
  return { api, nest, page: primary_user.page };
}

/**
 * Share the nest with the secondary at `permission`, as an admin would
 * (confirming the billing step). Skips when the server has no free seat.
 */
async function share(owner, permission) {
  const res = await owner.page.request.post(`/nests/${owner.nest.id}/collaborators`, {
    data: { email: secondaryRole.email, permission },
    headers: { 'X-Confirm-Billing': 'true' },
    timeout: 60_000,
  });
  test.skip(res.status() === 402, `No free ${permission} seat on this server.`);
  expect(res.ok(), `share as ${permission}: HTTP ${res.status()}`).toBe(true);
}

/** Change the secondary's permission on the nest. Skips without a free seat. */
async function setPermission(owner, permission) {
  const row = (await owner.api.listCollaborators(owner.nest.id)).find(
    (c) => (c.email ?? '').toLowerCase() === secondaryRole.email.toLowerCase()
  );
  if (!row) return share(owner, permission);
  const res = await owner.page.request.fetch(`/nests/${owner.nest.id}/collaborators/${row.id}`, {
    method: 'PATCH',
    data: { permission },
    headers: { 'X-Confirm-Billing': 'true' },
    timeout: 60_000,
  });
  test.skip(res.status() === 402, `No free ${permission} seat on this server.`);
  expect(res.ok(), `set ${permission}: HTTP ${res.status()}`).toBe(true);
}

/** Open the secondary's session, settling what the share raised. */
async function openSecondary(secondary_user, owner) {
  await secondary_user.initialize();
  const api = secondary_user.myWorkApi;
  await api.settleInvitesFor(owner.nest.id).catch(() => {});
  cleanups.push(() => api.settleNotificationsFor(owner.nest.id));
  cleanups.push(() => owner.api.settleNotificationsFor(owner.nest.id));
  return { api, page: secondary_user.page };
}

/** The selected one of a tablist's tabs, by test id prefix. */
function selected(page, prefix) {
  return page.locator(`[data-testid^="${prefix}"][aria-selected="true"]`);
}

/** The breadcrumb's crumbs, left to right. */
async function crumbs(page) {
  const texts = await page.getByTestId('header-breadcrumb').locator(':scope > span').allInnerTexts();
  return texts.map((t) => t.trim());
}

/**
 * Whether this nest offers its Chat view to this viewer: GET /nests/:id's
 * `chat`, the flag NestView reads (team chat on, or the agent stream on and a
 * member). Read from the server, not from the switch, which draws Chat only
 * once that read has answered.
 */
async function chatOffered(page, nestId) {
  const res = await page.request.get(`/nests/${nestId}`);
  expect(res.ok(), `GET /nests/${nestId}: HTTP ${res.status()}`).toBe(true);
  return (await res.json()).chat === true;
}

// ── Cases ───────────────────────────────────────────────────────────────────

test.describe('One nest shape', { tag: ['@regression', '@area-nest-home-and-information-architecture'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  test('CN-SHAPE-001 (PO-1629 EX-7, EX-10; PO-1628 EX-20): a decision on Home opens the nest\'s Stream on Needs your decision; Publish moves it to Earlier, the filter stays, and Home drops it', async ({ primary_user, secondary_user, commonFunction }) => {
    test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
    test.slow();
    const owner = await seedNest(primary_user, commonFunction, 'shape-decide');
    await share(owner, 'write');
    const author = await openSecondary(secondary_user, owner);
    const title = commonFunction.generateEntityName('stream-draft');
    const doc = await author.api.createDocument(owner.nest.id, { title });
    await author.api.submitForReview(owner.nest.id, doc.id, 'From the One nest shape suite');
    await owner.api.waitForWork((work) => (work.items ?? []).some((i) => i.node_id === doc.id), {
      what: `the review of ${title}`,
    });

    const page = owner.page;
    await page.setViewportSize({ width: 1440, height: 900 });

    // Opened with no filter named, the Stream settles on what waits on you.
    await page.goto(`/nest/${owner.nest.id}?tab=stream`);
    await expect(selected(page, 'nest-stream-filter-')).toHaveAttribute('data-testid', 'nest-stream-filter-needs', SLOW);

    // Home: the draft is under Needs your decision; its row opens the Stream.
    await page.goto('/');
    const railRow = page.getByTestId('home-rail-decision').filter({ hasText: title });
    await expect(railRow).toBeVisible(SLOW);
    await railRow.click();
    await expect(page).toHaveURL(new RegExp(`/nest/${owner.nest.id}(\\?|$)`), SLOW);
    await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-stream', SLOW);
    await expect(selected(page, 'nest-stream-filter-')).toHaveAttribute('data-testid', 'nest-stream-filter-needs');
    await expect(page.getByTestId('nest-stream-needs-count')).toHaveText('1');
    await expect(page.getByTestId('nest-view-stream-count')).toHaveText('1');

    // EX-7: the draft shows its changed lines with Publish, Edit and Reject.
    const item = page.getByTestId('nest-stream-pending').filter({ hasText: title });
    await expect(item).toBeVisible();
    await expect(item.getByTestId('nest-stream-diff')).toBeVisible();
    await expect(item.getByTestId('nest-stream-accept')).toHaveText(/Publish/);
    await expect(item.getByTestId('nest-stream-edit')).toBeVisible();
    await expect(item.getByTestId('nest-stream-reject')).toBeVisible();

    await item.getByTestId('nest-stream-accept').click();

    // The filter stays on Needs your decision and says nothing waits; the
    // counts on the Stream and in the header go.
    await expect(item).toHaveCount(0, WRITE);
    await expect(page.getByTestId('nest-stream-nothing-waits')).toBeVisible();
    await expect(selected(page, 'nest-stream-filter-')).toHaveAttribute('data-testid', 'nest-stream-filter-needs');
    await expect(page.getByTestId('nest-stream-needs-count')).toHaveCount(0);
    await expect(page.getByTestId('nest-view-stream-count')).toHaveCount(0);

    // EX-10: under Everything it sits under Earlier, published.
    await page.getByTestId('nest-stream-filter-everything').click();
    await expect(page.getByRole('heading', { name: 'Earlier', exact: true })).toBeVisible(SLOW);
    const decided = page.getByTestId('nest-stream-decided').filter({ hasText: title });
    await expect(decided).toBeVisible();
    await expect(decided).toContainText('Published');
    await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toHaveCount(0);

    // Home drops it.
    await page.goto('/');
    await expect(page.getByTestId('home-rail')).toBeVisible(SLOW);
    await expect(page.getByTestId('home-rail-decision').filter({ hasText: title })).toHaveCount(0, WRITE);

    // With nothing waiting, the Stream opens on Everything.
    await page.goto(`/nest/${owner.nest.id}?tab=stream`);
    await expect(selected(page, 'nest-stream-filter-')).toHaveAttribute('data-testid', 'nest-stream-filter-everything', SLOW);
  });

  test('CN-SHAPE-002 (PO-1627 EX-1, EX-2; PO-1635 EX-19): a nest opens on Documents until its owner picks another view in Setup › Where it opens; a member lands there too', async ({ primary_user, secondary_user, commonFunction }) => {
    test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
    test.slow();
    const owner = await seedNest(primary_user, commonFunction, 'shape-opens');
    await share(owner, 'read');
    const member = await openSecondary(secondary_user, owner);
    const page = owner.page;
    await page.setViewportSize({ width: 1440, height: 900 });

    // EX-2: no choice made, it opens on Documents.
    await page.goto(`/nest/${owner.nest.id}`);
    await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-documents', SLOW);

    // EX-19: the owner picks Stream in Setup › Where it opens.
    await page.getByTestId('nest-setup').click();
    const opensOn = page.getByTestId('nest-setup-section-opens-on');
    await expect(opensOn).toBeVisible(SLOW);
    await expect(opensOn.getByTestId('nest-opens-on-documents')).toHaveAttribute('aria-checked', 'true');
    await opensOn.getByTestId('nest-opens-on-stream').click();
    await expect(opensOn.getByTestId('nest-opens-on-stream')).toHaveAttribute('aria-checked', 'true', WRITE);
    await page.getByTestId('nest-setup-done').click();

    // EX-1: opened with no view named, the nest lands on Stream, for the owner and for a member.
    await page.goto(`/nest/${owner.nest.id}`);
    await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-stream', SLOW);
    await member.page.goto(`/nest/${owner.nest.id}`);
    await expect(selected(member.page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-stream', SLOW);

    // Chat: the nest lands on its Chat where the nest offers it, and on Documents where it does not.
    await page.goto(`/nest/${owner.nest.id}?tab=setup&section=opens-on`);
    await page.getByTestId('nest-opens-on-chat').click();
    await expect(page.getByTestId('nest-opens-on-chat')).toHaveAttribute('aria-checked', 'true', WRITE);
    const memberHasChat = await chatOffered(member.page, owner.nest.id);
    await member.page.goto(`/nest/${owner.nest.id}`);
    if (memberHasChat) {
      await expect(member.page).toHaveURL(new RegExp(`/nest/${owner.nest.id}/chat`), SLOW);
    } else {
      await expect(selected(member.page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-documents', SLOW);
    }
  });

  test('CN-SHAPE-003 (PO-1635 EX-14, EX-15, EX-6): Setup by role — the owner gets five sections with Instructions under Agents, an editor three with Who can read it read-only, a reader none', async ({ primary_user, secondary_user, commonFunction }) => {
    test.skip(!secondaryRole, NEEDS_SECOND_ACCOUNT);
    test.slow();
    const owner = await seedNest(primary_user, commonFunction, 'shape-setup');
    const page = owner.page;
    await page.setViewportSize({ width: 1440, height: 900 });

    // EX-14: the owner's Setup, five numbered sections, top to bottom.
    await page.goto(`/nest/${owner.nest.id}`);
    await page.getByTestId('nest-setup').click();
    await expect(page.getByTestId('nest-setup-page')).toBeVisible(SLOW);
    const sections = page.locator('[data-testid^="nest-setup-section-"]');
    await expect(sections).toHaveCount(5, SLOW);
    const ids = await sections.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('nest-setup-section-', '')));
    expect(ids).toEqual(['template', 'sources', 'agents', 'access', 'opens-on']);
    for (const id of ids) {
      await expect(page.getByTestId(`nest-setup-section-${id}`).locator('h2')).toHaveText(SETUP_TITLES[id]);
    }

    // Instructions for agents (CONTEXT.md) is part of Agents, not of Who can read it.
    await expect(page.getByTestId('nest-setup-section-access').getByTestId('nest-setup-instructions')).toHaveCount(0);
    await page.getByTestId('nest-setup-section-agents').getByTestId('nest-setup-instructions').click();
    await expect(page.getByTestId('nest-setup-section-agents').getByTestId('nest-setup-instructions-panel')).toBeVisible();

    // More settings names what it holds for the owner.
    const more = page.getByTestId('nest-setup-more');
    await expect(more).toContainText('More settings: review and access');
    await expect(more).toContainText('fields and task rules');
    await expect(more).toContainText(/\bdelete\b/);
    await expect(more).not.toContainText('request deletion');
    await expect(more).toContainText('activity log');

    // EX-15: an editor gets Sources, Agents and a read-only Who can read it.
    await share(owner, 'write');
    const editor = await openSecondary(secondary_user, owner);
    await editor.page.setViewportSize({ width: 1440, height: 900 });
    await editor.page.goto(`/nest/${owner.nest.id}`);
    await editor.page.getByTestId('nest-setup').click();
    await expect(editor.page.getByTestId('nest-setup-page')).toBeVisible(SLOW);
    const editorSections = editor.page.locator('[data-testid^="nest-setup-section-"]');
    await expect(editorSections).toHaveCount(3, SLOW);
    const editorIds = await editorSections.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('nest-setup-section-', '')));
    expect(editorIds).toEqual(['sources', 'agents', 'access']);
    await expect(editor.page.getByTestId('nest-setup-section-access')).toHaveAttribute('data-read-only', 'true');
    const editorMore = editor.page.getByTestId('nest-setup-more');
    await expect(editorMore).toContainText('request deletion');
    await expect(editorMore).not.toContainText('review and access');
    await expect(editorMore).not.toContainText('activity log');

    // EX-6 (denied): a reader has no Setup, and may neither read it nor change where the nest opens.
    await setPermission(owner, 'read');
    await editor.page.goto(`/nest/${owner.nest.id}`);
    await expect(editor.page.getByTestId('nest-view-switch')).toBeVisible(SLOW);
    await expect(editor.page.getByTestId('nest-setup')).toHaveCount(0);
    await editor.page.goto(`/nest/${owner.nest.id}?tab=setup`);
    await expect(editor.page.getByTestId('nest-view-switch')).toBeVisible(SLOW);
    await expect(editor.page.getByTestId('nest-setup-page')).toHaveCount(0);
    const setupRead = await editor.page.request.get(`/nests/${owner.nest.id}/setup`);
    expect(setupRead.status()).toBe(403);
    const opensOnWrite = await editor.page.request.fetch(`/nests/${owner.nest.id}/settings`, {
      method: 'PATCH',
      data: { opens_on: 'stream' },
    });
    expect(opensOnWrite.status()).toBe(403);
  });

  test('CN-SHAPE-004 (PO-1627, PO-1629, PO-1635 EX-5): an old tab link opens what replaced it', async ({ primary_user, commonFunction }) => {
    test.slow();
    const owner = await seedNest(primary_user, commonFunction, 'shape-links');
    const page = owner.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    const open = (query) => page.goto(`/nest/${owner.nest.id}?${query}`);

    // The review queue, External Edits and Activity are Stream filters now.
    for (const [tab, filter] of [
      ['review', 'needs'],
      ['external-edits', 'outside'],
      ['activity', 'everything'],
    ]) {
      await open(`tab=${tab}`);
      await expect(selected(page, 'nest-view-'), `?tab=${tab}`).toHaveAttribute('data-testid', 'nest-view-stream', SLOW);
      await expect(selected(page, 'nest-stream-filter-'), `?tab=${tab}`).toHaveAttribute('data-testid', `nest-stream-filter-${filter}`);
    }

    // Collaborators and Stewards open Setup on the people.
    for (const tab of ['collaborators', 'stewards']) {
      await open(`tab=${tab}`);
      await expect(page.getByTestId('nest-setup-page'), `?tab=${tab}`).toBeVisible(SLOW);
      await expect(page.getByTestId('nest-setup-section-access').getByTestId('nest-setup-people'), `?tab=${tab}`).toBeVisible();
    }

    // Instructions opens Setup on Agents, with its panel open.
    await open('tab=instructions');
    await expect(page.getByTestId('nest-setup-section-agents').getByTestId('nest-setup-instructions-panel')).toBeVisible(SLOW);

    // Settings and Fields open Setup with More settings open.
    for (const tab of ['settings', 'fields']) {
      await open(`tab=${tab}`);
      await expect(page.getByTestId('nest-setup-more'), `?tab=${tab}`).toHaveAttribute('aria-expanded', 'true', SLOW);
    }

    // The Workflows view's old Agents tab is Setup's Agents section.
    await page.goto(`/nest/${owner.nest.id}/workflows?tab=agents`);
    await expect(page.getByTestId('nest-setup-page')).toBeVisible(SLOW);
    await expect(page.getByTestId('nest-setup-section-agents')).toBeVisible();
  });

  test('CN-SHAPE-005: the breadcrumb names Home, the nest and the view; the Views menu lists Chat, Documents and Stream first', async ({ primary_user, commonFunction }) => {
    const owner = await seedNest(primary_user, commonFunction, 'shape-nav');
    const page = owner.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    const name = owner.nest.name;

    await page.goto(`/nest/${owner.nest.id}?tab=documents`);
    await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-documents', SLOW);
    await expect.poll(() => crumbs(page)).toEqual(['Home', name, 'Documents']);

    await page.getByTestId('nest-view-stream').click();
    await expect.poll(() => crumbs(page)).toEqual(['Home', name, 'Stream']);

    await page.getByTestId('nest-setup').click();
    await expect(page.getByTestId('nest-setup-page')).toBeVisible(SLOW);
    await expect.poll(() => crumbs(page)).toEqual(['Home', name, 'Setup']);

    // The Views menu: the nest's three views (Chat where the nest offers it),
    // then a separator, then the other nest pages.
    await page.goto(`/nest/${owner.nest.id}?tab=documents`);
    const hasChat = await chatOffered(page, owner.nest.id);
    // The header switch and the menu offer the same views.
    if (hasChat) await expect(page.getByTestId('nest-view-chat')).toBeVisible(SLOW);
    else await expect(page.getByTestId('nest-view-documents')).toBeVisible(SLOW);
    await page.getByTestId('top-bar-views').click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    const order = await menu.evaluate((el) =>
      [...el.querySelectorAll('[role="menuitem"], [role="separator"]')].map((n) =>
        n.getAttribute('role') === 'separator' ? '|' : n.getAttribute('data-testid')
      )
    );
    const three = [...(hasChat ? ['top-bar-view-channels'] : []), 'top-bar-view-documents', 'top-bar-view-stream'];
    expect(order.slice(0, three.length + 1)).toEqual([...three, '|']);
    expect(order).toContain('top-bar-view-board');

    await page.getByTestId('top-bar-view-stream').click();
    await expect(selected(page, 'nest-view-')).toHaveAttribute('data-testid', 'nest-view-stream', SLOW);
    await expect.poll(() => crumbs(page)).toEqual(['Home', name, 'Stream']);
  });

  test('CN-SHAPE-006: My tasks › All on Home opens My Work on Tasks', async ({ primary_user }) => {
    await primary_user.initialize();
    const page = primary_user.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const tasks = page.getByTestId('home-rail-tasks');
    await expect(tasks).toBeVisible(SLOW);
    await tasks.getByRole('button', { name: 'All', exact: true }).click();
    await expect(page).toHaveURL(/\/my-work/, SLOW);
    await expect(page.getByTestId('my-work-tab-tasks')).toHaveAttribute('aria-selected', 'true', SLOW);
  });
});
