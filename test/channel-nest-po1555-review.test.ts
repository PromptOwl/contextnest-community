/**
 * PO-1555 review fixes: ways into a private channel's own nest that went
 * around the channel's member list.
 *
 * R1. A share grant on the channel node made through anything but the chat
 *     routes (MCP context_grant, an approved access request) is a member
 *     grant in all but name: the live half of the channel-nest gate reads
 *     grants on the node, and the sync turns it into a collaborator row. The
 *     parent nest's owner, who is not in the channel, must not be able to
 *     grant themselves in.
 * R3. A channel name whose old channel is gone but whose own nest is still
 *     linked cannot be made again: the new channel would inherit the old
 *     nest (its live gate reads the channel node), and its creator would
 *     read everything the old members saved.
 * R4. A steward row is one more way to add a reader. On a channel's own nest
 *     it is refused with the same line as every other direct add.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const SUPER = "sully.super@fernhill.test";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, sal: User;
let fern: string;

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
  app = await createTestApp("key", { superAdmins: [SUPER] });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal@fernhill.test", "Sal Outsider");
  await resetAuthRateLimit();
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  expect((await post(priya, `/nests/${fern}/collaborators`, { email: alex.email, permission: "write" })).status).toBeLessThan(300);
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1555 review: no way into a channel's nest but the channel", () => {
  it("R1: the parent owner cannot grant themselves the channel node over MCP and so read the channel's nest", async () => {
    const r = await post(alex, `/nests/${fern}/channels`, { name: "comp", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const comp = r.data.channel.nest.id as string;
    expect((await post(alex, `/nests/${comp}/nodes`, { title: "Salary Bands", content: "# Salary Bands\n\nSecret." })).status).toBe(201);
    expect((await get(priya, `/nests/${comp}`)).status).toBe(404);

    // Priya owns Fernhill but is not in #comp: she shares the channel node with herself over MCP.
    const g = await tool(priya, fern, "context_grant", { target_type: "document", target: "nodes/channels/comp", email: priya.email, role: "read" });
    expect(g.text).not.toMatch(/^Shared /);
    // Any change to Fernhill's people runs the channel nests' sync.
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: sal.email, permission: "read" })).status).toBeLessThan(300);

    expect((await get(priya, `/nests/${comp}`)).status).toBe(404);
    expect((await get(priya, `/nests/${comp}/nodes/nodes/salary-bands`)).status).toBe(404);
    // Nor did she become a member of the channel itself.
    const members = await get(alex, `/nests/${fern}/channels/comp/members`);
    expect(JSON.stringify(members.data)).not.toContain(priya.email);
  });

  it("R2 (contract): a channel's own nest is sealed, so every copy-out path that skips sealed nests skips it", async () => {
    // Template save (#682), connector posts, email and agent wake all ask
    // sealedNest(); a container nest must answer yes, an ordinary nest no.
    const r = await post(alex, `/nests/${fern}/channels`, { name: "snap", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const { sealedNest } = await import("../src/surfaces/sealed.js");
    expect(await sealedNest(r.data.channel.nest.id)).toBeTruthy();
    expect(await sealedNest(fern)).toBeNull();
  });

  it("R3: a channel cannot be made again under a name whose old nest is still linked", async () => {
    // #ghost's file is gone (removed outside the server) but its nest and link remain.
    const { getDb } = await import("../src/db/client.js");
    const old = (await post(alex, "/nests", { name: "Ghost Old Nest" })).data.nest.id as string;
    await getDb().run(
      `INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at, sync_pending)
       VALUES (?, ?, 'nodes/channels/ghost', 'channel', ?, ?, 0)`,
      [old, fern, alex.userId, new Date().toISOString()],
    );
    for (const body of [{ name: "ghost", private: true }, { name: "ghost", private: true, own_nest: true }, { name: "ghost" }]) {
      const r = await post(priya, `/nests/${fern}/channels`, body);
      expect(r.status, JSON.stringify(r.data)).toBe(409);
      expect(String(r.data.error)).toMatch(/#ghost.*nest/);
    }
    expect((await get(priya, `/nests/${old}`)).status).toBe(404);
  });

  it("R4: a steward cannot be added to a channel's own nest (REST and MCP)", async () => {
    const r = await post(alex, `/nests/${fern}/channels`, { name: "stew", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const stew = r.data.channel.nest.id as string;
    const rest = await post(alex, `/nests/${stew}/stewards`, { scope: "nest", users: [{ email: sal.email, role: "reviewer" }] });
    expect(rest.status, JSON.stringify(rest.data)).toBe(403);
    expect(String(rest.data.error)).toMatch(/add the person to the channel #stew/);
    const m = await tool(alex, stew, "context_assign_steward", { scope: "nest", email: sal.email, role: "reviewer" });
    expect(m.text).not.toMatch(/^Assigned/);
    expect((await get(sal, `/nests/${stew}`)).status).toBe(404);
  });

  it("R5: a team cannot be shared with a channel's own nest", async () => {
    const r = await post(alex, `/nests/${fern}/channels`, { name: "teamless", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const team = await post(alex, "/teams", { name: "Leads Team" });
    expect(team.status, JSON.stringify(team.data)).toBeLessThan(300);
    const share = await post(alex, `/nests/${r.data.channel.nest.id}/teams`, { team_id: team.data.team.id });
    expect(share.status, JSON.stringify(share.data)).toBe(403);
  });

  it("R6: approving an access request on a private channel is refused and the request stays pending", async () => {
    expect((await post(alex, `/nests/${fern}/channels`, { name: "ask", private: true })).status).toBe(201);
    expect((await post(alex, `/nests/${fern}/channels/ask/members`, { member: sal.email })).status).toBeLessThan(300);
    const ask = await post(sal, `/nests/${fern}/access-requests`, { target_type: "node", target_id: "nodes/channels/ask", level: "write" });
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    const ok = await post(priya, `/nests/${fern}/access-requests/${ask.data.request.id}/approve`);
    expect(ok.status, JSON.stringify(ok.data)).toBe(409);
    const list = await get(priya, `/nests/${fern}/access-requests`);
    expect(JSON.stringify(list.data)).toContain(ask.data.request.id);
    expect(JSON.stringify(list.data)).not.toMatch(/"status":"approved"/);
  });

  it("R8: a channel nest's owner who becomes a viewer in the parent reads the nest but cannot write", async () => {
    await resetAuthRateLimit();
    const olga = await registerUser(app, "olga@fernhill.test", "Olga Owner");
    await resetAuthRateLimit();
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: olga.email, permission: "write" })).status).toBeLessThan(300);
    const r = await post(olga, `/nests/${fern}/channels`, { name: "olga", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const own = r.data.channel.nest.id as string;
    const row = ((await get(priya, `/nests/${fern}/collaborators`)).data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email === olga.email)!;
    expect((await jsonRequest(app, "PATCH", `/nests/${fern}/collaborators/${row.id}`, { permission: "read" }, priya.apiKey)).status).toBe(200);
    expect((await get(olga, `/nests/${own}`)).status).toBe(200);
    expect((await post(olga, `/nests/${own}/nodes`, { title: "After Demotion", content: "x" })).status).toBe(403);
  });

  it("R7: removing by a name two members share is refused; their email works", async () => {
    await resetAuthRateLimit();
    const t1 = await registerUser(app, "sam.one@fernhill.test", "Sam Twin");
    await resetAuthRateLimit();
    const t2 = await registerUser(app, "sam.two@fernhill.test", "Sam Twin");
    await resetAuthRateLimit();
    for (const t of [t1, t2]) expect((await post(priya, `/nests/${fern}/collaborators`, { email: t.email, permission: "read" })).status).toBeLessThan(300);
    expect((await post(priya, `/nests/${fern}/channels`, { name: "twins", private: true })).status).toBe(201);
    for (const t of [t1, t2]) expect((await post(priya, `/nests/${fern}/channels/twins/members`, { member: t.email })).status).toBeLessThan(300);
    expect((await post(priya, `/nests/${fern}/channels/twins/remove`, { member: "Sam Twin" })).status).toBe(400);
    expect((await post(priya, `/nests/${fern}/channels/twins/remove`, { member: t2.email })).status).toBeLessThan(300);
    const left = JSON.stringify((await get(priya, `/nests/${fern}/channels/twins/members`)).data);
    expect(left).toContain(t1.email);
    expect(left).not.toContain(t2.email);
  });
});
