/**
 * Home Hootie's tools are generated from the MCP registry (mcp-provider.ts):
 * every tool the server-level and per-nest MCP endpoints define shows up,
 * classified read or write by the same allowlists the endpoints keep, and a
 * nest-scoped tool takes a `nest`. A new MCP tool needs no Hootie change.
 */
import { describe, it, expect } from "vitest";
// Load order as in the app: the MCP tools module before the endpoints that
// build on its definitions (server-routes ↔ tools is a cycle).
import "../src/app.js";
import { mcpRegistry, admitCall, NO_SUCH_NEST, NOT_ALLOWED_NODE } from "../src/hootie/mcp-provider.js";
import { SERVER_TOOL_DEFINITIONS } from "../src/mcp/server-routes.js";
import { nestToolDefinitions } from "../src/mcp/routes.js";
import { Principal } from "../src/hootie/principal.js";
import { TurnContext } from "../src/hootie/turn.js";

describe("mcpRegistry", () => {
  const entries = mcpRegistry();
  const byName = new Map(entries.map((e) => [e.name, e]));

  it("holds every MCP tool the two endpoints define, each once", () => {
    for (const t of [...SERVER_TOOL_DEFINITIONS, ...nestToolDefinitions()]) {
      if (t.name === "context_stream" || t.name.startsWith("context_agent_")) continue; // behind switches
      expect(byName.has(t.name), t.name).toBe(true);
    }
    expect(new Set(entries.map((e) => e.name)).size).toBe(entries.length);
  });

  it("classifies reads and writes by the MCP allowlists (unclassified = write)", () => {
    for (const r of ["context_get", "context_search", "context_list", "context_board_items", "context_versions", "nest_index", "context_my_work"]) {
      expect(byName.get(r)?.effect, r).toBe("read");
    }
    for (const w of ["context_create", "context_update", "context_delete", "context_approve", "context_grant", "nest_create", "context_message"]) {
      if (byName.has(w)) expect(byName.get(w)!.effect, w).toBe("write");
    }
  });

  it("a per-nest tool takes a required nest; fan-out reads and My Work take an optional one; server tools none", () => {
    expect(byName.get("context_versions")!.nest).toBe("required");
    expect(byName.get("context_review_queue")!.nest).toBe("required");
    expect(byName.get("context_search")!.nest).toBe("optional");
    expect(byName.get("context_my_work")!.nest).toBe("optional");
    expect(byName.get("nest_index")!.nest).toBe("none");
  });

  it("every tool document binds an op the registry has", async () => {
    const { systemSnapshot } = await import("../src/hootie/system-nest.js");
    const ops = (await systemSnapshot()).tools.flatMap((d) => (d.binds_to.startsWith("mcp:") ? [d.binds_to.slice(4)] : []));
    expect(ops).toEqual(expect.arrayContaining(["context_search", "context_update"]));
    // The stream and the keep-current agents are behind their switches.
    for (const n of ops) if (!/^context_(stream|metacognition_)/.test(n)) expect(byName.get(n), n).toBeTruthy();
  });
});

describe("admitCall — must-never 4 across nests", () => {
  const principal = new Principal("u1", "p@x.test", "http://x", [
    { id: "n-jun", name: "Juniper rollout", permission: "write", pinned: false, document_count: 3 },
  ]);
  const turn = new TurnContext({ nestId: null, turnId: "t", caller: { userId: "u1", email: "p@x.test" }, userText: "q" });
  turn.allowInNest("n-jun", "nodes/terms", "Terms");
  const versions = mcpRegistry().find((e) => e.name === "context_versions")!;

  it("resolves a nest by id or exact name to its id", () => {
    expect(admitCall(versions, { nest: "juniper ROLLOUT", id: "nodes/terms" }, { principal, turn })).toMatchObject({ args: { nest: "n-jun" } });
    expect(admitCall(versions, { nest: "n-jun", id: "nodes/terms" }, { principal, turn })).toMatchObject({ args: { nest: "n-jun" } });
  });

  it("a nest outside the scope reads as one that doesn't exist", () => {
    expect(admitCall(versions, { nest: "n-fern", id: "nodes/terms" }, { principal, turn })).toEqual({ refused: NO_SUCH_NEST });
    expect(admitCall(versions, { nest: "Fernhill", id: "nodes/terms" }, { principal, turn })).toEqual({ refused: NO_SUCH_NEST });
  });

  it("a node id must be one the turn returned, in that nest", () => {
    expect(admitCall(versions, { nest: "n-jun", id: "nodes/secret" }, { principal, turn })).toEqual({ refused: NOT_ALLOWED_NODE });
  });

  it("a required nest can't be left out", () => {
    expect("refused" in admitCall(versions, { id: "nodes/terms" }, { principal, turn })).toBe(true);
  });
});
