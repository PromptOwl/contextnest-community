/**
 * PO-2197: lock Phase 1 seat rules that already work.
 * These tests pin behavior. They are not a new billing model.
 * Out of scope: hosted people who enter only through a shared Team.
 */
import { readFileSync } from "fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApp, jsonRequest, registerUser, resetAuthRateLimit, setupTestEnv } from "./helpers";

const FREE_SEATS = 10;

function stubHosted(state: {
  plan: "free" | "team";
  active: boolean;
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
        if (state.plan === "team" && state.active && state.members.length >= state.seatsAllowed) {
          return new Response(JSON.stringify({ error: "All Team seats are in use." }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (email && !state.members.includes(email)) state.members.push(email);
      }
      return new Response(
        JSON.stringify({
          plan: state.plan,
          ownerEmail: state.ownerEmail,
          subscriptionId: state.plan === "team" && state.active ? "sub_po2197" : null,
          seatsAllowed: state.seatsAllowed,
          seatsUsed: state.members.length,
          members: state.members,
          canManage: true,
          active: state.active,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
}

async function hostedApp() {
  process.env.SHARED_DEPLOYMENT = "true";
  process.env.OFFICIAL_COMMUNITY_SSO_SECRET = "hosted-secret";
  const app = await createTestApp("key");
  const owner = await registerUser(app, "owner@acme.test");
  return { app, owner };
}

async function privateNest(app: any, apiKey: string, name: string) {
  const nest = await jsonRequest(app, "POST", "/nests", { name }, apiKey);
  expect(nest.status).toBe(201);
  return (nest.data.nest?.id || nest.data.id) as string;
}

async function invite(
  app: any,
  apiKey: string,
  nestId: string,
  email: string,
  permission: "read" | "write",
) {
  return jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission }, apiKey);
}

describe("PO-2197 lock Phase 1 seat rules", () => {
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

  it("EX-1 a free hosted owner may invite a 10th person to a private Nest", async () => {
    stubHosted({
      plan: "free",
      active: false,
      ownerEmail: "owner@acme.test",
      seatsAllowed: FREE_SEATS,
      members: ["owner@acme.test"],
    });
    const { app, owner } = await hostedApp();
    const nestId = await privateNest(app, owner.apiKey, "Private");
    for (let i = 1; i <= 8; i++) {
      await resetAuthRateLimit();
      const added = await invite(app, owner.apiKey, nestId, `seat${i}@acme.test`, "write");
      expect(added.status).toBe(201);
    }
    await resetAuthRateLimit();
    const tenth = await invite(app, owner.apiKey, nestId, "seat9@acme.test", "write");
    expect(tenth.status).toBe(201);
    const roster = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
    expect(roster.status).toBe(200);
    const emails = (roster.data.collaborators ?? roster.data).map((c: { email: string }) => c.email);
    expect(emails).toContain("seat9@acme.test");
  });

  it("EX-2 an 11th new person is blocked and people already in keep access", async () => {
    stubHosted({
      plan: "free",
      active: false,
      ownerEmail: "owner@acme.test",
      seatsAllowed: FREE_SEATS,
      members: ["owner@acme.test"],
    });
    const { app, owner } = await hostedApp();
    const nestId = await privateNest(app, owner.apiKey, "Full");
    for (let i = 1; i <= 9; i++) {
      await resetAuthRateLimit();
      expect((await invite(app, owner.apiKey, nestId, `kept${i}@acme.test`, "write")).status).toBe(201);
    }
    await resetAuthRateLimit();
    const blocked = await invite(app, owner.apiKey, nestId, "eleventh@acme.test", "write");
    expect(blocked.status).toBe(402);
    const kept = await registerUser(app, "kept1@acme.test");
    const stillIn = await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, kept.apiKey);
    expect(stillIn.status).toBe(200);
    const roster = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
    const emails = (roster.data.collaborators ?? roster.data).map((c: { email: string }) => c.email);
    expect(emails).not.toContain("eleventh@acme.test");
  });

  it("EX-3 adding a person who already has access does not take another seat", async () => {
    stubHosted({
      plan: "free",
      active: false,
      ownerEmail: "owner@acme.test",
      seatsAllowed: FREE_SEATS,
      members: ["owner@acme.test"],
    });
    const { app, owner } = await hostedApp();
    const first = await privateNest(app, owner.apiKey, "One");
    for (let i = 1; i <= 8; i++) {
      await resetAuthRateLimit();
      expect((await invite(app, owner.apiKey, first, `dup${i}@acme.test`, "write")).status).toBe(201);
    }
    await resetAuthRateLimit();
    expect((await invite(app, owner.apiKey, first, "same@acme.test", "write")).status).toBe(201);
    const second = await privateNest(app, owner.apiKey, "Two");
    const again = await invite(app, owner.apiKey, second, "same@acme.test", "write");
    expect(again.status).toBe(201);
    const roster = await jsonRequest(app, "GET", `/nests/${second}/collaborators`, undefined, owner.apiKey);
    const emails = (roster.data.collaborators ?? roster.data).map((c: { email: string }) => c.email);
    expect(emails).toContain("same@acme.test");
  });

  it("EX-4 an anonymous visitor on a public Nest takes no seat", async () => {
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@acme.test");
    const nestId = await privateNest(app, owner.apiKey, "Open");
    const doc = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Hello", content: "World" },
      owner.apiKey,
    );
    expect(doc.status).toBe(201);
    const opened = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/visibility`,
      { visibility: "public", acknowledge_public: true },
      owner.apiKey,
    );
    expect(opened.status).toBe(200);
    const anon = await jsonRequest(app, "GET", `/nests/${nestId}`);
    expect(anon.status).toBe(200);
    const { countBilled } = await import("../src/auth/seats.js");
    expect((await countBilled()).users).toBe(1);
  });

  it("EX-5 a named viewer on a public Nest takes no seat", async () => {
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@acme.test");
    const nestId = await privateNest(app, owner.apiKey, "Public named");
    const opened = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/visibility`,
      { visibility: "public", acknowledge_public: true },
      owner.apiKey,
    );
    expect(opened.status).toBe(200);
    await resetAuthRateLimit();
    const added = await invite(app, owner.apiKey, nestId, "viewer@acme.test", "read");
    expect(added.status).toBe(201);
    const { countBilled } = await import("../src/auth/seats.js");
    expect((await countBilled()).users).toBe(1);
  });

  it("EX-6 a viewer on a private Nest takes one seat", async () => {
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@acme.test");
    const nestId = await privateNest(app, owner.apiKey, "Private viewer");
    const { countBilled } = await import("../src/auth/seats.js");
    const before = (await countBilled()).users;
    await resetAuthRateLimit();
    const added = await invite(app, owner.apiKey, nestId, "private-viewer@acme.test", "read");
    expect(added.status).toBe(201);
    expect((await countBilled()).users).toBe(before + 1);
  });

  it("EX-7 one person on two Teams is one seat on a self-hosted server", async () => {
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@acme.test");
    const a = await privateNest(app, owner.apiKey, "Team A");
    const b = await privateNest(app, owner.apiKey, "Team B");
    await resetAuthRateLimit();
    expect((await invite(app, owner.apiKey, a, "once@acme.test", "write")).status).toBe(201);
    expect((await invite(app, owner.apiKey, b, "once@acme.test", "write")).status).toBe(201);
    const { countBilled } = await import("../src/auth/seats.js");
    expect((await countBilled()).users).toBe(2);
  });

  it("EX-8 a cancelled Team stays active until the paid period ends", async () => {
    const { teamPlanActive } = await import("../../TheOwl/lib/community-license/teamCheckout.ts");
    const stillPaid = teamPlanActive({
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: "sub_cancelled",
    });
    expect(stillPaid).toBe(true);
    const ended = teamPlanActive({
      expiresAt: new Date(Date.now() - 60 * 1000),
      stripeSubscriptionId: "sub_cancelled",
    });
    expect(ended).toBe(false);
  });

  it("EX-9 after the paid period ends, a person past 10 is blocked", async () => {
    stubHosted({
      plan: "team",
      active: false,
      ownerEmail: "owner@acme.test",
      seatsAllowed: 30,
      members: ["owner@acme.test"],
    });
    const { app, owner } = await hostedApp();
    const nestId = await privateNest(app, owner.apiKey, "Lapsed");
    for (let i = 1; i <= 9; i++) {
      await resetAuthRateLimit();
      expect((await invite(app, owner.apiKey, nestId, `past${i}@acme.test`, "write")).status).toBe(201);
    }
    await resetAuthRateLimit();
    const blocked = await invite(app, owner.apiKey, nestId, "past10@acme.test", "write");
    expect(blocked.status).toBe(402);
  });

  it("EX-10 this ticket adds no credit gate on the seat path", () => {
    const seats = readFileSync("src/auth/seats.ts", "utf8");
    const hosted = readFileSync("src/auth/hosted-subscription.ts", "utf8");
    expect(seats).not.toMatch(/ai_paused|creditsRemaining|credit gate/i);
    expect(hosted).not.toMatch(/ai_paused|creditsRemaining|credit gate/i);
  });
});
