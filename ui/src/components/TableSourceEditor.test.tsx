/**
 * PO-1755: a table document's edit view. Static render (no DOM in vitest).
 * Table is the editable grid, CSV is the source box, never side by side.
 * Clicks (sort, filter, edit while sorted): the e2e spec
 * tests/features/table-documents/table_documents.spec.js.
 */
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DOC_PAGE_PREFS_KEY } from "../lib/doc-page";
import { TableSourceEditor } from "./TableSourceEditor";
import { TableGrid } from "./TableViewer";

const CSV = "sku:key,name,price:number\nOWL-1,Perch,9\nOWL-2,Feeder,n/a\nOWL-3,Bath,25";
const noop = () => {};

function withPrefs(prefs: Record<string, unknown> | null) {
  const m = new Map<string, string>();
  if (prefs) m.set(DOC_PAGE_PREFS_KEY, JSON.stringify(prefs));
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

const render = (value = CSV) => renderToStaticMarkup(<TableSourceEditor value={value} onChange={noop} />);

describe("table document edit view (PO-1755)", () => {
  it("EX-3: Table (the default) is the editable grid only; no source box beside it", () => {
    withPrefs(null);
    const html = render();
    expect(html).toContain('data-testid="table-view-switch"');
    expect(html).toContain('data-testid="table-grid-editor"');
    expect(html).not.toContain('data-testid="table-source-textarea"');
    expect(html).not.toContain("lg:grid-cols-2");
  });

  it("EX-3: CSV is the source box only, with the file replace", () => {
    withPrefs({ tableView: "csv" });
    const html = render();
    expect(html).toContain('data-testid="table-source-textarea"');
    expect(html).toContain('data-testid="table-source-upload"');
    expect(html).not.toContain('data-testid="table-grid-editor"');
  });

  it("EX-13: the type warning shows in the Table view and in the CSV view", () => {
    for (const view of ["table", "csv"]) {
      withPrefs({ tableView: view });
      const html = render();
      expect(html).toContain('data-testid="table-source-issues"');
      expect(html).toContain("expects a number");
    }
  });

  it("an empty table opens on Table with Add column", () => {
    withPrefs(null);
    const html = render("");
    expect(html).toContain('data-testid="table-grid-add-column"');
    expect(html).not.toContain('data-testid="table-source-textarea"');
  });
});

describe("EX-11: the grid keys every cell to its source row, whatever the shown order", () => {
  it("a sorted grid's first row edits source row 3 (index 2)", () => {
    const html = renderToStaticMarkup(
      <TableGrid
        columns={["sku:key", "name", "price:number"]}
        rows={[["OWL-1", "Perch", "9"], ["OWL-2", "Feeder", "100"], ["OWL-3", "Bath", "25"]]}
        order={[1, 2, 0]}
        onEdit={noop}
      />,
    );
    const body = html.slice(html.indexOf("<tbody"));
    const labels = [...body.matchAll(/aria-label="(Row \d+, column 2)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["Row 2, column 2", "Row 3, column 2", "Row 1, column 2"]);
    expect(body.indexOf('data-source-row="1"')).toBeLessThan(body.indexOf('data-source-row="0"'));
  });
});

describe("the editor grid shows 500 rows and keeps the last row on screen", () => {
  it("600 rows: rows 1-500 plus the last row (a row just added), and a note", () => {
    const rows = Array.from({ length: 600 }, (_, i) => [`OWL-${i + 1}`, `${i}`]);
    const html = renderToStaticMarkup(<TableGrid columns={["sku:key", "price:number"]} rows={rows} onEdit={noop} />);
    const shown = [...html.matchAll(/data-source-row="(\d+)"/g)].map((m) => Number(m[1]));
    expect(shown).toHaveLength(501);
    expect(shown.slice(0, 2)).toEqual([0, 1]);
    expect(shown[shown.length - 2]).toBe(499);
    expect(shown[shown.length - 1]).toBe(599);
    expect(html).toContain("Showing 501 of 600 rows");
  });
});
