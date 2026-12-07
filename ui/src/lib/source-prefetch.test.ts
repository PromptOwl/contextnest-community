/**
 * PO-1662: a source Hootie cites opens at once — what opening it needs is
 * fetched when the pointer rests on it, and the read view uses that copy.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("../components/DocumentEditor", () => ({ DocumentEditor: () => null }));
import { PREFETCH_FRESH_MS, prefetchSource, prefetchedNode } from "./source-prefetch";
import { keys } from "./queries";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("PO-1662 source prefetch", () => {
  it("EX-1 pressing a source fetches the document and the nest census, through the page's own reads", () => {
    const prefetchQuery = vi.fn(async () => undefined);
    prefetchSource({ prefetchQuery } as any, "n1", "nodes/travel");
    const asked = prefetchQuery.mock.calls.map((c: any[]) => c[0]);
    expect(asked.map((o: any) => o.queryKey)).toEqual([keys.node("n1", "nodes/travel"), keys.census("n1")]);
    expect(asked[0].staleTime).toBe(PREFETCH_FRESH_MS);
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
      expect(file).not.toMatch(/onPointerEnter=\{\(\) => prefetch\(/);
      expect(file).not.toMatch(/onFocus=\{\(\) => prefetch\(/);
      expect(file).toMatch(/onPointerEnter=\{preloadDocumentPage\}/);
      expect(file).toMatch(/onFocus=\{preloadDocumentPage\}/);
      expect(file).toMatch(/onPointerDown=\{\(\) => prefetch\(/);
    }
    expect(panel).toMatch(/if \(hasSources\) void preloadDocumentPage\(\)/);
  });

  it("preloading the page's code asks the server for no document", async () => {
    const { preloadDocumentPage } = await import("./source-prefetch");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await preloadDocumentPage();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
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
