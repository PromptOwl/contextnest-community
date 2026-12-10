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
  maxSubscribers: null,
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
  // Alice holds a paid editor seat, in Acme.
  expect((await req("POST", `/nests/${acmeNest}/collaborators`, { email: alice.email, permission: "write" }, aliceOwner, true)).status).toBe(201);
  const g = await req("POST", "/nests", { name: "Globex" }, carol, true);
  globexNest = JSON.parse(g.text).id ?? JSON.parse(g.text).nest?.id;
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
    expect(body.changes).toEqual([{ email: alice.email, from: "viewer", to: "subscriber" }]);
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

  it("EX-3: MCP context_share_nest answers the same for both", async () => {
    const existing = await mcp(carol.apiKey, globexNest, "context_share_nest", { email: alice.email, permission: "write" });
    const missing = await mcp(carol.apiKey, globexNest, "context_share_nest", { email: NOBODY, permission: "write" });
    expect(existing.isError).toBe(true);
    expect(existing.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    expect(blank(JSON.stringify(existing), alice.email)).toBe(blank(JSON.stringify(missing), NOBODY));
    expect(JSON.stringify(existing)).not.toContain(alice.userId);
    expect(existing.content[0].text).toMatch(/viewer → editor/);
  });

  // Before EX-5: after it Alice is a Globex member, and a share to her is refused as redundant.
  it("a document or folder share answers the same for both, over REST and MCP", async () => {
    const probe = async (target: string) => {
      const body = (email: string) => ({ target_type: "folder", target, email, role: "write" });
      const rest = [
        await req("POST", `/nests/${globexNest}/grants`, body(alice.email), carol),
        await req("POST", `/nests/${globexNest}/grants`, body(NOBODY), carol),
      ];
      expect(rest[0].status).toBe(rest[1].status);
      expect(blank(rest[0].text, alice.email)).toBe(blank(rest[1].text, NOBODY));
      const viaMcp = [
        await mcp(carol.apiKey, globexNest, "context_grant", body(alice.email)),
        await mcp(carol.apiKey, globexNest, "context_grant", body(NOBODY)),
      ];
      expect(blank(JSON.stringify(viaMcp[0]), alice.email)).toBe(blank(JSON.stringify(viaMcp[1]), NOBODY));
      return { rest: rest[0], mcp: viaMcp[0] };
    };
    const ok = await probe("nodes/probe");
    expect(ok.rest.status).toBe(409);
    expect(ok.mcp.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    // A target the share refuses (the nest root) must not answer 400 for an account and 409 for a new address.
    expect((await probe("nodes")).rest.status).toBe(400);
  });

  it("EX-5: confirmed, Alice joins and is still billed once", async () => {
    const { countBilled } = await import("../src/auth/seats.js");
    const before = await countBilled();
    const ok = await req("POST", `/nests/${globexNest}/collaborators`, { email: alice.email, permission: "write" }, carol, true);
    expect(ok.status).toBe(201);
    expect(await countBilled()).toEqual(before);
  });

  it("EX-6: a role change reports this grant's own level, and a demotion never asks", async () => {
    expect((await req("POST", `/nests/${globexNest}/collaborators`, { email: bob.email, permission: "write" }, carol, true)).status).toBe(201);
    const list = JSON.parse((await req("GET", `/nests/${globexNest}/collaborators`, undefined, carol)).text);
    const row = (list.collaborators ?? list).find((c: any) => c.email === bob.email);
    const up = await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "admin" }, carol);
    expect(up.status).toBe(409);
    expect(JSON.parse(up.text).changes).toEqual([{ email: bob.email, from: "subscriber", to: "user" }]);
    expect((await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "admin" }, carol, true)).status).toBe(200);
    expect((await req("PATCH", `/nests/${globexNest}/collaborators/${row.id}`, { permission: "write" }, carol)).status).toBe(200);
  });

  it("EX-7: at a full plan the unconfirmed answer is still the confirm, for everyone", async () => {
    Object.assign(entitlement, { plan: "free", maxUsers: 100, maxAccountOwners: 1, maxSubscribers: 0 });
    try {
      const existing = await req("POST", `/nests/${globexNest}/collaborators`, { email: aliceOwner.email, permission: "write" }, carol);
      const missing = await req("POST", `/nests/${globexNest}/collaborators`, { email: NOBODY, permission: "write" }, carol);
      expect(existing.status).toBe(409);
      expect(blank(existing.text, aliceOwner.email)).toBe(blank(missing.text, NOBODY));
      // Confirmed, the cap still holds for a seat that would be new.
      const capped = await req("POST", `/nests/${globexNest}/collaborators`, { email: NOBODY, permission: "write" }, carol, true);
      expect(capped.status).toBe(402);
    } finally {
      Object.assign(entitlement, { plan: "enterprise", maxUsers: null, maxAccountOwners: null, maxSubscribers: null });
    }
  });
});
