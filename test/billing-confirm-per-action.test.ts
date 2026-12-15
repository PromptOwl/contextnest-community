/**
 * Decision 2026-12-15 (DEC-1): billing confirm per user action.
 *
 * Billing always needs a confirm; nothing is ever half-applied; no friction.
 * - ONE confirm per user action covering every seat the action adds, never one
 *   per grant: adding people to a channel / team chat on a private nest, and
 *   sharing a team onto a private nest, ask once per call (REST 409
 *   `billing_confirm` with `changes`; MCP `BILLING_CONFIRMATION_REQUIRED`).
 *   Confirmed (X-Confirm-Billing / confirm_billing) → all applied; unconfirmed
 *   → none applied.
 * - Grants the server makes with no person acting (seeding a creator, service
 *   identities) never prompt: creating a channel or a conversation does not ask
 *   about the creator's own membership.
 *
 * Contract: .claude/scratch/contract.md ("S5 scope decision" + "Decision 2026-12-15").
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type U = { apiKey: string; userId: string; email: string };
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let db: any;
let owner: U;
let alice: U; // write collaborator
let bob: U; // read collaborator
let carol: U; // read collaborator
let dave: U; // on no nest
let erin: U; // on no nest
let nestId: string; // private (the default)

/** A REST call that confirms billing only when asked (jsonRequest always does). */
async function req(method: string, path: string, body: unknown, u: U, confirm = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` };
  if (confirm) headers["X-Confirm-Billing"] = "true";
  const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data: any = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status as number, data };
}

async function tool(u: U, name: string, args: Record<string, unknown>, nest = nestId) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json() : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  const text = (body?.result?.content ?? []).map((p: any) => p?.text ?? "").join("");
  return { isError: body?.result?.isError === true, text, data: body?.result?.structuredContent };
}

const emailsIn = (changes: unknown): string[] => ((changes as Array<{ email: string | null }>) ?? []).map((c) => String(c.email ?? "").toLowerCase());
/** How many conversation nodes the nest holds (whatever their members). */
const conversationCount = async () =>
  ((await db.get("SELECT COUNT(DISTINCT node_id) AS n FROM node_tag_index WHERE nest_id = ? AND node_id LIKE 'nodes/conversations/%'", [nestId])) as { n: number }).n;
const channelExists = async (name: string) =>
  !!(await db.get("SELECT 1 AS x FROM node_tag_index WHERE nest_id = ? AND node_id = ?", [nestId, `nodes/channels/${name}`]));
const sharedTeams = async () =>
  ((await jsonRequest(app, "GET", `/nests/${nestId}/teams`, undefined, owner.apiKey)).data.teams ?? []).map((t: any) => t.teamId);

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@dec1.test" });
  db = (await import("../src/db/client.js")).getDb();
  owner = await registerUser(app, "olivia@dec1.test", "Olivia Owner");
  alice = await registerUser(app, "alice@dec1.test", "Alice Writer");
  bob = await registerUser(app, "bob@dec1.test", "Bob Reader");
  await resetAuthRateLimit();
  carol = await registerUser(app, "carol@dec1.test", "Carol Reader");
  dave = await registerUser(app, "dave@dec1.test", "Dave Outside");
  erin = await registerUser(app, "erin@dec1.test", "Erin Outside");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Private team" }, owner.apiKey)).data.nest.id;
  const vis = (await db.get("SELECT visibility FROM nests WHERE id = ?", [nestId])) as { visibility: string };
  expect(vis.visibility).not.toBe("public");
  for (const [u, permission] of [
    [alice, "write"],
    [bob, "read"],
    [carol, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
}, 120_000);

afterAll(() => env.cleanup());

// ─── Decision item 2: the creator's own membership never asks ───────────────

describe("DEC-1: creating a channel never asks about the creator's own membership", () => {
  it("DEC-1: REST create (public and private) on a private nest, no X-Confirm-Billing → 201, no billing_confirm", async () => {
    const pub = await req("POST", `/nests/${nestId}/channels`, { name: "dec1-rest-pub", purpose: "x" }, alice);
    expect(pub.status, JSON.stringify(pub.data)).toBe(201);
    const priv = await req("POST", `/nests/${nestId}/channels`, { name: "dec1-rest-priv", purpose: "x", private: true }, alice);
    expect(priv.status, JSON.stringify(priv.data)).toBe(201);
    expect(priv.data.channel.private).toBe(true);
  });

  it("DEC-1: MCP context_channels create (public and private) never returns BILLING_CONFIRMATION_REQUIRED", async () => {
    const pub = await tool(alice, "context_channels", { action: "create", name: "dec1-mcp-pub", purpose: "x" });
    expect(pub.isError, pub.text).toBe(false);
    const priv = await tool(alice, "context_channels", { action: "create", name: "dec1-mcp-priv", private: true });
    expect(priv.isError, priv.text).toBe(false);
    expect(priv.data.channel.private).toBe(true);
  });
});

// ─── Item 1: adding people to a team chat — one confirm per call ────────────

describe("DEC-1: a group conversation with several people on a private nest asks once", () => {
  it("DEC-1: REST unconfirmed → ONE 409 billing_confirm listing every person added, and no conversation is written", async () => {
    const before = await conversationCount();
    const r = await req("POST", `/nests/${nestId}/conversations`, { members: [bob.email, carol.email] }, alice);
    expect(r.status, JSON.stringify(r.data)).toBe(409);
    expect(r.data.code).toBe("billing_confirm");
    expect(emailsIn(r.data.changes)).toEqual(expect.arrayContaining([bob.email, carol.email]));
    // Nothing half-applied: no conversation node, no membership.
    expect(await conversationCount()).toBe(before);
    const mine = await jsonRequest(app, "GET", `/nests/${nestId}/conversations`, undefined, bob.apiKey);
    expect(mine.data.conversations ?? []).toEqual([]);
  });

  it("DEC-1: REST confirmed → the conversation is made with everyone", async () => {
    const r = await req("POST", `/nests/${nestId}/conversations`, { members: [bob.email, carol.email] }, alice, true);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.conversation.members.map((m: any) => m.email)).toEqual(expect.arrayContaining([alice.email, bob.email, carol.email]));
  });

  it("DEC-1: MCP context_conversations create, unconfirmed → ONE BILLING_CONFIRMATION_REQUIRED naming everyone, nothing written; confirm_billing: true → made", async () => {
    const before = await conversationCount();
    const ask = await tool(owner, "context_conversations", { action: "create", members: [bob.email, carol.email, alice.email] });
    expect(ask.isError).toBe(true);
    expect(ask.text).toMatch(/confirm_billing: true/);
    for (const e of [bob.email, carol.email, alice.email]) expect(ask.text).toContain(e);
    expect(await conversationCount()).toBe(before);
    const ok = await tool(owner, "context_conversations", { action: "create", members: [bob.email, carol.email, alice.email], confirm_billing: true });
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.data.conversation.members.map((m: any) => m.email)).toEqual(expect.arrayContaining([owner.email, alice.email, bob.email, carol.email]));
  });
});

describe("DEC-1: inviting a person to a private channel on a private nest asks once per call", () => {
  it("DEC-1: REST unconfirmed → 409 billing_confirm naming them, not added; confirmed → added", async () => {
    expect((await req("POST", `/nests/${nestId}/channels`, { name: "dec1-invite", purpose: "x", private: true }, alice, true)).status).toBe(201);
    const ask = await req("POST", `/nests/${nestId}/channels/dec1-invite/members`, { member: bob.email }, alice);
    expect(ask.status, JSON.stringify(ask.data)).toBe(409);
    expect(ask.data.code).toBe("billing_confirm");
    expect(emailsIn(ask.data.changes)).toEqual([bob.email]);
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/channels/dec1-invite/members`, undefined, alice.apiKey);
    expect(list.data.members.map((m: any) => m.email)).not.toContain(bob.email);
    const ok = await req("POST", `/nests/${nestId}/channels/dec1-invite/members`, { member: bob.email }, alice, true);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(ok.data.members.map((m: any) => m.email)).toContain(bob.email);
    expect(await channelExists("dec1-invite")).toBe(true);
  });
});

// ─── Item 1: sharing a team onto a private nest — one confirm per call ──────

describe("DEC-1: sharing a team onto a private nest asks once, listing every member", () => {
  let teamId: string;
  beforeAll(async () => {
    teamId = (await jsonRequest(app, "POST", "/teams", { name: "Outsiders" }, owner.apiKey)).data.team.id;
    for (const u of [dave, erin]) {
      const r = await jsonRequest(app, "POST", `/teams/${teamId}/members`, { user_id: u.userId, role: "viewer" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    }
  });

  it("DEC-1: REST unconfirmed → ONE 409 billing_confirm listing every member; the team is not shared", async () => {
    const r = await req("POST", `/nests/${nestId}/teams`, { team_id: teamId }, owner);
    expect(r.status, JSON.stringify(r.data)).toBe(409);
    expect(r.data.code).toBe("billing_confirm");
    expect(emailsIn(r.data.changes)).toEqual(expect.arrayContaining([dave.email, erin.email]));
    expect(await sharedTeams()).not.toContain(teamId);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, dave.apiKey)).status).not.toBe(200);
  });

  it("DEC-1: MCP context_nest_teams share unconfirmed → one BILLING_CONFIRMATION_REQUIRED naming all; not shared", async () => {
    const r = await tool(owner, "context_nest_teams", { action: "share", team_id: teamId });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/confirm_billing: true/);
    for (const e of [dave.email, erin.email]) expect(r.text).toContain(e);
    expect(await sharedTeams()).not.toContain(teamId);
  });

  it("DEC-1: REST confirmed → shared; every member reads the nest", async () => {
    const r = await req("POST", `/nests/${nestId}/teams`, { team_id: teamId }, owner, true);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(await sharedTeams()).toContain(teamId);
    for (const u of [dave, erin]) expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, u.apiKey)).status).toBe(200);
  });
});
