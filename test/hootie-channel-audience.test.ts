/**
 * The channel-answer rule (PO-1757): an @hootie answer posted in a channel
 * draws only on what EVERY member of that channel can read — approved or
 * published text, no other private channel or DM, no personal instructions,
 * no document some member can't open. Otherwise Hootie says so in the channel
 * and suggests Home, without naming what it found.
 *
 * One denied test per leak path, then the positive one. The model call is the
 * one thing mocked (as test/agents-c7-nest-in-conversation.test.ts does):
 * retrieval, the tools, posting and access all run for real. A leak shows up
 * in what the model was handed (system prompt and tool results), so every
 * denied test checks every round's input, not only the posted answer.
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
const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };

type User = { apiKey: string; userId: string; email: string; cookie: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let olivia: User; // owner
let dana: User; // write collaborator: asks every question
let rita: User; // read collaborator, nest-wide reviewer
let sam: User; // a steward of the handbook and the pricing plan only: on the nest, in #general, reads those two
let nestId: string;
let handbookId: string;
let memoId: string;
let pricingId: string;
let dmId: string;

// ─── The scripted model ──────────────────────────────────────────────────
type Round = { text?: string; calls?: Array<{ name: string; input: unknown }> };
let scriptedRounds: Round[] = [];
let scriptedAnswer = "Hoot.";
let modelRounds: Array<{ system: string; messages: any[]; tools: string[] }> = [];

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[]; tools?: Array<{ name: string }> }) {
      const n = modelRounds.push({ system: params.system, messages: JSON.parse(JSON.stringify(params.messages)), tools: (params.tools ?? []).map((t) => t.name) });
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
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
});

// ─── Helpers ─────────────────────────────────────────────────────────────
const enc = (id: string) => id.split("/").map(encodeURIComponent).join("/");
async function must(p: Promise<{ status: number; data: any }>, below = 300) {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(below);
  return r.data;
}
/** Dana asks in #general; the thread once the background turn settled. */
async function askInGeneral(u: User, question: string) {
  const r = await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${GENERAL}/annotations`, { body: question }, u.apiKey));
  await ask.settleNestAsks();
  const view = await must(jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${r.thread.id}`, undefined, u.apiKey));
  const hootie = [view.thread.post, ...view.thread.replies].filter((m: any) => m.actor?.agent === "hootie");
  expect(hootie).toHaveLength(1);
  return { threadId: r.thread.id as string, answer: hootie[0] };
}
/** Everything the model was handed this turn: every round's system prompt and messages. */
const handed = () => modelRounds.map((r) => `${r.system}\n${JSON.stringify(r.messages)}`).join("\n");
/** A node the owner creates on the governed nest is a draft: through review, so it is approved text. */
async function approved(title: string, content: string): Promise<string> {
  const id = (await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content, type: "document" }, olivia.apiKey))).node.id as string;
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(id)}/submit-review`, {}, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(id)}/approve`, { note: "ok" }, rita.apiKey));
  return id;
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.HOOTIE_ENABLED = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@aud.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  olivia = await registerUser(app, "olivia@aud.test", "Olivia Owner");
  dana = await registerUser(app, "dana@aud.test", "Dana Writer");
  rita = await registerUser(app, "rita@aud.test", "Rita Reader");
  await resetAuthRateLimit();
  sam = await registerUser(app, "sam@aud.test", "Sam Steward");
  await resetAuthRateLimit();

  nestId = (await must(jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, olivia.apiKey))).nest.id;
  await must(jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: rita.email, permission: "read" }, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, olivia.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, olivia.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", email: rita.email, role: "reviewer" }, olivia.apiKey));

  // Everyone in #general can read the handbook (Sam stewards it).
  handbookId = await approved("Handbook", "Vacation policy: everyone gets 25 days a year.");
  // The collaborators can read the board memo; Sam can't.
  memoId = await approved("Board memo", "Board memo: the acquisition target is Kestrel Labs.");
  // Approved at 40; a newer edit (55) waits for review.
  pricingId = await approved("Pricing plan", "Enterprise pricing: 40 dollars per seat.");
  await must(jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${enc(pricingId)}`, { content: "Enterprise pricing: 55 dollars per seat." }, olivia.apiKey));
  // Sam stewards the handbook and the pricing plan, and nothing else.
  for (const id of [handbookId, pricingId]) {
    await must(jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "document", nodePattern: id, email: sam.email, role: "reviewer" }, olivia.apiKey));
  }

  // Dana's private channel, and her DM with Olivia.
  await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leadership", private: true, purpose: "Leads" }, dana.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/leadership/annotations`, { body: "Falcon: the reorg moves support to Lisbon." }, dana.apiKey));
  dmId = (await must(jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [olivia.email] }, dana.apiKey))).conversation.id as string;
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(dmId)}/annotations`, { body: "Osprey salary bands: 212k for staff engineers." }, dana.apiKey));
}, 120_000);

afterAll(async () => {
  await ask.settleNestAsks();
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

beforeEach(() => {
  scriptedRounds = [];
  scriptedAnswer = "Hoot.";
  modelRounds = [];
});
afterEach(async () => {
  await ask.settleNestAsks();
});

/** The decline: in the channel, pointing to Home, naming nothing it found. */
function expectDeclined(answer: any, ...secrets: string[]) {
  expect(answer.body).toMatch(/everyone in #general can read/);
  expect(answer.body).toMatch(/Home/);
  expect(answer.citations ?? []).toEqual([]);
  for (const s of secrets) expect(answer.body).not.toContain(s);
}

describe("PO-1757: a channel answer draws only on what every member of the channel can read", () => {
  it("denied: another private channel's messages never reach the model, and Hootie points to Home", async () => {
    scriptedRounds = [{ calls: [{ name: "context_search", input: { query: "Falcon reorg" } }] }];
    scriptedAnswer = "Falcon moves support to Lisbon [[leadership]].";
    const { answer } = await askInGeneral(dana, "@hootie what is the Falcon reorg?");
    expect(handed()).not.toContain("Lisbon");
    expectDeclined(answer, "Lisbon", "leadership");
  });

  it("denied: a DM's messages never reach the model", async () => {
    scriptedRounds = [{ calls: [{ name: "context_search", input: { query: "Osprey salary bands" } }] }, { calls: [{ name: "context_list", input: {} }] }, { calls: [{ name: "context_comments", input: { id: dmId } }] }];
    scriptedAnswer = "Staff engineers get 212k.";
    const { answer } = await askInGeneral(dana, "@hootie what are the Osprey salary bands?");
    expect(handed()).not.toContain("212k");
    expectDeclined(answer, "212k");
  });

  it("denied: a draft is never read — the approved version is", async () => {
    scriptedAnswer = "Enterprise is 40 dollars per seat [[Pricing plan]].";
    const { answer } = await askInGeneral(dana, "@hootie what is the enterprise pricing per seat?");
    expect(handed()).not.toContain("55 dollars");
    expect(handed()).toContain("40 dollars per seat");
    expect(answer.citations).toEqual([{ id: pricingId, title: "Pricing plan" }]);
  });

  it("denied: a document only some members can read never reaches the model", async () => {
    scriptedAnswer = "The target is Kestrel Labs [[Board memo]].";
    const { answer } = await askInGeneral(dana, "@hootie what does the board memo say about the acquisition target?");
    expect(handed()).not.toContain("Kestrel");
    expectDeclined(answer, "Kestrel", "Board memo");
  });

  it("denied: an ask posted from REST or MCP (post: true) follows the same rule", async () => {
    scriptedAnswer = "The target is Kestrel Labs [[Board memo]].";
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/ask`, { channel: "general", question: "what does the board memo say about the acquisition target?", post: true }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(handed()).not.toContain("Kestrel");
    expect(r.data.answer).toMatch(/everyone in #general can read/);
    expect(r.data.answer).not.toContain("Kestrel");
  });

  it("denied: a document only some members can read is not offered by a search either", async () => {
    scriptedRounds = [{ calls: [{ name: "context_search", input: { query: "acquisition target" } }] }];
    scriptedAnswer = "Kestrel Labs.";
    const { answer } = await askInGeneral(dana, "@hootie who is the acquisition target?");
    expect(handed()).not.toContain("Kestrel");
    expectDeclined(answer, "Kestrel");
  });

  it("denied: the reads that skip the audience filter are not offered in a channel", async () => {
    scriptedRounds = [{ calls: [{ name: "context_get", input: { id: memoId } }] }];
    scriptedAnswer = "Kestrel Labs.";
    await askInGeneral(dana, "@hootie open the board memo");
    expect(modelRounds[0].tools).not.toContain("context_get");
    expect(handed()).not.toContain("Kestrel");
  });

  it("positive: a document everyone in the channel can read is answered from and cited", async () => {
    scriptedAnswer = "Everyone gets 25 days a year [[Handbook]].";
    const { answer } = await askInGeneral(dana, "@hootie how many vacation days do we get?");
    expect(handed()).toContain("25 days a year");
    expect(answer.body).toContain("25 days a year");
    expect(answer.citations).toEqual([{ id: handbookId, title: "Handbook" }]);
  });

  it("a proposal from a channel turn stays on the asker's card", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { id: handbookId, content: "Vacation policy: 26 days." } }] }];
    scriptedAnswer = "Proposed the change.";
    const { threadId } = await askInGeneral(dana, "@hootie make it 26 days in the handbook");
    const mine = await must(jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${threadId}`, undefined, dana.apiKey));
    const theirs = await must(jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${threadId}`, undefined, rita.apiKey));
    const card = (v: any) => [v.thread.post, ...v.thread.replies].find((m: any) => m.confirm)?.confirm;
    expect(card(mine)?.card?.actions?.[0]?.tool).toBe("context_update");
    // walk 1 W-8: the card's "before" is the body people read, no frontmatter.
    expect(card(mine)?.card?.actions?.[0]?.diff?.before?.trim()).toBe("Vacation policy: everyone gets 25 days a year.");
    expect(card(theirs)).toEqual({ open: true, count: 1, card: null });
  });

  it("denied: the asker's personal instructions are not applied in a channel", async () => {
    const res = await app.request("/hootie/instructions/me", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: dana.cookie },
      body: JSON.stringify({ text: "PERSONAL-RULE: sign every answer as Captain Dana." }),
    });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    scriptedAnswer = "25 days [[Handbook]].";
    await askInGeneral(dana, "@hootie how many vacation days?");
    expect(handed()).not.toContain("PERSONAL-RULE");
  });
});
