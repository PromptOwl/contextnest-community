/**
 * Hosted Team: on SHARED_DEPLOYMENT, PromptOwl holds seats and members.
 * Self-hosted servers keep the license-key seat model.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApp, jsonRequest, registerUser, resetAuthRateLimit, setupTestEnv } from "./helpers";

function stubPromptOwl(state: {
  plan: "free" | "team";
  ownerEmail: string;
  seatsAllowed: number;
  members: string[];
}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = (init?.method || "GET").toUpperCase();
      if (method === "POST") {
        const body = JSON.parse(String(init?.body || "{}"));
        const email = String(body.email || "").toLowerCase();
        if (state.members.length >= state.seatsAllowed) {
          return new Response(JSON.stringify({ error: "All Team seats are in use." }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (email && !state.members.includes(email)) state.members.push(email);
      }
      if (method === "DELETE") {
        const body = JSON.parse(String(init?.body || "{}"));
        const email = String(body.email || "").toLowerCase();
        state.members = state.members.filter((m) => m !== email || m === state.ownerEmail);
      }
      const requestedEmail = new URL(url).searchParams.get("email") || state.ownerEmail;
      const ownerEmail = state.plan === "free" ? requestedEmail : state.ownerEmail;
      return new Response(
        JSON.stringify({
          ...(new URL(url).searchParams.get("credits") === "1" && { credits: { included: 500, extra: 200, used: 100, remaining: 600, resetAt: "2027-03-01T00:00:00Z" } }),
          plan: state.plan,
          ownerEmail,
          subscriptionId: state.plan === "team" ? "sub1" : null,
          seatsAllowed: state.seatsAllowed,
          seatsUsed: state.members.length,
          members: state.plan === "free" ? [ownerEmail] : state.members,
          canManage: requestedEmail.toLowerCase() === state.ownerEmail.toLowerCase(),
          active: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
}

describe("hosted subscription", () => {
  let env: ReturnType<typeof setupTestEnv>;

  beforeEach(() => {
    env = setupTestEnv();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    delete process.env.SHARED_DEPLOYMENT;
    delete process.env.OFFICIAL_COMMUNITY_SSO_SECRET;
    delete process.env.PUBLIC_BASE_URL;
    await env.cleanup();
  });

  it("sends the Vercel bypass header and keeps the SSO Authorization to PromptOwl", async () => {
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "sso-secret";
    process.env.PROMPTOWL_BYPASS_SECRET = "bypass-secret";
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ plan: "free", ownerEmail: "a@example.com", members: [], active: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { fetchHostedSubscription } = await import("../src/auth/hosted-subscription.js");
      await fetchHostedSubscription("a@example.com");
      const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
      expect(headers["x-vercel-protection-bypass"]).toBe("bypass-secret");
      expect(headers.Authorization).toBe("Bearer sso-secret");
    } finally {
      delete process.env.PROMPTOWL_BYPASS_SECRET;
    }
  });

  it("hides the hosted subscription API when SHARED_DEPLOYMENT is off", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const r = await jsonRequest(app, "GET", "/hosted-subscription", undefined, user.apiKey);
    expect(r.status).toBe(404);
    const seats = await jsonRequest(app, "POST", "/auth/hosted-seats", { ticket: "invalid" });
    expect(seats.status).toBe(404);
  }, 60_000);

  it("reads the PromptOwl subscription on a shared deployment", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({
      plan: "team",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 6,
      members: ["owner@acme.test"],
    });
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const r = await jsonRequest(app, "GET", "/hosted-subscription", undefined, user.apiKey);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ plan: "team", seatsAllowed: 6, canManage: true });
    expect(r.data.credits).toMatchObject({ included: 500, extra: 200, remaining: 600 });

    // A caller cannot select another account by supplying its email or Team ID.
    const other = await jsonRequest(app, "GET", "/hosted-subscription?email=other@example.org&subscriptionId=other", undefined, user.apiKey);
    expect(other.data.ownerEmail).toBe("owner@acme.test");
    const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("credits=1"));
    expect(new URL(String(calls.at(-1)?.[0])).searchParams.get("email")).toBe("owner@acme.test");
  });

  it("creates the Hosted Team from the subscription on login", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({
      plan: "team",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 6,
      members: ["owner@acme.test", "member@acme.test"],
    });
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const teams = await jsonRequest(app, "GET", "/teams", undefined, user.apiKey);
    expect(teams.status).toBe(200);
    const hosted = (teams.data.teams || []).find((t: any) => t.name === "Hosted Team");
    expect(hosted).toBeTruthy();
    expect((hosted.members || []).map((m: any) => m.email).sort()).toEqual([
      "member@acme.test",
      "owner@acme.test",
    ]);
  });

  it("adds a Team member up to the paid seat count", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    const state = {
      plan: "team" as const,
      ownerEmail: "owner@acme.test",
      seatsAllowed: 2,
      members: ["owner@acme.test"],
    };
    stubPromptOwl(state);
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const added = await jsonRequest(
      app,
      "POST",
      "/hosted-subscription/members",
      { email: "member@acme.test" },
      user.apiKey,
    );
    expect(added.status).toBe(200);
    expect(added.data.members).toEqual(["owner@acme.test", "member@acme.test"]);
    const refused = await jsonRequest(
      app,
      "POST",
      "/hosted-subscription/members",
      { email: "extra@acme.test" },
      user.apiKey,
    );
    expect(refused.status).toBe(402);
  });

  it("allows only one concurrent Hosted Team member add for the final seat", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    const state = {
      plan: "team" as const,
      ownerEmail: "owner@acme.test",
      seatsAllowed: 2,
      members: ["owner@acme.test"],
    };
    stubPromptOwl(state);
    const app = await createTestApp("key");
    const owner = await registerUser(app, state.ownerEmail);
    const results = await Promise.all([
      jsonRequest(app, "POST", "/hosted-subscription/members", { email: "one@acme.test" }, owner.apiKey),
      jsonRequest(app, "POST", "/hosted-subscription/members", { email: "two@acme.test" }, owner.apiKey),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 402]);
    expect(state.members).toHaveLength(2);
    expect(new Set(state.members).size).toBe(2);
  });

  it("does not allow a Hosted Team member to add subscription members", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    const state = {
      plan: "team" as const,
      ownerEmail: "owner@acme.test",
      seatsAllowed: 3,
      members: ["owner@acme.test", "member@acme.test"],
    };
    stubPromptOwl(state);
    const app = await createTestApp("key");
    const member = await registerUser(app, "member@acme.test");
    const refused = await jsonRequest(
      app,
      "POST",
      "/hosted-subscription/members",
      { email: "new@acme.test" },
      member.apiKey,
    );
    expect(refused.status).toBe(400);
    expect(refused.data.error).toMatch(/owner/i);
    expect(state.members).not.toContain("new@acme.test");
  });

  it("offers Team membership before billing confirmation and grants Nest access after the owner adds them", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({
      plan: "team",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 6,
      members: ["owner@acme.test", "member@acme.test"],
    });
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Team nest" }, user.apiKey);
    expect(nest.status).toBe(201);
    const nestId = nest.data.nest?.id || nest.data.id;
    const pending = await app.request(`/nests/${nestId}/collaborators`, {
      method: "POST",
      headers: { Authorization: `Bearer ${user.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "stranger@acme.test", permission: "write" }),
    });
    expect(pending.status).toBe(409);
    expect(await pending.json()).toMatchObject({ code: "team_membership_required", canManageSubscription: true });
    const stranger = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: "stranger@acme.test", permission: "write" },
      user.apiKey,
    );
    expect(stranger.status).toBe(409);
    expect(stranger.data.canManageSubscription).toBe(true);
    expect(stranger.data.error).toContain("Subscription page");
    expect(stranger.data.error).not.toContain("all are in use");
    const added = await jsonRequest(app, "POST", "/hosted-subscription/members", { email: "stranger@acme.test" }, user.apiKey);
    expect(added.data.seatsUsed).toBe(3);
    const invited = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`,
      { email: "stranger@acme.test", permission: "write" }, user.apiKey);
    expect(invited.status).toBe(201);
    expect((await jsonRequest(app, "GET", "/hosted-subscription", undefined, user.apiKey)).data.seatsUsed).toBe(3);
    const member = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: "member@acme.test", permission: "write" },
      user.apiKey,
    );
    expect(member.status).toBe(201);
  });

  it("shares a nest with the Hosted Team", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({
      plan: "team",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 6,
      members: ["owner@acme.test", "member@acme.test"],
    });
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Shared nest" }, user.apiKey);
    const nestId = nest.data.nest?.id || nest.data.id;
    const teams = await jsonRequest(app, "GET", "/teams", undefined, user.apiKey);
    const hosted = (teams.data.teams || []).find((t: any) => t.name === "Hosted Team");
    expect(hosted?.id).toBeTruthy();
    const shared = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/teams`,
      { team_id: hosted.id },
      user.apiKey,
    );
    expect(shared.status).toBe(201);
  });

  it("counts the owner and each eligible person once across the owner's Nests", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    process.env.PUBLIC_BASE_URL = "https://community.test";
    stubPromptOwl({
      plan: "free",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 10,
      members: ["owner@acme.test"],
    });
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@acme.test");
    const other = await registerUser(app, "other@acme.test");
    for (const [key, name] of [[owner.apiKey, "One"], [owner.apiKey, "Two"], [other.apiKey, "Other"]]) {
      const nest = await jsonRequest(app, "POST", "/nests", { name }, key);
      const id = nest.data.nest?.id || nest.data.id;
      const email = key === owner.apiKey ? "reader@acme.test" : "unrelated@acme.test";
      const added = await jsonRequest(app, "POST", `/nests/${id}/collaborators`, { email, permission: "read" }, key);
      expect(added.status).toBe(201);
    }
    const sub = await jsonRequest(app, "GET", "/hosted-subscription", undefined, owner.apiKey);
    expect(sub.data).toMatchObject({ seatsUsed: 2, seatsAllowed: 10, members: ["owner@acme.test"] });
    const usage = await jsonRequest(app, "GET", "/hosted-subscription/usage", undefined, owner.apiKey);
    expect(usage.data).toMatchObject({ seats_used: 2, seats_allowed: 10 });
    expect(usage.data).not.toHaveProperty("credits_used");
    // PromptOwl requests the same total, including overlapping Nest and roster access.
    const check = (scope: string, options: { aud?: string; exp?: number; secret?: string; changeId?: string } = {}) => {
      const claims = {
        sub: owner.email,
        aud: options.aud ?? (process.env.PUBLIC_BASE_URL || "https://community.test").replace(/\/$/, ""),
        scope,
        exp: options.exp ?? Math.floor(Date.now() / 1000) + 60,
        members: [owner.email, "READER@acme.test", "paid@acme.test"],
        changeId: options.changeId,
      };
      const payload = [{ alg: "HS256" }, claims].map(v => Buffer.from(JSON.stringify(v)).toString("base64url")).join(".");
      const signature = createHmac("sha256", options.secret ?? "hosted-secret").update(payload).digest("base64url");
      return jsonRequest(app, "POST", "/auth/hosted-seats", { ticket: `${payload}.${signature}` });
    };
    expect((await check("mcp")).status).toBe(401);
    expect((await check("hosted-seats", { aud: "https://other.test" })).status).toBe(401);
    expect((await check("hosted-seats", { secret: "wrong-secret" })).status).toBe(401);
    expect((await check("hosted-seats", { exp: Math.floor(Date.now() / 1000) + 600 })).status).toBe(401);
    expect((await check("hosted-seats")).data).toEqual({ seatsUsed: 3 });
    const { withSeatLock, takeSeatLock } = await import("../src/auth/seats.js");
    let verification!: ReturnType<typeof check>;
    await withSeatLock(async () => {
      await takeSeatLock();
      verification = check("hosted-seats", { changeId: "reduce-1" });
      const first = await Promise.race([
        verification.then(() => "verified"),
        new Promise(resolve => setTimeout(() => resolve("waiting"), 40)),
      ]);
      expect(first).toBe("waiting");
    });
    expect((await verification).data).toEqual({ seatsUsed: 3, verifiedChangeId: "reduce-1" });
  });

  it("does not count service identities toward Hosted Team seats", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({
      plan: "free",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 10,
      members: ["owner@acme.test"],
    });
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@acme.test");
    const service = await registerUser(app, "service@agents.invalid");
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE users SET is_service = 1 WHERE id = ?", [service.userId]);
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Service seat check" }, owner.apiKey);
    const nestId = nest.data.nest?.id || nest.data.id;
    for (let i = 1; i <= 9; i++) {
      await resetAuthRateLimit();
      const added = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/collaborators`,
        { email: `person${i}@acme.test`, permission: "write" },
        owner.apiKey,
      );
      expect(added.status).toBe(201);
    }
    await resetAuthRateLimit();
    const addedService = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: service.email, permission: "write" },
      owner.apiKey,
    );
    expect(addedService.status).toBe(201);
    const subscription = await jsonRequest(app, "GET", "/hosted-subscription", undefined, owner.apiKey);
    expect(subscription.data.seatsUsed).toBe(10);
  });

  it("counts custom Team members before sharing and releases only their last seat", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    const members = ["owner@acme.test", "paid@acme.test"];
    stubPromptOwl({ plan: "team", ownerEmail: members[0], seatsAllowed: 3, members });
    const app = await createTestApp("key");
    const { apiKey } = await registerUser(app, members[0]);
    const post = (path: string, body: object) => jsonRequest(app, "POST", path, body, apiKey);
    const subscription = async () => (await jsonRequest(app, "GET", "/hosted-subscription", undefined, apiKey)).data;
    const first = (await post("/teams", { name: "abc" })).data.team;
    const second = (await post("/teams", { name: "Second" })).data.team;
    expect((await subscription()).seatsUsed).toBe(2);
    const add = (id: string, email: string) => post(`/teams/${id}/members`, { email, role: "editor" });
    const pending = await app.request(`/teams/${first.id}/members`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "new@acme.test", role: "viewer" }),
    });
    expect(pending.status).toBe(409);
    expect(await pending.json()).toMatchObject({ code: "team_membership_required", canManageSubscription: true });
    expect((await subscription()).seatsUsed).toBe(2);
    expect((await post("/hosted-subscription/members", { email: "new@acme.test" })).status).toBe(200);
    const added = await add(first.id, "new@acme.test");
    expect(added.status).toBe(201);
    expect(await subscription()).toMatchObject({ seatsUsed: 3, members: ["owner@acme.test", "paid@acme.test", "new@acme.test"] });
    const usage = await jsonRequest(app, "GET", "/hosted-subscription/usage", undefined, apiKey);
    expect(usage.data.seats_used).toBe(3);
    expect((await add(second.id, "NEW@acme.test")).status).toBe(201);
    expect((await add(second.id, "extra@acme.test")).status).toBe(402);
    const removed = await jsonRequest(app, "DELETE", "/hosted-subscription/members", { email: "new@acme.test" }, apiKey);
    expect(removed.data.seatsUsed).toBe(3);
    const nest = (await post("/nests", { name: "Private" })).data.nest;
    expect((await post(`/nests/${nest.id}/teams`, { team_id: first.id })).status).toBe(201);
    expect((await subscription()).seatsUsed).toBe(3);
    const remove = (id: string) => jsonRequest(app, "DELETE",
      `/teams/${id}/members/${added.data.team.members[0].userId}`, undefined, apiKey);
    await remove(first.id);
    expect((await subscription()).seatsUsed).toBe(3);
    await remove(second.id);
    expect((await subscription()).seatsUsed).toBe(2);
  });

  it("checks a whole shared Team, counting only people who need another seat", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({ plan: "free", ownerEmail: "owner@acme.test", seatsAllowed: 10, members: ["owner@acme.test"] });
    const app = await createTestApp("key");
    const { apiKey } = await registerUser(app, "owner@acme.test");
    const post = (path: string, body: object) => jsonRequest(app, "POST", path, body, apiKey);
    const nest = (await post("/nests", { name: "Shared" })).data.nest;
    // A different account owns these groups, so they count here only once shared.
    const other = await registerUser(app, "group-owner@acme.test");
    const group = (path: string, body: object) => jsonRequest(app, "POST", path, body, other.apiKey);
    const team = (await group("/teams", { name: "Readers" })).data.team;
    await group(`/teams/${team.id}/members`, { email: "owner@acme.test", role: "editor" });
    for (const email of ["person1@acme.test", "new1@acme.test", "new2@acme.test"]) {
      expect((await group(`/teams/${team.id}/members`, { email, role: "viewer" })).status).toBe(201);
    }
    for (let i = 1; i <= 8; i++) {
      const added = await post(`/nests/${nest.id}/collaborators`, { email: `person${i}@acme.test`, permission: "read" });
      expect(added.status).toBe(201);
    }
    const used = async () => (await jsonRequest(app, "GET", "/hosted-subscription", undefined, apiKey)).data.seatsUsed;
    const share = () => post(`/nests/${nest.id}/teams`, { team_id: team.id });
    expect((await share()).status).toBe(402);
    expect(await used()).toBe(9);
    const roster = (await jsonRequest(app, "GET", `/teams/${team.id}`, undefined, apiKey)).data.team.members;
    const extra = roster.find((m: { email: string }) => m.email === "new2@acme.test");
    await jsonRequest(app, "DELETE", `/teams/${team.id}/members/${extra.userId}`, undefined, other.apiKey);
    expect((await share()).status).toBe(201);
    expect(await used()).toBe(10);
    expect((await post(`/teams/${team.id}/members`, { email: "extra@acme.test", role: "viewer" })).status).toBe(402);
    const open = (await post("/nests", { name: "Public" })).data.nest;
    const published = await jsonRequest(app, "PATCH", `/nests/${open.id}/visibility`,
      { visibility: "public", acknowledge_public: true }, apiKey);
    expect(published.status).toBe(200);
    const editors = (await group("/teams", { name: "Public editors" })).data.team;
    await group(`/teams/${editors.id}/members`, { email: "owner@acme.test", role: "editor" });
    await group(`/teams/${editors.id}/members`, { email: "viewer@acme.test", role: "viewer" });
    expect((await post(`/nests/${open.id}/teams`, { team_id: editors.id })).status).toBe(201);
    expect(await used()).toBe(10);
    expect((await post(`/teams/${editors.id}/members`, { email: "writer@acme.test", role: "editor" })).status).toBe(402);
  });

  it("keeps direct seats through upgrade without granting additional roster access", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    const state = { plan: "free" as "free" | "team", ownerEmail: "owner@acme.test", seatsAllowed: 10, members: ["owner@acme.test"] };
    stubPromptOwl(state);
    const app = await createTestApp("key");
    const { apiKey } = await registerUser(app, state.ownerEmail);
    const nest = (await jsonRequest(app, "POST", "/nests", { name: "Upgraded" }, apiKey)).data.nest;
    const direct = await jsonRequest(app, "POST", `/nests/${nest.id}/collaborators`,
      { email: "reader@acme.test", permission: "read" }, apiKey);
    expect(direct.status).toBe(201);
    state.plan = "team";
    state.seatsAllowed = 2;
    const sub = await jsonRequest(app, "GET", "/hosted-subscription", undefined, apiKey);
    expect(sub.data).toMatchObject({ seatsUsed: 2, members: [state.ownerEmail] });
    const add = (email: string) => jsonRequest(app, "POST", "/hosted-subscription/members", { email }, apiKey);
    expect((await add("extra@acme.test")).status).toBe(402);
    const added = await add("reader@acme.test");
    expect(added.data).toMatchObject({ seatsUsed: 2, members: [state.ownerEmail, "reader@acme.test"] });
    const removed = await jsonRequest(app, "DELETE", "/hosted-subscription/members", { email: "reader@acme.test" }, apiKey);
    expect(removed.data).toMatchObject({ seatsUsed: 2, members: [state.ownerEmail] });
  });

  it("allows only one concurrent direct invitation for the last hosted Free seat", async () => {
    process.env.SHARED_DEPLOYMENT = "true";
    process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
    stubPromptOwl({
      plan: "free",
      ownerEmail: "owner@acme.test",
      seatsAllowed: 10,
      members: ["owner@acme.test"],
    });
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Free nest" }, user.apiKey);
    const nestId = nest.data.nest?.id || nest.data.id;
    for (let i = 1; i <= 8; i++) {
      const r = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/collaborators`,
        { email: `free${i}@acme.test`, permission: "write" },
        user.apiKey,
      );
      expect(r.status).toBe(201);
    }
    const invites = await Promise.all(["final", "extra"].map((name) =>
      jsonRequest(app, "POST", `/nests/${nestId}/collaborators`,
        { email: `${name}@acme.test`, permission: "write" }, user.apiKey),
    ));
    expect(invites.map((r) => r.status).sort()).toEqual([201, 402]);
    const sub = await jsonRequest(app, "GET", "/hosted-subscription", undefined, user.apiKey);
    expect(sub.data.seatsUsed).toBe(10);
  });

  it("leaves self-hosted collaborator grants on the license-key seat model", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Self nest" }, user.apiKey);
    const nestId = nest.data.nest?.id || nest.data.id;
    const added = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: "peer@acme.test", permission: "write" },
      user.apiKey,
    );
    expect(added.status).toBe(201);
  });
});
