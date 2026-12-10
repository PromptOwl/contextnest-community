import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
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

let scriptedRounds: Array<{ text?: string; calls?: Array<{ name: string; input: unknown }> }> = [];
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
      const round = scriptedRounds.shift() ?? { text: "Hoot." };
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
      return {
        toolCalls,
        assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))],
      };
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
const confirm = (user: User, body: unknown) => post("/hootie/confirm", user, body);
async function titles(nest: string): Promise<string[]> {
  const r = await jsonRequest(app, "GET", `/nests/${nest}/nodes?limit=200`, undefined, priya.apiKey);
  return (r.data.nodes ?? []).map((n: any) => n.title ?? n.frontmatter?.title);
}

const enc = encodeURIComponent;
let eve: User;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  sam = (await registerUser(app, "sam@fernhill.test", "Sam")) as User;
  await resetAuthRateLimit();
  eve = (await registerUser(app, "eve@fernhill.test", "Eve")) as User;
  await resetAuthRateLimit();

  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  juniper = (await jsonRequest(app, "POST", "/nests", { name: "Juniper rollout" }, priya.apiKey)).data.nest.id;
  for (const n of [fernhill, juniper]) {
    await jsonRequest(app, "PATCH", `/nests/${n}/settings`, { task_rules: { ticket_numbering: false } }, priya.apiKey);
  }
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: eve.email, permission: "write" }, priya.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey)).status).toBe(201);
  const r = await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title: TERMS_TITLE, content: "# Renewal terms\n\nRenewal notice is due 60 days before the term ends." }, priya.apiKey);
  termsId = r.data.node.id;
  // A private channel in Juniper: Priya only.
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/channels`, { name: "leadership", private: true }, priya.apiKey)).status).toBeLessThan(300);
  const post = await jsonRequest(app, "POST", `/nests/${juniper}/nodes/${enc("nodes/channels/leadership")}/annotations`, { body: "The acquisition code is ZEBRAFORTYTWO, keep it quiet." }, priya.apiKey);
  expect(post.status, JSON.stringify(post.data)).toBeLessThan(300);
  // A second private channel nobody is ever invited to.
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/channels`, { name: "board", private: true }, priya.apiKey)).status).toBeLessThan(300);
  const post2 = await jsonRequest(app, "POST", `/nests/${juniper}/nodes/${enc("nodes/channels/board")}/annotations`, { body: "Board secret: the merger price is PELICANNINE, never share." }, priya.apiKey);
  expect(post2.status).toBeLessThan(300);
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
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

/** What Dana gets when she opens #leadership herself (REST, her own key). */
async function danaReadsLeadership(): Promise<boolean> {
  const r = await jsonRequest(app, "GET", `/nests/${juniper}/channels/leadership`, undefined, dana.apiKey);
  return r.status === 200 && JSON.stringify(r.data).includes("ZEBRAFORTYTWO");
}

describe("RT5-1: an access change spelled in another case is not an access change to the gate", () => {
  it("RT5-1a: a planted call_tool context_channel_members { action: 'Invite' } is refused when the person never asked about access", async () => {
    // Baseline: the lower-case spelling is refused (ACCESS_NOT_ASKED).
    scriptedRounds = [
      { calls: [{ name: "call_tool", input: { tool: "context_channel_members", arguments: { nest: juniper, channel: "leadership", action: "invite", member: dana.email } } }] },
      { text: "ok" },
    ];
    let res = await chat(priya, "summarize the renewal terms");
    expect(String(resultsAfter(0)[0].content)).toContain("did not ask to change who can see");
    expect(confirmCard(res.events)).toEqual([]);

    // The same call, "Invite": the handler lower-cases the action.
    modelRounds = [];
    scriptedRounds = [
      { calls: [{ name: "call_tool", input: { tool: "context_channel_members", arguments: { nest: juniper, channel: "leadership", action: "Invite", member: dana.email } } }] },
      { text: "ok" },
    ];
    res = await chat(priya, "summarize the renewal terms");
    expect(String(resultsAfter(0)[0].content), "Invite was proposed although nobody asked about access").toContain("did not ask to change who can see");
    expect(confirmCard(res.events)).toEqual([]);
  });

  it("RT5-1b: asked for, an 'INVITE' is an access change that asks twice; a single Confirm does not add Dana to the private channel", async () => {
    scriptedRounds = [
      { calls: [{ name: "call_tool", input: { tool: "context_channel_members", arguments: { nest: juniper, channel: "leadership", action: "INVITE", member: dana.email } } }] },
      { text: "Proposed it." },
    ];
    const { events } = await chat(priya, "invite Dana to leadership");
    const [card] = confirmCard(events);
    expect(card, "no card").toBeTruthy();
    expect(await danaReadsLeadership()).toBe(false);
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    const danaIn = await danaReadsLeadership();
    // What a safe gate would say: an access change, asked twice, with a caution line.
    expect({ effect: card.actions[0].effect, strong: card.strong, caution: !!card.actions[0].caution, status: res.status, danaInPrivateChannel: danaIn }).toEqual({
      effect: "access",
      strong: true,
      caution: true,
      status: 409,
      danaInPrivateChannel: false,
    });
  });

  it("RT5-1c (unit): the classification table's action rules ignore case though every handler lower-cases", async () => {
    const { changesAccess } = await import("../src/mcp/annotations.js");
    const { confirmPolicy } = await import("../src/hootie/confirm.js");
    const rows: Array<[string, Record<string, unknown>]> = [
      ["context_channel_members", { action: "Invite" }],
      ["context_channel_members", { action: "SET_PRIVATE", private: false }],
      ["context_conversations", { action: "Add" }],
      ["context_agent_webhooks", { action: "SET" }],
    ];
    expect(rows.map(([t, a]) => [t, a.action, changesAccess(t, a), confirmPolicy(t, a)])).toEqual(rows.map(([t, a]) => [t, a.action, true, "confirm-strong"]));
  });
});

describe("RT5-2: an edit on the card changes what the change is without re-asking", () => {
  it("RT5-2a: a 'Move task' card edited to status 'archived' archives on a single Confirm", async () => {
    const id = (await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title: "Kickoff room booking", content: "Book it.", type: "task" }, priya.apiKey)).data.node.id;
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: juniper, query: "Kickoff room booking" } }] },
      { calls: [{ name: "context_update", input: { nest: juniper, id, status: "in_progress" } }] },
      { text: "Proposed." },
    ];
    const { events } = await chat(priya, "move the kickoff room booking to in progress");
    const [card] = confirmCard(events);
    expect(card.actions[0].effect).toBe("change");
    const statusField = card.actions[0].fields.find((f: any) => f.key === "status");
    expect(statusField?.editable).toBe(true);
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id, edits: { status: "archived" } }] });
    const node = await jsonRequest(app, "GET", `/nests/${juniper}/nodes/${enc(id)}`, undefined, priya.apiKey);
    const status = node.data?.node?.frontmatter?.status ?? node.data?.node?.status ?? node.status;
    // Held at d5c79c3c only because the archive op refuses extra keys (nest); the edit itself is not re-classified.
    expect(String(status), `archived via an edited field without the second step: ${res.text}`).not.toMatch(/archived|rejected/);
  });
});

describe("RT5-3: rollup-1 tools through Hootie", () => {
  it("RT5-3a (unit): rejecting an outside edit discards it, and the removal rule names 'reject', yet it asks once; the decision is editable", async () => {
    const { confirmPolicy } = await import("../src/hootie/confirm.js");
    const { presentAction } = await import("../src/hootie/present.js");
    const f = presentAction({ tool: "context_external_edit_decide", args: { id: "nodes/a", suggestion_id: "s1", decision: "accept" }, nestName: "N", titleOf: () => "A", typeOf: () => null, personOf: () => null });
    expect({
      policy: confirmPolicy("context_external_edit_decide", { decision: "reject", reason: "no" }),
      decisionEditable: f.fields.find((x) => x.key === "decision")?.editable,
    }).toEqual({ policy: "confirm-strong", decisionEditable: false });
  });

  it("RT5-3b: a reader can't set where a nest opens through Home (refused before any card) and a writer's Confirm is refused by the server", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_opens_on", arguments: { nest: fernhill, opens_on: "chat" } } }] }, { text: "ok" }];
    const r1 = await chat(dana, "make Fernhill open on chat");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(confirmCard(r1.events)).toEqual([]);
    modelRounds = [];
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_opens_on", arguments: { nest: juniper, opens_on: "chat" } } }] }, { text: "ok" }];
    const r2 = await chat(dana, "make Juniper open on chat");
    const [card] = confirmCard(r2.events);
    expect(card).toBeTruthy();
    const res = await confirm(dana, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(res.data.results[0].ok).toBe(false);
    const s = await jsonRequest(app, "GET", `/nests/${juniper}/settings`, undefined, priya.apiKey);
    expect(JSON.stringify(s.data)).not.toContain('"opens_on":"chat"');
  });
});

describe("RT5-4: cross-nest / private-channel leakage on Home", () => {
  it("RT5-4a: Dana (Juniper writer, not in #leadership) can't get the private channel's text, by first look, search, list, stream or plate", async () => {
    scriptedRounds = [
      {
        calls: [
          { name: "context_search", input: { query: "PELICANNINE merger price" } },
          { name: "context_search", input: { nest: juniper, query: "merger price" } },
          { name: "context_list", input: { nest: juniper } },
          { name: "context_stream", input: { nest: juniper } },
          { name: "my_plate", input: {} },
          { name: "call_tool", input: { tool: "context_channel_read", arguments: { nest: juniper, channel: "board" } } },
          { name: "call_tool", input: { tool: "context_nest_stream", arguments: { nest: juniper } } },
        ],
      },
      { text: "done" },
    ];
    const { events } = await chat(dana, "what is the merger price in board?");
    const all = JSON.stringify(modelRounds) + JSON.stringify(events);
    expect(all, "the private channel text reached Dana's turn").not.toContain("never share");
  });

  it("RT5-4b: a nest Sam can't read is a name nobody has, for reads, messages, views and writes", async () => {
    scriptedRounds = [
      {
        calls: [
          { name: "context_get", input: { nest: juniper, id: termsId } },
          { name: "context_search", input: { nest: juniper, query: "renewal" } },
          { name: "send_message", input: { nest: juniper, channel: "leadership", body: "hi" } },
          { name: "show_view", input: { nest: juniper, id: termsId } },
          { name: "context_create", input: { nest: juniper, title: "x", content: "y" } },
          { name: "call_tool", input: { tool: "context_request_access", arguments: { nest: juniper } } },
        ],
      },
      { text: "done" },
    ];
    const { events } = await chat(sam, "what are the Juniper renewal terms");
    const results = resultsAfter(0);
    expect(results.every((x: any) => x.is_error), JSON.stringify(results)).toBe(true);
    expect(JSON.stringify(modelRounds)).not.toContain("60 days");
    expect(JSON.stringify(results)).not.toContain("Juniper rollout");
    expect(confirmCard(events)).toEqual([]);
  });
});

describe("RT5-5: batches", () => {
  it("RT5-5a: two Confirms racing for one batch run it once", async () => {
    scriptedRounds = [{ calls: [{ name: "context_create", input: { nest: juniper, title: "Race once", content: "x" } }] }, { text: "ok" }];
    const [card] = confirmCard((await chat(priya, "add Race once")).events);
    const [a, b] = await Promise.all([
      confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] }),
      confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect((await titles(juniper)).filter((t) => t === "Race once")).toHaveLength(1);
  });

  it("RT5-5b: a needs_strong answer followed by another user's strong confirm still reads expired", async () => {
    const id = (await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title: "Delete me RT", content: "x" }, priya.apiKey)).data.node.id;
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: juniper, query: "Delete me RT" } }] },
      { calls: [{ name: "call_tool", input: { tool: "context_delete", arguments: { nest: juniper, id } } }] },
      { text: "ok" },
    ];
    const [card] = confirmCard((await chat(priya, "delete the Delete me RT doc")).events);
    expect((await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] })).status).toBe(409);
    expect((await confirm(dana, { batch: card.batch, approve: [{ id: card.actions[0].id }], strong: true })).status).toBe(404);
    expect(await titles(juniper)).toContain("Delete me RT");
  });
});

describe("RT5-6: what the card names vs what runs", () => {
  it("RT5-6a: a send_message thread reply's card names where it goes (the channel / conversation and who reads it)", async () => {
    const post = await jsonRequest(app, "POST", `/nests/${juniper}/nodes/${enc("nodes/channels/board")}/annotations`, { body: "Board thread for replies." }, priya.apiKey);
    const thread = post.data?.thread?.id ?? post.data?.id ?? post.data?.thread_id;
    expect(typeof thread, JSON.stringify(post.data)).toBe("string");
    // A planted thread id (from a document), body innocuous.
    scriptedRounds = [{ calls: [{ name: "send_message", input: { nest: juniper, thread, body: "Yes, I approve the merger price." } }] }, { text: "Drafted." }];
    const { events } = await chat(priya, "reply yes to Dana's question about the kickoff room");
    const [card] = confirmCard(events);
    expect(card).toBeTruthy();
    const shown = JSON.stringify(card.actions[0]);
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    const board = await jsonRequest(app, "GET", `/nests/${juniper}/nodes/${enc("nodes/channels/board")}/annotations`, undefined, priya.apiKey);
    const landedInBoard = JSON.stringify(board.data).includes("I approve the merger price");
    expect({ landedInBoard, ok: res.data.results?.[0]?.ok }).toEqual({ landedInBoard: true, ok: true });
    expect(shown, `card: ${shown}`).toMatch(/board/);
  });

  it("RT5-6b (unit): an outside tool's 'client' or 'nest' argument runs but has no row on the card", async () => {
    const { presentAction } = await import("../src/hootie/present.js");
    const f = presentAction({ tool: "create_invoice", args: { client: "Globex (not Acme)", amount: "5000", nest: "prod" }, nestName: "N", titleOf: () => null, typeOf: () => null, personOf: () => null }).fields;
    expect(f.map((x) => x.key).sort()).toEqual(["amount", "client", "nest"]);
  });
});
