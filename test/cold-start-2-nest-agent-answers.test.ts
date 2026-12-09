/**
 * PO-1550 follow-up (2026-12-06): an @mention of the nest agent with a
 * question gets an answer in the thread, from the nest agent, and the @ list
 * and the post's result say it is woken by a mention. Seen recording the
 * marketing videos: "@fernhill-agent who has to sign off on a 20% discount?"
 * was marked "not woken by a mention" and nothing ever replied.
 *
 * The answer runs the same turn `@hootie` runs (ask-nest, as the asker); only
 * the model round is mocked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
type User = { apiKey: string; userId: string; email: string };

let answer = "The VP Sales approves a 20% discount.";
let rounds = 0;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let ask: typeof import("../src/agents/ask-nest.js");
let priya: User, dana: User;
let nestId: string;

beforeAll(async () => {
  vi.doMock("../src/hootie/model.js", async (orig) => ({
    ...(await orig<typeof import("../src/hootie/model.js")>()),
    streamRound: async function* () {
      rounds++;
      yield answer;
      return { toolCalls: [], assistant: [{ type: "text", text: answer }] };
    },
  }));
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.HOOTIE_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Shah");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Kim");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "launch" }, priya.apiKey)).status).toBe(201);
  const { ensureNestAgent } = await import("../src/channels/nest-agent.js");
  await ensureNestAgent(nestId);
});
afterAll(async () => {
  await ask.settleNestAsks();
  vi.doUnmock("../src/hootie/model.js");
  for (const k of ["EXPERIMENTAL_AGENT_STREAM", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "HOOTIE_ENABLED"]) delete process.env[k];
  await env.cleanup();
});
beforeEach(() => {
  process.env.HOOTIE_ENABLED = "true";
  answer = "The VP Sales approves a 20% discount.";
  rounds = 0;
});
afterEach(async () => {
  await ask.settleNestAsks();
});

const post = (u: User, body: string) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/launch/annotations`, { body }, u.apiKey);
async function thread(threadId: string) {
  await ask.settleNestAsks();
  const r = await jsonRequest(app, "GET", `/nests/${nestId}/channels/launch?thread=${threadId}`, undefined, dana.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.thread as { post: any; replies: any[] };
}

describe("PO-1550 follow-up: the nest agent answers a question it is @mentioned in", () => {
  it("F-1 the post result says the nest agent was woken, and it replies in the thread as itself, for the asker", async () => {
    const r = await post(dana, "@fernhill-agent who has to sign off on a 20% discount?");
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.mentions).toEqual([{ name: "fernhill-agent", kind: "agent", wake: "sent" }]);
    const t = await thread(r.data.thread.id);
    expect(t.replies).toHaveLength(1);
    const reply = t.replies[0];
    expect(reply.body).toContain("VP Sales");
    expect(reply.actor).toEqual({ human: "Dana Kim", agent: "Fernhill agent", label: "Fernhill agent, for Dana Kim" });
    expect(reply.author_name).toBe("Fernhill agent");
    expect(reply.model_answer).toBe(true);
    expect(reply.asked_by).toBe(dana.email);
  });

  it("F-2 the @ list marks the nest agent as woken by a mention", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/agent-handles`, undefined, dana.apiKey);
    expect(r.data.agents.find((a: any) => a.nest_agent)).toMatchObject({ handle: "fernhill-agent", wakeable: true });
  });

  it("F-3 '@fernhill-agent remember this' is the listener's ask: no question is answered", async () => {
    const r = await post(dana, "@fernhill-agent remember this: the launch email goes out on the 15th");
    expect(r.data.mentions[0].wake).not.toBe("sent");
    const t = await thread(r.data.thread.id);
    expect(t.replies.filter((m: any) => m.model_answer)).toHaveLength(0);
    expect(rounds).toBe(0);
  });

  it("F-4 @hootie is still Hootie", async () => {
    const r = await post(dana, "@hootie who approves discounts?");
    const t = await thread(r.data.thread.id);
    expect(t.replies[0].actor.label).toBe("Hootie, for Dana Kim");
  });

  it("F-5 (off) with Hootie off the nest agent does not answer, and is not claimed as woken", async () => {
    process.env.HOOTIE_ENABLED = "false";
    const r = await post(dana, "@fernhill-agent anyone there?");
    expect(r.data.mentions[0]).toMatchObject({ name: "fernhill-agent", kind: "agent" });
    expect(r.data.mentions[0].wake).not.toBe("sent");
    const t = await thread(r.data.thread.id);
    expect(t.replies).toHaveLength(0);
    const h = await jsonRequest(app, "GET", `/nests/${nestId}/agent-handles`, undefined, dana.apiKey);
    expect(h.data.agents.find((a: any) => a.nest_agent)?.wakeable).toBe(false);
  });

  it("F-6 (off) turned off in this channel, it answers nothing there and is not claimed as woken", async () => {
    const watch = (u: User, body: Record<string, unknown>) => jsonRequest(app, "PUT", `/nests/${nestId}/channels/launch/watch`, body, u.apiKey);
    expect((await watch(priya, { enabled: true, mode: "asks" })).status).toBe(200);
    expect((await watch(dana, { enabled: false })).status).toBe(200);
    const r = await post(dana, "@fernhill-agent who approves discounts?");
    expect(r.data.mentions[0]).toMatchObject({ name: "fernhill-agent", kind: "agent", wake: "skipped" });
    const t = await thread(r.data.thread.id);
    expect(t.replies).toHaveLength(0);
    expect(rounds).toBe(0);
  });
});
