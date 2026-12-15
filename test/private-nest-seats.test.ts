/**
 * S5 (po-1868) — access to a private nest takes a full seat.
 *
 * "Private nest" = visibility not 'public' ('private' and 'org'). On a private
 * nest EVERY grant (read or write collaborator, document/folder grant, any
 * steward role, team member shared onto it) bills as a user; on a public nest
 * write = editor (subscriber) and read = free viewer. No grant = not counted;
 * each person once at their highest class; service identities never count.
 * A grant goes through 409 billing_confirm then 402 plan_limit. Public →
 * private (or org) is a raise for every newly billed reader.
 *
 * Contract: .claude/scratch/contract.md (S5 + "S5 scope decision" + EX-9).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, seedPeople, resetAuthRateLimit } from "./helpers";

type U = { apiKey: string; userId: string; email: string };
// A closed local port: anything that calls PromptOwl fails fast instead of waiting on DNS.
const API = "http://127.0.0.1:9";
const KEY = "pk_live_selfhosted_wxyz";
const UPGRADE_URL = `${API}/community-license?plan=self-hosted&key=wxyz`;

// ─── Shared helpers (each describe boots its own server) ─────────────────
let app: any;

async function req(method: string, path: string, body: unknown, u: U | null, confirm = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (u) headers.Authorization = `Bearer ${u.apiKey}`;
  if (confirm) headers["X-Confirm-Billing"] = "true";
  const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data: any = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status as number, data };
}

async function mcp(nestId: string, apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return body.result as { content: { text: string }[]; structuredContent?: any; isError?: boolean };
}

const billed = async () => (await import("../src/auth/seats.js")).countBilled();
/** A person with an account and no role anywhere (not billed). */
async function person(prefix: string): Promise<string> {
  const { getDb } = await import("../src/db/client.js");
  const email = `${prefix}-${randomUUID().slice(0, 8)}@co.com`;
  await getDb().run("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)", [randomUUID(), email, prefix, "x"]);
  return email;
}
/** Seed nest owners until `target` users are billed. */
async function fillTo(target: number) {
  const now = (await billed()).users;
  if (target > now) await seedPeople(target - now, "filler");
  expect((await billed()).users).toBe(target);
}
const newNest = async (u: U, name: string) => {
  const r = await req("POST", "/nests", { name }, u);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return (r.data.nest?.id ?? r.data.id) as string;
};
const makePublic = async (u: U, nestId: string) =>
  expect((await req("PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, u)).status).toBe(200);
const share = (u: U, nestId: string, email: string, permission: string, confirm = true) =>
  req("POST", `/nests/${nestId}/collaborators`, { email, permission }, u, confirm);

function saveEnv() {
  const saved = { key: process.env.PROMPTOWL_KEY, api: process.env.PROMPTOWL_API_URL };
  return () => {
    if (saved.api === undefined) delete process.env.PROMPTOWL_API_URL;
    else process.env.PROMPTOWL_API_URL = saved.api;
    process.env.PROMPTOWL_KEY = saved.key ?? "";
  };
}

// ─── Pure classification ─────────────────────────────────────────────────
describe("S5: billing class of a grant", () => {
  it("S5 permissionClass: on a private nest read AND write bill as user; on a public nest write = subscriber, read = viewer", async () => {
    const { permissionClass } = await import("../src/auth/seats.js");
    const pc = permissionClass as unknown as (p: string, o?: { privateNest?: boolean }) => string;
    expect(pc("read", { privateNest: true })).toBe("user");
    expect(pc("write", { privateNest: true })).toBe("user");
    expect(pc("admin", { privateNest: true })).toBe("user");
    expect(pc("read", { privateNest: false })).toBe("viewer");
    expect(pc("write", { privateNest: false })).toBe("subscriber");
    expect(pc("read")).toBe("viewer");
  });

  it("S5 stewardClass: viewer and editor stewards on a private nest are users; unchanged on a public nest", async () => {
    const { stewardClass } = await import("../src/auth/seats.js");
    const sc = stewardClass as unknown as (r: string, o?: { privateNest?: boolean }) => string;
    expect(sc("viewer", { privateNest: true })).toBe("user");
    expect(sc("editor", { privateNest: true })).toBe("user");
    expect(sc("reviewer", { privateNest: true })).toBe("user");
    expect(sc("viewer", { privateNest: false })).toBe("viewer");
    expect(sc("editor", { privateNest: false })).toBe("subscriber");
  });
});

// ─── The licence poll reports private-nest readers ───────────────────────
describe("S5: the licence poll counts private-nest readers as users", () => {
  let env: ReturnType<typeof setupTestEnv>;
  const restore = saveEnv();
  afterEach(() => {
    env.cleanup();
    vi.restoreAllMocks();
    restore();
  });

  it("S5 stats.users: a reader on a private nest is sent as a user; a reader on a public nest and a service identity are not", async () => {
    env = setupTestEnv();
    process.env.PROMPTOWL_KEY = "pk_s5_stats";
    let sent: any = null;
    // @ts-expect-error — overriding the global for the test
    global.fetch = vi.fn(async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return { ok: true, status: 200, json: async () => ({ valid: true, tier: "team" }) } as Response;
    });
    vi.resetModules();
    const license = await import("../src/auth/license.js");
    await license.validateLicense({ forceFresh: true });
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    for (const [id, email, svc] of [["u1", "own@s.co", 0], ["u2", "priv-reader@s.co", 0], ["u3", "pub-reader@s.co", 0], ["svc", "key-svc@service.local", 1]] as const) {
      await db.run("INSERT INTO users (id, email, name, password_hash, is_service) VALUES (?, ?, ?, 'x', ?)", [id, email, id, svc]);
    }
    await db.run("INSERT INTO nests (id, user_id, name, slug, visibility) VALUES ('npriv', 'u1', 'P', 'p', 'private')");
    await db.run("INSERT INTO nests (id, user_id, name, slug, visibility) VALUES ('npub', 'u1', 'Q', 'q', 'public')");
    await db.run("INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES ('c1', 'npriv', 'u2', 'read', 'u1')");
    await db.run("INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES ('c2', 'npub', 'u3', 'read', 'u1')");
    await db.run("INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES ('c3', 'npriv', 'svc', 'read', 'u1')");
    await license.validateLicense({ forceFresh: true });
    expect(sent?.stats?.users).toBe(2);
  });
});

// ─── Self-Hosted, 30 users ───────────────────────────────────────────────
describe("S5 on Self-Hosted (maxUsers 30)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  const restore = saveEnv();
  const entitlement: Record<string, any> = { plan: "self_hosted", maxUsers: 30, maxAccountOwners: null, maxSubscribers: null };
  let owner: U, rita: U, sam: U;
  let priv: string, pub: string;

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.PROMPTOWL_KEY = KEY;
    process.env.PROMPTOWL_API_URL = API;
    app = await createTestApp("key", { ownerEmail: "owner@s5.test", entitlement });
    owner = await registerUser(app, "owner@s5.test");
    rita = await registerUser(app, "rita@s5.test");
    sam = await registerUser(app, "sam@s5.test");
    await resetAuthRateLimit();
    priv = await newNest(owner, "Private");
    pub = await newNest(owner, "Public");
    await makePublic(owner, pub);
    // Rita reads the private nest (unlimited for setup).
    entitlement.maxUsers = null;
    expect((await share(owner, priv, rita.email, "read")).status).toBe(201);
    entitlement.maxUsers = 30;
  });
  afterAll(() => {
    env.cleanup();
    restore();
  });

  it("S5 EX-1: at 29 billed, a confirmed read grant on a private nest is allowed and makes 30 users", async () => {
    await fillTo(29);
    const email = await person("ex1");
    const res = await share(owner, priv, email, "read");
    expect(res.status, JSON.stringify(res.data)).toBe(201);
    expect((await billed()).users).toBe(30);
  });

  it("S5 EX-1: an unconfirmed read grant on a private nest asks first (409 billing_confirm, viewer → user)", async () => {
    entitlement.maxUsers = null;
    const email = await person("ask");
    const res = await share(owner, priv, email, "read", false);
    expect(res.status).toBe(409);
    expect(res.data.code).toBe("billing_confirm");
    expect(res.data.changes).toEqual([expect.objectContaining({ email, from: "viewer", to: "user" })]);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-2: at 30, one more confirmed private-nest read grant is 402 plan_limit; the admin gets upgrade_url = the Buy Self-Hosted URL", async () => {
    const now = (await billed()).users;
    entitlement.maxUsers = now;
    const res = await share(owner, priv, await person("ex2"), "read");
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users" });
    expect(res.data.upgrade_url).toBe(UPGRADE_URL);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-2 (denied): a document/folder read grant on a private nest past the plan is 402 too", async () => {
    entitlement.maxUsers = (await billed()).users;
    const res = await req(
      "POST", `/nests/${priv}/grants`,
      { target_type: "folder", target: "nodes/gtm", email: await person("grant"), role: "read" }, owner, true,
    );
    expect(res.status).toBe(402);
    expect(res.data.code).toBe("plan_limit");
    entitlement.maxUsers = 30;
  });

  it("S5 EX-2 (denied): a viewer steward on a private nest past the plan is 402", async () => {
    entitlement.maxUsers = (await billed()).users;
    const res = await req(
      "POST", `/nests/${priv}/stewards`,
      { scope: "nest", users: [{ email: await person("stew"), role: "viewer" }] }, owner, true,
    );
    expect(res.status).toBe(402);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-6: a read grant via MCP (context_share_nest, context_grant) asks confirm_billing first and counts the same as REST", async () => {
    entitlement.maxUsers = null;
    const before = (await billed()).users;
    const a = await person("mcp");
    const refused = await mcp(priv, owner.apiKey, "context_share_nest", { email: a, permission: "read" });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    const saved = await mcp(priv, owner.apiKey, "context_share_nest", { email: a, permission: "read", confirm_billing: true });
    expect(saved.isError).toBeFalsy();
    expect((await billed()).users).toBe(before + 1);

    const b = await person("mcpgrant");
    const g = await mcp(priv, owner.apiKey, "context_grant", { email: b, target_type: "folder", target: "nodes/gtm", role: "read" });
    expect(g.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    const g2 = await mcp(priv, owner.apiKey, "context_grant", { email: b, target_type: "folder", target: "nodes/gtm", role: "read", confirm_billing: true });
    expect(g2.isError).toBeFalsy();
    expect((await billed()).users).toBe(before + 2);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-6 (denied): via MCP past the plan the private-nest read grant is refused", async () => {
    entitlement.maxUsers = (await billed()).users;
    const res = await mcp(priv, owner.apiKey, "context_share_nest", { email: await person("mcpfull"), permission: "read", confirm_billing: true });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.structuredContent ?? res.content)).toMatch(/plan_limit|PLAN_LIMIT/);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-4: a read grant on a public nest is free: no 409, no 402 at a full plan, not counted; a no-grant person reads it", async () => {
    const before = await billed();
    entitlement.maxUsers = before.users;
    const res = await share(owner, pub, await person("pub"), "read", false);
    expect(res.status).toBe(201);
    expect(await billed()).toEqual(before);
    expect((await req("GET", `/nests/${pub}`, undefined, sam)).status).toBe(200);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-7: over the plan, existing readers keep reading and public-nest viewer grants work; only new private-nest grants are refused", async () => {
    entitlement.maxUsers = 5; // far over
    expect((await req("GET", `/nests/${priv}`, undefined, rita)).status).toBe(200);
    expect((await share(owner, pub, await person("pub7"), "read", false)).status).toBe(201);
    const res = await share(owner, priv, await person("priv7"), "read");
    expect(res.status).toBe(402);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-8: public nest with 3 readers → private asks once per reader (viewer → user); confirmed it saves", async () => {
    entitlement.maxUsers = null;
    const n = await newNest(owner, "Going private");
    await makePublic(owner, n);
    const emails = [await person("r1"), await person("r2"), await person("r3")];
    for (const e of emails) expect((await share(owner, n, e, "read", false)).status).toBe(201);
    const refused = await req("PATCH", `/nests/${n}/visibility`, { visibility: "private" }, owner);
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("billing_confirm");
    expect(refused.data.changes).toHaveLength(3);
    for (const c of refused.data.changes) expect(c).toMatchObject({ from: "viewer", to: "user" });
    expect((await req("GET", `/nests/${n}`, undefined, owner)).data.nest.visibility).toBe("public");
    const before = (await billed()).users;
    const ok = await req("PATCH", `/nests/${n}/visibility`, { visibility: "private" }, owner, true);
    expect(ok.status).toBe(200);
    expect((await billed()).users).toBe(before + 3);
    // private ↔ org never asks.
    expect((await req("PATCH", `/nests/${n}/visibility`, { visibility: "org" }, owner)).status).toBe(200);
    expect((await req("PATCH", `/nests/${n}/visibility`, { visibility: "private" }, owner)).status).toBe(200);
    entitlement.maxUsers = 30;
  });

  it("S5 EX-8 (denied): past the plan a confirmed public → private is 402 and the nest stays public; private → public never asks", async () => {
    entitlement.maxUsers = null;
    const n = await newNest(owner, "Stays public");
    await makePublic(owner, n);
    for (const p of ["s1", "s2", "s3"]) expect((await share(owner, n, await person(p), "read", false)).status).toBe(201);
    entitlement.maxUsers = (await billed()).users + 1;
    const res = await req("PATCH", `/nests/${n}/visibility`, { visibility: "private" }, owner, true);
    expect(res.status).toBe(402);
    expect(res.data.code).toBe("plan_limit");
    expect((await req("GET", `/nests/${n}`, undefined, owner)).data.nest.visibility).toBe("public");
    // MCP twin asks too.
    const m = await mcp(n, owner.apiKey, "context_set_visibility", { visibility: "private" });
    expect(m.isError).toBe(true);
    expect(m.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    // Narrowing back out is free: private → public never asks.
    const back = await req("PATCH", `/nests/${priv}/visibility`, { visibility: "public", acknowledge_public: true }, owner);
    expect(back.status).toBe(200);
    entitlement.maxUsers = 30;
  });
});

// ─── Free (maxUsers 10) ──────────────────────────────────────────────────
describe("S5 on Free (maxUsers 10, no editors)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  const entitlement: Record<string, any> = { plan: "free", maxUsers: 10, maxAccountOwners: 1, maxSubscribers: 0 };
  let owner: U;
  let priv: string;

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "owner@free5.test", entitlement });
    owner = await registerUser(app, "owner@free5.test");
    priv = await newNest(owner, "Private");
  });
  afterAll(() => env.cleanup());

  it("S5 EX-3: 8 users + 2 private-nest viewers fill Free; a third private-nest viewer is refused 402", async () => {
    await fillTo(8);
    expect((await share(owner, priv, await person("v1"), "read")).status).toBe(201);
    expect((await share(owner, priv, await person("v2"), "read")).status).toBe(201);
    const res = await share(owner, priv, await person("v3"), "read");
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users", max: 10 });
  });

  it("S5 EX-7 (free-tier gate unchanged): private-nest readers past 10 never make an unlicensed server read-only", async () => {
    // A third reader inserted directly (no grant path), so 11 people bill as users now.
    const { getDb } = await import("../src/db/client.js");
    const id = randomUUID();
    await getDb().run("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, 'r', 'x')", [id, `direct-${id}@co.com`]);
    await getDb().run(
      "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES (?, ?, ?, 'read', ?)",
      [randomUUID(), priv, id, owner.userId],
    );
    expect((await billed()).users).toBe(11);
    const ft = await import("../src/auth/free-tier.js");
    expect(await ft.withinFreeTier()).toBe(true);
  });
});

describe("S5 EX-9: a write grant on a private nest is a user, not an editor (Free)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  const entitlement: Record<string, any> = { plan: "free", maxUsers: 10, maxAccountOwners: 1, maxSubscribers: 0 };
  let owner: U;
  let priv: string;

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "owner@free9.test", entitlement });
    owner = await registerUser(app, "owner@free9.test");
    priv = await newNest(owner, "Private");
  });
  afterAll(() => env.cleanup());

  it("S5 EX-9: at 9 users a private-nest write grant asks with to: user, then is allowed as the 10th; an 11th is 402 limit users", async () => {
    await fillTo(9);
    const tenth = await person("w10");
    const ask = await share(owner, priv, tenth, "write", false);
    expect(ask.status).toBe(409);
    expect(ask.data.changes).toEqual([expect.objectContaining({ email: tenth, from: "viewer", to: "user" })]);
    const ok = await share(owner, priv, tenth, "write");
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
    expect(ok.data?.error ?? "").not.toMatch(/Editors aren't included/);
    expect((await billed()).users).toBe(10);
    expect((await billed()).subscribers).toBe(0);
    const eleventh = await share(owner, priv, await person("w11"), "write");
    expect(eleventh.status).toBe(402);
    expect(eleventh.data).toMatchObject({ code: "plan_limit", limit: "users" });
  });
});

describe("S5 EX-5: a team shared onto a private nest", () => {
  let env: ReturnType<typeof setupTestEnv>;
  const entitlement: Record<string, any> = { plan: "self_hosted", maxUsers: null, maxAccountOwners: null, maxSubscribers: null };
  let owner: U;
  let priv: string;

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "owner@team5.test", entitlement });
    owner = await registerUser(app, "owner@team5.test");
    priv = await newNest(owner, "Private");
  });
  afterAll(() => env.cleanup());

  it("S5 EX-5: 5 read members each count once as users (one also a direct reader); sharing a team past the plan is 402", async () => {
    const team = await req("POST", "/teams", { name: "Readers" }, owner, true);
    const teamId = team.data.team.id;
    const members: string[] = [];
    for (let i = 0; i < 5; i++) {
      const e = await person(`tm${i}`);
      members.push(e);
      expect((await req("POST", `/teams/${teamId}/members`, { email: e, role: "viewer" }, owner, true)).status).toBe(201);
    }
    // One member already reads the nest directly: still one seat.
    expect((await share(owner, priv, members[0], "read")).status).toBe(201);
    const before = (await billed()).users;
    const shared = await req("POST", `/nests/${priv}/teams`, { team_id: teamId }, owner, true);
    expect(shared.status).toBeLessThan(300);
    expect((await billed()).users).toBe(before + 4);

    const team2 = await req("POST", "/teams", { name: "More readers" }, owner, true);
    const team2Id = team2.data.team.id;
    for (let i = 0; i < 2; i++) {
      await req("POST", `/teams/${team2Id}/members`, { email: await person(`tx${i}`), role: "viewer" }, owner, true);
    }
    entitlement.maxUsers = (await billed()).users + 1;
    const refused = await req("POST", `/nests/${priv}/teams`, { team_id: team2Id }, owner, true);
    expect(refused.status).toBe(402);
    expect(refused.data.code).toBe("plan_limit");
    // A member add on an already-shared team past the plan is refused too.
    entitlement.maxUsers = (await billed()).users;
    const add = await req("POST", `/teams/${teamId}/members`, { email: await person("late"), role: "viewer" }, owner, true);
    expect(add.status).toBe(402);
    entitlement.maxUsers = null;
  });
});
