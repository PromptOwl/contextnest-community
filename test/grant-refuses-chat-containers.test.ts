/**
 * A share grant on a chat container is its membership (team chat C2): a
 * grant on `nodes/conversations/<uuid>` or on a private channel node makes
 * the grantee a member. Only the chat routes (invite, join, leave) may make
 * one. A share from MCP `context_grant` or an approved access request let a
 * parent nest owner or admin who is not in the channel or conversation add
 * themselves and read it.
 *
 * Same guard as PO-1555 (#672) review R1, on development alone.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, sal: User;
let fern: string;
let dm: string;

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);

async function tool(u: User, nest: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const line = (await res.text()).split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice("data: ".length)) : {};
  }
  return { status: res.status, text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? "") };
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana Editor");
  sal = await registerUser(app, "sal@fernhill.test", "Sal Editor");
  await resetAuthRateLimit();
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const u of [alex, dana, sal]) {
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: u.email, permission: "write" })).status).toBeLessThan(300);
  }
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("a share grant never makes someone a member of a private channel or a conversation", () => {
  it("EX-1 (setup): Alex makes a private #comp; Priya, the nest owner, is not in it", async () => {
    // The refused MCP grant on a private channel is PO-1555 review R1
    // (channel-nest-po1555-review.test.ts); here only the setup the rest need.
    expect((await post(alex, `/nests/${fern}/channels`, { name: "comp", private: true })).status).toBe(201);
    expect((await post(alex, `/nests/${fern}/nodes/nodes/channels/comp/annotations`, { body: "L5 band is 180k" })).status).toBe(201);
    expect((await get(priya, `/nests/${fern}/channels/comp`)).status).toBe(404);
    const members = await get(alex, `/nests/${fern}/channels/comp/members`);
    expect(JSON.stringify(members.data)).not.toContain(priya.email);
  });

  it("EX-2: the nest owner cannot grant herself into a one-on-one between Alex and Dana", async () => {
    const c = await post(alex, `/nests/${fern}/conversations`, { members: [dana.email] });
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    dm = c.data.conversation.id;
    const g = await tool(priya, fern, "context_grant", { target_type: "document", target: dm, email: priya.email, role: "read" });
    expect(g.text).not.toMatch(/^Shared /);
    expect(g.text).toMatch(/chat routes/);
    const cid = dm.split("/").pop();
    expect((await get(priya, `/nests/${fern}/conversations/${cid}`)).status).toBe(404);
  });

  it("EX-5: the REST share route refuses a private channel and a conversation", async () => {
    const ch = await post(priya, `/nests/${fern}/grants`, { target_type: "document", target: "nodes/channels/comp", email: dana.email, role: "read" });
    expect(ch.status, JSON.stringify(ch.data)).toBe(409);
    expect(String(ch.data.error)).toMatch(/chat routes/);
    const c = await post(priya, `/nests/${fern}/grants`, { target_type: "document", target: dm, email: sal.email, role: "read" });
    expect(c.status, JSON.stringify(c.data)).toBe(409);
    expect(String(c.data.error)).toMatch(/chat routes/);
    expect((await get(dana, `/nests/${fern}/channels/comp`)).status).toBe(404);
    expect((await get(sal, `/nests/${fern}/conversations/${dm.split("/").pop()}`)).status).toBe(404);
  });

  it("EX-6: someone outside a conversation cannot even file an access request on it", async () => {
    // A conversation is hidden from non-members, so the request is refused as
    // "not found" before any approval could grant membership.
    const ask = await post(sal, `/nests/${fern}/access-requests`, { target_type: "node", target_id: dm, level: "read" });
    expect(ask.status, JSON.stringify(ask.data)).toBe(404);
    const list = await get(priya, `/nests/${fern}/access-requests`);
    expect(JSON.stringify(list.data)).not.toContain(dm);
    expect((await get(sal, `/nests/${fern}/conversations/${dm.split("/").pop()}`)).status).toBe(404);
  });

  it("EX-7: a folder share on nodes/conversations does not open a conversation", async () => {
    // Membership reads document grants only (chat/containers.ts), so a folder
    // grant never makes a member and the container gate still answers 404.
    await resetAuthRateLimit();
    const vic = await registerUser(app, "vic@fernhill.test", "Vic Reader");
    await resetAuthRateLimit();
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: vic.email, permission: "read" })).status).toBeLessThan(300);
    const g = await post(priya, `/nests/${fern}/grants`, { target_type: "folder", target: "nodes/conversations", email: vic.email, role: "write" });
    expect(g.status, JSON.stringify(g.data)).toBe(201);
    expect((await get(vic, `/nests/${fern}/conversations/${dm.split("/").pop()}`)).status).toBe(404);
    expect((await get(vic, `/nests/${fern}/nodes/${dm}`)).status).toBe(404);
  });

  it("EX-3 (control): a member still adds someone through the channel", async () => {
    const r = await post(alex, `/nests/${fern}/channels/comp/members`, { member: sal.email });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    expect((await get(sal, `/nests/${fern}/channels/comp`)).status).toBe(200);
  });

  it("EX-4 (control): a share on an ordinary document still works", async () => {
    expect((await post(alex, `/nests/${fern}/nodes`, { title: "Plan", content: "# Plan" })).status).toBe(201);
    const g = await tool(priya, fern, "context_grant", { target_type: "document", target: "nodes/plan", email: sal.email, role: "read" });
    expect(g.text, g.text).not.toMatch(/chat routes/);
  });
});

describe("po-1883: an access request on a conversation names the kind, not its people", () => {
  it("the owner's notification says 'a conversation', never the participants' names", async () => {
    await resetAuthRateLimit();
    const val = await registerUser(app, "val@fernhill.test", "Val Reyes");
    await resetAuthRateLimit();
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: val.email, permission: "read" })).status).toBeLessThan(300);
    const c = await post(dana, `/nests/${fern}/conversations`, { members: [val.email] });
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    const ask = await post(val, `/nests/${fern}/access-requests`, { target_type: "node", target_id: c.data.conversation.id, level: "write" });
    expect(ask.status, JSON.stringify(ask.data)).toBeLessThan(300);
    const work = await get(priya, "/me/work");
    const row = work.data.notifications.find((n: any) => n.kind === "access_requested" && n.subject_id === ask.data.request.id);
    expect(JSON.stringify(row)).toContain("asked for edit access to a conversation");
    expect(JSON.stringify(row)).not.toContain("Val Reyes");
  });
});
