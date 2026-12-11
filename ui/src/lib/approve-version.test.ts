/** PO-1736: every Approve sends the version the screen showed. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { approveNode, bulkReview } from "./api";

const calls: Array<{ url: string; body: any }> = [];
const answer = (status: number, body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(body), { status });
    }),
  );

afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
});

describe("approve carries the version shown", () => {
  it("approveNode sends baseVersion", async () => {
    answer(200, { review: {} });
    await approveNode("n", "nodes/pricing", "ok", 4);
    expect(calls[0].url).toContain("/nests/n/nodes/nodes/pricing/approve");
    expect(calls[0].body).toEqual({ note: "ok", baseVersion: 4 });
  });

  it("a 409 reaches the caller with its code, so the screen can re-read", async () => {
    answer(409, { error: "This document changed since you opened it", code: "version_changed", current_version: 5 });
    const err: any = await approveNode("n", "nodes/pricing", undefined, 4).catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.body.code).toBe("version_changed");
    expect(err.message).toMatch(/changed since you opened it/);
  });

  it("bulkReview sends each document's shown version", async () => {
    answer(200, { succeeded: 2, failed: 0, results: [] });
    await bulkReview("n", "approve", ["a", "b"], undefined, { a: 2, b: 7 });
    expect(calls[0].body).toEqual({ action: "approve", nodeIds: ["a", "b"], baseVersions: { a: 2, b: 7 } });
  });
});
