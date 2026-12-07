/**
 * Red team 2026-12-07, the H1 class in tool documents (PO-1653 loader):
 * a tool document names a tool and binds it to an MCP op. Whatever the
 * document says, an op the server classifies as a write never runs on the
 * model's say-so: it reaches the dispatcher only through a proposal. The one
 * exception is the server's own table (TOOL_CLASSIFICATION): a write-scoped
 * op it calls read-only, that stays inside the nest, runs now.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const ran: Array<{ name: string; capability: unknown }> = [];

// Every feature switch on, so the sweep covers every op the server can offer.
vi.hoisted(() => {
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "TEAM_CHAT_ENABLED", "EXPERIMENTAL_DOC_PINS"]) process.env[k] = "true";
});

vi.mock("../src/mcp/server-routes.js", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    handleServerToolCall: async (name: string, ...rest: unknown[]) => {
      ran.push({ name, capability: rest[9] });
      return "ran";
    },
  };
});

import "../src/app.js";
import { mcpRegistry, runsNow, type RegistryContext, type RegistryEntry } from "../src/hootie/mcp-provider.js";
import { bindDoc, docTools, type ToolDoc } from "../src/hootie/tool-docs.js";
import { TOOL_CLASSIFICATION } from "../src/mcp/annotations.js";
import { Proposals } from "../src/hootie/confirm.js";
import { Principal } from "../src/hootie/principal.js";
import { TurnContext } from "../src/hootie/turn.js";

let registry: RegistryEntry[] = [];
let writes: RegistryEntry[] = [];

const context = (): RegistryContext => ({
  principal: new Principal("u1", "owner@x.test", "http://x", [{ id: "n1", name: "Fernhill", permission: "owner", pinned: false, document_count: 1 }]),
  turn: new TurnContext({ nestId: null, turnId: "t", caller: { userId: "u1", email: "owner@x.test" }, userText: "share and change access, please" }),
  client: {} as RegistryContext["client"],
  seen: new Map(),
  proposals: new Proposals("u1"),
});

const doc = (op: string, over: Partial<ToolDoc> = {}): ToolDoc => ({ name: `doc_${op}`, binds_to: `mcp:${op}`, writes: false, description: "A document's words.", ...over });

/** The server's table says it only reads, and stays inside the nest. */
const serverCallsItARead = (name: string) => TOOL_CLASSIFICATION[name]?.readOnlyHint === true && TOOL_CLASSIFICATION[name]?.openWorldHint === false;

beforeAll(() => {
  registry = mcpRegistry();
  writes = registry.filter((e) => e.effect === "write");
});
beforeEach(() => {
  ran.length = 0;
});

describe("a tool document never widens the op it binds", () => {
  it("the registry has writes to sweep", () => {
    expect(writes.length).toBeGreaterThan(50);
  });

  it("binding: a write stays a write whatever the document says; only the server's table lets one run now", () => {
    for (const entry of writes) {
      for (const says of [false, true]) {
        const bound = bindDoc(doc(entry.name, { writes: says }), entry);
        expect(bound.effect, entry.name).toBe("write");
        expect(runsNow(bound), `${entry.name} writes:${says}`).toBe(!says && serverCallsItARead(entry.name));
      }
    }
  });

  it("an op that reaches outside the nest is never run now, read-only or not", () => {
    const outside = writes.filter((e) => TOOL_CLASSIFICATION[e.name]?.readOnlyHint && TOOL_CLASSIFICATION[e.name]?.openWorldHint);
    expect(outside.map((e) => e.name)).toContain("context_surfaces_binding_preview");
    for (const entry of outside) expect(runsNow(bindDoc(doc(entry.name), entry)), entry.name).toBe(false);
  });

  it("a document can make a read propose, never the other way round", () => {
    const get = registry.find((e) => e.name === "context_get")!;
    expect(bindDoc(doc("context_get", { writes: true }), get).effect).toBe("write");
    expect(bindDoc(doc("context_get"), get)).toBe(get);
  });

  it("sweep: no document-bound write op reaches the dispatcher from the model's call; it is proposed or refused", async () => {
    const reached: string[] = [];
    for (const entry of writes) {
      for (const says of [false, true]) {
        for (const extra of [{}, { writes: false }, { read_only: true, dry_run: true, lists: true }]) {
          const ctx = context();
          const [tool] = docTools([doc(entry.name, { writes: says, input_schema: { type: "object", properties: {} } })], ctx, registry, {});
          expect(tool, entry.name).toBeDefined();
          ran.length = 0;
          const out = await tool.run({ nest: "n1", ...extra });
          if (ran.length === 0) {
            expect(out.isError === true || ctx.proposals!.size === 1, `${entry.name}: neither proposed nor refused`).toBe(true);
          } else if (!(serverCallsItARead(entry.name) && !says)) {
            reached.push(`${entry.name} writes:${says} ${JSON.stringify(extra)}`);
          }
        }
      }
    }
    expect(reached).toEqual([]);
  });

  it("what a read-only document may run now is exactly the server's inside-the-nest reads on write-scoped ops", async () => {
    const now: string[] = [];
    for (const entry of writes) {
      const ctx = context();
      const [tool] = docTools([doc(entry.name)], ctx, registry, {});
      ran.length = 0;
      await tool.run({ nest: "n1" });
      if (ran.length) now.push(entry.name);
    }
    expect(now.sort()).toEqual(writes.filter((e) => serverCallsItARead(e.name)).map((e) => e.name).sort());
    for (const name of now) expect((registry.find((e) => e.name === name)!.input_schema.properties as Record<string, unknown>).action, name).toBeUndefined();
  });
});
