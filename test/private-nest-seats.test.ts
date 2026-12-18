/**
 * S5 (po-1868): everyone with access to a private nest takes a paid seat.
 *
 * On a `private` or `org` nest any role (collaborator, grant, steward, team
 * member) bills as a user. On a `public` nest the old classes stay: read =
 * free viewer, write = subscriber, admin = user. A nest at `org` makes every
 * human account a user. Raises past the plan are refused 402 plan_limit;
 * a server already over its plan keeps everyone. Public -> private asks to
 * confirm (409 billing_confirm) and is refused 402 past the plan.
 *
 * Every person here is real: real routes, real seat count, the plan comes
 * from the mocked licence entitlement (as plan-limits.test.ts does).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
  seedPeople,
} from "./helpers";

type U = { apiKey: string; userId: string; email: string };
const OWNER = "tst-s5-owner@promptowl.ai";
const mail = (who: string) => `tst-s5-${who}@promptowl.ai`;

let env: ReturnType<typeof setupTestEnv> | null = null;
let app: any;
let owner: U;
let nestId: string;
const entitlement: Record<string, any> = {};

async function boot(ent: Record<string, any>) {
  if (env) await env.cleanup();
  for (const k of Object.keys(entitlement)) delete entitlement[k];
  Object.assign(entitlement, ent);
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: OWNER, entitlement });
  await resetAuthRateLimit();
  owner = await registerUser(app, OWNER);
  const n = await jsonRequest(app, "POST", "/nests", { name: "Private" }, owner.apiKey);
  expect(n.status, JSON.stringify(n.data)).toBe(201);
  nestId = n.data.id ?? n.data.nest?.id;
}
afterAll(async () => {
  if (env) await env.cleanup();
});

/** Billed users as the license check reports them (Settings → License). */
async function billed(): Promise<number> {
  const r = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
  expect(r.status).toBe(200);
  return r.data.seats.used;
}
async function classOf(userId: string) {
  const { billingClasses } = await import("../src/auth/seats.js");
  return (await billingClasses()).get(userId) ?? "viewer";
}
const share = (email: string, permission = "read", nest = nestId, as = owner) =>
  jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email, permission }, as.apiKey);
/** Seed billed users until the server bills `n`. */
async function fillTo(n: number) {
  const now = await billed();
  if (n > now) await seedPeople(n - now, `fill${n}`);
  expect(await billed()).toBe(n);
}
async function newNest(name: string, visibility?: "public" | "org") {
  const r = await jsonRequest(app, "POST", "/nests", { name }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const id = r.data.id ?? r.data.nest?.id;
  if (visibility) {
    const v = await jsonRequest(
      app, "PATCH", `/nests/${id}/visibility`, { visibility, acknowledge_public: true }, owner.apiKey,
    );
    expect(v.status, JSON.stringify(v.data)).toBe(200);
  }
  return id as string;
}
/** A request WITHOUT X-Confirm-Billing (jsonRequest always confirms). */
async function unconfirmed(method: string, path: string, body: unknown, u: U) {
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}
async function visibilityOf(id: string): Promise<string> {
  const r = await jsonRequest(app, "GET", `/nests/${id}`, undefined, owner.apiKey);
  expect(r.status).toBe(200);
  return (r.data.nest ?? r.data).visibility;
}
async function mcp(apiKey: string, nest: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nest}/mcp`, {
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

describe("S5 Self-Hosted, 30 seats", () => {
  beforeAll(async () => {
    await boot({ plan: "self_hosted", maxUsers: 30, maxAccountOwners: null, maxSubscribers: null });
    await fillTo(29);
  });

  it("S5 EX-1 a new private-nest reader at 29 of 30 is allowed and takes the 30th seat", async () => {
    const r = await share(mail("ex1-reader"));
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(await billed()).toBe(30);
  });

  it("S5 EX-2 one more private-nest reader past 30 is refused 402 plan_limit", async () => {
    const r = await share(mail("ex2-reader"));
    expect(r.status, JSON.stringify(r.data)).toBe(402);
    expect(r.data).toMatchObject({ code: "plan_limit", limit: "users", max: 30 });
    expect(await billed()).toBe(30);
  });
});

describe("S5 Free server, 10 people", () => {
  beforeAll(async () => {
    await boot({ plan: "free", maxUsers: 10, maxAccountOwners: 1, maxSubscribers: 0 });
    await fillTo(8);
  });

  it("S5 EX-3 Free with 8 users and 2 private-nest viewers refuses a third viewer", async () => {
    expect((await share(mail("ex3-v1"))).status).toBe(201);
    expect((await share(mail("ex3-v2"))).status).toBe(201);
    expect(await billed()).toBe(10);
    const third = await share(mail("ex3-v3"));
    expect(third.status, JSON.stringify(third.data)).toBe(402);
    expect(third.data).toMatchObject({ code: "plan_limit", limit: "users", max: 10 });
  });

  it("S5 a valid Free key over its plan (12 users) keeps writes open; only new raises are refused", async () => {
    // As after a paid plan ends and a Free key is installed: the people stay.
    entitlement.maxUsers = null;
    const kept = [mail("free-over-1"), mail("free-over-2")];
    for (const email of kept) expect((await share(email)).status).toBe(201);
    entitlement.maxUsers = 10;
    expect(await billed()).toBe(12);
    const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Over plan", content: "Writes stay open." }, owner.apiKey);
    expect(doc.status, JSON.stringify(doc.data)).toBeLessThan(300);
    const r = await share(mail("free-over-3"));
    expect(r.status, JSON.stringify(r.data)).toBe(402);
    expect(r.data).toMatchObject({ code: "plan_limit", limit: "users", max: 10 });
  });
});

describe("S5 grants, teams, MCP, over plan, visibility (unlimited unless set)", () => {
  let reader: U;
  let stranger: U;
  beforeAll(async () => {
    await boot({ plan: "self_hosted", maxUsers: null, maxAccountOwners: null, maxSubscribers: null });
    reader = await registerUser(app, mail("reader"));
    stranger = await registerUser(app, mail("stranger"));
    await resetAuthRateLimit();
  });

  it("S5 EX-4 a public nest is free to read, signed out or signed in with no grant", async () => {
    const pub = await newNest("Public", "public");
    const doc = await jsonRequest(app, "POST", `/nests/${pub}/nodes`, { title: "Open", content: "# open" }, owner.apiKey);
    expect(doc.status).toBeLessThan(300);
    const before = await billed();
    const anon = await app.request(`/nests/${pub}/nodes`);
    expect(anon.status).toBe(200);
    expect((await jsonRequest(app, "GET", `/nests/${pub}/nodes`, undefined, stranger.apiKey)).status).toBe(200);
    // A read collaborator on a public nest is still a free reader.
    expect((await share(reader.email, "read", pub)).status).toBe(201);
    expect(await classOf(reader.userId)).toBe("viewer");
    expect(await classOf(stranger.userId)).toBe("viewer");
    expect(await billed()).toBe(before);
  });

  it("S5 EX-1 a document read grant on a private nest takes a seat too", async () => {
    const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Plan", content: "# plan" }, owner.apiKey);
    expect(doc.status).toBeLessThan(300);
    const before = await billed();
    const g = await jsonRequest(
      app, "POST", `/nests/${nestId}/grants`,
      { target_type: "document", target: doc.data.node.id, email: stranger.email, role: "read" }, owner.apiKey,
    );
    expect(g.status, JSON.stringify(g.data)).toBe(201);
    expect(await classOf(stranger.userId)).toBe("user");
    expect(await billed()).toBe(before + 1);
  });

  it("S5 EX-5 a team of 5 readers shared onto a private nest counts all 5, once each", async () => {
    const team = await jsonRequest(app, "POST", "/teams", { name: "Readers" }, owner.apiKey);
    expect(team.status, JSON.stringify(team.data)).toBeLessThan(300);
    const teamId = team.data.team.id;
    for (let i = 1; i <= 5; i++) {
      const m = await jsonRequest(app, "POST", `/teams/${teamId}/members`, { email: mail(`team-${i}`), role: "viewer" }, owner.apiKey);
      expect(m.status, JSON.stringify(m.data)).toBe(201);
    }
    // Each member is a person on the server (invited by address), so each can take a seat.
    const { getDb } = await import("../src/db/client.js");
    const rows = (await getDb().all(
      `SELECT id FROM users WHERE email IN (${[1, 2, 3, 4, 5].map(() => "?").join(",")})`,
      [1, 2, 3, 4, 5].map((i) => mail(`team-${i}`)),
    )) as Array<{ id: string }>;
    expect(rows).toHaveLength(5);
    const before = await billed();
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/teams`, { team_id: teamId }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(await billed()).toBe(before + 5);
    for (const { id } of rows) expect(await classOf(id)).toBe("user");
  });

  it("S5 a team share that would pass the plan is refused 402 plan_limit", async () => {
    const team = await jsonRequest(app, "POST", "/teams", { name: "Too many" }, owner.apiKey);
    const teamId = team.data.team.id;
    for (let i = 1; i <= 3; i++) {
      await jsonRequest(app, "POST", `/teams/${teamId}/members`, { email: mail(`big-${i}`), role: "viewer" }, owner.apiKey);
    }
    entitlement.maxUsers = (await billed()) + 2;
    try {
      const r = await jsonRequest(app, "POST", `/nests/${nestId}/teams`, { team_id: teamId }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(402);
      expect(r.data).toMatchObject({ code: "plan_limit", limit: "users" });
    } finally {
      entitlement.maxUsers = null;
    }
  });

  it("S5 EX-6 a reader shared over MCP counts the same as one shared in the browser", async () => {
    const viaRest = mail("ex6-browser");
    const viaMcp = mail("ex6-mcp");
    expect((await share(viaRest)).status).toBe(201);
    const before = await billed();
    // A read share on a private nest raises a seat, so MCP asks to confirm, like REST.
    const asked = await mcp(owner.apiKey, nestId, "context_share_nest", { email: viaMcp, permission: "read" });
    expect(asked.isError, asked.content?.[0]?.text).toBe(true);
    expect(asked.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    const saved = await mcp(owner.apiKey, nestId, "context_share_nest", { email: viaMcp, permission: "read", confirm_billing: true });
    expect(saved.isError, saved.content?.[0]?.text).toBeFalsy();
    expect(await billed()).toBe(before + 1);
    const { getDb } = await import("../src/db/client.js");
    const ids = (await getDb().all("SELECT id, email FROM users WHERE email IN (?, ?)", [viaRest, viaMcp])) as Array<{ id: string }>;
    expect(ids).toHaveLength(2);
    for (const { id } of ids) expect(await classOf(id)).toBe("user");
  });

  it("S5 EX-6 reading a private nest over MCP adds no second seat", async () => {
    const r = await share(reader.email);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const before = await billed();
    expect(await classOf(reader.userId)).toBe("user");
    const list = await mcp(reader.apiKey, nestId, "context_list", {});
    expect(list.isError, list.content?.[0]?.text).toBeFalsy();
    expect(await billed()).toBe(before);
  });

  it("S5 EX-7 a server already over its plan keeps everyone; only new grants are checked", async () => {
    const r1 = await registerUser(app, mail("ex7-r1"));
    expect((await share(r1.email)).status).toBe(201);
    entitlement.maxUsers = (await billed()) - 2; // the server is now over its plan
    try {
      // Nobody loses access.
      expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, r1.apiKey)).status).toBe(200);
      expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, reader.apiKey)).status).toBe(200);
      // A new reader is checked, and refused.
      const r = await share(mail("ex7-new"));
      expect(r.status, JSON.stringify(r.data)).toBe(402);
      expect(r.data).toMatchObject({ code: "plan_limit", limit: "users" });
      // Removing someone still works.
      const people = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
      const row = (people.data.collaborators ?? people.data).find((c: any) => c.email === r1.email);
      expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBe(200);
    } finally {
      entitlement.maxUsers = null;
    }
  });

  it("S5 EX-8 public to private asks to confirm the new seats, then bills them", async () => {
    const pub = await newNest("Going private", "public");
    expect((await share(mail("ex8-p1"), "read", pub)).status).toBe(201);
    expect((await share(mail("ex8-p2"), "read", pub)).status).toBe(201);
    const before = await billed();
    const asked = await unconfirmed("PATCH", `/nests/${pub}/visibility`, { visibility: "private" }, owner);
    expect(asked.status, JSON.stringify(asked.data)).toBe(409);
    expect(asked.data.code).toBe("billing_confirm");
    expect(asked.data.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: mail("ex8-p1"), to: "user" }),
        expect.objectContaining({ email: mail("ex8-p2"), to: "user" }),
      ]),
    );
    expect(await visibilityOf(pub)).toBe("public");
    const done = await jsonRequest(app, "PATCH", `/nests/${pub}/visibility`, { visibility: "private" }, owner.apiKey);
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(await billed()).toBe(before + 2);
  });

  it("S5 EX-8 public to private past the plan is refused 402 and the nest stays public", async () => {
    const pub = await newNest("Stays public", "public");
    expect((await share(mail("ex8-p3"), "read", pub)).status).toBe(201);
    entitlement.maxUsers = await billed();
    try {
      const r = await jsonRequest(app, "PATCH", `/nests/${pub}/visibility`, { visibility: "private" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(402);
      expect(r.data).toMatchObject({ code: "plan_limit", limit: "users" });
      expect(await visibilityOf(pub)).toBe("public");
    } finally {
      entitlement.maxUsers = null;
    }
  });

  it("S5 an add the server refuses anyway is refused before the billing confirm", async () => {
    const nest = await newNest("No-op adds");
    expect((await share(reader.email, "read", nest)).status).toBe(201);
    const again = await unconfirmed("POST", `/nests/${nest}/collaborators`, { email: reader.email, permission: "read" }, owner);
    expect(again.status).toBe(409);
    expect(again.data.code).not.toBe("billing_confirm");
    expect(again.data.error).toMatch(/already has access/);
    const self = await unconfirmed("POST", `/nests/${nest}/collaborators`, { email: owner.email, permission: "read" }, owner);
    expect(self.data.code).not.toBe("billing_confirm");
    expect(self.data.error).toMatch(/owner already has full access|can't add yourself/);
  });

  it("S5 regression: on a public nest authors and approvers bill as before", async () => {
    const pub = await newNest("Public authors", "public");
    const w = await registerUser(app, mail("pub-writer"));
    const a = await registerUser(app, mail("pub-admin"));
    await resetAuthRateLimit();
    const rv = await registerUser(app, mail("pub-reviewer"));
    expect((await share(w.email, "write", pub)).status).toBe(201);
    expect((await share(a.email, "admin", pub)).status).toBe(201);
    const st = await jsonRequest(
      app, "POST", `/nests/${pub}/stewards`, { scope: "nest", users: [{ email: rv.email, role: "reviewer" }] }, owner.apiKey,
    );
    expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);
    expect(await classOf(w.userId)).toBe("subscriber");
    expect(await classOf(a.userId)).toBe("user");
    expect(await classOf(rv.userId)).toBe("user");
  });
});

describe("S5 org visibility counts as private", () => {
  let lurker: U;
  beforeAll(async () => {
    await boot({ plan: "self_hosted", maxUsers: null, maxAccountOwners: null, maxSubscribers: null });
    lurker = await registerUser(app, mail("org-lurker"));
  });

  it("S5 org a nest at org visibility makes every human account a billed user", async () => {
    expect(await classOf(lurker.userId)).toBe("viewer");
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "org" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(await classOf(lurker.userId)).toBe("user");
  });

  it("S5 org sign-up is never refused, and the new account takes a seat", async () => {
    entitlement.maxUsers = await billed();
    await resetAuthRateLimit();
    const reg = await jsonRequest(app, "POST", "/auth/register", { email: mail("org-late"), password: "testpass", name: "late" });
    expect(reg.status, JSON.stringify(reg.data)).toBe(201);
    expect(await classOf(reg.data.user.id)).toBe("user");
  });
});
