/**
 * Rollup 6 review: a Hootie turn runs its MCP ops with the credential that
 * started it. context_ask_nest from a nest-scoped or agent key is not an org
 * contributor's own credential; a signed-in person is.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const seen = vi.hoisted(() => ({ nest: [] as unknown[], server: [] as unknown[] }));
vi.mock("../src/mcp/tools.js", async (orig) => ({
  ...(await orig<typeof import("../src/mcp/tools.js")>()),
  handleToolCall: async (_n: string, _a: unknown, ctx: { contributorCredential?: boolean }) => (seen.nest.push(ctx.contributorCredential), "ok"),
}));
vi.mock("../src/mcp/server-routes.js", async (orig) => ({
  ...(await orig<typeof import("../src/mcp/server-routes.js")>()),
  handleServerToolCall: async (...a: unknown[]) => (seen.server.push(a.at(-1)), "ok"),
}));
vi.mock("../src/nodes/engine.js", async (orig) => ({
  ...(await orig<typeof import("../src/nodes/engine.js")>()),
  engineCache: { get: async () => ({ storage: {}, query: {}, versions: {} }) },
}));

const nest = { id: "n1", name: "Fernhill", permission: "write", pinned: false, document_count: null } as const;
const run = async (contributor: boolean | undefined, inNest: boolean) => {
  const { callAs } = await import("../src/hootie/mcp-provider.js");
  const principal = { userId: "u1", email: "u1@x.test", baseUrl: "http://x", nestId: inNest ? "n1" : null, contributor };
  await callAs("context_create", {}, inNest ? (nest as any) : null, { principal, turn: { turnId: "t" }, client: {} as any }, "write");
};

describe("callAs passes the turn's real credential", () => {
  beforeEach(() => {
    seen.nest.length = 0;
    seen.server.length = 0;
  });

  it("a nest's own turn: a key that may not contribute stays a non-contributor", async () => {
    await run(false, true);
    await run(undefined, true);
    expect(seen.nest).toEqual([false, true]);
  });

  it("a server-level op: the same", async () => {
    await run(false, false);
    await run(undefined, false);
    expect(seen.server).toEqual([false, true]);
  });
});
