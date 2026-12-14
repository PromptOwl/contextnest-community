/**
 * PO-1636: the cross-nest document stream (GET /me/stream, MCP context_stream)
 * never shows a direct message, a group conversation or a private channel to
 * someone who is not in it.
 *
 * Chat containers are nodes with versions, so each is a stream item. A member
 * who reads the whole nest took a shortcut past the chat member rule that
 * filterAccessible applies, and got every DM and private channel in the nest:
 * titles ("Direct message between …"), participants, counts.
 *
 * Decision: their own members keep them on the stream, as before (EX-3, EX-4).
 * Nobody else learns of them: not in items, total, counts or MCP (EX-1, EX-2,
 * EX-5). The per-nest Stream (PO-1629, PR #695) lists documents only; this
 * branch carries the same scope fix, so the two converge.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let alice: User; // writes; in the DM, the group and #secret
let rita: User; // reads the whole nest; in the group only
let nestId: string;
let dmId: string;
let groupId: string;
const SECRET = "nodes/channels/secret";
const PLAN = "nodes/launch-plan";
const DM_SUMMARY = "Direct message between";
/** A DM's title is its members' names. */
const DM_TITLE = "Olivia Owner, Alice Example";

const meStream = (u: User, qs = "") => jsonRequest(app, "GET", `/me/stream${qs}`, undefined, u.apiKey);

let rpcId = 1;
async function callTool(path: string, apiKey: string, args: Record<string, unknown>) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(apiKey) },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name: "context_stream", arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse(
        (await res.text())
          .split("\n")
          .find((l: string) => l.startsWith("data: "))!
          .slice("data: ".length),
      );
  return body;
}

/** Every filter /me/stream takes, one at a time, plus none. */
const filters = () => [
  "",
  `?nest=${nestId}`,
  "?type=document",
  "?tag=channel",
  "?tag=conversation:dm,private",
  "?tag=conversation",
  `?author=${alice.email}`,
  `?author=${owner.email}`,
  "?source=human",
  "?source=agent",
  "?since=2000-01-01T00:00:00Z",
  "?limit=100&offset=0",
  "?offset=1",
  "?facets=0",
  "?items=0",
];

/** The same filters as context_stream arguments. */
const toolArgs = (): Record<string, unknown>[] => [
  {},
  { type: "document" },
  { tag: "channel" },
  { tag: "conversation:dm,private" },
  { author: alice.email },
  { author: owner.email },
  { source: "human" },
  { source: "agent" },
  { since: "2000-01-01T00:00:00Z" },
  { limit: 100 },
  { offset: 1 },
];

function expectNothingOfTheDm(body: string, label: string) {
  expect(body, label).not.toContain(dmId);
  expect(body, label).not.toContain(DM_TITLE);
  expect(body, label).not.toContain(DM_SUMMARY);
  expect(body, label).not.toContain("conversation:dm");
  expect(body, label).not.toContain(SECRET);
  expect(body, label).not.toContain("Need to know");
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  process.env.EXPERIMENTAL_DOC_STREAM = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@po1636.test" });
  owner = await registerUser(app, "olivia@po1636.test", "Olivia Owner");
  alice = await registerUser(app, "alice@po1636.test", "Alice Example");
  await resetAuthRateLimit();
  rita = await registerUser(app, "rita@po1636.test", "Rita Reader");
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
  const secret = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "secret", private: true, purpose: "Need to know" }, alice.apiKey);
  expect(secret.status, JSON.stringify(secret.data)).toBeLessThan(300);
  const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [owner.email] }, alice.apiKey);
  expect(dm.status, JSON.stringify(dm.data)).toBe(201);
  dmId = dm.data.conversation.id;
  const group = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [owner.email, rita.email] }, alice.apiKey);
  expect(group.status, JSON.stringify(group.data)).toBe(201);
  groupId = group.data.conversation.id;
});

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  delete process.env.EXPERIMENTAL_DOC_STREAM;
  await env.cleanup();
});

describe("PO-1636 denied: GET /me/stream to a whole-nest reader who is not in the DM", () => {
  it("EX-1: on every filter, nothing of the DM or the private channel in items, total or counts", async () => {
    for (const qs of filters()) {
      const s = await meStream(rita, qs);
      expect(s.status, qs).toBe(200);
      expectNothingOfTheDm(JSON.stringify(s.data), `/me/stream${qs}`);
    }
  });

  it("EX-5: total and the facet counts count only what is listed", async () => {
    const s = await meStream(rita, "?limit=100");
    expect(s.status).toBe(200);
    const items = s.data.items as Array<{ nodeId: string; type: string; nestId: string }>;
    expect(s.data.total).toBe(items.length);
    const nestCount = s.data.counts.nest.find((n: { id: string }) => n.id === nestId)?.count;
    expect(nestCount).toBe(items.filter((i) => i.nestId === nestId).length);
    for (const t of s.data.counts.type as Array<{ value: string; count: number }>) {
      expect(t.count, `type ${t.value}`).toBe(items.filter((i) => i.type === t.value).length);
    }
    for (const t of s.data.counts.tag as Array<{ value: string; count: number }>) {
      expect(t.count, `tag ${t.value}`).toBe(items.filter((i: any) => i.tags.includes(t.value)).length);
    }
    for (const a of s.data.counts.author as Array<{ value: string; count: number }>) {
      expect(a.count, `author ${a.value}`).toBe(items.filter((i: any) => i.author === a.value).length);
    }
    // The count-only poll agrees.
    const poll = await meStream(rita, "?items=0");
    expect(poll.data.total).toBe(items.length);
  });

  it("EX-4: she keeps what she may read: the documents and the group she is in", async () => {
    const ids = ((await meStream(rita, "?limit=100")).data.items as Array<{ nodeId: string }>).map((i) => i.nodeId);
    expect(ids).toContain(PLAN);
    expect(ids).toContain(groupId);
  });
});

describe("PO-1636 denied: MCP context_stream to the same reader", () => {
  it("EX-2: per-nest and server-level MCP, on every filter, say nothing of the DM or the private channel", async () => {
    for (const path of [`/nests/${nestId}/mcp`, "/mcp"]) {
      for (const args of toolArgs()) {
        const body = await callTool(path, rita.apiKey, args);
        expect(body.error, JSON.stringify(body.error)).toBeUndefined();
        expectNothingOfTheDm(JSON.stringify(body), `${path} ${JSON.stringify(args)}`);
      }
    }
  });
});

describe("PO-1636: the DM's own members keep it on the stream (unchanged)", () => {
  it("EX-3: Alice sees the DM and #secret on /me/stream and context_stream", async () => {
    const mine = JSON.stringify((await meStream(alice, "?limit=100")).data);
    expect(mine).toContain(dmId);
    expect(mine).toContain(SECRET);
    for (const path of [`/nests/${nestId}/mcp`, "/mcp"]) {
      const body = JSON.stringify(await callTool(path, alice.apiKey, { limit: 100 }));
      expect(body, path).toContain(dmId);
      expect(body, path).toContain(SECRET);
    }
  });
});
