/**
 * PO-1644 follow-up (2026-12-06), found recording the marketing videos.
 *
 *   FU-1  Hootie finds a colleague without spending a search: find_people
 *         (the @mention picker's roster, gated the same way) and the names
 *         the question mentions, resolved before the first round.
 *   FU-1d (denied) nobody the person couldn't @mention in that nest: not a
 *         nest they only see through its visibility, not one outside scope.
 *   FU-2  On Home, @ has a picker (GET /hootie/people: the people the person
 *         can mention across their nests) and a tag becomes part of what
 *         Hootie proposes — never "no document to attach this to".
 *   FU-3  The card speaks plain language: "Reassign task", "Assign to Dana",
 *         never an email or an id.
 *   FU-5  An access change is never proposed unless the person asked for
 *         one; asked for, it asks twice and says who it changes.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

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
        mcpCalls.push({ tool, args: JSON.parse(JSON.stringify(args)), ctx: { ...ctx, storage: undefined, queryEngine: undefined, versionManager: undefined } });
        return actual.handleToolCall(tool, args, ctx);
      },
    };
  });
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
  vi.doUnmock("../src/mcp/tools.js");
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
const get = async (path: string, user: { cookie?: string } | null, headers: Record<string, string> = {}) => {
  const res = await app.request(path, { headers: { ...(user?.cookie ? { Cookie: user.cookie } : {}), ...headers } });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, text };
};

let rita: User;
let boardPack: string;
let sopId: string;
const SOP = "Update the incident escalation SOP";

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya Raman")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana Okafor")) as User;
  await resetAuthRateLimit();
  sam = (await registerUser(app, "sam@fernhill.test", "Sam Lee")) as User;
  await resetAuthRateLimit();
  rita = (await registerUser(app, "rita@elsewhere.test", "Rita Vance")) as User;
  await resetAuthRateLimit();

  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  juniper = (await jsonRequest(app, "POST", "/nests", { name: "Juniper rollout" }, priya.apiKey)).data.nest.id;
  for (const n of [fernhill, juniper]) {
    await jsonRequest(app, "PATCH", `/nests/${n}/settings`, { task_rules: { ticket_numbering: false } }, priya.apiKey);
  }
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: sam.email, permission: "write" }, priya.apiKey)).status).toBe(201);
  sopId = (await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: SOP, content: "Rewrite the escalation steps.", type: "task" }, priya.apiKey)).data.node.id;
  // Board pack is Rita's, open to everyone signed in: Priya reads it through
  // its visibility only, so she is not on its roster and can't list it.
  boardPack = (await jsonRequest(app, "POST", "/nests", { name: "Board pack" }, rita.apiKey)).data.nest.id;
  await jsonRequest(app, "PATCH", `/nests/${boardPack}/visibility`, { visibility: "org" }, rita.apiKey);
  await jsonRequest(app, "POST", `/nests/${boardPack}/nodes`, { title: "Board memo", content: "Quarterly memo." }, rita.apiKey);
}, 120_000);

beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
  mcpCalls = [];
});

afterAll(async () => {
  delete process.env.HOOTIE_ENABLED;
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  await env.cleanup();
});

const toolResult = (round: number, i = 0) => String(resultsAfter(round)[i].content);

describe("FU-1: finding a colleague never spends a search", () => {
  it("find_people answers with names, emails and nests; searches stay at their full budget", async () => {
    scriptedRounds = [
      { calls: [{ name: "find_people", input: { name: "Dana" } }] },
      { calls: [{ name: "find_people", input: { name: "Sam" } }, { name: "find_people", input: { name: "Priya" } }] },
      { calls: [{ name: "context_search", input: { query: "incident SOP" } }] },
      { calls: [{ name: "context_search", input: { query: "escalation" } }] },
      { text: "Done looking." },
    ];
    const { events } = await chat(priya, "who can take the SOP?");
    expect(modelRounds[0].tools).toContain("find_people");
    expect(toolResult(0)).toContain("Dana Okafor");
    expect(toolResult(0)).toContain("dana@fernhill.test");
    expect(toolResult(0)).toContain("Fernhill");
    expect(toolResult(1)).toContain("Sam Lee");
    // Both searches ran: the lookups took none of them.
    expect(resultsAfter(2)[0].is_error).toBeFalsy();
    expect(resultsAfter(3)[0].is_error).toBeFalsy();
    const done = events.find((e) => e.event === "done")!.data;
    expect(done.trail.searches).toBe(2);
  });

  it("the people the question names are resolved before the first round", async () => {
    scriptedRounds = [{ text: "ok" }];
    await chat(priya, "give the incident SOP task to Dana and let her know");
    const system = modelRounds[0].system;
    expect(system).toContain("Dana Okafor");
    expect(system).toContain("dana@fernhill.test");
    // Only the people named: Sam is not in the question.
    expect(system).not.toContain("sam@fernhill.test");
  });
});

describe("FU-1d (denied): only people the person could @mention in that nest", () => {
  it("someone on a nest Priya only sees through its visibility is never found or named", async () => {
    scriptedRounds = [{ calls: [{ name: "find_people", input: { name: "Rita" } }] }, { text: "ok" }];
    await chat(priya, "send Rita the board memo");
    expect(toolResult(0)).not.toContain("rita@elsewhere.test");
    expect(toolResult(0)).not.toContain("Rita Vance");
    expect(modelRounds[0].system).not.toContain("rita@elsewhere.test");
  });

  it("Sam (Juniper only) finds nobody from Fernhill", async () => {
    scriptedRounds = [{ calls: [{ name: "find_people", input: { name: "Dana" } }] }, { text: "ok" }];
    await chat(sam, "assign it to Dana");
    expect(toolResult(0)).not.toContain("dana@fernhill.test");
    expect(modelRounds[0].system).not.toContain("dana@fernhill.test");
  });
});

describe("FU-2: @ on Home", () => {
  it("GET /hootie/people lists the people Priya can mention across her nests, with their nests", async () => {
    const r = await get("/hootie/people", priya);
    expect(r.status).toBe(200);
    const emails = r.data.people.map((p: any) => p.email);
    expect(emails).toEqual(expect.arrayContaining(["dana@fernhill.test", "sam@fernhill.test"]));
    expect(r.data.people.find((p: any) => p.email === "dana@fernhill.test")).toMatchObject({ name: "Dana Okafor", nests: [expect.objectContaining({ name: "Fernhill" })] });
  });

  it("(denied) nobody from a visibility-only nest or a nest outside scope; never on an API key", async () => {
    const r = await get("/hootie/people", priya);
    expect(JSON.stringify(r.data)).not.toContain("rita@elsewhere.test");
    const s = await get("/hootie/people", sam);
    expect(JSON.stringify(s.data)).not.toContain("dana@fernhill.test");
    const keyed = await get("/hootie/people", null, { Authorization: `Bearer ${priya.apiKey}` });
    expect(keyed.status).toBe(403);
  });

  it("a tag on Home is part of the request, never an error: no mention card, the person is resolved for the model", async () => {
    scriptedRounds = [{ text: "I can message her about it." }];
    const { events } = await chat(priya, "@dana@fernhill.test can you look at the SOP?");
    const done = events.find((e) => e.event === "done")!.data;
    expect(done).not.toHaveProperty("mention");
    expect(modelRounds[0].system).toContain("Dana Okafor");
    expect(modelRounds[0].system).toMatch(/tagged/i);
  });
});

describe("FU-3: the card speaks plain language", () => {
  it("a reassignment reads 'Reassign task', names Dana, shows no email or id", async () => {
    scriptedRounds = [
      { calls: [{ name: "context_search", input: { nest: "Fernhill", query: "incident escalation SOP" } }] },
      { calls: [{ name: "context_update", input: { nest: "Fernhill", id: sopId, assignee: "dana@fernhill.test" } }] },
      { text: "Proposed." },
    ];
    const { events } = await chat(priya, "give the incident SOP task to Dana");
    const [card] = confirmCard(events);
    const a = card.actions[0];
    expect(a.title).toBe("Reassign task");
    expect(a.fields).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Assign to", value: "Dana Okafor", editable: false })]));
    expect(a.fields).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Task", value: SOP })]));
    const shown = JSON.stringify({ title: a.title, fields: a.fields.map((f: any) => [f.label, f.value]), recipients: a.recipients });
    expect(shown).not.toContain("@fernhill.test");
    expect(shown).not.toContain("nodes/");
    // Confirm still runs the op with the email.
    const res = await confirm(priya, { batch: card.batch, approve: [{ id: a.id }] });
    expect(res.data.results[0].ok, res.data.results[0].text).toBe(true);
    expect(mcpCalls.find((c) => c.tool === "context_update")!.args.assignee).toBe("dana@fernhill.test");
  });

  it("a message names who it reaches by name", async () => {
    scriptedRounds = [{ calls: [{ name: "send_message", input: { nest: "Fernhill", to: ["dana@fernhill.test"], body: "The SOP task is yours now." } }] }, { text: "Drafted." }];
    const { events } = await chat(priya, "let Dana know");
    const [card] = confirmCard(events);
    expect(card.actions[0].recipients).toEqual(["Dana Okafor"]);
  });
});

describe("FU-5: access changes only when asked", () => {
  it("'open on the launch board for everyone' never proposes widening who can see the nest", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_set_visibility", arguments: { nest: "Fernhill", visibility: "org" } } }] }, { text: "ok" }];
    const { events } = await chat(priya, "Make Fernhill open on the launch board for everyone");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(toolResult(0)).toMatch(/who can see/i);
    expect(confirmCard(events)).toEqual([]);
  });

  it("asked for, it asks twice and says who it changes", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_set_visibility", arguments: { nest: "Fernhill", visibility: "org" } } }] }, { text: "ok" }];
    const { events } = await chat(priya, "Make Fernhill visible to everyone signed in to the server");
    const [card] = confirmCard(events);
    expect(card.strong).toBe(true);
    expect(card.actions[0].effect).toBe("access");
    expect(card.actions[0].caution).toContain("This changes who can see Fernhill");
    const once = await confirm(priya, { batch: card.batch, approve: [{ id: card.actions[0].id }] });
    expect(once.status).toBe(409);
  });
});
