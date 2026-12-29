/**
 * Pricing plan limits (spec §3.3, §9.3; PO-1807): a seat is a person who
 * writes or approves knowledge — owner, admin, reviewer or editor. Viewers,
 * agents and access keys are free. A role change that would pass the plan's
 * seat cap is refused with 402 plan_limit. Joining is never refused; nothing
 * already granted is removed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

type U = { apiKey: string; userId: string; email: string };

describe("plan limits at role grant", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: U, alice: U, bob: U, carol: U;
  let nestId: string;
  // Free: owner (Account Owner) + 2 nest owners fill a 3-seat cap.
  const entitlement: Record<string, any> = {
    plan: "free",
    maxUsers: 3,
    maxAccountOwners: 1,
  };

  const newNest = (u: U, name: string) => jsonRequest(app, "POST", "/nests", { name }, u.apiKey);
  const share = (email: string, permission: string) =>
    jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission }, alice.apiKey);
  const collaborator = async (email: string) => {
    const people = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, alice.apiKey);
    return (people.data.collaborators ?? people.data).find((c: any) => c.email === email);
  };

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "owner@co.com", entitlement, credits: null });
    owner = await registerUser(app, "owner@co.com");
    alice = await registerUser(app, "alice@co.com");
    await resetAuthRateLimit();
    bob = await registerUser(app, "bob@co.com");
    carol = await registerUser(app, "carol@co.com");
    const n = await newNest(alice, "Alice");
    expect(n.status).toBe(201);
    nestId = n.data.id ?? n.data.nest?.id;
    // PO-1868: on a private nest every role is a seat; viewers are free on a public one.
    const v = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, alice.apiKey);
    expect(v.status).toBe(200);
  });

  afterAll(() => env.cleanup());

  it("counts a nest owner as a seat and stops at the cap", async () => {
    expect((await newNest(bob, "Bob")).status).toBe(201); // seat 3 of 3
    const res = await newNest(carol, "Carol");
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users", max: 3 });
    // carol can't change the plan, so she is told who can.
    expect(res.data.error).toMatch(/plan includes 3 seats .*all are in use/);
    expect(res.data.error).toMatch(/Ask your server admin/);
    expect(res.data.error).not.toMatch(/Upgrade/);
  });

  it("an existing user can own more nests without a new seat", async () => {
    expect((await newNest(alice, "Alice 2")).status).toBe(201);
  });

  it("viewers are free at the cap; an editor needs a seat", async () => {
    expect((await share("carol@co.com", "read")).status).toBe(201);
    const res = await share("dave@co.com", "write");
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users", max: 3 });
    expect(await collaborator("dave@co.com")).toBeUndefined();
  });

  it("raising a viewer to admin or reviewer needs a seat", async () => {
    const collab = await collaborator("carol@co.com");
    const res = await jsonRequest(
      app, "PATCH", `/nests/${nestId}/collaborators/${collab.id}`, { permission: "admin" }, alice.apiKey,
    );
    expect(res.status).toBe(402);

    const steward = await jsonRequest(
      app, "POST", `/nests/${nestId}/stewards`,
      { scope: "nest", users: [{ email: "carol@co.com", role: "reviewer" }] }, alice.apiKey,
    );
    expect(steward.status).toBe(402);
  });

  it("a team bills only once shared: sharing projects every member's role", async () => {
    const team = await jsonRequest(app, "POST", "/teams", { name: "Writers" }, alice.apiKey);
    const teamId = team.data.team.id;
    // Unshared, a team role reaches no nest, so it costs nothing.
    const add = await jsonRequest(
      app, "POST", `/teams/${teamId}/members`, { email: "gina@co.com", role: "editor" }, alice.apiKey,
    );
    expect(add.status).toBe(201);
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/teams`, { team_id: teamId }, alice.apiKey);
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users" });
  });

  it("Free has one Account Owner: no extra superadmins", async () => {
    const res = await jsonRequest(app, "POST", "/admin/super-admins", { email: "alice@co.com" }, owner.apiKey);
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "account_owners", max: 1 });
    // The licence admin can change the plan, so they are pointed at it.
    expect(res.data.error).toMatch(/Upgrade the plan from Settings → License/);
  });

  it("a new superadmin is a billed user, so the user cap applies even with unlimited Account Owners", async () => {
    entitlement.maxAccountOwners = null; // seats still 3 of 3; carol is a viewer
    const res = await jsonRequest(app, "POST", "/admin/super-admins", { email: "carol@co.com" }, owner.apiKey);
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users", max: 3 });
    entitlement.maxAccountOwners = 1;
  });

  it("unlimited plans never check", async () => {
    Object.assign(entitlement, { plan: "enterprise", maxUsers: null, maxAccountOwners: null });
    expect((await newNest(carol, "Carol finally")).status).toBe(201);
    expect((await share("frank@co.com", "write")).status).toBe(201);
  });

  it("over the cap nothing is taken away, and demotions still work", async () => {
    Object.assign(entitlement, { plan: "free", maxUsers: 1, maxAccountOwners: 1 }); // 5 seats on a 1-seat plan
    try {
      const frank = await collaborator("frank@co.com");
      const demote = await jsonRequest(
        app, "PATCH", `/nests/${nestId}/collaborators/${frank.id}`, { permission: "read" }, alice.apiKey,
      );
      expect(demote.status).toBe(200);
      expect((await collaborator("frank@co.com")).permission).toBe("read");
      expect((await share("gus@co.com", "write")).status).toBe(402);
    } finally {
      Object.assign(entitlement, { plan: "enterprise", maxUsers: null, maxAccountOwners: null });
    }
  });

  it("an access key (service identity) never takes a seat, whatever its role", async () => {
    const { getDb } = await import("../src/db/client.js");
    const { countBilled } = await import("../src/auth/seats.js");
    const before = await countBilled();
    const db = getDb();
    await db.run(
      "INSERT INTO users (id, email, name, password_hash, is_service) VALUES ('svc1', 'key-svc1@service.local', 'Key', 'x', 1)",
    );
    await db.run(
      "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES ('c-svc1', ?, 'svc1', 'admin', ?)",
      [nestId, alice.userId],
    );
    expect(await countBilled()).toEqual(before);
  });

  it("a creator's own reviewer row on their document is free; a reviewer someone assigns is billed", async () => {
    const { getDb } = await import("../src/db/client.js");
    const { countBilled } = await import("../src/auth/seats.js");
    const db = getDb();
    await db.run("INSERT INTO users (id, email, name, password_hash) VALUES ('h1', 'heidi@co.com', 'Heidi', 'x')");
    const before = await countBilled();
    const steward = (id: string, doc: string, by: string) =>
      db.run(
        `INSERT INTO stewards (id, nest_id, scope, node_pattern, user_email, user_id, role, assigned_by)
         VALUES (?, ?, 'document', ?, 'heidi@co.com', 'h1', 'reviewer', ?)`,
        [id, nestId, doc, by],
      );
    await steward("s-own", "doc-own", "heidi@co.com");
    expect(await countBilled()).toEqual(before);
    await steward("s-given", "doc-given", "alice@co.com");
    expect((await countBilled()).users).toBe(before.users + 1);
  });
});

/**
 * PO-1807: an editor is a paid seat. Free allows 10 seats; the seats below are
 * filled with editors, so the old rule (editors billed apart) could not hit the cap.
 */
describe("PO-1807 editors are paid seats", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: U, alice: U, vic: U;
  let aliceNest: string;
  let ownerNest: string;
  const entitlement: Record<string, any> = { plan: "free", maxUsers: 10, maxAccountOwners: 1 };
  const SEATS_FULL =
    "This server's plan includes 10 seats (people who author or approve, and everyone with access to a private nest), and all are in use. Upgrade the plan from Settings → License to add more.";

  /** jsonRequest always confirms; this sends X-Confirm-Billing only when asked. */
  async function req(method: string, path: string, body: unknown, u: U, confirm = false) {
    const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` };
    if (confirm) headers["X-Confirm-Billing"] = "true";
    const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  }
  const seats = async () => {
    const { countBilled } = await import("../src/auth/seats.js");
    return (await countBilled()).users;
  };
  const collaborator = async (nest: string, email: string, as: U) => {
    const people = await req("GET", `/nests/${nest}/collaborators`, undefined, as);
    return (people.data.collaborators ?? people.data).find((c: any) => c.email === email);
  };

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "owner@co.com", entitlement, credits: null });
    owner = await registerUser(app, "owner@co.com"); // seat 1: the Account Owner
    alice = await registerUser(app, "alice@co.com");
    await resetAuthRateLimit();
    vic = await registerUser(app, "vic@co.com");
    const a = await req("POST", "/nests", { name: "Alice" }, alice, true); // seat 2
    aliceNest = a.data.id ?? a.data.nest?.id;
    const o = await req("POST", "/nests", { name: "Owner HQ" }, owner, true); // still seat 1
    ownerNest = o.data.id ?? o.data.nest?.id;
    // PO-1868: on a private nest every role is a seat; viewers are free on a public one.
    for (const [nest, u] of [[aliceNest, alice], [ownerNest, owner]] as const) {
      expect((await req("PATCH", `/nests/${nest}/visibility`, { visibility: "public", acknowledge_public: true }, u)).status).toBe(200);
    }
    // Seats 3-9: seven editors on Alice's nest.
    const { getDb } = await import("../src/db/client.js");
    for (let i = 0; i < 7; i++) {
      const id = randomUUID();
      await getDb().run("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)", [
        id, `editor-${i}@co.com`, null, "x",
      ]);
      await getDb().run(
        "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES (?, ?, ?, 'write', ?)",
        [randomUUID(), aliceNest, id, alice.userId],
      );
    }
  });

  afterAll(() => env.cleanup());

  it("EX-1 an admin making a viewer an editor is asked viewer → seat, and once confirmed it saves and takes the 10th seat", async () => {
    // Given: a Free server with 9 seats in use (owner, Alice, 7 editors), and Vic a viewer.
    expect((await req("POST", `/nests/${aliceNest}/collaborators`, { email: vic.email, permission: "read" }, alice)).status).toBe(201);
    const row = await collaborator(aliceNest, vic.email, alice);
    // When: the admin makes Vic an editor.
    const asked = await req("PATCH", `/nests/${aliceNest}/collaborators/${row.id}`, { permission: "write" }, alice);
    // Then: the billing confirm asks viewer → seat; after yes it is saved; 10 seats in use.
    expect(asked.status).toBe(409);
    expect(asked.data.code).toBe("billing_confirm");
    expect(asked.data.changes).toEqual([expect.objectContaining({ from: "viewer", to: "user" })]);
    const saved = await req("PATCH", `/nests/${aliceNest}/collaborators/${row.id}`, { permission: "write" }, alice, true);
    expect(saved.status).toBe(200);
    expect((await collaborator(aliceNest, vic.email, alice)).permission).toBe("write");
    expect(await seats()).toBe(10);
  });

  it("EX-2 an 11th editor on a full Free server is refused 402 plan_limit with the seats message", async () => {
    // Given: 10 of 10 seats (EX-1 took the 10th).
    // When: the server admin makes an 11th person an editor.
    const res = await req("POST", `/nests/${ownerNest}/collaborators`, { email: "eleven@co.com", permission: "write" }, owner, true);
    // Then: refused with the seats message, and nothing is stored.
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users", max: 10 });
    expect(res.data.error).toBe(SEATS_FULL);
    expect(await collaborator(ownerNest, "eleven@co.com", owner)).toBeUndefined();
  });

  it("EX-3 read access on a full server is granted with no billing confirm", async () => {
    // Given: 10 of 10 seats.  When: the admin gives a new person read access, unconfirmed.
    const before = await seats();
    const res = await req("POST", `/nests/${ownerNest}/collaborators`, { email: "reader@co.com", permission: "read" }, owner);
    // Then: allowed, no confirm asked, no seat taken.
    expect(res.status).toBe(201);
    expect((await collaborator(ownerNest, "reader@co.com", owner)).permission).toBe("read");
    expect(await seats()).toBe(before);
  });

  it("EX-5 an editor on one nest can be made a reviewer on another nest on a full server", async () => {
    // Given: Vic is an editor on Alice's nest; the server is full.
    const before = await seats();
    // When: the admin makes Vic a reviewer on the owner's nest.
    const res = await req(
      "POST", `/nests/${ownerNest}/stewards`,
      { scope: "nest", users: [{ email: vic.email, role: "reviewer" }] }, owner, true,
    );
    // Then: allowed, as Vic already holds a seat.
    expect(res.status).toBeLessThan(300);
    const list = await req("GET", `/nests/${ownerNest}/stewards`, undefined, owner);
    expect(list.data.stewards).toEqual(
      expect.arrayContaining([expect.objectContaining({ userEmail: vic.email, role: "reviewer" })]),
    );
    expect(await seats()).toBe(before);
  });

  it("EX-10 on a full server, an access key or agent identity gets write access and takes no seat", async () => {
    // Given: a full server.
    const before = await seats();
    // When: a named system (service identity) gets write access.
    const res = await req("POST", "/systems", { name: "Nightly sync", capability: "write", nest_ids: [ownerNest] }, owner, true);
    // Then: allowed, and no seat is taken.
    expect(res.status).toBe(201);
    const list = await req("GET", `/nests/${ownerNest}/systems`, undefined, owner);
    expect(list.data.systems.map((s: any) => s.name)).toContain("Nightly sync");
    expect(await seats()).toBe(before);
  });

  it("EX-4 a licensed server over its cap only because editors now count keeps reads and writes, allows demotions, and refuses only new seats", async () => {
    // Given: Vic is an editor (EX-1), and a valid Free licence whose cap is below the seats now in use.
    const vicRow = await collaborator(aliceNest, vic.email, alice);
    expect((await req("PATCH", `/nests/${aliceNest}/collaborators/${vicRow.id}`, { permission: "write" }, alice, true)).status).toBe(200);
    entitlement.maxUsers = 8;
    try {
      // When / Then: an existing editor still reads and writes.
      expect((await req("GET", `/nests/${aliceNest}`, undefined, vic)).status).toBe(200);
      const doc = await req("POST", `/nests/${aliceNest}/nodes`, { title: "Still writing", content: "body" }, vic, true);
      expect(doc.status).toBe(201);
      const nodes = await req("GET", `/nests/${aliceNest}/nodes`, undefined, vic);
      expect(JSON.stringify(nodes.data)).toContain("Still writing");
      // A demotion works.
      const row = await collaborator(aliceNest, vic.email, alice);
      expect((await req("PATCH", `/nests/${aliceNest}/collaborators/${row.id}`, { permission: "read" }, alice)).status).toBe(200);
      expect((await collaborator(aliceNest, vic.email, alice)).permission).toBe("read");
      // Only a new seat is refused.
      const grant = await req("POST", `/nests/${ownerNest}/collaborators`, { email: "late@co.com", permission: "write" }, owner, true);
      expect(grant.status).toBe(402);
      expect(grant.data.code).toBe("plan_limit");
      expect(await collaborator(ownerNest, "late@co.com", owner)).toBeUndefined();
    } finally {
      entitlement.maxUsers = 10;
    }
  });
});
