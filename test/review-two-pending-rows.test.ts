/**
 * PO-1686 (red-team finding): two pending review rows on one document.
 *
 * submitForReview refuses a second pending row, but only under an in-process
 * lock: two server instances (Helm replicaCount > 1 on Postgres) or rows from
 * an older build can leave two. Every decision then resolved the newest row
 * and left the other pending for ever, so the document stayed in the queue
 * after it was approved. A decision now closes every other pending row of
 * that document (resolveReview, the one place a review row is resolved).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { v4 as uuid } from "uuid";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import { SUPERSEDED_BY_SYSTEM } from "../src/governance/review-service.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; email: string };
let author: { apiKey: string; email: string };
let nestId: string;

const req = (u: { apiKey: string }, method: string, path: string, body?: Record<string, unknown>) =>
  jsonRequest(app, method, path, body, u.apiKey);

/** A document with two pending rows: the real one, and an older twin. */
async function twoPending(title: string) {
  const nodeId = (await req(owner, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n` })).data.node.id as string;
  await req(author, "PATCH", `/nests/${nestId}/nodes/${nodeId}`, { content: `# ${title}\n\nedited\n` });
  const sub = await req(author, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, { note: "newest" });
  expect(sub.status).toBeLessThan(300);
  const newest = (await getDb().get("SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending'", [nestId, nodeId])) as any;
  const olderId = uuid();
  await getDb().run(
    `INSERT INTO review_requests (id, nest_id, node_id, version, requested_by, request_note, priority, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [olderId, nestId, nodeId, newest.version, author.email, "older", "urgent", "2020-01-01 00:00:00"],
  );
  return { nodeId, newestId: newest.id as string, olderId };
}

const rowsOf = async (nodeId: string) =>
  (await getDb().all("SELECT id, status, resolved_by, resolution_note FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as Array<{
    id: string;
    status: string;
    resolved_by: string | null;
    resolution_note: string | null;
  }>;

const pendingInQueue = async (nodeId: string) =>
  (await req(owner, "GET", `/nests/${nestId}/review-queue?node=${encodeURIComponent(nodeId)}`)).data.requests as Array<{ id: string }>;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@twopending.test", "Owner");
  author = await registerUser(app, "author@twopending.test", "Author");
  nestId = (await req(owner, "POST", "/nests", { name: "Two pending" })).data.nest.id;
  await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: author.email, permission: "write" });
  await req(owner, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true });
}, 60_000);

afterAll(() => env.cleanup());

describe("two pending review rows on one document", () => {
  const decisions: Array<{ name: string; status: string; decide: (nodeId: string) => Promise<{ status: number }> }> = [
    { name: "approve", status: "approved", decide: (id) => req(owner, "POST", `/nests/${nestId}/nodes/${id}/approve`, {}) },
    { name: "bulk approve", status: "approved", decide: (id) => req(owner, "POST", `/nests/${nestId}/review-queue/bulk`, { action: "approve", nodeIds: [id] }) },
    { name: "reject", status: "rejected", decide: (id) => req(owner, "POST", `/nests/${nestId}/nodes/${id}/reject`, { note: "not yet" }) },
    { name: "withdraw", status: "cancelled", decide: (id) => req(author, "POST", `/nests/${nestId}/nodes/${id}/cancel-review`, {}) },
  ];

  it.each(decisions)("$name resolves the newest row and closes the other", async ({ name, status, decide }) => {
    const { nodeId, newestId, olderId } = await twoPending(`Doc for ${name}`);
    // The state the red team proved: the queue holds both rows for one document.
    expect(await pendingInQueue(nodeId)).toHaveLength(2);

    expect((await decide(nodeId)).status).toBeLessThan(300);

    const rows = await rowsOf(nodeId);
    expect(rows.find((r) => r.id === newestId)!.status).toBe(status);
    const older = rows.find((r) => r.id === olderId)!;
    expect(older.status).toBe("cancelled");
    expect(older.resolved_by).toBe(SUPERSEDED_BY_SYSTEM);
    expect(older.resolution_note).toContain(newestId);
    // Nothing of this document is left waiting.
    expect(await pendingInQueue(nodeId)).toHaveLength(0);
  }, 60_000);

  it("a decision on one document leaves another document's pending row alone", async () => {
    const a = await twoPending("Doc A");
    const b = await twoPending("Doc B");
    await req(owner, "POST", `/nests/${nestId}/nodes/${a.nodeId}/approve`, {});
    expect(await pendingInQueue(b.nodeId)).toHaveLength(2);
  }, 60_000);
});
