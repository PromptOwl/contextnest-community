/** po-2157: Discard and Restore send the version on screen. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { discardDraft, revertToVersion } from "./api";

const sent: Array<Record<string, string>> = [];
const answer = (status: number, body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(init.headers as Record<string, string>);
      return new Response(JSON.stringify(body), { status });
    }),
  );

afterEach(() => {
  sent.length = 0;
  vi.unstubAllGlobals();
});

describe("discard and restore carry the version shown", () => {
  it("EX-1 (po-2157) both send X-Base-Version", async () => {
    answer(200, { ok: true, deleted: false, version: 2 });
    await discardDraft("n", "nodes/pricing", 3);
    await revertToVersion("n", "nodes/pricing", 1, 4);
    expect(sent.map((h) => h["X-Base-Version"])).toEqual(["3", "4"]);
  });

  it("EX-1 (po-2157) a 409 reaches the screen with its message", async () => {
    answer(409, { error: "This document changed while you were looking at it" });
    await expect(discardDraft("n", "nodes/pricing", 3)).rejects.toThrow(/changed while you were looking/);
  });

  it("EX-3 (po-2157) no version known sends no header", async () => {
    answer(200, { ok: true, deleted: false, version: 2 });
    await discardDraft("n", "nodes/pricing");
    expect(sent[0]).not.toHaveProperty("X-Base-Version");
  });
});
