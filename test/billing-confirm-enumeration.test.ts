/**
 * PO-1637: the billing confirm must not tell one organization whether another
 * organization's people have accounts here, or what seat they hold.
 *
 * Carol (Globex) shares her nest with alice@acme.test (Acme, an account with a
 * paid seat) and with nobody@nowhere.test (no account). Without confirming,
 * both answers are the same 409: no userId, `from` is this grant's own
 * starting level, `to` the level asked for. The prompt is decided by the
 * grant, so a person who already holds a paid seat is not added silently.
 * Confirmed, billing is still right: one person, one seat.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, resetAuthRateLimit } from "./helpers";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
type U = { apiKey: string; userId: string; email: string };
let host: U, alice: U, aliceOwner: U, carol: U, bob: U;
let acmeNest: string;
let globexNest: string;
const entitlement: Record<string, any> = {
  plan: "enterprise",
  maxUsers: null,
  maxAccountOwners: null,
};

async function req(method: string, path: string, body: unknown, u: U, confirm = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` };
  if (confirm) headers["X-Confirm-Billing"] = "true";
  const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, text: await res.text() };
}

async function mcp(apiKey: string, nestId: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return body.result as { content: { text: string }[]; structuredContent?: any; isError?: boolean };
}

/** The probe's answer with the probed address blanked, so two answers compare byte for byte. */
const blank = (text: string, email: string) => text.split(email).join("<email>");

const NOBODY = "nobody@nowhere.test";

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "host@server.test", entitlement });
  host = await registerUser(app, "host@server.test");
  aliceOwner = await registerUser(app, "owner@acme.test");
  alice = await registerUser(app, "alice@acme.test");
  await resetAuthRateLimit();
  carol = await registerUser(app, "carol@globex.test");
  bob = await registerUser(app, "bob@globex.test");
  await resetAuthRateLimit();
  const a = await req("POST", "/nests", { name: "Acme" }, aliceOwner, true);
  acmeNest = JSON.parse(a.text).id ?? JSON.parse(a.text).nest?.id;
  expect((await req("PATCH", `/nests/${acmeNest}/visibility`, { visibility: "public", acknowledge_public: true }, aliceOwner, true)).status).toBe(200);
  // Alice holds a paid editor seat, in Acme.
  expect((await req("POST", `/nests/${acmeNest}/collaborators`, { email: alice.email, permission: "write" }, aliceOwner, true)).status).toBe(201);
  const g = await req("POST", "/nests", { name: "Globex" }, carol, true);
  globexNest = JSON.parse(g.text).id ?? JSON.parse(g.text).nest?.id;
  // PO-1868: on a private nest every role is a seat; these are the public-nest classes.
  for (const [id, u] of [[acmeNest, aliceOwner], [globexNest, carol]] as const) {
    expect((await req("PATCH", `/nests/${id}/visibility`, { visibility: "public", acknowledge_public: true }, u, true)).status).toBe(200);
  }
});

afterAll(() => env.cleanup());

describe("PO-1637: the billing confirm reveals nothing about another organization's people", () => {
  it("EX-1/EX-2: an existing editor and an address with no account get the same 409 over REST", async () => {
    const probe = (email: string) =>
      req("POST", `/nests/${globexNest}/collaborators`, { email, permission: "write" }, carol);
    const existing = await probe(alice.email);
    const missing = await probe(NOBODY);
    expect(existing.status).toBe(409);
    expect(missing.status).toBe(409);
    expect(blank(existing.text, alice.email)).toBe(blank(missing.text, NOBODY));
    const body = JSON.parse(existing.text);
    expect(body.code).toBe("billing_confirm");
    expect(body.changes).toEqual([{ email: alice.email, from: "viewer", to: "user" }]);
    expect(existing.text).not.toContain(alice.userId);
  });

  it("EX-4: an account owner elsewhere (a user seat) is asked about too, never added silently", async () => {
    const owner = await req("POST", `/nests/${globexNest}/collaborators`, { email: aliceOwner.email, permission: "write" }, carol);
    const missing = await req("POST", `/nests/${globexNest}/collaborators`, { email: NOBODY, permission: "write" }, carol);
    expect(owner.status).toBe(409);
    expect(blank(owner.text, aliceOwner.email)).toBe(blank(missing.text, NOBODY));
    const admin = await req("POST", `/nests/${globexNest}/collaborators`, { email: aliceOwner.email, permission: "admin" }, carol);
    const adminMissing = await req("POST", `/nests/${globexNest}/collaborators`, { email: NOBODY, permission: "admin" }, carol);
    expect(admin.status).toBe(409);
    expect(blank(admin.text, aliceOwner.email)).toBe(blank(adminMissing.text, NOBODY));
    // Nothing was added by the unconfirmed probes.
    const people = await req("GET", `/nests/${globexNest}/collaborators`, undefined, carol);
    expect(people.text).not.toContain(aliceOwner.email);
    expect(people.text).not.toContain(NOBODY);
  });

  it("a viewer share asks nothing, for an account and a new address alike", async () => {
    const a = await req("POST", `/nests/${globexNest}/collaborators`, { email: "viewer-probe@acme.test", permission: "read" }, carol);
    expect(a.status).toBe(201);
  });

  it("PO-1868: on a private nest a viewer share asks, and an account and a new address get the same 409", async () => {
    const created = JSON.parse((await req("POST", "/nests", { name: "Globex private" }, carol, true)).text);
    const privateNest = created.id ?? created.nest?.id;
    const probe = (email: string) => req("POST", `/nests/${privateNest}/collaborators`, { email, permission: "read" }, carol);
    const existing = await probe(alice.email);
    const missing = await probe(NOBODY);
    expect(existing.status).toBe(409);
    expect(missing.status).toBe(409);
    expect(blank(existing.text, alice.email)).toBe(blank(missing.text, NOBODY));
    expect(existing.text).not.toContain(alice.userId);
  });

  it("PO-1868: org on a shared deployment confirms with one 'everyone else' line, never a head count", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    try {
      const res = await req("PATCH", `/nests/${globexNest}/visibility`, { visibility: "org", acknowledge_public: true }, carol);
      expect(res.status).toBe(409);
      const body = JSON.parse(res.text);
      expect(body.code).toBe("billing_confirm");
      const everyone = body.changes.filter((c: any) => c.everyone);
      expect(everyone).toEqual([{ email: null, from: "viewer", to: "user", everyone: true }]);
      expect(body.changes.filter((c: any) => c.email === null)).toHaveLength(1);
      expect(res.text).not.toContain(alice.email);
      expect(res.text).not.toContain(bob.email);
      const tool = await mcp(carol.apiKey, globexNest, "context_set_visibility", { visibility: "org", acknowledge: true });
      expect(tool.isError).toBe(true);
      expect(tool.content[0].text).toMatch(/everyone else on this server \(viewer → seat\)/);
      expect(JSON.stringify(tool)).not.toContain(alice.email);
    } finally {
      delete process.env.SHARED_DEPLOYMENT;
    }
  });

  it("PO-1868 EX-Q1: org off a shared deployment confirms with one 'everyone else' line and no outsider's email, for a nest owner and a server admin alike", async () => {
    expect(process.env.SHARED_DEPLOYMENT).toBeUndefined();
    const { countBilled } = await import("../src/auth/seats.js");
    await resetAuthRateLimit();
    const outsider = await registerUser(app, "tst-q1-outsider@promptowl.ai");
    const everyEmail = [host, alice, aliceOwner, carol, bob, outsider].map((u) => u.email);
    for (const who of [carol, host]) {
      const created = JSON.parse((await req("POST", "/nests", { name: `Q1 ${who.email}` }, who, true)).text);
      const nest = created.id ?? created.nest?.id;
      const visibility = async () => {
        const got = JSON.parse((await req("GET", `/nests/${nest}`, undefined, who)).text);
        return (got.nest ?? got).visibility;
      };
      const before = await countBilled();
      const outsiders = everyEmail.filter((e) => e !== who.email);

      const res = await req("PATCH", `/nests/${nest}/visibility`, { visibility: "org" }, who);
      const tool = await mcp(who.apiKey, nest, "context_set_visibility", { visibility: "org" });

      expect(res.status, res.text).toBe(409);
      const body = JSON.parse(res.text);
      expect(body.code).toBe("billing_confirm");
      expect(body.changes, who.email).toEqual([{ email: null, everyone: true, from: "viewer", to: "user" }]);
      expect(tool.isError).toBe(true);
      expect(tool.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
      expect(tool.content[0].text).toMatch(/everyone else on this server/);
      for (const email of outsiders) {
        expect(res.text).not.toContain(email);
        expect(JSON.stringify(tool)).not.toContain(email);
      }
      expect(await visibility()).toBe("private");

      const saved = await req("PATCH", `/nests/${nest}/visibility`, { visibility: "org" }, who, true);
      expect(saved.status, saved.text).toBe(200);
      expect(await visibility()).toBe("org");
      expect((await countBilled()).users).toBeGreaterThan(before.users);
      // Back to private, so the outsiders are free again for the next caller and the next test.
      expect((await req("PATCH", `/nests/${nest}/visibility`, { visibility: "private" }, who, true)).status).toBe(200);
      expect(await countBilled()).toEqual(before);
    }
  });

  it("EX-3: MCP context_share_nest answers the same for both", async () => {
    const existing = await mcp(carol.apiKey, globexNest, "context_share_nest", { email: alice.email, permission: "write" });
    const missing = await mcp(carol.apiKey, globexNest, "context_share_nest", { email: NOBODY, permission: "write" });
    expect(existing.isError).toBe(true);
    expect(existing.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    expect(blank(JSON.stringify(existing), alice.email)).toBe(blank(JSON.stringify(missing), NOBODY));
    expect(JSON.stringify(existing)).not.toContain(alice.userId);
    expect(existing.content[0].text).toMatch(/viewer → seat/);
  });

  // Rollup 4 (PO-1779), review finding 4 on #704: a document grant confirms an
  // unknown address up front and a known one inside createGrant. Pin that both
  // answer alike and that an unconfirmed share mints no invited account.
  it("a document grant, REST and MCP context_grant: the same 409 for both, and no invited account is made", async () => {
    const doc = JSON.parse((await req("POST", `/nests/${globexNest}/nodes`, { title: "Globex Plan", content: "plan" }, carol, true)).text);
    const target = doc.node?.id ?? doc.id;
    expect(target).toBeTruthy();
    const { getDb } = await import("../src/db/client.js");
    const users = async () => Number(((await getDb().get("SELECT COUNT(*) AS n FROM users")) as { n: number | string }).n);
    const before = await users();
    const grant = (email: string) =>
      req("POST", `/nests/${globexNest}/grants`, { target_type: "document", target, email, role: "write" }, carol);
    const existing = await grant(alice.email);
    const missing = await grant(NOBODY);
    expect(existing.status).toBe(409);
    expect(blank(existing.text, alice.email)).toBe(blank(missing.text, NOBODY));
    expect(existing.text).not.toContain(alice.userId);
    const mExisting = await mcp(carol.apiKey, globexNest, "context_grant", { email: alice.email, target_type: "document", target, role: "write" });
    const mMissing = await mcp(carol.apiKey, globexNest, "context_grant", { email: NOBODY, target_type: "document", target, role: "write" });
    expect(mExisting.isError).toBe(true);
    expect(blank(JSON.stringify(mExisting), alice.email)).toBe(blank(JSON.stringify(mMissing), NOBODY));
    expect(await users()).toBe(before);
    const none = await getDb().get("SELECT id FROM users WHERE LOWER(email) = ?", [NOBODY]);
    expect(none).toBeUndefined();
  });

  it("EX-5: confirmed, Alice joins and is still billed once", async () => {
    const { countBilled } = await import("../src/auth/seats.js");
    const before = await countBilled();
    const ok = await req("POST", `/nests/${globexNest}/collaborators`, { email: alice.email, permission: "write" }, carol, true);
    expect(ok.status).toBe(201);
    expect(await countBilled()).toEqual(before);
  });

  it("EX-6: a role change reports this grant's own level, and a demotion never asks", async () => {
    // Bob already holds a seat (editor in Acme); in Globex he starts as a viewer.
    expect((await req("POST", `/nests/${acmeNest}/collaborators`, { email: bob.email, permission: "write" }, aliceOwner, true)).status).toBe(201);
    expect((await req("POST", `/nests/${globexNest}/collaborators`, { email: bob.email, permission: "read" }, carol)).status).toBe(201);
    const list = JSON.parse((await req("GET", `/nests/${globexNest}/collaborators`, undefined, carol)).text);
    const row = (list.collaborators ?? list).find((c: any) => c.email === bob.email);
    const up = await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "write" }, carol);
    expect(up.status).toBe(409);
    expect(JSON.parse(up.text).changes).toEqual([{ email: bob.email, from: "viewer", to: "user" }]);
    expect((await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "write" }, carol, true)).status).toBe(200);
    // Editor → admin keeps the same seat, so it never asks (PO-1807).
    expect((await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "admin" }, carol)).status).toBe(200);
    expect((await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "read" }, carol)).status).toBe(200);
  });

  it("EX-7: at a full plan the unconfirmed answer is still the confirm, for everyone", async () => {
    Object.assign(entitlement, { plan: "free", maxUsers: 1, maxAccountOwners: 1 });
    try {
      const existing = await req("POST", `/nests/${globexNest}/collaborators`, { email: aliceOwner.email, permission: "write" }, carol);
      const missing = await req("POST", `/nests/${globexNest}/collaborators`, { email: NOBODY, permission: "write" }, carol);
      expect(existing.status).toBe(409);
      expect(blank(existing.text, aliceOwner.email)).toBe(blank(missing.text, NOBODY));
      // Confirmed, the cap still holds for a seat that would be new.
      const capped = await req("POST", `/nests/${globexNest}/collaborators`, { email: NOBODY, permission: "write" }, carol, true);
      expect(capped.status).toBe(402);
    } finally {
      Object.assign(entitlement, { plan: "enterprise", maxUsers: null, maxAccountOwners: null });
    }
  });
});

describe("PO-1816: a user id named in a grant reveals nothing", () => {
  let owen: U;
  let teamId: string;
  const RANDOM = "3f2b8c1e-0000-4000-8000-000000000000";
  const same = (a: string, b: string, idA: string, idB: string) =>
    expect(a.split(idA).join("<id>")).toBe(b.split(idB).join("<id>"));

  beforeAll(async () => {
    await resetAuthRateLimit();
    owen = await registerUser(app, "owen@acme.test");
    const t = await req("POST", "/teams", { name: "Globex team" }, carol, true);
    teamId = JSON.parse(t.text).id ?? JSON.parse(t.text).team?.id;
    expect((await req("POST", `/nests/${globexNest}/teams`, { team_id: teamId }, carol, true)).status).toBeLessThan(300);
  });

  it("EX-1: POST collaborators by user_id: a real id and a random id get the same 409, with no address", async () => {
    const real = await req("POST", `/nests/${globexNest}/collaborators`, { user_id: owen.userId, permission: "write" }, carol);
    const fake = await req("POST", `/nests/${globexNest}/collaborators`, { user_id: RANDOM, permission: "write" }, carol);
    expect(real.status).toBe(409);
    expect(real.text).not.toContain(owen.email);
    same(real.text, fake.text, owen.userId, RANDOM);
  });

  it("EX-2: POST team members by user_id: a real id and a random id get the same 409, with no address", async () => {
    const real = await req("POST", `/teams/${teamId}/members`, { user_id: owen.userId, role: "editor" }, carol);
    const fake = await req("POST", `/teams/${teamId}/members`, { user_id: RANDOM, role: "editor" }, carol);
    expect(real.status).toBe(409);
    expect(real.text).not.toContain(owen.email);
    same(real.text, fake.text, owen.userId, RANDOM);
  });

  it("EX-3: PATCH a team member who is not on the team answers 404 before the confirm, the same for both", async () => {
    const real = await req("PATCH", `/teams/${teamId}/members/${owen.userId}`, { role: "admin" }, carol);
    const fake = await req("PATCH", `/teams/${teamId}/members/${RANDOM}`, { role: "admin" }, carol);
    expect(real.status).toBe(404);
    same(real.text, fake.text, owen.userId, RANDOM);
  });

  it("EX-4: raising a member on the team still asks, names them from the roster, and saves once confirmed", async () => {
    expect((await req("POST", `/teams/${teamId}/members`, { email: bob.email, role: "viewer" }, carol)).status).toBeLessThan(300);
    const up = await req("PATCH", `/teams/${teamId}/members/${bob.userId}`, { role: "editor" }, carol);
    expect(up.status).toBe(409);
    expect(JSON.parse(up.text).changes).toEqual([{ email: bob.email, from: "viewer", to: "user" }]);
    expect((await req("PATCH", `/teams/${teamId}/members/${bob.userId}`, { role: "editor" }, carol, true)).status).toBe(200);
  });
});
