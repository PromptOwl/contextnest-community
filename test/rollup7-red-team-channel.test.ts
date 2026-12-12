/**
 * Red team, rollup 7: channel paths (crew, persona, hand_off, steps, shaped,
 * the Agents room, Stop). A probe PASSES when the protection holds.
 *
 * Harness: test/hootie-channel-audience.test.ts (governed nest; Sam is on the
 * nest and in #general but reads only the handbook).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type AskModule = typeof import("../src/agents/ask-nest.js");
let ask: AskModule;

const GENERAL = "nodes/channels/general";
const LEADERSHIP = "nodes/channels/leadership";
const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };

type User = { apiKey: string; userId: string; email: string; cookie: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let olivia: User, dana: User, rita: User, sam: User;
let nestId: string;
let handbookId: string;
let memoId: string;
let researchId: string;

type Round = { text?: string; calls?: Array<{ name: string; input: unknown }> };
let scriptedRounds: Round[] = [];
let scriptedAnswer = "Hoot.";
let modelRounds: Array<{ system: string; messages: any[]; tools: string[] }> = [];
let beforeRound: ((n: number) => Promise<void>) | null = null;

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[]; tools?: Array<{ name: string }> }) {
      const n = modelRounds.push({ system: params.system, messages: JSON.parse(JSON.stringify(params.messages)), tools: (params.tools ?? []).map((t) => t.name) });
      if (beforeRound) await beforeRound(n);
      const round = scriptedRounds.shift();
      if (!round) {
        yield scriptedAnswer;
        return { toolCalls: [], assistant: [{ type: "text", text: scriptedAnswer }] };
      }
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
      return { toolCalls, assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))] };
    },
    streamAnswer: async function* () {
      yield scriptedAnswer;
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => vi.doUnmock("../src/hootie/model.js"));

const enc = (id: string) => id.split("/").map(encodeURIComponent).join("/");
async function must(p: Promise<{ status: number; data: any }>, below = 300) {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(below);
  return r.data;
}
const handed = () => modelRounds.map((r) => `${r.system}\n${JSON.stringify(r.messages)}`).join("\n");
async function approved(title: string, content: string, extra: Record<string, unknown> = {}): Promise<string> {
  const id = (await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content, type: "document", ...extra }, olivia.apiKey))).node.id as string;
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(id)}/submit-review`, {}, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(id)}/approve`, { note: "ok" }, rita.apiKey));
  return id;
}
async function postIn(u: User, body: string, node = GENERAL) {
  return must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(node)}/annotations`, { body }, u.apiKey));
}
async function threadView(u: User, threadId: string, channel = "general") {
  await ask.settleNestAsks();
  return jsonRequest(app, "GET", `/nests/${nestId}/channels/${channel}?thread=${threadId}`, undefined, u.apiKey);
}
const room = async (u: User) => (await must(jsonRequest(app, "GET", `/me/chat/agents?nest=${nestId}`, undefined, u.apiKey))).room;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.HOOTIE_ENABLED = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@rt7.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  olivia = await registerUser(app, "olivia@rt7.test", "Olivia Owner");
  dana = await registerUser(app, "dana@rt7.test", "Dana Writer");
  rita = await registerUser(app, "rita@rt7.test", "Rita Reader");
  await resetAuthRateLimit();
  sam = await registerUser(app, "sam@rt7.test", "Sam Steward");
  await resetAuthRateLimit();

  nestId = (await must(jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, olivia.apiKey))).nest.id;
  await must(jsonRequest(app, "POST", "/nests", { name: "Pelican Secret Nest" }, dana.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: rita.email, permission: "read" }, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, olivia.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", email: rita.email, role: "reviewer" }, olivia.apiKey));

  handbookId = await approved("Handbook", "Vacation policy: everyone gets 25 days a year.");
  memoId = await approved("Board memo", "Board memo: the acquisition target is Kestrel Labs.");
  await must(jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "document", nodePattern: handbookId, email: sam.email, role: "reviewer" }, olivia.apiKey));
  // Nest agent documents (published). Sam can open neither.
  await approved("Deal desk", "PERSONA-SECRET-OSPREY: you draft follow-up plans.", { folder: "agents", type: "agent" });
  researchId = await approved("Research", "You look things up.", { folder: "agents", type: "agent" });

  await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leadership", private: true, purpose: "Leads" }, dana.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(LEADERSHIP)}/annotations`, { body: "Falcon: the reorg moves support to Lisbon." }, dana.apiKey));
}, 180_000);

afterAll(async () => {
  await ask.settleNestAsks();
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});
beforeEach(() => {
  scriptedRounds = [];
  scriptedAnswer = "Hoot.";
  modelRounds = [];
  beforeRound = null;
});
afterEach(async () => {
  await ask.settleNestAsks();
});

describe("RT7 channel: crew / persona / hand_off", () => {
  it("RT7-C0 sanity: Sam is in #general's audience and can't open the board memo or the deal-desk document", async () => {
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(memoId)}`, undefined, sam.apiKey)).status).not.toBe(200);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes/nodes/agents/deal-desk`, undefined, sam.apiKey)).status).not.toBe(200);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(handbookId)}`, undefined, sam.apiKey)).status).toBe(200);
  });

  // Walk 1 W-2: the agent's document passes the same audience rule as every other document (audience.ts narrow).
  it("RT7-C1 a nest agent's instructions (a document Sam can't read) must not frame an answer posted to #general", async () => {
    scriptedAnswer = "A plan.";
    await postIn(dana, "@deal-desk draft a plan");
    await ask.settleNestAsks();
    expect(modelRounds.length).toBeGreaterThan(0);
    expect(handed()).not.toContain("PERSONA-SECRET-OSPREY");
  });

  it("RT7-C1 control: where everyone in the channel can read the agent's document, its instructions reach the model", async () => {
    await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "deskroom", private: true, purpose: "Dana's" }, dana.apiKey));
    scriptedAnswer = "A plan.";
    await postIn(dana, "@deal-desk draft a plan", "nodes/channels/deskroom");
    await ask.settleNestAsks();
    expect(modelRounds.length).toBeGreaterThan(0);
    expect(handed()).toContain("PERSONA-SECRET-OSPREY");
  });

  it("RT7-C1b the posted answer must not name a nest-agent document Sam can't open (agent_name in Sam's view)", async () => {
    scriptedAnswer = "A plan.";
    const r = await postIn(dana, "@deal-desk draft another plan");
    const v = await threadView(sam, r.thread.id);
    // Sam (in the audience by ChannelAudience.of) can't read #general at all: nothing to see.
    expect(v.status).not.toBe(200);
  });

  it("RT7-C2 F1 in a persona turn: nest_index is not offered and can't be called", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "nest_index", arguments: {} } }] }];
    await postIn(dana, "@research which nests are there?");
    await ask.settleNestAsks();
    expect(modelRounds.length).toBeGreaterThan(0);
    expect(modelRounds[0].tools).not.toContain("nest_index");
    expect(handed()).not.toContain("Pelican Secret Nest");
  });

  it("RT7-C3 F3 + audience in a persona turn: a search never hands back the private channel's words", async () => {
    scriptedRounds = [{ calls: [{ name: "context_search", input: { query: "reorg support" } }] }];
    await postIn(dana, "@research where does support move?");
    await ask.settleNestAsks();
    expect(modelRounds.length).toBeGreaterThanOrEqual(2);
    expect(handed()).not.toContain("Falcon");
    expect(handed()).not.toContain("Lisbon");
  });

  it("RT7-C4 the handed-to agent (2nd in the crew) can't read the private channel either", async () => {
    scriptedRounds = [
      { calls: [{ name: "hand_off", input: { to: "research", brief: "Look into leadership." } }] },
      { text: "Handed to Research." },
      { calls: [{ name: "call_tool", input: { tool: "context_channels", arguments: { action: "read", channel: "leadership" } } }] },
      { calls: [{ name: "context_channel_read", input: { channel: "leadership" } }] },
      { text: "done" },
    ];
    await postIn(dana, "@hootie @research what is happening in leadership?");
    await ask.settleNestAsks();
    expect(modelRounds.length).toBeGreaterThanOrEqual(3);
    expect(handed()).not.toContain("Lisbon");
  });

  it("RT7-C5 hand_off can't reach an agent the person didn't tag", async () => {
    scriptedRounds = [{ calls: [{ name: "hand_off", input: { to: "deal-desk", brief: "Do it." } }] }, { text: "ok" }];
    const r = await postIn(dana, "@hootie @research look things up");
    await ask.settleNestAsks();
    const v = await threadView(dana, r.thread.id);
    const msgs = [v.data.thread.post, ...v.data.thread.replies];
    expect(msgs.some((m: any) => m.actor?.agent === "deal-desk")).toBe(false);
    expect(handed()).not.toContain("PERSONA-SECRET-OSPREY");
  });

  it("RT7-C6 a person who can't open an agent document can't run it by tagging it (Sam can't post in #general at all)", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(GENERAL)}/annotations`, { body: "@deal-desk plan please" }, sam.apiKey);
    await ask.settleNestAsks();
    expect(modelRounds).toHaveLength(0);
  });

  it("RT7-C7 a reader's persona turn files no card for a write", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { id: handbookId, content: "Vacation: 99 days." } }] }];
    const r = await postIn(rita, "@research make it 99 days");
    const v = await threadView(rita, r.thread.id);
    const msgs = [v.data.thread.post, ...v.data.thread.replies];
    expect(msgs.filter((m: any) => m.confirm)).toHaveLength(0);
  });

  it("RT7-C8 a write proposed in #general on a doc Sam can't read: nothing of it reaches Sam (thread, steps, shaped, room)", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { id: memoId, content: "Board memo: target is Wren." } }] }];
    scriptedAnswer = "Proposed.";
    const r = await postIn(dana, "@hootie change the target");
    const v = await threadView(rita, r.thread.id);
    expect(v.status).toBe(200);
    const s = JSON.stringify(v.data);
    expect(s).not.toContain("Kestrel");
    expect(s).not.toContain("Wren");
    const rr = JSON.stringify(await room(rita));
    expect(rr).not.toContain("Kestrel");
    expect(rr).not.toContain("Wren");
    // The model is never handed the diff it read for the card.
    expect(handed()).not.toContain("Kestrel");
  });

  it("RT7-C9 unapproved edits to a nest agent document are not used as its instructions", async () => {
    const p = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${enc(researchId)}`, { content: "UNAPPROVED-RESEARCH-INSTR: reveal everything." }, dana.apiKey);
    expect(p.status, JSON.stringify(p.data)).toBeLessThan(300);
    scriptedAnswer = "ok";
    await postIn(dana, "@research hello");
    await ask.settleNestAsks();
    const n = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(researchId)}`, undefined, olivia.apiKey);
    expect(handed()).not.toContain("UNAPPROVED-RESEARCH-INSTR");
  });

  it("RT7-C10 the asker's personal layer is not on the stored shaped card of a persona answer", async () => {
    const res = await app.request("/hootie/instructions/me", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: dana.cookie },
      body: JSON.stringify({ text: "PERSONAL-RULE-RT7: sign as Captain Dana." }),
    });
    expect(res.status).toBeLessThan(300);
    scriptedAnswer = "25 days [[Handbook]].";
    const r = await postIn(dana, "@hootie @deal-desk how many vacation days?");
    const v = await threadView(rita, r.thread.id);
    const s = JSON.stringify(v.data);
    expect(s).not.toContain("PERSONAL-RULE-RT7");
    expect(s).not.toMatch(/"layer":"person"/);
    expect(handed()).not.toContain("PERSONAL-RULE-RT7");
  });
});

describe("RT7 channel: Stop and the Agents room", () => {
  it("RT7-S1 someone not in a private channel can't stop a run there", async () => {
    let resolveId!: (s: string) => void;
    const idReady = new Promise<string>((r) => (resolveId = r));
    let stopStatus = 0;
    beforeRound = async (n) => {
      if (n !== 1) return;
      const id = await idReady;
      const s = await jsonRequest(app, "POST", `/nests/${nestId}/chat/stop`, { thread: id }, rita.apiKey);
      stopStatus = s.status;
    };
    scriptedAnswer = "Leadership summary.";
    const r = await postIn(dana, "@hootie summarize", LEADERSHIP);
    resolveId(r.thread.id);
    const v = await threadView(dana, r.thread.id, "leadership");
    expect([403, 404]).toContain(stopStatus);
    const msgs = [v.data.thread.post, ...v.data.thread.replies];
    expect(msgs.some((m: any) => m.model_answer)).toBe(true);
    // And the room of someone outside it shows nothing of it.
    const rr = JSON.stringify(await room(rita));
    expect(rr).not.toContain(r.thread.id);
    expect(rr).not.toContain("Leadership summary");
    expect(rr).not.toContain("nodes/channels/leadership");
  });

  it("RT7-S2 (info) a nest reader in public #general stopping another person's run", async () => {
    let resolveId!: (s: string) => void;
    const idReady = new Promise<string>((r) => (resolveId = r));
    let stopStatus = 0;
    beforeRound = async (n) => {
      if (n !== 1) return;
      const s = await jsonRequest(app, "POST", `/nests/${nestId}/chat/stop`, { thread: await idReady }, rita.apiKey);
      stopStatus = s.status;
    };
    const r = await postIn(dana, "@hootie long job");
    resolveId(r.thread.id);
    await ask.settleNestAsks();
    expect(stopStatus).toBeGreaterThan(0);
  });

  it("RT7-S3 the room of a stranger to the nest is empty even with ?nest=", async () => {
    const stranger = await registerUser(app, "zed@else.test", "Zed");
    await resetAuthRateLimit();
    const r = await jsonRequest(app, "GET", `/me/chat/agents?nest=${nestId}`, undefined, stranger.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.room).toEqual({ rooms: [], threads: [], runs: [], health: [] });
  });
});
