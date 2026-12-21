/**
 * PO-1640: the person who asked for a decision is named by display name.
 *
 * `GET /me/work` review rows carry `requested_by_name` (null when the person
 * set none, so the UI falls back to the email), and the nest review queue's
 * `requestedByName` names people, not only agents.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let quinn: User; // no display name
let nestId: string;

async function submit(u: User, title: string) {
  const c = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}`, status: "draft" }, u.apiKey);
  expect(c.status, JSON.stringify(c.data)).toBe(201);
  const s = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(c.data.node.id)}/submit-review`, { note: "ready" }, u.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Shah");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Ortiz");
  quinn = await registerUser(app, "quinn@fernhill.test", "Quinn");
  await resetAuthRateLimit();
  expect((await jsonRequest(app, "PATCH", "/auth/profile", { name: "" }, quinn.apiKey)).status).toBe(200);
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill Operations" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, priya.apiKey)).status).toBe(200);
  for (const u of [dana, quinn]) {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
  }
  await submit(dana, "Vendor list");
  await submit(quinn, "Refund policy");
});

afterAll(async () => {
  await env.cleanup();
});

describe("PO-1640 /me/work names the requester", () => {
  it("EX-N1 a review row from Dana carries requested_by_name Dana Ortiz", async () => {
    const w = await jsonRequest(app, "GET", "/me/work", undefined, priya.apiKey);
    expect(w.status).toBe(200);
    const row = w.data.items.find((i: { title: string }) => i.title === "Vendor list");
    expect(row).toMatchObject({ requested_by: "dana@fernhill.test", requested_by_name: "Dana Ortiz" });
  });
  it("EX-N2 a requester with no display name: requested_by_name is null", async () => {
    const w = await jsonRequest(app, "GET", "/me/work", undefined, priya.apiKey);
    const row = w.data.items.find((i: { title: string }) => i.title === "Refund policy");
    expect(row).toMatchObject({ requested_by: "quinn@fernhill.test", requested_by_name: null });
  });
  it("EX-N1 the requester's own waiting row is named too", async () => {
    const w = await jsonRequest(app, "GET", "/me/work", undefined, dana.apiKey);
    const row = w.data.waiting.find((i: { title: string }) => i.title === "Vendor list");
    expect(row?.requested_by_name).toBe("Dana Ortiz");
  });
});

describe("PO-1640 the review queue names people", () => {
  it("EX-N3 requestedByName is the person's display name; absent when they set none", async () => {
    const q = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue?status=pending`, undefined, priya.apiKey);
    expect(q.status).toBe(200);
    const by = Object.fromEntries(q.data.requests.map((r: { title: string; requestedByName?: string }) => [r.title, r.requestedByName ?? null]));
    expect(by).toEqual({ "Vendor list": "Dana Ortiz", "Refund policy": null });
  });
});

// po-1794: an agent's submission is named by the agent, never its persona
// address. Seeded as a persona user (is_service) owning a pending request.
describe("po-1794 an agent requester is named", () => {
  const persona = "persona-aa486852-92f5-4c8a-bb38-e8d9cfd62564@agents.invalid";
  beforeAll(async () => {
    const db = (await import("../src/db/client.js")).getDb();
    await db.run("INSERT INTO users (id, email, name, password_hash, is_service) VALUES (?, ?, ?, ?, 1)", ["persona-po1794", persona, "Competitor watch", "!"]);
    await submit(dana, "Globex pricing");
    await db.run(
      "UPDATE review_requests SET requested_by = ? WHERE nest_id = ? AND status = 'pending' AND node_id LIKE '%globex-pricing%'",
      [persona, nestId],
    );
  });

  it("My Work's review row carries the agent's name", async () => {
    const w = await jsonRequest(app, "GET", "/me/work", undefined, priya.apiKey);
    const row = w.data.items.find((i: { title: string }) => i.title === "Globex pricing");
    expect(row).toMatchObject({ requested_by: persona, requested_by_name: "Competitor watch" });
  });

  it("the review queue (Submitted by) carries the agent's name", async () => {
    const q = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue?status=pending`, undefined, priya.apiKey);
    const r = q.data.requests.find((x: { title: string }) => x.title === "Globex pricing");
    expect(r.requestedByName).toBe("Competitor watch");
  });
});
