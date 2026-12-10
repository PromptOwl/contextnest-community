/**
 * PO-1755: a table document's read view. Static render, like the other
 * component tests here (no DOM in vitest). The Table | CSV choice is read from
 * the document-page preferences in localStorage, so each test sets a stub.
 * Sort and filter logic: ui/src/lib/table-view.test.ts. Clicks: the e2e spec
 * tests/features/table-documents/table_documents.spec.js.
 */
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DOC_PAGE_PREFS_KEY } from "../lib/doc-page";
import { TableViewer } from "./TableViewer";

const CSV = 'sku:key,name,price:number\nOWL-1,"Perch, oak",9\nOWL-2,"Two\nlines",100';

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

const render = () => renderToStaticMarkup(<TableViewer nestId="n" nodeId="nodes/prices" csv={CSV} />);

describe("table document read view (PO-1755)", () => {
  it("EX-1: opens on the Table view, with a Table | CSV switch and no raw CSV", () => {
    withPrefs(null);
    const html = render();
    expect(html).toContain('data-testid="table-view-switch"');
    expect(html).toMatch(/data-testid="table-view-table"[^>]*aria-pressed="true"/);
    expect(html).toContain('data-testid="table-grid"');
    expect(html).not.toContain('data-testid="table-csv-source"');
    // Sortable headers and the row count.
    expect(html).toContain('data-testid="table-sort-2"');
    expect(html).toContain("2 rows");
  });

  it("EX-1: renders with no localStorage at all (server render, blocked storage)", () => {
    expect(() => render()).not.toThrow();
  });

  it("EX-2: the CSV view shows the raw body byte for byte, and no grid", () => {
    withPrefs({ tableView: "csv" });
    const html = render();
    expect(html).toMatch(/data-testid="table-view-csv"[^>]*aria-pressed="true"/);
    expect(html).toContain('data-testid="table-csv-source"');
    expect(html).toContain("OWL-1,&quot;Perch, oak&quot;,9\nOWL-2,&quot;Two\nlines&quot;,100");
    expect(html).not.toContain('data-testid="table-grid"');
  });

  it("uses the shared CSV parser: a quoted comma or line break stays in one cell", () => {
    withPrefs(null);
    const html = render();
    expect(html).toContain(">Perch, oak<");
    expect(html).toContain(">Two\nlines<");
  });
});
