/**
 * Memory screen — round-4 fixes in the browser, CN-MEMR-*.
 *
 * - EX-1.26: a superadmin who isn't a member asks the owner for access; the
 *   page says "Asked <owner> for access." after the click and after a reload
 *   (the server's 403 carries `asked`). Real server, no stub: the secondary
 *   account owns the nest, the primary account is the server admin.
 * - EX-3.2: a retire line in the digest pane links to the newer note, and the
 *   link opens it. The digest is stubbed (tests/src/lib/memory_stubs.js); the
 *   newer note is a real document in the primary account's nest.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import MemoryPage from '../../src/page_factory/app/memory_page.js';
import MyWorkPage from '../../src/page_factory/app/my_work_page.js';
import { stubDigest, digest } from '../../src/lib/memory_stubs.js';
import { markDeleted } from '../../src/lib/entity_registry.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe('Memory screen — round 4', { tag: ['@regression', '@area-agents-hire-metacognition-and-plugins'] }, () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must both be configured. See tests/env.template.');

  test('CN-MEMR-001 EX-1.26 Ask for access: "Asked <owner> for access." shows after the click and after a reload', async ({ primary_user, secondary_user }) => {
    await primary_user.initialize();
    await secondary_user.initialize();
    test.skip(!(await primary_user.dashboardApi.isServerAdmin()), 'Asking for access from Memory is for a superadmin who is not a member.');
    const nest = await secondary_user.dashboardApi.createNest(secondary_user.commonFunction.generateEntityName('memory-ask'));
    const page = primary_user.page;
    const memory = new MemoryPage(page);

    await memory.goto(nest.id);
    const noAccess = page.getByTestId('memory-no-access');
    await expect(noAccess).toContainText(`You're not a member of ${nest.name}`);
    const ask = noAccess.getByRole('button', { name: /^Ask .+ for access$/ });
    const owner = (await ask.textContent()).replace(/^Ask /, '').replace(/ for access$/, '');
    expect(owner).not.toBe('the owner');
    await ask.click();
    await expect(noAccess).toContainText(`Asked ${owner} for access.`);
    await expect(noAccess.getByRole('button', { name: 'Asked' })).toBeDisabled();

    await page.reload();
    await expect(page.getByTestId('memory-no-access')).toContainText(`Asked ${owner} for access.`);
    await expect(page.getByTestId('memory-no-access').getByRole('button', { name: 'Asked' })).toBeDisabled();

    // Its owner deletes it: the global cleanup runs as the superadmin, and deleting a nest is the owner's.
    const gone = await secondary_user.dashboardApi.deleteNest(nest.id);
    if (gone && (gone.ok || gone.status === 404)) markDeleted('nests', nest.id);
  });

  test('CN-MEMR-002 EX-3.2 a retire line\'s "Newer: <title>" link opens the newer note', async ({ primary_user }) => {
    await primary_user.initialize();
    const nest = await primary_user.dashboardApi.createNest(primary_user.commonFunction.generateEntityName('memory-newer'));
    const created = await primary_user.dashboardApi.expectOk('POST', `/nests/${nest.id}/nodes`, {
      title: 'Q4 2026 pricing',
      content: '# Q4 2026 pricing\n\nThe current tiers.\n',
      folder: 'pricing',
    });
    const newer = created.node;
    const page = primary_user.page;
    const memory = new MemoryPage(page);
    const base = digest();
    const lines = base.lines.map((l) => (l.verdict === 'retire' ? { ...l, newer_node_id: newer.id, newer_title: newer.title, newer_hidden: false } : { ...l, newer_node_id: null }));
    await stubDigest(page, { detail: digest({ nest_id: nest.id, nest_name: nest.name, lines }) });
    await new MyWorkPage(page).goto();
    await page.getByText('Forget digest · Superseded pricing notes · 8 lines').click();
    await expect(memory.digestLines).toHaveCount(8);

    const link = memory.digestLines.nth(0).getByTestId('memory-digest-newer').getByRole('link', { name: 'Q4 2026 pricing' });
    await expect(link).toBeVisible();
    const [opened] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
    await opened.waitForLoadState();
    expect(new URL(opened.url()).searchParams.get('doc')).toBe(newer.id);
    await expect(opened.getByText('The current tiers.').first()).toBeVisible();
    await opened.close();
  });
});
