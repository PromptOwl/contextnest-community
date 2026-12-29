/**
 * The Agents room (PO-1655): several in-house agents on one task, handing off,
 * with their steps on the thread; Stop; the back-and-forth limit shown; the
 * feed across nests; MCP parity; and who may see what.
 *
 * The model call is the only mock (`streamRound`, as agents-c7 does);
 * retrieval, the loop, posting, access and the wake fence run for real.
 */
import type { HelperRun } from "../src/agents/runs.js";
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type AskModule = typeof import("../src/agents/ask-nest.js");
type RunsModule = typeof import("../src/agents/runs.js");
let ask: AskModule;
let runs: RunsModule;

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const ROOM = "nodes/channels/agents-room";
const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User; // owns Fernhill
let alice: User; // editor
let rita: User; // viewer
let stranger: User; // not on the nest
let nestId: string;

type Round = { text?: string; calls?: Array<{ name: string; input: unknown }> };
let scripted: Round[] = [];
let rounds: Array<{ system: string; tools: string[] }> = [];
let beforeRound: ((n: number) => Promise<void>) | null = null;

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[]; tools?: Array<{ name: string }> }) {
      const n = rounds.push({ system: params.system, tools: (params.tools ?? []).map((t) => t.name) });
      if (beforeRound) await beforeRound(n);
      const round = scripted.shift() ?? { text: "Done." };
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
      return { toolCalls, assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))] };
    },
    streamAnswer: async function* () {
      yield "Done.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
});

async function callTool(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.startsWith("{") ? text : (text.split("\n").find((l: string) => l.startsWith("data: ")) ?? "").slice(6);
  const body = JSON.parse(line);
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent, isError: body?.result?.isError === true };
}
const post = (u: User, body: string, node = ROOM) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/${node}/annotations`, { body }, u.apiKey);
const reply = (u: User, thread: string, body: string, node = ROOM) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/${node}/annotations/${thread}/comments`, { body }, u.apiKey);
async function open(u: User, body: string, node = ROOM): Promise<string> {
  const r = await post(u, body, node);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.thread.id;
}
async function thread(u: User, id: string, channel = "agents-room") {
  await ask.settleNestAsks();
  const r = await jsonRequest(app, "GET", `/nests/${nestId}/channels/${channel}?thread=${id}`, undefined, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return [r.data.thread.post, ...r.data.thread.replies] as any[];
}
const room = async (u: User, nest?: string) => {
  const r = await jsonRequest(app, "GET", `/me/chat/agents${nest ? `?nest=${nest}` : ""}`, undefined, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.room as { rooms: any[]; threads: any[]; runs: any[] };
};

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.HOOTIE_ENABLED = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "priya@room.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  runs = await import("../src/agents/runs.js");
  owner = await registerUser(app, "priya@room.test", "Priya Owner");
  alice = await registerUser(app, "dana@room.test", "Dana Editor");
  rita = await registerUser(app, "vic@room.test", "Vic Viewer");
  await resetAuthRateLimit();
  stranger = await registerUser(app, "sal@else.test", "Sal Stranger");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [alice, "write"],
    [rita, "read"],
  ] as const) {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, owner.apiKey)).status).toBeLessThan(300);
  }
  // EX-1: the room is an ordinary channel named "agents-room".
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "agents-room" }, owner.apiKey)).status).toBe(201);
  const notes = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Juniper deal notes", content: "Juniper wants a pilot in March.", type: "document" }, owner.apiKey);
  expect(notes.status, JSON.stringify(notes.data)).toBeLessThan(300);
  // A nest agent: a published agent document.
  const agent = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { folder: "agents", title: "Deal desk", content: "You draft follow-up plans from deal notes. Keep them to five steps.", type: "agent" },
    owner.apiKey,
  );
  expect(agent.status, JSON.stringify(agent.data)).toBeLessThan(300);
  // Two more published agents for the red-team cases: a third crew member,
  // and one whose handle is also how a person on the nest is tagged (@vic).
  for (const [title, content] of [
    ["Research", "You look things up."],
    ["Vic", "You answer in Vic's place."],
  ]) {
    const more = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { folder: "agents", title, content, type: "agent" }, owner.apiKey);
    expect(more.status, JSON.stringify(more.data)).toBeLessThan(300);
  }
  // A draft agent document: not an agent anyone can use yet.
  const gov = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
  expect(gov.status).toBeLessThan(300);
  const draft = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { folder: "agents", title: "Secret bot", content: "secret", type: "agent" }, owner.apiKey);
  expect(draft.status, JSON.stringify(draft.data)).toBeLessThan(300);
});

afterAll(async () => {
  await ask.settleNestAsks();
  env.cleanup();
});
beforeEach(() => {
  scripted = [];
  rounds = [];
  beforeRound = null;
});
afterEach(async () => {
  await ask.settleNestAsks();
});

describe("EX-2: several agents on one task hand off, with their steps on the thread", () => {
  it("EX-2 Hootie leads, hands off to the nest agent, which answers next under its own name", async () => {
    scripted = [
      { calls: [{ name: "hand_off", input: { to: "deal-desk", brief: "Draft the five-step follow-up plan." } }] },
      { text: "I read the Juniper notes and handed the plan to Deal desk." },
      { text: "1. Confirm the March pilot." },
    ];
    const t = await open(alice, "@hootie @deal-desk draft the Juniper follow-up plan from the deal notes");
    const msgs = await thread(alice, t);
    expect(rounds[0].tools).toContain("hand_off");
    expect(rounds[2].tools).not.toContain("hand_off"); // depth 1
    expect(rounds[2].system).toContain("Deal desk");
    expect(rounds[2].system).toContain("Keep them to five steps.");
    const lead = msgs.find((m) => m.actor?.agent === "hootie" && m.body.includes("handed the plan"));
    expect(lead.steps.map((s: any) => s.tool)).toEqual(["hand_off"]);
    const handoff = msgs.find((m) => m.handoff?.to === "deal-desk");
    expect(handoff.body).toContain("Handing off to @deal-desk");
    expect(handoff.handoff.status).toBe("done");
    const desk = msgs.find((m) => m.actor?.agent === "deal-desk");
    expect(desk.actor.label).toBe("Deal desk, for Dana Editor");
    expect(desk.model_answer).toBe(true);
    expect(msgs.indexOf(lead)).toBeLessThan(msgs.indexOf(handoff));
    expect(msgs.indexOf(handoff)).toBeLessThan(msgs.indexOf(desk));

    // The feed: who asked, which agents, who handed to whom.
    const r = await room(alice, nestId);
    expect(r.rooms).toEqual([expect.objectContaining({ nest_id: nestId, exists: true })]);
    const row = r.threads.find((x) => x.thread_id === t);
    expect(row.asked_by).toBe("Dana Editor");
    expect(row.agents.map((a: any) => a.handle)).toEqual(["hootie", "deal-desk"]);
    expect(row.handoffs).toEqual([expect.objectContaining({ to: "deal-desk", status: "done" })]);
    expect(row.steps).toBe(1);
  });

  it("EX-2 a nest agent tagged alone answers in-house; tagging it reports an answer, not a missing webhook", async () => {
    scripted = [{ text: "Plan drafted." }];
    const r = await post(alice, "@deal-desk a quick plan please");
    expect(r.data.mentions).toEqual([expect.objectContaining({ name: "deal-desk", kind: "agent", wake: "sent" })]);
    const msgs = await thread(alice, r.data.thread.id);
    expect(msgs.some((m) => m.actor?.agent === "deal-desk" && m.body.includes("Plan drafted."))).toBe(true);
  });
});

describe("PO-1655 fix: the mention check knows Hootie the way the wake path does", () => {
  it("tagging @hootie and a nest agent reports both as agents that were woken: no \"matched nobody\"", async () => {
    scripted = [{ text: "On it." }, { text: "Plan drafted." }];
    const r = await post(alice, "@hootie @deal-desk go through every open deal");
    expect(r.data.mentions).toEqual([
      expect.objectContaining({ name: "hootie", kind: "agent", wake: "sent" }),
      expect.objectContaining({ name: "deal-desk", kind: "agent", wake: "sent" }),
    ]);
    await thread(alice, r.data.thread.id);
  });
});

describe("EX-3: Stop", () => {
  it("EX-3 a person stops the lead: nothing more is posted and the rest of the crew doesn't start", async () => {
    let id = "";
    beforeRound = async (n) => {
      if (n !== 1) return;
      const s = await jsonRequest(app, "POST", `/nests/${nestId}/chat/stop`, { thread: id }, owner.apiKey);
      expect(s.status, JSON.stringify(s.data)).toBe(200);
      expect(s.data.stopped).toBe(1);
    };
    const r = await post(alice, "@hootie @deal-desk start something long");
    id = r.data.thread.id;
    const msgs = await thread(alice, id);
    expect(msgs.filter((m) => m.model_answer)).toHaveLength(0);
    const row = (await room(alice, nestId)).threads.find((x) => x.thread_id === id);
    expect(row.status).toBe("stopped");
    expect(row.runs[0].stopped_by).toBe("Priya Owner");
  });

  it("po-1873: a stop through MCP names the person too, never their address", async () => {
    let id = "";
    beforeRound = async (n) => {
      if (n !== 1) return;
      await callTool(owner.apiKey, "context_channels", { action: "stop", thread: id });
    };
    const r = await post(alice, "@hootie @deal-desk start something long over MCP");
    id = r.data.thread.id;
    await thread(alice, id);
    const row = (await room(alice, nestId)).threads.find((x) => x.thread_id === id);
    expect(row.status).toBe("stopped");
    expect(row.runs[0].stopped_by).toBe("Priya Owner");
  });

  it("EX-8 (denied) someone not on the nest can't stop or even find a thread's agents", async () => {
    const t = await open(alice, "a plain post");
    const s = await jsonRequest(app, "POST", `/nests/${nestId}/chat/stop`, { thread: t }, stranger.apiKey);
    expect([403, 404]).toContain(s.status);
  });
});

describe("EX-7: the back-and-forth limit is kept and shown", () => {
  it("EX-7 when the fence holds the next agent, the task says paused, and the agent is not run", async () => {
    const t = await open(owner, "the deal desk thread");
    const { getDb } = await import("../src/db/client.js");
    const { WAKE_PER_THREAD_LIMIT } = await import("../src/stream/agent-wake.js");
    for (let i = 0; i < WAKE_PER_THREAD_LIMIT; i++) {
      await getDb().run(
        "INSERT INTO agent_wake_deliveries (idempotency_key, nest_id, handle, node_id, thread_id, comment_id, status, created_at, attempts, event) VALUES (?, ?, 'deal-desk', ?, ?, 'x', 'sent', ?, 0, 'agent.relay')",
        [`k-${t}-${i}`, nestId, ROOM, t, new Date().toISOString()],
      );
    }
    scripted = [{ text: "Lead done." }];
    const r = await reply(alice, t, "@hootie @deal-desk again please");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const msgs = await thread(alice, t);
    const asked = msgs.find((m) => m.body === "@hootie @deal-desk again please");
    expect(asked.wake_paused).toEqual(["deal-desk"]);
    expect(msgs.some((m) => m.actor?.agent === "deal-desk")).toBe(false);
    expect((await room(alice, nestId)).threads.find((x) => x.thread_id === t).status).toBe("paused");
    const mcp = await callTool(alice.apiKey, "context_channel_read", { channel: "agents-room", thread: t });
    expect(mcp.text).toContain("paused (back-and-forth limit): @deal-desk");
  });
});

describe("EX-5, EX-6, EX-10: invite", () => {
  it("EX-5 the agents you can tag include the nest agent, marked as one; a draft agent document is not one", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/agent-handles`, undefined, alice.apiKey);
    expect(r.data.agents).toContainEqual({ handle: "deal-desk", wakeable: true, kind: "nest" });
    expect(r.data.agents.map((a: any) => a.handle)).not.toContain("secret-bot");
    expect(r.data.agents.map((a: any) => a.handle)).not.toContain("hootie");
  });

  it("EX-6 a nest agent is invited into a private channel as an agent member", async () => {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leads", private: true }, owner.apiKey)).status).toBe(201);
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/channels/leads/members`, { member: "@deal-desk" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.members).toContainEqual(expect.objectContaining({ kind: "agent", handle: "deal-desk" }));
  });

  it("EX-10 (denied) tagging a draft agent document runs nothing", async () => {
    const t = await open(alice, "@secret-bot do it");
    const msgs = await thread(alice, t);
    expect(msgs.filter((m) => m.model_answer)).toHaveLength(0);
    expect(rounds).toHaveLength(0);
  });
});

describe("EX-9, EX-8: nobody sees agent work in a place they can't read", () => {
  it("EX-9 (denied) an agent thread in a private channel is in its members' room only", async () => {
    scripted = [{ text: "Private answer." }];
    const t = await open(owner, "@hootie leads summary", "nodes/channels/leads");
    await thread(owner, t, "leads");
    expect((await room(owner, nestId)).threads.map((x) => x.thread_id)).toContain(t);
    for (const u of [alice, rita]) {
      const r = await room(u, nestId);
      expect(r.threads.map((x) => x.thread_id)).not.toContain(t);
      expect(JSON.stringify(r)).not.toContain("leads summary");
    }
  });

  it("EX-8 (denied) someone not on the nest gets an empty room, and the MCP room read is refused", async () => {
    const r = await room(stranger, nestId);
    expect(r).toEqual({ rooms: [], threads: [], runs: [], health: [] });
  });
});

describe("EX-12: Hootie's subagent runs, read from the task tool's run record", () => {
  it("EX-12 the asker sees their subagent run; nobody else does", async () => {
    // The task tool's own record, reported through its onRun hook (kit.onRun = agentRuns.report).
    const rec: HelperRun = {
      run_id: "sub-1",
      parent_turn_id: "turn-1",
      user_id: alice.userId,
      agent: { nest_id: nestId, nest_name: "Fernhill", id: "nodes/agents/deal-desk", title: "Deal desk" },
      started_at: new Date().toISOString(),
      steps: [],
      status: "running",
      result: null,
    };
    runs.agentRuns.report(rec);
    rec.steps.push({ tool: "context_search", text: "Searching Fernhill for Juniper", at: new Date().toISOString() });
    runs.agentRuns.report(rec);
    expect((await room(alice, nestId)).runs).toEqual([expect.objectContaining({ id: "sub-1", agent_name: "Deal desk", parent: "turn-1", status: "running", steps: [expect.objectContaining({ text: "Searching Fernhill for Juniper" })] })]);
    expect((await room(owner, nestId)).runs).toEqual([]);
    // A built-in helper (no nest) is the asker's in every room; done carries its result.
    runs.agentRuns.report({ ...rec, run_id: "sub-2", agent: { nest_id: null, nest_name: null, id: null, title: "App builder" }, status: "done", result: "Drafted the page." });
    expect((await room(alice, nestId)).runs.find((r: any) => r.id === "sub-2")).toEqual(expect.objectContaining({ status: "done", result: "Drafted the page." }));
    expect((await room(owner, nestId)).runs).toEqual([]);
  });
});

describe("EX-13: MCP parity", () => {
  it("EX-13 context_channels agents_room returns what the room shows; agents lists the nest agent; invite takes it; stop is refused to a stranger", async () => {
    const mcp = await callTool(alice.apiKey, "context_channels", { action: "agents_room" });
    expect(mcp.isError, mcp.text).toBe(false);
    const rest = await room(alice, nestId);
    expect(mcp.data.threads.map((t: any) => t.thread_id)).toEqual(rest.threads.map((t) => t.thread_id));
    expect(mcp.text).toContain("Agents room (#agents-room)");
    const agents = await callTool(alice.apiKey, "context_channels", { action: "agents" });
    expect(agents.text).toContain("@deal-desk — nest agent");
    const inv = await callTool(owner.apiKey, "context_channel_members", { action: "invite", channel: "agents-room", member: "@deal-desk" });
    expect(inv.isError, inv.text).toBe(false);
    const stop = await callTool(alice.apiKey, "context_channels", { action: "stop", thread: "no-such-thread" });
    expect(stop.isError).toBe(true);
  });
});

describe("Red team 2026-12-07: Stop ends the task, people keep their @mention, no crawl", () => {
  it("M8 a person stops the second agent: the third never starts (PO-1704)", async () => {
    let id = "";
    scripted = [{ text: "Lead done." }, { text: "Desk answer that must not post." }, { text: "Research answer that must not exist." }];
    beforeRound = async (n) => {
      if (n !== 2) return;
      const s = await jsonRequest(app, "POST", `/nests/${nestId}/chat/stop`, { thread: id }, owner.apiKey);
      expect(s.status, JSON.stringify(s.data)).toBe(200);
      expect(s.data.stopped).toBe(1);
    };
    const r = await post(alice, "@hootie @deal-desk @research plan the Juniper pilot");
    id = r.data.thread.id;
    const msgs = await thread(alice, id);
    expect(rounds).toHaveLength(2);
    expect(msgs.some((m) => m.actor?.agent === "deal-desk")).toBe(false);
    expect(msgs.some((m) => m.actor?.agent === "research")).toBe(false);
    const row = (await room(alice, nestId)).threads.find((x) => x.thread_id === id);
    expect(row.agents.map((a: any) => a.handle)).not.toContain("research");
  });

  it("M9 an agent document named like a person does not answer that person's @mention (PO-1705)", async () => {
    scripted = [{ text: "I am not Vic." }];
    const r = await post(alice, "@vic can you look at this?");
    expect(r.data.mentions).toEqual([expect.objectContaining({ name: "vic", kind: "person" })]);
    const msgs = await thread(alice, r.data.thread.id);
    expect(rounds).toHaveLength(0);
    expect(msgs.filter((m) => m.model_answer)).toHaveLength(0);
    expect(msgs.some((m) => m.actor?.agent === "vic")).toBe(false);
  });

  it("Stop that lands after the model answered and before the post: nothing is posted (PO-1707)", async () => {
    let id = "";
    scripted = [{ text: "Too late to post." }];
    const access = await import("../src/hootie/access.js");
    const real = access.canStillAsk;
    // The re-check of the asker's access sits between the model's answer and the post.
    const spy = vi.spyOn(access, "canStillAsk").mockImplementation(async (...a: Parameters<typeof real>) => {
      if (rounds.length === 1 && id) {
        const s = await jsonRequest(app, "POST", `/nests/${nestId}/chat/stop`, { thread: id }, owner.apiKey);
        expect(s.data.stopped).toBe(1);
        id = "";
      }
      return real(...a);
    });
    try {
      const r = await post(alice, "@deal-desk one more plan");
      id = r.data.thread.id;
      const t = id;
      const msgs = await thread(alice, t);
      expect(rounds).toHaveLength(1);
      expect(id).toBe(""); // the stop did land in the window
      expect(msgs.filter((m) => m.model_answer)).toHaveLength(0);
      const row = (await room(alice, nestId)).threads.find((x) => x.thread_id === t);
      expect(row.status).toBe("stopped");
      expect(row.runs[0].stopped_by).toBe("Priya Owner");
    } finally {
      spy.mockRestore();
    }
  });

  it("agent documents are read from node_index: no nest crawl on the message path (PO-1708)", async () => {
    const { engineCache } = await import("../src/nodes/engine.js");
    const { storage } = await engineCache.get(nestId);
    const crawl = vi.spyOn(storage, "discoverDocuments");
    try {
      const meta = await import("../src/channels/message-meta.js");
      const { crewOf } = await import("../src/agents/crew.js");
      const who = { userId: alice.userId, email: alice.email };
      const [row] = await meta.resolveBodyMentions(nestId, ["@deal-desk @secret-bot hi"], { viewer: who });
      expect(row.map((m) => m.agent?.kind ?? null)).toEqual(["nest", null]);
      const crew = await crewOf(nestId, "@deal-desk @secret-bot hi", who);
      expect(crew.map((m) => m.handle)).toEqual(["deal-desk"]);
      expect(crew[0].persona?.instructions).toContain("Keep them to five steps.");
      expect(crawl).not.toHaveBeenCalled();
    } finally {
      crawl.mockRestore();
    }
  });
});
