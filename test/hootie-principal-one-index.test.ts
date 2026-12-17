/**
 * PO-1663 EX-1: Hootie on Home resolves every nest the person can open with
 * one index read, not one access lookup per nest.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const calls = vi.hoisted(() => ({ index: 0, nest: 0 }));
vi.mock("../src/mcp/server-routes.js", async (orig) => {
  const m = await orig<typeof import("../src/mcp/server-routes.js")>();
  return { ...m, buildNestIndex: (...a: Parameters<typeof m.buildNestIndex>) => (calls.index++, m.buildNestIndex(...a)) };
});
vi.mock("../src/nests/service.js", async (orig) => {
  const m = await orig<typeof import("../src/nests/service.js")>();
  return { ...m, getNest: (...a: Parameters<typeof m.getNest>) => (calls.nest++, m.getNest(...a)) };
});

describe("PO-1663 EX-1: one index read for every nest", () => {
  beforeEach(() => setupTestEnv());

  it("3 nests resolve with one index query and no per-nest lookup", async () => {
    const app = await createTestApp("key");
    const u = await registerUser(app, "priya@fernhill.test");
    for (const name of ["A", "B", "C"]) await jsonRequest(app, "POST", "/nests", { name }, u.apiKey);
    const { resolvePrincipal } = await import("../src/hootie/principal.js");
    calls.index = calls.nest = 0;
    const p = await resolvePrincipal(u.userId, "priya@fernhill.test", "http://localhost");
    expect([...p.nests.values()].map((n) => n.name)).toEqual(expect.arrayContaining(["A", "B", "C"]));
    expect(calls.index).toBe(1);
    expect(calls.nest).toBe(0);
  });
});
