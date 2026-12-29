import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { NestTree } from "./DocumentSidebar";
import { connectReadCache, createQueryClient, invalidateForPath, keys, reads, setChannelsOn } from "../lib/queries";
import { treeRowsKey } from "../lib/doc-page";

const NEST = "n-1";
const full = (title: string) => ({ count: 1, nodes: [{ id: "nodes/plan", title, type: "document", tags: [], status: "published", version: 3 }] });
const channel = { id: "nodes/channels/ops", title: "#ops", type: "document", tags: ["#channel"], status: "published" };

describe("po-1998: the sidebar tree on a document page reads the short list", () => {
  let qc: QueryClient;
  let calls: string[];
  beforeEach(() => {
    calls = [];
    qc = createQueryClient();
    connectReadCache(qc);
    (globalThis as any).fetch = vi.fn(async (url: string) => {
      calls.push(String(url));
      const body = String(url).endsWith(`/nests/${NEST}`)
        ? { nest: { id: NEST, name: "Team" }, permission: "read", member: true }
        : String(url).includes("folder=channels")
          ? { count: 1, nodes: [channel] }
          : full("Plan");
      return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => JSON.stringify(body) };
    });
  });
  afterEach(() => setChannelsOn(false));

  const render = (currentNodeId: string | null) => {
    qc.setQueryData(reads.census(NEST).queryKey, { census: { folders: [] }, tagNames: [] } as any);
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <NestTree nestId={NEST} currentNodeId={currentNodeId} onOpen={() => {}} />
      </QueryClientProvider>,
    );
  };

  it("EX-20 the read asks for one folder of the short list", async () => {
    await qc.fetchQuery(reads.folderTitles(NEST, "a b"));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/nodes?folder=a%20b&summary=1");
  });
  it("EX-20, EX-21 a document page draws the short rows, a nest page the ones it shares with the Documents tab", () => {
    qc.setQueryData(keys.folderTitles(NEST, ""), full("From the short list"));
    qc.setQueryData(keys.folderNodes(NEST, ""), full("From the full list"));
    expect(render("nodes/plan")).toContain("From the short list");
    expect(render(null)).toContain("From the full list");
  });
  it("EX-22 rows the nest page just loaded are used as they are", async () => {
    await qc.fetchQuery(reads.folderNodes(NEST, ""));
    calls = [];
    expect((await qc.fetchQuery(reads.folderTitles(NEST, ""))).nodes[0].title).toBe("Plan");
    expect(calls).toEqual([]);
  });
  it("EX-23 rows a write made out of date, or older than a listing stays fresh, are read again", async () => {
    await qc.fetchQuery(reads.folderNodes(NEST, ""));
    invalidateForPath(qc, `/nests/${NEST}/nodes/nodes/plan`);
    calls = [];
    await qc.fetchQuery(reads.folderTitles(NEST, ""));
    expect(calls).toHaveLength(1);

    qc.setQueryData(keys.folderNodes(NEST, "old"), full("Old"), { updatedAt: Date.now() - 60_000 });
    await qc.fetchQuery(reads.folderTitles(NEST, "old"));
    expect(calls).toHaveLength(2);
  });
  it("EX-23 a document write drops the short rows too", async () => {
    await qc.fetchQuery(reads.folderTitles(NEST, ""));
    invalidateForPath(qc, `/nests/${NEST}/nodes/nodes/plan`);
    expect(qc.getQueryState(keys.folderTitles(NEST, ""))!.isInvalidated).toBe(true);
  });
  it("EX-24 a rename or a new type redraws the tree", () => {
    const [row] = full("Plan").nodes;
    expect(treeRowsKey([row])).toBe(treeRowsKey([{ ...row }]));
    expect(treeRowsKey([row])).not.toBe(treeRowsKey([{ ...row, title: "New plan" }]));
    expect(treeRowsKey([row])).not.toBe(treeRowsKey([{ ...row, type: "task" }]));
  });
  it("EX-25 channels stay out of the tree for a nest member", async () => {
    setChannelsOn(true);
    expect((await qc.fetchQuery(reads.folderTitles(NEST, "channels"))).nodes).toEqual([]);
  });
});
