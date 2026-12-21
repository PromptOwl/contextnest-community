/**
 * Table Documents Test Suite — CN-TABLE-001 … CN-TABLE-004 (PO-1755)
 *
 * Page under test: a table document (type `table`, a CSV body) in the document
 * editor (ui/src/components/TableSourceEditor.tsx) and in the read view
 * (ui/src/components/TableViewer.tsx). One Table | CSV switch; sort and filter
 * in the Table view are view state and never change the CSV.
 *
 * Conventions
 * -----------
 * - primary_user owns every nest and edits; secondary_user reads (shared
 *   read-only). A case skips when the server has no free seat for the share.
 * - The nest and its table are made through the REST API. Every nest is an
 *   AUTO_ name, deleted after the test. What the editor saved is read back the
 *   same way.
 * - Stewardship is off, so Save publishes.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;
const UI = { timeout: 30_000 };
const WRITE = { timeout: 60_000 };

const HEADER = 'sku:key,name,region,price:number,updated:date';
const REGIONS = ['north', 'south', 'eu-west', 'us-east'];
/** 40 rows: prices 1..40 in a shuffled order, every 10th price blank. */
function priceList() {
  const lines = ['# kept by the Table Documents suite', HEADER];
  for (let i = 1; i <= 40; i++) {
    const price = i % 10 === 0 ? '' : String((i * 17) % 41);
    lines.push(`OWL-${String(i).padStart(3, '0')},Item ${i},${REGIONS[i % 4]},${price},2026-${String((i % 12) + 1).padStart(2, '0')}-01`);
  }
  return lines.join('\n');
}

test.describe('Table documents', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  async function ownerTable(role, commonFunction, suffix) {
    await role.initialize();
    const api = role.newDocumentApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), 'Table Documents suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    const data = await api.expectOk('POST', `/nests/${nest.id}/nodes`, { title: 'Price list', type: 'table', content: priceList() });
    // The body as the server stored it (it ends the file with a newline).
    const csv = (await api.findDocument(nest.id, data.node.id)).content;
    // A fresh browser: the Table | CSV choice starts at its default.
    await role.page.addInitScript(() => {
      if (!sessionStorage.getItem('cn-table-suite')) {
        sessionStorage.setItem('cn-table-suite', '1');
        localStorage.removeItem('contextnest:doc-page');
      }
    });
    return { api, nest, node: data.node, csv, page: role.page };
  }

  const docUrl = (nestId, nodeId) => `/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`;
  const shownColumn = (page, col) =>
    page.locator('[data-testid="table-grid-editor"] tbody tr').evaluateAll(
      (rows, c) => rows.map((r) => r.querySelectorAll('input')[c]?.value ?? ''),
      col,
    );

  test('CN-TABLE-001: Verify that a table opens on the Table view, the CSV view shows the source alone, and the choice survives a reload (EX-3, EX-4)', async ({ primary_user, commonFunction }) => {
    const { nest, node, csv, page } = await ownerTable(primary_user, commonFunction, 'table-switch');

    await page.goto(docUrl(nest.id, node.id));
    await expect(page.getByTestId('table-grid-editor')).toBeVisible(UI);
    await expect(page.getByTestId('table-view-table')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('table-source-textarea')).toHaveCount(0);

    await page.getByTestId('table-view-csv').click();
    await expect(page.getByTestId('table-source-textarea')).toHaveValue(csv);
    await expect(page.getByTestId('table-grid-editor')).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('table-source-textarea')).toBeVisible(UI);
    await expect(page.getByTestId('table-view-csv')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('table-view-table').click();
    await expect(page.getByTestId('table-grid-editor')).toBeVisible(UI);
  });

  test('CN-TABLE-002: Verify that sort and filter change only the view: the CSV is unchanged and Save stays off (EX-5, EX-8, EX-10, EX-12)', async ({ primary_user, commonFunction }) => {
    const { api, nest, node, page } = await ownerTable(primary_user, commonFunction, 'table-sort');

    await page.goto(docUrl(nest.id, node.id));
    await expect(page.getByTestId('table-row-count')).toHaveText('40 rows', UI);

    await page.getByTestId('table-sort-3').click();
    const asc = await shownColumn(page, 3);
    const nums = asc.filter((v) => v !== '').map(Number);
    expect(nums).toEqual([...nums].sort((a, b) => a - b));
    expect(asc.slice(-4)).toEqual(['', '', '', '']);

    await page.getByTestId('table-sort-3').click();
    const desc = (await shownColumn(page, 3)).filter((v) => v !== '').map(Number);
    expect(desc).toEqual([...desc].sort((a, b) => b - a));

    await page.getByTestId('table-search').fill('eu-west');
    await expect(page.getByTestId('table-row-count')).toHaveText('10 of 40 rows');
    await page.getByTestId('table-filters-toggle').click();
    await page.getByTestId('table-filter-min-3').fill('20');
    const filtered = (await shownColumn(page, 3)).map(Number);
    expect(filtered.every((n) => n >= 20)).toBe(true);

    await expect(page.getByTestId('document-editor-save')).toBeDisabled();

    await page.getByTestId('table-view-clear').click();
    await expect(page.getByTestId('table-row-count')).toHaveText('40 rows');
    expect((await shownColumn(page, 0)).slice(0, 3)).toEqual(['OWL-001', 'OWL-002', 'OWL-003']);

    const after = await api.findDocument(nest.id, node.id);
    expect(after.version).toBe(node.version);
  });

  test('CN-TABLE-003: Verify that an edit in a sorted, filtered grid saves to the right source row only (EX-11)', async ({ primary_user, commonFunction }) => {
    const { api, nest, node, csv, page } = await ownerTable(primary_user, commonFunction, 'table-edit');

    await page.goto(docUrl(nest.id, node.id));
    await expect(page.getByTestId('table-grid-editor')).toBeVisible(UI);
    await page.getByTestId('table-sort-3').click();
    await page.getByTestId('table-sort-3').click();
    await page.getByTestId('table-filters-toggle').click();
    await page.getByTestId('table-filter-2').fill('north');

    const top = page.locator('[data-testid="table-grid-editor"] tbody tr').first();
    const sourceRow = Number(await top.getAttribute('data-source-row'));
    const nameCell = top.locator('input').nth(1);
    const oldName = await nameCell.inputValue();
    await nameCell.fill(`${oldName} (edited)`);
    await nameCell.press('Enter');

    await expect(page.getByTestId('document-editor-save')).toBeEnabled(UI);
    await page.getByTestId('document-editor-save').click();
    await expect.poll(async () => (await api.findDocument(nest.id, node.id))?.content ?? '', WRITE).toContain('(edited)');

    const before = csv.split('\n');
    const saved = (await api.findDocument(nest.id, node.id)).content.split('\n');
    expect(saved).toHaveLength(before.length);
    const changed = saved.map((l, i) => (l === before[i] ? null : i)).filter((i) => i !== null);
    // Line 0 is the comment, line 1 the header: source row r is line r + 2.
    expect(changed).toEqual([sourceRow + 2]);
    expect(saved[sourceRow + 2]).toContain(`${oldName} (edited)`);

    // Deleting a column drops the sort and the filters: they named columns by position.
    await page.getByTestId('table-grid-delete-column-1').click();
    await expect(page.locator('[data-testid="table-grid-editor"] th[aria-sort]')).toHaveCount(0);
    await expect(page.getByTestId('table-row-count')).toHaveText('40 rows');
    expect((await shownColumn(page, 0)).slice(0, 2)).toEqual(['OWL-001', 'OWL-002']);
  });

  test('CN-TABLE-004: Verify that a reader gets the same switch, sort and filter, and the raw CSV (EX-1, EX-2, EX-8)', async ({ primary_user, secondary_user, commonFunction }) => {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    const { nest, node, csv } = await ownerTable(primary_user, commonFunction, 'table-read');
    const share = await primary_user.collaboratorsApi.grant(nest.id, secondaryRole.email, 'read');
    test.skip(share.status === 402, 'No free seat for the share on this server.');
    expect(share.ok).toBe(true);

    await secondary_user.initialize();
    const page = secondary_user.page;
    await page.addInitScript(() => localStorage.removeItem('contextnest:doc-page'));
    await page.goto(docUrl(nest.id, node.id));
    await expect(page.getByTestId('table-grid')).toBeVisible(UI);
    await expect(page.getByTestId('table-view-table')).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('table-search').fill('south');
    await expect(page.getByTestId('table-row-count')).toHaveText('10 of 40 rows');
    await page.getByTestId('table-sort-0').click();
    await page.getByTestId('table-sort-0').click();
    await expect(page.locator('[data-testid="table-grid"] tbody tr').first()).toContainText('OWL-037');

    await page.getByTestId('table-view-csv').click();
    await expect(page.getByTestId('table-csv-source')).toHaveText(csv);
    await expect(page.getByTestId('table-grid')).toHaveCount(0);
  });
});
