/**
 * Hosted Team: on SHARED_DEPLOYMENT, PromptOwl holds seats and members.
 * Self-hosted servers keep the license-key seat model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApp, jsonRequest, registerUser, setupTestEnv } from "./helpers";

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
      return new Response(
        JSON.stringify({
          plan: state.plan,
          ownerEmail: state.ownerEmail,
          subscriptionId: state.plan === "team" ? "sub1" : null,
          seatsAllowed: state.seatsAllowed,
          seatsUsed: state.members.length,
          members: state.members,
          canManage: true,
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
    await env.cleanup();
  });

  it("hides the hosted subscription API when SHARED_DEPLOYMENT is off", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "owner@acme.test");
    const r = await jsonRequest(app, "GET", "/hosted-subscription", undefined, user.apiKey);
    expect(r.status).toBe(404);
  });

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
    expect(refused.status).toBe(400);
  });

  it("refuses a billed grant for a person who is not on the Team", async () => {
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

  it("refuses the 11th billed user on a hosted Free account", async () => {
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
    for (let i = 1; i <= 9; i++) {
      const r = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/collaborators`,
        { email: `free${i}@acme.test`, permission: "write" },
        user.apiKey,
      );
      expect(r.status).toBe(201);
    }
    const eleventh = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: "free10@acme.test", permission: "write" },
      user.apiKey,
    );
    expect(eleventh.status).toBe(402);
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
