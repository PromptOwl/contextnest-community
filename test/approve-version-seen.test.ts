/**
 * PO-1736: approve publishes the version the reviewer was shown.
 *
 * Red-team proof: the reviewer read v1, the author saved v2 while the pane was
 * open, Approve published v2 unseen. Approve, bulk approve and MCP
 * context_approve now carry the version the reviewer was shown and are refused
 * (409 / a failed item / "Cannot approve") when the document has moved on.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; email: string };
let author: { apiKey: string; email: string };
let reader: { apiKey: string; email: string };
let nestId: string;

const req = (u: { apiKey: string }, method: string, path: string, body?: Record<string, unknown>) =>
  jsonRequest(app, method, path, body, u.apiKey);

async function mcpApprove(u: { apiKey: string }, args: Record<string, unknown>): Promise<string> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_approve", arguments: args } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  const body = JSON.parse(line ? line.slice("data: ".length) : text);
  return String(body?.result?.content?.[0]?.text ?? JSON.stringify(body));
}

/** The author writes a document and sends it for review. Returns the version the reviewer is shown. */
async function inReview(title: string) {
  const nodeId = (await req(author, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n\nfirst\n` })).data.node.id as string;
  const sub = await req(author, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, { note: "please" });
  expect(sub.status).toBeLessThan(300);
  return { nodeId, shown: await shownVersion(nodeId) };
}

/** What a reviewer's screen holds: the pending request's version, which is the open document's version. */
async function shownVersion(nodeId: string): Promise<number> {
  const queue = (await req(owner, "GET", `/nests/${nestId}/review-queue`)).data.requests as Array<{ nodeId: string; version: number }>;
  const node = (await req(owner, "GET", `/nests/${nestId}/nodes/${nodeId}`)).data.node;
  const row = queue.find((r) => r.nodeId === nodeId)!;
  expect(node.version).toBe(row.version);
  return row.version;
}

const authorSaves = async (nodeId: string, text: string) => {
  const r = await req(author, "PATCH", `/nests/${nestId}/nodes/${nodeId}`, { content: `# Doc\n\n${text}\n` });
  expect(r.status).toBe(200);
};

const publishedText = async (nodeId: string): Promise<string | null> => {
  const { data } = await req(owner, "GET", `/nests/${nestId}/nodes/${nodeId}/versions`);
  if (data.approvedVersion == null) return null;
  const v = await req(owner, "GET", `/nests/${nestId}/nodes/${nodeId}/versions/${data.approvedVersion}`);
  return JSON.stringify(v.data);
};

const stillPending = async (nodeId: string) =>
  ((await req(owner, "GET", `/nests/${nestId}/review-queue`)).data.requests as Array<{ nodeId: string }>).some((r) => r.nodeId === nodeId);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@seen.test", "Owner");
  author = await registerUser(app, "author@seen.test", "Author");
  reader = await registerUser(app, "reader@seen.test", "Reader");
  nestId = (await req(owner, "POST", "/nests", { name: "Seen" })).data.nest.id;
  await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: author.email, permission: "write" });
  await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: reader.email, permission: "read" });
  await req(owner, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true });
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1736 approve publishes what the reviewer saw", () => {
  it("EX-1/EX-2: the author saves after the reviewer opened it: 409, nothing published; approving the new version works", async () => {
    const { nodeId, shown } = await inReview("Pricing");
    await authorSaves(nodeId, "second, unseen by the reviewer");

    const stale = await req(owner, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, { baseVersion: shown });
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe("version_changed");
    expect(stale.data.error).toMatch(/changed since you opened it/);
    expect(stale.data.current_version).toBeGreaterThan(shown);
    expect(await publishedText(nodeId)).toBeNull();
    expect(await stillPending(nodeId)).toBe(true);

    // The pane reloads, shows the new version, and the reviewer approves that.
    const now = await shownVersion(nodeId);
    expect(now).toBe(stale.data.current_version);
    const ok = await req(owner, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, { baseVersion: now });
    expect(ok.status).toBe(200);
    expect(ok.data.review.status).toBe("approved");
    expect(await publishedText(nodeId)).toContain("second, unseen by the reviewer");
  });

  it("EX-3: nothing changed: approving the version shown works as before", async () => {
    const { nodeId, shown } = await inReview("Roadmap");
    const ok = await req(owner, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, { baseVersion: shown });
    expect(ok.status).toBe(200);
    expect(ok.data.review.version).toBe(shown);
  });

  it("a call with no version keeps today's behaviour and names the version it approved", async () => {
    const { nodeId } = await inReview("Legacy client");
    await authorSaves(nodeId, "second");
    const current = await shownVersion(nodeId);
    const ok = await req(owner, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {});
    expect(ok.status).toBe(200);
    // The answer says which version was approved: the author's latest.
    expect(ok.data.review.version).toBe(current);
    expect(await publishedText(nodeId)).toContain("second");
  });

  it("EX-4: bulk approve fails only the document that changed", async () => {
    const a = await inReview("Bulk A");
    const b = await inReview("Bulk B");
    const c = await inReview("Bulk C");
    await authorSaves(b.nodeId, "changed after the list loaded");
    const res = await req(owner, "POST", `/nests/${nestId}/review-queue/bulk`, {
      action: "approve",
      nodeIds: [a.nodeId, b.nodeId, c.nodeId],
      baseVersions: { [a.nodeId]: a.shown, [b.nodeId]: b.shown, [c.nodeId]: c.shown },
    });
    expect(res.status).toBe(200);
    expect(res.data.succeeded).toBe(2);
    expect(res.data.failed).toBe(1);
    const failed = res.data.results.find((r: any) => !r.ok);
    expect(failed.nodeId).toBe(b.nodeId);
    expect(failed.error).toMatch(/changed since you opened it/);
    expect(await stillPending(b.nodeId)).toBe(true);
    expect(await publishedText(b.nodeId)).toBeNull();
    expect(await stillPending(a.nodeId)).toBe(false);
  });

  // Red team R2-F5: a baseVersions key written URL-encoded is the same
  // document, not a missing key that skips the check.
  it("bulk: a URL-encoded baseVersions key still checks the version", async () => {
    const d = await inReview("Bulk encoded");
    await authorSaves(d.nodeId, "changed after the list loaded");
    const res = await req(owner, "POST", `/nests/${nestId}/review-queue/bulk`, {
      action: "approve",
      nodeIds: [encodeURIComponent(d.nodeId)],
      baseVersions: { [encodeURIComponent(d.nodeId)]: d.shown },
    });
    expect(res.data.succeeded).toBe(0);
    expect(res.data.results[0].error).toMatch(/changed since you opened it/);
    expect(await stillPending(d.nodeId)).toBe(true);
  });

  it("EX-5/EX-6: MCP context_approve checks base_version, and without one names the version it approved", async () => {
    const { nodeId, shown } = await inReview("Agent reviewed");
    await authorSaves(nodeId, "moved on");
    const refused = await mcpApprove(owner, { title: "Agent reviewed", base_version: shown });
    expect(refused).toMatch(/^Cannot approve: This document changed since you opened it/);
    expect(await stillPending(nodeId)).toBe(true);
    expect(await publishedText(nodeId)).toBeNull();

    const current = await shownVersion(nodeId);
    const ok = await mcpApprove(owner, { title: "Agent reviewed" });
    expect(ok).toContain(`Approved "Agent reviewed" v${current}`);
  });

  it("EX-7: a caller who may not approve gets the permission refusal, with no version detail", async () => {
    const { nodeId, shown } = await inReview("Not yours");
    await authorSaves(nodeId, "moved on");
    const res = await req(reader, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, { baseVersion: shown });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.data)).not.toMatch(/changed since|current_version|version_changed/);
  });

  it("a version that is not an integer is a 400", async () => {
    const { nodeId } = await inReview("Bad input");
    expect((await req(owner, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, { baseVersion: "1" as any })).status).toBe(400);
    expect((await req(owner, "POST", `/nests/${nestId}/review-queue/bulk`, { action: "approve", nodeIds: [nodeId], baseVersions: { [nodeId]: 1.5 } })).status).toBe(400);
    // An array is not a map of id to version (review finding on #754).
    expect((await req(owner, "POST", `/nests/${nestId}/review-queue/bulk`, { action: "approve", nodeIds: [nodeId], baseVersions: [1] as any })).status).toBe(400);
    // MCP: bad input, not "the document changed since you opened it".
    const mcp = await mcpApprove(owner, { title: "Bad input", base_version: 1.5 });
    expect(mcp).toContain("base_version must be the integer version you read");
    expect(mcp).not.toContain("changed since you opened it");
    // Nothing was approved by the refused calls.
    expect((await req(owner, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {})).status).toBe(200);
  });
});
