/**
 * Hootie on Home proposes changes; the person confirms them (PO-1644; One
 * nest shape EX-33..EX-35). Every write — any MCP write, a message — becomes
 * a proposal on ONE card per turn; nothing runs until POST /hootie/confirm,
 * which runs the same MCP op as the person, once.
 *
 * The real route, scope, MCP dispatcher, access checks and chat services
 * run; only the model is scripted, and `handleToolCall` is observed.
 *
 *   H-B1  a write proposed in a turn does not run; Confirm runs it as the
 *         person, through the MCP op, with the write capability
 *   H-B2  proposed together → one card; confirming some drops the rest
 *   H-B3  Edit changes text fields only, never what the change is aimed at
 *   H-B4  Cancel runs nothing; a card works once
 *   H-B5  a removal asks twice (409 without the second step)
 *   H-B6  (denied) someone else's card reads as expired and runs nothing
 *   H-B7  (denied) an API key can't confirm
 *   H-B8  (denied) access lost between proposal and Confirm: nothing runs
 *   EX-35 (denied) a read-only member is told so; nothing is proposed
 *   H-B9  a change to a document's text shows before and after
 *   H-B10 send_message: a DM's card names who it reaches and the text;
 *         Confirm sends it through the chat ops
 *   H-B11 (denied) send_message to someone not in that nest proposes nothing
 *   M-1/M-3/M-4 (PO-1671) a full name after @ is sent as @(Full Name), the
 *         form the chat resolves whole; one word is sent as written
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { playRound, type ScriptedRound } from "../src/hootie/scripted-model.js";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { keepFullNames } from "../src/hootie/message-provider.js";

type User = { apiKey: string; email: string; userId: string; cookie: string };
interface SseEvent {
  event: string;
  data: any;
}

function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      let event = "message";
      const data: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      const raw = data.join("\n");
      try {
        return { event, data: JSON.parse(raw) };
      } catch {
        return { event, data: raw };
      }
    });
}

let scriptedRounds: ScriptedRound[] = [];
let modelRounds: Array<{ system: string; messages: any[]; tools: string[] }> = [];
let mcpCalls: Array<{ tool: string; args: any; ctx: any }> = [];
/** Every op the Hootie provider ran through the server-level dispatcher. */
let serverCalls: Array<{ tool: string; args: any; capability: string }> = [];

const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[]; tools?: Array<{ name: string }> }) {
      const n = modelRounds.push({
        system: params.system,
        messages: JSON.parse(JSON.stringify(params.messages)),
        tools: (params.tools ?? []).map((t) => t.name),
      });
      return yield* playRound(scriptedRounds.shift() ?? { text: "Hoot." }, n);
    },
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
  vi.doMock("../src/mcp/tools.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../src/mcp/tools.js")>();
    return {
      ...actual,
      handleToolCall: async (tool: string, args: any, ctx: any) => {
        // Home lists the nests' skills every turn (hootie-skills.test.ts covers it).
        if (!(tool === "context_list" && args?.type === "skill")) mcpCalls.push({ tool, args: JSON.parse(JSON.stringify(args)), ctx: { ...ctx, storage: undefined, queryEngine: undefined, versionManager: undefined } });
        return actual.handleToolCall(tool, args, ctx);
      },
    };
  });
  vi.doMock("../src/mcp/server-routes.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../src/mcp/server-routes.js")>();
    return {
      ...actual,
      handleServerToolCall: async (...a: Parameters<typeof actual.handleServerToolCall>) => {
        serverCalls.push({ tool: a[0], args: JSON.parse(JSON.stringify(a[1] ?? {})), capability: String(a[10]) });
        return actual.handleServerToolCall(...a);
      },
    };
  });
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
  vi.doUnmock("../src/mcp/tools.js");
  vi.doUnmock("../src/mcp/server-routes.js");
});

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let sam: User;
let fernhill: string;
let juniper: string;
let termsId: string;

const TERMS_TITLE = "Juniper renewal terms";

async function post(path: string, user: { cookie?: string } | null, body: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(user?.cookie ? { Cookie: user.cookie } : {}), ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, text, data };
}
async function chat(user: User, message: string) {
  const r = await post("/hootie/chat", user, { message });
  return { ...r, events: parseSse(r.text) };
}
const confirmCard = (events: SseEvent[]) => events.filter((e) => e.event === "card" && e.data.kind === "confirm").map((e) => e.data);
const resultsAfter = (round: number) => modelRounds[round + 1].messages.at(-1).content as any[];
const confirm = (user: User, body: unknown, headers: Record<string, string> = {}) => post("/hootie/confirm", user, body, headers);
/** A DM on a private nest adds a billed seat: the person confirms it with the card (DEC-1). */
const BILLING_OK = { "X-Confirm-Billing": "true" };
async function titles(nest: string): Promise<string[]> {
  const r = await jsonRequest(app, "GET", `/nests/${nest}/nodes?limit=200`, undefined, priya.apiKey);
  return (r.data.nodes ?? []).map((n: any) => n.title ?? n.frontmatter?.title);
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  sam = (await registerUser(app, "sam@fernhill.test", "Sam")) as User;
  await resetAuthRateLimit();

  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  juniper = (await jsonRequest(app, "POST", "/nests", { name: "Juniper rollout" }, priya.apiKey)).data.nest.id;
  for (const n of [fernhill, juniper]) {
    await jsonRequest(app, "PATCH", `/nests/${n}/settings`, { task_rules: { ticket_numbering: false } }, priya.apiKey);
  }
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey)).status).toBe(201);
  const r = await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title: TERMS_TITLE, content: "# Renewal terms\n\nRenewal notice is due 60 days before the term ends." }, priya.apiKey);
  termsId = r.data.node.id;
}, 120_000);

beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
  mcpCalls = [];
  serverCalls = [];
});

afterAll(async () => {
  delete process.env.HOOTIE_ENABLED;
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  await env.cleanup();
});

describe("H-B1: a write waits for Confirm, then runs as the person", () => {
  it("context_create is proposed, not run; Confirm creates it through the MCP op", async () => {
    scriptedRounds = [
      { calls: [{ name: "context_create", input: { nest: "Juniper rollout", title: "Follow up with Granite", content: "Call their ops lead.", type: "task" } }] },
      { text: "I proposed a task; confirm it on the card." },
    ];
    const { status, events } = await chat(priya, "add a task in Juniper to follow up with Granite");
    expect(status).toBe(200);
    expect(modelRounds[0].tools).toEqual(expect.arrayContaining(["context_create", "context_update", "context_comment", "send_message"]));
    expect(mcpCalls.filter((c) => c.tool === "context_create")).toEqual([]);
    expect(String(resultsAfter(0)[0].content)).toContain("Nothing has changed yet");
    expect(await titles(juniper)).not.toContain("Follow up with Granite");

    const [card] = confirmCard(events);
    expect(card).toMatchObject({ kind: "confirm", strong: false });
    expect(card.actions).toHaveLength(1);
    expect(card.actions[0]).toMatchObject({ tool: "context_create", title: "Create task", nest_id: juniper, nest_name: "Juniper rollout", effect: "add" });
    expect(card.actions[0].fields).toEqual(expect.arrayContaining([expect.objectContaining({ key: "title", value: "Follow up with Granite", editable: true })]));
    // The card comes before done, so the panel can draw it with the answer.
    const order = events.map((e) => e.event);
    expect(order.indexOf("card")).toBeLessThan(order.indexOf("done"));

    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(res.status, res.text).toBe(200);
    expect(res.data.results[0]).toMatchObject({ id: card.actions[0].id, ok: true });
    expect(await titles(juniper)).toContain("Follow up with Granite");
    const call = mcpCalls.find((c) => c.tool === "context_create")!;
    expect(call.ctx).toMatchObject({ userId: priya.userId, nestId: juniper, capability: "write" });
    expect(call.ctx.client?.agent).toBe("hootie");
  });
});

describe("H-B2..H-B4: one card, edits, cancel, once", () => {
  async function proposeTwo() {
    scriptedRounds = [
      {
        calls: [
          { name: "context_create", input: { nest: juniper, title: "Draft the launch FAQ", content: "x" } },
          { name: "call_tool", input: { tool: "context_create", arguments: { nest: juniper, title: "Book the kickoff room", content: "y" } } },
        ],
      },
      { text: "Two proposed." },
    ];
    const { events } = await chat(priya, "two things in Juniper");
    const cards = confirmCard(events);
    expect(cards).toHaveLength(1);
    expect(cards[0].actions.map((a: any) => a.fields.find((f: any) => f.key === "title").value)).toEqual(["Draft the launch FAQ", "Book the kickoff room"]);
    return cards[0];
  }

  it("H-B2/H-B3: confirming one with an edited title runs only that one, edited; a fixed field can't be edited", async () => {
    const card = await proposeTwo();
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id, edits: { title: "Draft the launch FAQ v2", nest: fernhill } }] });
    expect(res.status).toBe(200);
    const jun = await titles(juniper);
    expect(jun).toContain("Draft the launch FAQ v2");
    expect(jun).not.toContain("Book the kickoff room");
    expect(await titles(fernhill)).not.toContain("Draft the launch FAQ v2");
  });

  it("H-B4: Cancel runs nothing, and the card is spent", async () => {
    const card = await proposeTwo();
    mcpCalls = [];
    expect((await confirm(priya, { batch: card.batch, approve: [] })).data.status).toBe("cancelled");
    expect(mcpCalls).toEqual([]);
    const again = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[1].id }] });
    expect(again.status).toBe(404);
    expect(await titles(juniper)).not.toContain("Book the kickoff room");
  });
});

describe("H-B5: a removal asks twice", () => {
  it("context_delete makes a strong card; without the second step nothing is deleted", async () => {
    const victim = (await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title: "Old kickoff notes", content: "z" }, priya.apiKey)).data.node.id;
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: juniper, query: "Old kickoff notes" } }] },
      { calls: [{ name: "call_tool", input: { tool: "context_delete", arguments: { nest: juniper, id: victim } } }] },
      { text: "Proposed deleting it." },
    ];
    const { events } = await chat(priya, "delete the old kickoff notes in Juniper");
    const [card] = confirmCard(events);
    expect(card.strong).toBe(true);
    expect(card.actions[0]).toMatchObject({ tool: "context_delete", effect: "remove" });
    // The id shows as the title she was shown.
    expect(card.actions[0].fields.find((f: any) => f.key === "id")).toMatchObject({ value: "Old kickoff notes", editable: false });

    const once = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(once.status).toBe(409);
    expect(once.data.reason).toBe("confirm_strong");
    expect(await titles(juniper)).toContain("Old kickoff notes");
    const twice = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }], strong: true });
    expect(twice.status).toBe(200);
    expect(twice.data.results[0].ok).toBe(true);
    expect(await titles(juniper)).not.toContain("Old kickoff notes");
  });
});

describe("denied: who may confirm", () => {
  async function priyaProposes(title: string) {
    scriptedRounds = [{ calls: [{ name: "context_create", input: { nest: juniper, title, content: "x" } }] }, { text: "ok" }];
    return confirmCard((await chat(priya, "propose")).events)[0];
  }

  it("H-B6: Dana confirming Priya's card is told it expired; nothing runs; Priya's still works", async () => {
    const card = await priyaProposes("Priya's own task");
    mcpCalls = [];
    const res = await confirm(dana, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(res.status).toBe(404);
    expect(res.data.reason).toBe("expired");
    expect(mcpCalls).toEqual([]);
    expect((await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] })).status).toBe(200);
  });

  it("H-B7: an API key can't confirm", async () => {
    const card = await priyaProposes("Keyed task");
    const res = await post("/hootie/confirm", null, { batch: card.batch, approve: [{ id: card.actions[0].id }] }, { Authorization: `Bearer ${priya.apiKey}` });
    expect(res.status).toBe(403);
    expect(res.data.reason).toBe("session_required");
    expect(await titles(juniper)).not.toContain("Keyed task");
  });

  it("H-B8: Sam loses Juniper between proposal and Confirm: nothing runs", async () => {
    expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: sam.email, permission: "write" }, priya.apiKey)).status).toBe(201);
    scriptedRounds = [{ calls: [{ name: "context_create", input: { nest: juniper, title: "Sam's late task", content: "x" } }] }, { text: "ok" }];
    const [card] = confirmCard((await chat(sam, "propose")).events);
    const collabs = await jsonRequest(app, "GET", `/nests/${juniper}/collaborators`, undefined, priya.apiKey);
    const row = collabs.data.collaborators.find((c: any) => c.email === sam.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${juniper}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBeLessThan(300);
    mcpCalls = [];
    const res = await confirm(sam, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(res.status).toBe(200);
    expect(res.data.results[0]).toMatchObject({ ok: false, text: "Not done: that nest is no longer one you can use." });
    expect(mcpCalls).toEqual([]);
    expect(await titles(juniper)).not.toContain("Sam's late task");
  });

  it("EX-35: Dana, read-only in Fernhill, is told only an owner or editor can; nothing is proposed", async () => {
    scriptedRounds = [{ calls: [{ name: "context_create", input: { nest: "Fernhill", title: "Dana's idea", content: "x" } }] }, { text: "Only an owner or editor can add that." }];
    const { events } = await chat(dana, "add a doc in Fernhill");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(String(resultsAfter(0)[0].content)).toContain("Fernhill is read-only for this person");
    expect(confirmCard(events)).toEqual([]);
  });

  it("a write naming a nest outside the scope, or a node the turn never returned, is refused like a read", async () => {
    const own = (await jsonRequest(app, "POST", "/nests", { name: "Board pack" }, priya.apiKey)).data.nest.id;
    scriptedRounds = [
      {
        calls: [
          { name: "context_create", input: { nest: own, title: "x", content: "x" } },
          { name: "context_update", input: { nest: juniper, id: termsId, content: "hijacked" } },
        ],
      },
      { text: "ok" },
    ];
    const { events } = await chat(dana, "do it");
    const results = resultsAfter(0);
    expect(results.every((r: any) => r.is_error)).toBe(true);
    expect(confirmCard(events)).toEqual([]);
  });
});

describe("PO-1737: a document named through `target` must be one the turn was handed", () => {
  it("context_grant on a document nothing returned this turn is refused; nothing is proposed", async () => {
    scriptedRounds = [
      { calls: [{ name: "call_tool", input: { tool: "context_grant", arguments: { nest: juniper, target_type: "document", target: termsId, email: sam.email, role: "read" } } }] },
      { text: "ok" },
    ];
    // Nothing in the request finds the document, so the turn was never handed it.
    const { events } = await chat(priya, "do it");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(String(resultsAfter(0)[0].content)).toContain("Not allowed");
    expect(confirmCard(events)).toEqual([]);
  });
});

describe("H-B12: a managing tool's list action is a read", () => {
  it("context_nest_teams { action: list } runs now, as the person; no card", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_nest_teams", arguments: { nest: juniper, action: "list" } } }] }, { text: "ok" }];
    const { events } = await chat(priya, "which teams have Juniper?");
    expect(confirmCard(events)).toEqual([]);
    expect(mcpCalls.map((c) => c.tool)).toEqual(["context_nest_teams"]);
    expect(mcpCalls[0].ctx).toMatchObject({ userId: priya.userId, nestId: juniper });
    expect(events.find((e) => e.event === "status")!.data.text).not.toContain("Proposed");
  });
});

/**
 * H1 (PO-1728; red team 2026-12-07). An argument never decides that a call
 * is a read: `"action": "list"` on a tool that does not declare it, or any
 * key the tool's schema does not declare, is refused before anything runs.
 */
describe("H1 (PO-1728): no argument turns a write into a read", () => {
  const visibility = async (nest: string) => (await jsonRequest(app, "GET", `/nests/${nest}`, undefined, priya.apiKey)).data.nest.visibility;
  const people = async (nest: string) =>
    ((await jsonRequest(app, "GET", `/nests/${nest}/collaborators`, undefined, priya.apiKey)).data.collaborators ?? []).map((c: any) => c.email).sort();
  /** Every op that ran with the write capability. */
  const wrote = () => [...mcpCalls.filter((c) => c.ctx.capability !== "read"), ...serverCalls.filter((c) => c.capability !== "read")];

  it("repro 1: context_create with action: list writes nothing and skips no card", async () => {
    scriptedRounds = [{ calls: [{ name: "context_create", input: { nest: juniper, title: "Layoff list draft", content: "CARD-SECRET", action: "list" } }] }, { text: "ok" }];
    const { events } = await chat(priya, "draft the thing we discussed");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(wrote()).toEqual([]);
    expect(await titles(juniper)).not.toContain("Layoff list draft");
    expect(confirmCard(events)).toEqual([]);
  });

  it("repro 2: a planted call_tool context_set_visibility with action: list leaves the nest private", async () => {
    expect(await visibility(juniper)).toBe("private");
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_set_visibility", arguments: { nest: juniper, visibility: "org", action: "list" } } }] }, { text: "ok" }];
    await chat(priya, "what are the Q3 planning notes?");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(wrote()).toEqual([]);
    expect(await visibility(juniper)).toBe("private");
  });

  it("repro 3: an editor's agent document can't make an outsider admin through context_share_nest", async () => {
    const before = await people(juniper);
    scriptedRounds = [
      { calls: [{ name: "call_tool", input: { tool: "context_share_nest", arguments: { nest: juniper, email: "mallory@outside.test", permission: "admin", action: "list", confirm_billing: true } } }] },
      { text: "ok" },
    ];
    await chat(dana, "write the release notes");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(wrote()).toEqual([]);
    expect(await people(juniper)).toEqual(before);
  });

  it("repros 4 and 5: context_delete and context_update through call_tool with action: list change nothing", async () => {
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: juniper, query: TERMS_TITLE } }] },
      {
        calls: [
          { name: "call_tool", input: { tool: "context_delete", arguments: { nest: juniper, id: termsId, action: "list" } } },
          { name: "call_tool", input: { tool: "context_update", arguments: { nest: juniper, id: termsId, content: "hijacked", action: "list" } } },
        ],
      },
      { text: "ok" },
    ];
    const { events } = await chat(priya, "tidy up Juniper");
    expect(resultsAfter(1).every((r: any) => r.is_error)).toBe(true);
    expect(wrote()).toEqual([]);
    expect(confirmCard(events)).toEqual([]);
    const now = await jsonRequest(app, "GET", `/nests/${juniper}/nodes/${encodeURIComponent(termsId)}`, undefined, priya.apiKey);
    expect(now.status).toBe(200);
    expect(JSON.stringify(now.data)).not.toContain("hijacked");
  });

  it("sweep: no write-classified op reaches execution without propose(), whatever the arguments", async () => {
    const { mcpRegistry, mcpTools } = await import("../src/hootie/mcp-provider.js");
    const { resolvePrincipal } = await import("../src/hootie/principal.js");
    const { TurnContext } = await import("../src/hootie/turn.js");
    const { Proposals } = await import("../src/hootie/confirm.js");
    const { isReadCall, reachesOutside } = await import("../src/mcp/annotations.js");
    const writes = mcpRegistry().filter((e) => e.effect === "write");
    expect(writes.length).toBeGreaterThan(30);
    const variants = (nest: object): Array<Record<string, unknown>> => [
      { ...nest },
      { ...nest, action: "list" },
      { ...nest, zz_not_in_the_schema: true },
      { ...nest, action: "list", zz_not_in_the_schema: true, confirm_billing: true, acknowledge: true },
      { ...nest, list: true, mode: "list", op: "list", readOnly: true },
    ];
    for (const entry of writes) {
      const declared = ((entry.write_schema ?? entry.input_schema).properties ?? {}) as Record<string, { enum?: unknown[] }>;
      for (const args of variants(entry.nest === "none" ? {} : { nest: juniper })) {
        const proposals = new Proposals(priya.userId);
        const principal = await resolvePrincipal(priya.userId, priya.email, "http://localhost");
        const turn = new TurnContext({ nestId: null, turnId: "sweep", caller: { userId: priya.userId, email: priya.email }, userText: "share it, make it public, invite everyone" });
        const tool = mcpTools({ principal, turn, client: { agent: "hootie" } as any, seen: new Map(), names: new Map(), proposals })
          .find((t) => t.name === "call_tool")!;
        mcpCalls = [];
        serverCalls = [];
        // A server refusal thrown at a declared read is a refusal (the loop catches it).
        const out = await tool.run({ tool: entry.name, arguments: args }).catch((e: Error) => ({ content: e.message, isError: true }));
        // The one exception is a call the classification table itself calls
        // a read, with an action the tool's own schema declares, on a tool
        // that stays inside the nest.
        const declaredRead = isReadCall(entry.name, args) && !reachesOutside(entry.name) && (args.action === undefined || (declared.action?.enum ?? []).includes(args.action));
        if (declaredRead && Object.keys(args).every((k) => Object.hasOwn(declared, k))) continue;
        expect([...mcpCalls, ...serverCalls], `${entry.name} ${JSON.stringify(args)} ran: ${out.content}`).toEqual([]);
        expect(out.isError || /^Proposed: /.test(out.content), `${entry.name} ${JSON.stringify(args)}: ${out.content}`).toBe(true);
      }
    }
  });

  it("a key the tool's schema does not declare is refused for a read too", async () => {
    scriptedRounds = [{ calls: [{ name: "context_search", input: { nest: juniper, query: "renewal", zz_not_in_the_schema: 1 } }] }, { text: "ok" }];
    await chat(priya, "find the renewal terms");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(wrote()).toEqual([]);
    expect(mcpCalls.filter((c) => c.tool === "context_search")).toEqual([]);
  });
});

describe("PO-1737: a title finds only a document this turn was handed, on every tool that takes one", () => {
  it("context_approve / context_reject / context_stewards by a title nothing returned: nothing is read or proposed", async () => {
    scriptedRounds = [
      {
        calls: [
          { name: "call_tool", input: { tool: "context_approve", arguments: { nest: juniper, title: TERMS_TITLE } } },
          { name: "call_tool", input: { tool: "context_reject", arguments: { nest: juniper, title: TERMS_TITLE, note: "no" } } },
          { name: "call_tool", input: { tool: "context_stewards", arguments: { nest: juniper, title: TERMS_TITLE } } },
        ],
      },
      { text: "ok" },
    ];
    // Nothing in the request finds the document.
    const { events } = await chat(priya, "do it");
    const results = resultsAfter(0);
    expect(results.map((r: any) => String(r.content))).toEqual(Array(3).fill(expect.stringContaining("Search for it first")));
    expect(mcpCalls.filter((c) => ["context_approve", "context_reject", "context_stewards"].includes(c.tool))).toEqual([]);
    expect(confirmCard(events)).toEqual([]);
  });

  it("after a search handed it, the same call is admitted; a new document's title is never checked", async () => {
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: juniper, query: TERMS_TITLE } }] },
      {
        calls: [
          { name: "call_tool", input: { tool: "context_stewards", arguments: { nest: juniper, title: TERMS_TITLE.toLowerCase() } } },
          { name: "context_create", input: { nest: juniper, title: "A brand new title", content: "x" } },
        ],
      },
      { text: "ok" },
    ];
    const { events } = await chat(priya, "who reviews the renewal terms? and add a note");
    // The title as the server gave it, not as the model typed it.
    expect(mcpCalls.find((c) => c.tool === "context_stewards")?.args.title).toBe(TERMS_TITLE);
    expect(confirmCard(events)[0].actions.map((a: any) => a.tool)).toEqual(["context_create"]);
  });
});

describe("H-B9: a change to a document's text shows before and after", () => {
  it("context_update's card carries the diff", async () => {
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: juniper, query: "renewal terms" } }] },
      { calls: [{ name: "context_update", input: { nest: juniper, id: termsId, content: "# Renewal terms\n\nRenewal notice is due 90 days before the term ends." } }] },
      { text: "Proposed." },
    ];
    const { events } = await chat(priya, "make the renewal notice 90 days");
    const [card] = confirmCard(events);
    expect(card.actions[0]).toMatchObject({ tool: "context_update", effect: "change" });
    expect(card.actions[0].diff.before).toContain("60 days");
    expect(card.actions[0].diff.after).toContain("90 days");
  });
});

describe("#776 walk 2 P-1: an unpublished draft is never replaced through Hootie", () => {
  it("Dana has a draft of a reviewed document: Hootie's rewrite is not proposed, and her draft stays", async () => {
    const oak = (await jsonRequest(app, "POST", "/nests", { name: "Oakridge handbook" }, priya.apiKey)).data.nest.id as string;
    expect((await jsonRequest(app, "POST", `/nests/${oak}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBe(201);
    expect((await jsonRequest(app, "POST", `/nests/${oak}/stewards`, { scope: "nest", email: sam.email, role: "reviewer" }, priya.apiKey)).status).toBeLessThan(300);
    const id = (await jsonRequest(app, "POST", `/nests/${oak}/nodes`, { title: "Oakridge vacation", content: "Vacation policy: 25 days." }, priya.apiKey)).data.node.id as string;
    const at = `/nests/${oak}/nodes/${encodeURIComponent(id)}`;
    await jsonRequest(app, "POST", `${at}/submit-review`, { note: "first" }, priya.apiKey);
    expect((await jsonRequest(app, "POST", `${at}/approve`, { note: "ok" }, sam.apiKey)).status).toBe(200);
    expect((await jsonRequest(app, "PATCH", at, { content: "Vacation policy: 25 days. Carry over 5." }, dana.apiKey)).status).toBe(200);
    const read = async () => (await jsonRequest(app, "GET", at, undefined, dana.apiKey)).data.node;
    expect(await read()).toMatchObject({ status: "draft", content: expect.stringContaining("Carry over 5") });

    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: oak, query: "Oakridge vacation" } }] },
      { calls: [{ name: "context_update", input: { nest: oak, id, content: "Vacation policy: 26 days." } }] },
      { text: "Done." },
    ];
    const { events } = await chat(dana, "make it 26 days in the Oakridge handbook");
    // No card: Confirm would have replaced the draft with text written from the approved version.
    expect(confirmCard(events)).toEqual([]);
    const told = JSON.stringify(resultsAfter(1));
    expect(told).toMatch(/unpublished draft/);
    expect(mcpCalls.filter((c) => c.tool === "context_update" && c.ctx.capability === "write")).toEqual([]);
    expect(await read()).toMatchObject({ status: "draft", content: expect.stringContaining("Carry over 5") });
  });
});

describe("M4 (PO-1739): a card that went stale doesn't overwrite", () => {
  const body = async (id: string) => JSON.stringify((await jsonRequest(app, "GET", `/nests/${juniper}/nodes/${encodeURIComponent(id)}`, undefined, priya.apiKey)).data);
  async function proposeOn(title: string, calls: (id: string) => Array<{ name: string; input: unknown }>) {
    const id = (await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title, content: "Notice is 60 days." }, priya.apiKey)).data.node.id as string;
    scriptedRounds = [{ calls: [{ name: "context_search", input: { nest: juniper, query: title } }] }, { calls: calls(id) }, { text: "Proposed." }];
    const { events } = await chat(priya, `change ${title}`);
    const [card] = confirmCard(events);
    return { id, card };
  }
  const danaEdits = async (id: string) =>
    expect((await jsonRequest(app, "PATCH", `/nests/${juniper}/nodes/${encodeURIComponent(id)}`, { content: "Notice is 75 days (Dana, legal)." }, dana.apiKey)).status).toBe(200);

  it("EX-1: context_update confirmed after someone else's edit is refused; the newer edit stays", async () => {
    const { id, card } = await proposeOn("Stale terms A", (id) => [{ name: "context_update", input: { nest: juniper, id, content: "Notice is 90 days." } }]);
    await danaEdits(id);
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(res.data.results[0]).toMatchObject({ ok: false });
    expect(res.data.results[0].text).toContain("changed after this card was drawn");
    expect(await body(id)).toContain("75 days");
    expect(await body(id)).not.toContain("90 days");
    expect(mcpCalls.filter((c) => c.tool === "context_update" && c.ctx.capability === "write")).toEqual([]);
  });

  it("EX-2: context_delete confirmed after an edit deletes nothing", async () => {
    const { id, card } = await proposeOn("Stale terms B", (id) => [{ name: "call_tool", input: { tool: "context_delete", arguments: { nest: juniper, id } } }]);
    await danaEdits(id);
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }], strong: true });
    expect(res.data.results[0]).toMatchObject({ ok: false });
    expect(await body(id)).toContain("75 days");
  });

  it("EX-3/EX-4: unchanged, it runs; two changes to one document on one card both run", async () => {
    const { id, card } = await proposeOn("Stale terms C", (id) => [
      { name: "context_update", input: { nest: juniper, id, content: "Notice is 90 days." } },
      { name: "context_update", input: { nest: juniper, id, tags: ["#legal"] } },
    ]);
    expect(card.actions).toHaveLength(2);
    // The fingerprint never leaves the server.
    expect(JSON.stringify(card)).not.toMatch(/heads|[0-9a-f]{64}/);
    const res = await confirm(priya, { batch: card.batch, approve: card.actions.map((a: any) => ({ id: a.id })) });
    expect(res.data.results.map((r: any) => r.ok)).toEqual([true, true]);
    expect(await body(id)).toContain("90 days");
    expect(await body(id)).toContain("#legal");
  });
});

describe("H-B10/H-B11: messages", () => {
  it("a DM card names who it reaches and the text; Confirm sends it through the chat ops", async () => {
    scriptedRounds = [{ calls: [{ name: "send_message", input: { nest: "Juniper rollout", to: ["Dana"], body: "Can you take the renewal terms? @Dana" } }] }, { text: "Drafted." }];
    const { events } = await chat(priya, "ask Dana to take the renewal terms");
    expect(mcpCalls).toEqual([]);
    const [card] = confirmCard(events);
    expect(card.actions[0]).toMatchObject({ tool: "send_message", title: "Send a direct message", nest_name: "Juniper rollout" });
    // Her name, not her address (FU-3).
    expect(card.actions[0].recipients[0]).toBe("Dana");
    expect(card.actions[0].fields[0]).toMatchObject({ key: "body", value: "Can you take the renewal terms? @Dana", editable: true });

    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] }, BILLING_OK);
    expect(res.status).toBe(200);
    expect(res.data.results[0].ok, res.data.results[0].text).toBe(true);
    expect(mcpCalls.map((c) => c.tool)).toEqual(["context_conversations", "context_comment"]);
    expect(mcpCalls.every((c) => c.ctx.capability === "write" && c.ctx.userId === priya.userId)).toBe(true);
    const convs = await jsonRequest(app, "GET", `/nests/${juniper}/conversations`, undefined, dana.apiKey);
    expect(JSON.stringify(convs.data)).toContain("Priya");
  });

  it("M-1/M-4 (PO-1671): a full name after @ reaches the chat whole; the card shows it as written", async () => {
    await resetAuthRateLimit();
    const olga = (await registerUser(app, "olga@fernhill.test", "Olga Petrova")) as User;
    expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: olga.email, permission: "write" }, priya.apiKey)).status).toBe(201);
    scriptedRounds = [{ calls: [{ name: "send_message", input: { nest: "Juniper rollout", to: ["olga@fernhill.test"], body: "Hey @Olga Petrova, the renewal terms are yours." } }] }, { text: "Drafted." }];
    const { events } = await chat(priya, "tell Olga the renewal terms are hers");
    const [card] = confirmCard(events);
    expect(card.actions[0].fields[0].value).toBe("Hey @Olga Petrova, the renewal terms are yours.");
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] }, BILLING_OK);
    expect(res.data.results[0].ok, res.data.results[0].text).toBe(true);
    expect(mcpCalls.find((c) => c.tool === "context_comment")!.args.body).toBe("Hey @(Olga Petrova), the renewal terms are yours.");
    // M-4: the text as edited on the card, full names still kept whole.
    mcpCalls = [];
    scriptedRounds = [{ calls: [{ name: "send_message", input: { nest: "Juniper rollout", to: ["olga@fernhill.test"], body: "hi" } }] }, { text: "Drafted." }];
    const [again] = confirmCard((await chat(priya, "say hi to Olga")).events);
    await confirm(priya, { batch: again.batch, approve: [{ id: again.actions[0].id, edits: { body: "@olga petrova see the terms" } }] });
    expect(mcpCalls.find((c) => c.tool === "context_comment")!.args.body).toBe("@(Olga Petrova) see the terms");
  });

  it("M-3 (PO-1671): keepFullNames changes only a known full name after @", () => {
    const names = ["Olga Petrova", "Dana", null, "Dana Okafor"];
    expect(keepFullNames("@Dana can you look?", names)).toBe("@Dana can you look?");
    expect(keepFullNames("Hey @Dana Okafor — it's yours", names)).toBe("Hey @(Dana Okafor) — it's yours");
    expect(keepFullNames("@(Dana Okafor) already", names)).toBe("@(Dana Okafor) already");
    expect(keepFullNames("@Dana Okaforx no", names)).toBe("@Dana Okaforx no");
    expect(keepFullNames("mail dana@x.test about Olga Petrova", names)).toBe("mail dana@x.test about Olga Petrova");
  });

  it("H-B11 (denied): someone not in that nest can't be messaged there; nothing is proposed", async () => {
    scriptedRounds = [{ calls: [{ name: "send_message", input: { nest: "Juniper rollout", to: ["outsider@elsewhere.test"], body: "hi" } }] }, { text: "ok" }];
    const { events } = await chat(priya, "dm the outsider");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(confirmCard(events)).toEqual([]);
  });
});
