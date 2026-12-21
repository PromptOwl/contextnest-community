import { describe, it, expect, beforeAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

// Rollup 4 walk-through 2, B-2: Dana, a reviewer on Pricing only, saw
// "Pricing · Publish" in My Work but the pane said "Not waiting for review".
// The pane reads GET /review-queue?node=, and red-team fix R-2 (a document or
// tag steward reaches the nest like a share holder) answered her 404 there.
// The queue now opens to anyone who reaches the nest through a share or a
// document steward row, scoped to what they can decide or asked for
// themselves. The roster stays closed to them (R-2, canSeeRoster).

const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };
let app: any;
let priya: User, alex: User, dana: User, sam: User;
let fern: string, pricing: string, service: string;

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);

beforeAll(async () => {
  setupTestEnv();
  app = await createTestApp("key");
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };
  priya = await reg("priya@fernhill.test", "Priya Raman");
  alex = await reg("alex@fernhill.test", "Alex Ortiz");
  dana = await reg("dana@fernhill.test", "Dana Park");
  sam = await reg("sam@fernhill.test", "Sam Grant");
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  pricing = (await post(priya, `/nests/${fern}/nodes`, { title: "Pricing", content: "# Pricing\n\n40 a month." })).data.node.id;
  service = (await post(priya, `/nests/${fern}/nodes`, { title: "Service Line", content: "# Service Line\n\nOne day." })).data.node.id;
  expect((await post(priya, `/nests/${fern}/collaborators`, { email: alex.email, permission: "write" })).status).toBeLessThan(300);
  const st = await post(priya, `/nests/${fern}/stewards`, { scope: "document", email: dana.email, role: "reviewer", nodePattern: pricing });
  expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);
  const g = await post(priya, `/nests/${fern}/grants`, { target_type: "document", target: service, email: sam.email, role: "read" });
  expect(g.status, JSON.stringify(g.data)).toBe(201);
  for (const [id, body] of [[pricing, "# Pricing\n\n45 a month."], [service, "# Service Line\n\nTwo days."]] as const) {
    const e = await jsonRequest(app, "PATCH", `/nests/${fern}/nodes/${id}`, { content: body }, alex.apiKey);
    expect(e.status, JSON.stringify(e.data)).toBeLessThan(300);
    const s = await post(alex, `/nests/${fern}/nodes/${id}/submit-review`, { note: "new numbers" });
    expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
  }
});

describe("B-2: a document steward's review queue holds what they steward", () => {
  it("B-2 Dana's pane read (?node=Pricing) finds the request, and she can decide it", async () => {
    const r = await get(dana, `/nests/${fern}/review-queue?status=pending&node=${enc(pricing)}`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.requests).toHaveLength(1);
    expect(r.data.requests[0]).toMatchObject({ nodeId: pricing, canReview: true });
  });

  it("B-2 Dana's whole queue lists Pricing only, not Service Line", async () => {
    const r = await get(dana, `/nests/${fern}/review-queue?status=pending`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.requests.map((q: { nodeId: string }) => q.nodeId)).toEqual([pricing]);
    expect(r.data.total).toBe(1);
  });

  it("B-2 Dana's My Work lists Pricing to decide, not Service Line, and counts one", async () => {
    const r = await get(dana, "/me/work");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const reviews = (r.data.items as Array<{ type: string; node_id: string }>).filter((i) => i.type === "review");
    expect(reviews.map((i) => i.node_id)).toEqual([pricing]);
    expect(JSON.stringify(r.data)).not.toContain("Service Line");
    expect(r.data.waiting_on_me_total).toBe(1);
  });

  it("B-2 naming a document she does not steward answers like no request", async () => {
    const r = await get(dana, `/nests/${fern}/review-queue?status=pending&node=${enc(service)}`);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ requests: [], total: 0 });
  });

  it("B-2 a share holder who stewards nothing gets an empty queue, not the nest's", async () => {
    const r = await get(sam, `/nests/${fern}/review-queue?status=pending`);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ requests: [], total: 0 });
  });

  it("B-2 My Work's row Publish (the batch route) decides Pricing for Dana and refuses Service Line", async () => {
    const r = await post(dana, `/nests/${fern}/review-queue/bulk`, { action: "approve", nodeIds: [service] });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    expect(JSON.stringify(r.data)).not.toContain('"ok":true');
    const svc = await get(priya, `/nests/${fern}/nodes/${service}`);
    expect(svc.data.node.status).toBe("pending_review");
  });

  it("B-2 the roster stays closed to Dana (R-2 kept)", async () => {
    expect((await get(dana, `/nests/${fern}/mentionable`)).status).toBe(404);
    expect((await get(dana, `/nests/${fern}/collaborators`)).status).toBe(404);
  });

  it("B-2 a collaborator still sees the nest's whole queue", async () => {
    const r = await get(priya, `/nests/${fern}/review-queue?status=pending`);
    expect(r.status).toBe(200);
    expect(r.data.requests.map((q: { nodeId: string }) => q.nodeId).sort()).toEqual([pricing, service].sort());
  });
});

describe("B-2: the row's Publish works for a document steward", () => {
  it("B-2 Dana publishes Pricing through the batch route", async () => {
    const r = await post(dana, `/nests/${fern}/review-queue/bulk`, { action: "approve", nodeIds: [pricing] });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    const doc = await get(priya, `/nests/${fern}/nodes/${pricing}`);
    expect(doc.data.node.status).toBe("published");
    const q = await get(dana, `/nests/${fern}/review-queue?status=pending`);
    expect(q.data).toMatchObject({ requests: [], total: 0 });
  });
});
