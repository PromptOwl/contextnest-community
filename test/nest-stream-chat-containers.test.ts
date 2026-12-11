/**
 * The nest's Stream (PO-1629 follow-up): chat containers are not documents.
 * A direct message, a group conversation or a channel is a node under
 * nodes/conversations/ or nodes/channels/, and creating one wrote a version, so
 * Stream → Everything read "Olivia Owner created Alice Example, Olivia Owner".
 * They never show in a nest's Stream, for a participant or anyone else, and a
 * non-participant learns nothing of a DM through the Stream (denied test).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let alice: User; // writes, and DMs the owner
let rita: User; // reads, in no conversation
let nestId: string;
let dmId: string;
let dmTitle: string;
let groupId: string;
const PLAN = "nodes/launch-plan";

const stream = (u: User, qs = "?filter=everything") => jsonRequest(app, "GET", `/nests/${nestId}/stream${qs}`, undefined, u.apiKey);
const chatIds = (ids: string[]) => ids.filter((id) => id.startsWith("nodes/conversations/") || id === "nodes/channels/general" || id === "nodes/channels/secret");

async function rpc(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const line = (await res.text()).split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice("data: ".length)) : {};
  }
  return { text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""), data: body?.result?.structuredContent };
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@c2.test" });
  owner = await registerUser(app, "olivia@c2.test", "Olivia Owner");
  alice = await registerUser(app, "alice@c2.test", "Alice Example");
  await resetAuthRateLimit();
  rita = await registerUser(app, "rita@c2.test", "Rita Reader");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Team" }, owner.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [alice, "write"],
    [rita, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const plan = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Launch Plan", content: "# Plan" }, owner.apiKey);
  expect(plan.status, JSON.stringify(plan.data)).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "General" }, owner.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "secret", private: true, purpose: "Need to know" }, alice.apiKey)).status).toBeLessThan(300);
  const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [owner.email] }, alice.apiKey);
  expect(dm.status, JSON.stringify(dm.data)).toBe(201);
  dmId = dm.data.conversation.id;
  // The container's own text, as the Stream showed it ("Direct message between …").
  dmTitle = "Direct message between";
  const group = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [owner.email, rita.email] }, alice.apiKey);
  expect(group.status, JSON.stringify(group.data)).toBe(201);
  groupId = group.data.conversation.id;
});

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("Stream holds documents, not chat containers (PO-1629 follow-up)", () => {
  it("a DM's participants see the nest's documents in Everything, and no DM, conversation or channel", async () => {
    for (const u of [owner, alice]) {
      const s = await stream(u);
      expect(s.status, JSON.stringify(s.data)).toBe(200);
      const ids = s.data.activity.map((a: any) => a.document_id);
      expect(ids).toContain(PLAN);
      expect(chatIds(ids)).toEqual([]);
      expect(JSON.stringify(s.data)).not.toContain(dmTitle);
    }
  });

  it("denied: a member in no DM learns nothing of it from the Stream, on any filter", async () => {
    for (const f of ["everything", "people", "documents", "agents", "needs"]) {
      const s = await stream(rita, `?filter=${f}`);
      expect(s.status, JSON.stringify(s.data)).toBe(200);
      const body = JSON.stringify(s.data);
      expect(body).not.toContain(dmId);
      expect(body).not.toContain(dmTitle);
      expect(body).not.toContain("nodes/channels/secret");
    }
    // The group Rita is in does not show either: a conversation is not a document.
    const s = await stream(rita);
    expect(JSON.stringify(s.data)).not.toContain(groupId);
    expect(JSON.stringify(s.data)).not.toContain("Group conversation between");
  });

  it("MCP context_nest_stream answers the same", async () => {
    for (const u of [alice, rita]) {
      const r = await rpc(u.apiKey, "context_nest_stream", { filter: "everything" });
      expect(r.text).not.toContain(dmId);
      expect(r.text).not.toContain(dmTitle);
      expect(r.text).not.toContain("nodes/channels/general");
    }
  });
});

describe("denied: the cross-nest doc stream (GET /me/stream) Stream reads through", () => {
  it("never carries a DM or a private channel to someone who is not in it", async () => {
    process.env.EXPERIMENTAL_DOC_STREAM = "true";
    try {
      const s = await jsonRequest(app, "GET", "/me/stream", undefined, rita.apiKey);
      expect(s.status).toBe(200);
      const body = JSON.stringify(s.data);
      expect(body).not.toContain(dmId);
      expect(body).not.toContain("nodes/channels/secret");
      // …while the DM's own members still have it there, as before.
      const mine = JSON.stringify((await jsonRequest(app, "GET", "/me/stream", undefined, alice.apiKey)).data);
      expect(mine).toContain(dmId);
      expect(mine).toContain("nodes/channels/secret");
    } finally {
      delete process.env.EXPERIMENTAL_DOC_STREAM;
    }
  });
});
