/**
 * PO-1662: a source Hootie cites opens at once — what opening it needs is
 * fetched when the pointer rests on it, and the read view uses that copy.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("../components/DocumentEditor", () => ({ DocumentEditor: () => null }));
import { PREFETCH_FRESH_MS, prefetchSource, prefetchedNode, warmSource } from "./source-prefetch";
import { keys } from "./queries";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("PO-1662 source prefetch", () => {
  it("EX-1 pressing a source fetches the document and the nest census, through the page's own reads", () => {
    const prefetchQuery = vi.fn(async () => undefined);
    prefetchSource({ prefetchQuery } as any, "n1", "nodes/travel");
    const asked = prefetchQuery.mock.calls.map((c: any[]) => c[0]);
    expect(asked.map((o: any) => o.queryKey)).toEqual([keys.census("n1"), keys.node("n1", "nodes/travel")]);
    expect(asked[1].staleTime).toBe(PREFETCH_FRESH_MS);
  });

  // The census is the nest's listing (GET /census records nothing in the
  // access log); the document is the read that is logged.
  it("resting on a source warms the nest census and the page's code, never the document", () => {
    const prefetchQuery = vi.fn(async () => undefined);
    warmSource({ prefetchQuery } as any, "n1");
    expect(prefetchQuery.mock.calls.map((c: any[]) => c[0].queryKey)).toEqual([keys.census("n1")]);
    expect(() => warmSource(undefined, "n1")).not.toThrow();
  });

  it("EX-2 without a query client only the page's code is fetched (nothing else changes)", () => {
    expect(() => prefetchSource(undefined, "n1", "nodes/x")).not.toThrow();
  });

  it("EX-3 the prefetch is the person's own gated read: the same query key and fetcher as the page", () => {
    const opts = prefetchedNode("n1", "nodes/x");
    expect(opts.queryKey).toEqual(keys.node("n1", "nodes/x"));
    expect(typeof opts.queryFn).toBe("function");
  });

  // Red team 2026-12-07: GET /nodes/:id writes a "read" row in the access log
  // (test/agent-read-logging.test.ts), so a hover that fetched the document
  // logged a read nobody made. Resting on a chip may load code, never data.
  it("resting on or tabbing to a source reads no document: only a press does", () => {
    const answer = src("components/HootieAnswer.tsx");
    const panel = src("components/HootiePanel.tsx");
    for (const file of [answer, panel]) {
      expect(file).toMatch(/onPointerEnter=\{\(\) => prefetch\.warm\(nestId\)\}/);
      expect(file).toMatch(/onFocus=\{\(\) => prefetch\.warm\(nestId\)\}/);
      expect(file).toMatch(/onPointerDown=\{\(\) => prefetch\.press\(nestId, /);
      expect(file.match(/prefetch\.press\(/g)?.length).toBe(1);
    }
    expect(panel).toMatch(/if \(hasSources\) void preloadDocumentPage\(\)/);
  });

  it("EX-1 the read view takes the prefetched copy; the editor still starts from server truth", () => {
    const editor = src("components/DocumentEditor.tsx");
    expect(editor).toContain("qc.fetchQuery(startInRead ? prefetchedNode(nestId, nodeId) : reads.node(nestId, nodeId))");
  });

  it("EX-1 no loading line flashes for a quick load of a source; every other open shows it at once, as before", () => {
    const editor = src("components/DocumentEditor.tsx");
    expect(editor).toMatch(/setTimeout\(\(\) => setSlowLoad\(true\), 200\)/);
    expect(editor).toContain("const showLoadingLine = !startInRead || slowLoad;");
    expect(editor).toMatch(/\{showLoadingLine && \(/);
    expect(editor).not.toMatch(/\{slowLoad && \(/);
    expect(editor).not.toMatch(/slowLoad \? "Loading…"/);
  });
});
