/**
 * PO-1650: chat mention glitches (seen recording the marketing videos,
 * 2026-12-06). `@hootie` where Hootie answers in channels is an agent that
 * was woken, never "matched nobody", and the @ list offers it; a person is
 * reached by the short handle the picker now inserts.
 *
 * The model is never called here: Hootie's background answer is stubbed out
 * (the C7 suite covers the answer); only the post's own outcome is read.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
const GENERAL = "nodes/channels/general";
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let dana: User;
let sam: User;
let outsider: User;
let nestId: string;
let ask: typeof import("../src/agents/ask-nest.js");

beforeAll(async () => {
  vi.doMock("../src/hootie/model.js", async (orig) => ({
    ...(await orig<typeof import("../src/hootie/model.js")>()),
    streamRound: async function* () {
      yield "Hoot.";
      return { toolCalls: [], assistant: [{ type: "text", text: "Hoot." }] };
    },
  }));
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.HOOTIE_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "priya@glitch.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  owner = await registerUser(app, "priya@glitch.test", "Priya Raman");
  dana = await registerUser(app, "dana@glitch.test", "Dana Okafor");
  sam = await registerUser(app, "sam@glitch.test", "Sam Lee");
  await resetAuthRateLimit();
  outsider = await registerUser(app, "olu@else.test", "Olu Outside");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id;
  for (const u of [dana, sam]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general" }, owner.apiKey);
  expect(ch.status, JSON.stringify(ch.data)).toBe(201);
});
afterAll(async () => {
  await ask.settleNestAsks();
  vi.doUnmock("../src/hootie/model.js");
  env.cleanup();
});
beforeEach(() => {
  process.env.HOOTIE_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
});
afterEach(async () => {
  await ask.settleNestAsks();
});

const post = (u: User, body: string) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/${GENERAL}/annotations`, { body }, u.apiKey);
const handles = (u: User) => jsonRequest(app, "GET", `/nests/${nestId}/agent-handles`, undefined, u.apiKey);

describe("PO-1650 EX-1: @hootie where Hootie answers is an agent that was woken", () => {
  it("EX-1 the post result has no 'nobody' and says the wake-up was sent", async () => {
    const r = await post(dana, "@hootie who has to sign off on a 20% discount?");
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.mentions).toEqual([{ name: "hootie", kind: "agent", wake: "sent" }]);
  });

  it("EX-1 @nest is the same alias", async () => {
    const r = await post(dana, "@nest what changed this week?");
    expect(r.data.mentions).toEqual([{ name: "nest", kind: "agent", wake: "sent" }]);
  });

  it("EX-1 the timeline marks the @hootie mention resolved (an agent), not nobody", async () => {
    const r = await post(dana, "@hootie anything on pricing?");
    const tl = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general`, undefined, dana.apiKey);
    const row = tl.data.posts.find((p: any) => p.id === r.data.thread.id);
    expect(row.mentions).toEqual([{ name: "hootie", kind: "agent", wakeable: true }]);
  });
});

describe("PO-1650 EX-2: with Hootie off, @hootie is not claimed as woken", () => {
  it("EX-2 no 'sent' wake-up when Hootie does not answer", async () => {
    process.env.HOOTIE_ENABLED = "false";
    const r = await post(dana, "@hootie hi");
    expect(r.status).toBe(201);
    expect(r.data.mentions.some((m: any) => m.wake === "sent")).toBe(false);
  });
});

describe("PO-1650 EX-3: the @ list offers @hootie where it answers", () => {
  it("EX-3 agent-handles says Hootie answers here (and keeps it out of the agents, C7)", async () => {
    const r = await handles(dana);
    expect(r.status).toBe(200);
    expect(r.data.hootie).toBe(true);
    expect(r.data.agents.map((a: any) => a.handle)).not.toContain("hootie");
  });
  it("EX-3 not offered while Hootie is off", async () => {
    process.env.HOOTIE_ENABLED = "false";
    const r = await handles(dana);
    expect(r.data.hootie).toBe(false);
  });
});

describe("PO-1650 EX-4: the short handle the picker inserts reaches the person", () => {
  it("EX-4 @sam reaches Sam Lee", async () => {
    const r = await post(dana, "@sam can you file the deal desk request today?");
    expect(r.data.mentions).toEqual([{ name: "sam", kind: "person", display_name: "Sam Lee", notified: true }]);
  });
  it("EX-4 @(Sam Lee) reaches Sam Lee too", async () => {
    const r = await post(dana, "@(Sam Lee) can you file it?");
    expect(r.data.mentions).toEqual([{ name: "Sam Lee", kind: "person", display_name: "Sam Lee", notified: true }]);
  });
});

describe("PO-1650 EX-7 (denied): someone not added to the nest learns no handles", () => {
  it("EX-7 agent-handles is not found for an outsider", async () => {
    const r = await handles(outsider);
    expect(r.status).toBe(404);
  });
});
