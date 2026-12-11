import { describe, it, expect, vi, afterEach } from "vitest";
import { getReviewQueue } from "./api";
import { keys, reads } from "./queries";

// PO-1686: My Work's review pane reads the one request it shows, by node,
// instead of searching the nest's first page of 50 (priority order), which
// past 50 pending said a waiting change was "no longer waiting for review".
describe("review queue read for one document", () => {
  afterEach(() => vi.unstubAllGlobals());

  const urlOf = async (call: () => Promise<unknown>) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ requests: [], total: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await call();
    return (fetchMock.mock.calls[0] as unknown as [string])[0];
  };

  it("EX-1: asks the route for that document's request", async () => {
    expect(await urlOf(() => getReviewQueue("n1", "pending", "nodes/a b/c"))).toBe(
      "/nests/n1/review-queue?status=pending&node=nodes%2Fa%20b%2Fc",
    );
  });

  it("EX-4: the nest queue read is unchanged", async () => {
    expect(await urlOf(() => getReviewQueue("n1"))).toBe("/nests/n1/review-queue?status=pending");
  });

  it("keys the one-document read under the nest's review-queue prefix, so approving anywhere refreshes it", () => {
    const one = reads.reviewQueue("n1", "pending", "nodes/a").queryKey;
    const all = keys.reviewQueue("n1", "pending");
    expect(one.slice(0, all.length)).toEqual([...all]);
    expect(one).not.toEqual(all);
  });
});
