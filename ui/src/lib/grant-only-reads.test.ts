/**
 * po-1569: someone who reaches a nest only through a share or a document/tag
 * steward row (`grant_only`) never calls the nest-wide reads — they 404 for
 * them. Everyone else still does, and the guard never adds a request.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { connectReadCache, createQueryClient, isGrantOnly, reads } from "./queries";

const NEST = "nest-1";

describe("grant-only nest-wide reads", () => {
  let qc: QueryClient;
  let calls: string[];
  let grantOnly: boolean;

  beforeEach(() => {
    calls = [];
    grantOnly = true;
    qc = createQueryClient();
    connectReadCache(qc);
    (globalThis as any).fetch = vi.fn(async (url: string) => {
      const path = String(url);
      calls.push(path);
      const body = path.endsWith(`/nests/${NEST}`)
        ? { nest: { id: NEST }, permission: "read", grant_only: grantOnly }
        : path.endsWith("/census")
          ? { census: { total: 1, folders: [], tags: {}, types: {}, statuses: {}, authors: [], editedLast7d: 0, recent: [] } }
          : path.includes("/mentionable")
            ? { people: [{ email: "a@b.c", name: null }] }
            : { total: 3 };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) } as any;
    });
  });

  it("a grant-only caller skips census, roster and the count of what waits", async () => {
    await qc.fetchQuery(reads.nest(NEST));
    calls = [];
    expect((await qc.fetchQuery(reads.census(NEST))).census).toBeNull();
    expect((await qc.fetchQuery(reads.mentionable(NEST))).people).toEqual([]);
    expect((await qc.fetchQuery(reads.nestDecisionCount(NEST))).needs_decision).toBe(0);
    expect(calls).toEqual([]);
  });

  it("a member still makes those reads", async () => {
    grantOnly = false;
    await qc.fetchQuery(reads.nest(NEST));
    expect((await qc.fetchQuery(reads.census(NEST))).census?.total).toBe(1);
    expect((await qc.fetchQuery(reads.mentionable(NEST))).people).toHaveLength(1);
  });

  it("with no nest meta cached or in flight, the guard makes no request", async () => {
    expect(await isGrantOnly(NEST)).toBe(false);
    expect(calls).toEqual([]);
  });
});
