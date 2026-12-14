/**
 * #768 walk-through W-3 / W2-2 (PO-1723 EX-1, glossary): a send-back is a
 * property of the review, not a document status. Request changes leaves the
 * document a draft everywhere it is read (node.status, ?format=markdown, the
 * stored version row, My Drafts); only a reject for good keeps `rejected`.
 * A row a send-back stored as `rejected` before this fix reads as a draft.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import { decideDisplayStatus, getDisplayStatus, getLastVerdict } from "../src/governance/version-service.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let dev: { apiKey: string };
let reviewer: { apiKey: string };
let nestId: string;

const storedStatus = async (doc: string, version: number) =>
  ((await getDb().get(
    "SELECT status FROM node_versions WHERE nest_id = ? AND node_id = ? AND version = ?",
    [nestId, doc, version],
  )) as { status: string } | undefined)?.status;

async function createAndSubmit(title: string) {
  const c = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: "v1" }, dev.apiKey);
  expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
  const id = c.data.node?.id ?? c.data.id;
  const s = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/submit-review`, {}, dev.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
  return { id: id as string, version: s.data.review.version as number };
}

const node = async (id: string) => (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, dev.apiKey)).data.node;
// GET /me/drafts, as My Work and My Drafts read it.
const myDraft = async (id: string) =>
  ((await jsonRequest(app, "GET", "/me/drafts?limit=100", undefined, dev.apiKey)).data.drafts as any[]).find((x) => x.node_id === id);
const markdown = async (id: string) => {
  const r = await app.request(`/nests/${nestId}/nodes/${id}?format=markdown`, { headers: { Authorization: `Bearer ${dev.apiKey}` } });
  return r.text() as Promise<string>;
};

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["dev@acme.com"] });
  dev = await registerUser(app, "dev@acme.com", "Dev");
  reviewer = await registerUser(app, "reviewer@acme.com", "Reviewer");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Send Back Vault" }, dev.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "reviewer@acme.com", permission: "write" }, dev.apiKey);
  const nestPath = join(env.dataDir, "nests", nestId);
  mkdirSync(nestPath, { recursive: true });
  writeFileSync(join(nestPath, "stewards.yaml"), "nest:\n  - email: reviewer@acme.com, role: reviewer, can_approve: true\n");
  await jsonRequest(app, "POST", `/nests/${nestId}/stewards/sync`, {}, dev.apiKey);
});
afterAll(() => env?.cleanup?.());

describe("decideDisplayStatus", () => {
  it("a closed review that sent the version back reads draft; a reject for good reads rejected", () => {
    expect(decideDisplayStatus(false, { version: 2, status: "rejected" }, null)).toBe("draft");
    expect(decideDisplayStatus(false, { version: 2, status: "rejected" }, null, true)).toBe("rejected");
    expect(decideDisplayStatus(false, { version: 2, status: "draft" }, null)).toBe("draft");
  });
});

describe("send back vs reject for good", () => {
  it("Request changes stores and reads draft: node.status, markdown, version row, My Drafts", async () => {
    const { id, version } = await createAndSubmit("Sent Back Doc");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/reject`, { note: "Tighten the intro" }, reviewer.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);

    expect(await storedStatus(id, version)).toBe("draft");
    expect(await getDisplayStatus(nestId, id)).toBe("draft");
    expect(await getLastVerdict(nestId, id)).toBe("changes");
    const n = await node(id);
    expect(n.status).toBe("draft");
    expect(n.resolutionKind).toBe("changes");
    expect(await markdown(id)).toMatch(/^status:\s*"?draft"?\s*$/m);

    expect(await myDraft(id)).toMatchObject({ status: "draft", sent_back: true });
  });

  it("an edit after a send-back keeps the sent-back version and its verdict in the history", async () => {
    const { id, version } = await createAndSubmit("Kept Doc");
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/reject`, { note: "Again" }, reviewer.apiKey);
    const e = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, { content: "revised" }, dev.apiKey);
    expect(e.status, JSON.stringify(e.data)).toBe(200);
    expect(await storedStatus(id, version)).toBe("draft");
    const list = (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}/versions`, undefined, dev.apiKey)).data.versions as any[];
    expect(list.find((v) => v.version === version)).toMatchObject({ resolutionStatus: "rejected", resolutionKind: "changes" });
    expect(Math.max(...list.map((v) => v.version))).toBeGreaterThan(version);
    // Still sent back until it is submitted again.
    expect((await node(id)).resolutionKind).toBe("changes");
  });

  it("Reject for good keeps rejected everywhere", async () => {
    const { id, version } = await createAndSubmit("Rejected Doc");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/reject`, { note: "Out of scope", kind: "reject" }, reviewer.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);

    expect(await storedStatus(id, version)).toBe("rejected");
    expect(await getDisplayStatus(nestId, id)).toBe("rejected");
    const n = await node(id);
    expect(n.status).toBe("rejected");
    expect(n.resolutionKind).toBe("reject");
    expect(await markdown(id)).toMatch(/^status:\s*"?rejected"?\s*$/m);

    expect(await myDraft(id)).toMatchObject({ status: "rejected", sent_back: false });
  });

  it("a send-back stored as rejected before the fix reads as a draft (no migration)", async () => {
    const { id, version } = await createAndSubmit("Legacy Doc");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/reject`, { note: "Old data" }, reviewer.apiKey);
    expect(r.status).toBe(200);
    // The old write: version row "rejected", review kind NULL.
    await getDb().run("UPDATE node_versions SET status = 'rejected' WHERE nest_id = ? AND node_id = ? AND version = ?", [nestId, id, version]);
    await getDb().run("UPDATE review_requests SET resolution_kind = NULL WHERE nest_id = ? AND node_id = ?", [nestId, id]);

    expect(await getDisplayStatus(nestId, id)).toBe("draft");
    expect((await node(id)).status).toBe("draft");
    expect(await myDraft(id)).toMatchObject({ status: "draft", sent_back: true });
  });

  it("bulk Reject with kind reject declines for good; without a kind it sends back", async () => {
    const a = await createAndSubmit("Bulk Reject Doc");
    const b = await createAndSubmit("Bulk Send Back Doc");
    const r1 = await jsonRequest(app, "POST", `/nests/${nestId}/review-queue/bulk`, { action: "reject", nodeIds: [a.id], note: "No", kind: "reject" }, reviewer.apiKey);
    expect(r1.status, JSON.stringify(r1.data)).toBe(200);
    const r2 = await jsonRequest(app, "POST", `/nests/${nestId}/review-queue/bulk`, { action: "reject", nodeIds: [b.id], note: "Fix" }, reviewer.apiKey);
    expect(r2.status, JSON.stringify(r2.data)).toBe(200);
    expect((await node(a.id)).status).toBe("rejected");
    expect((await node(b.id)).status).toBe("draft");
    expect((await node(b.id)).resolutionKind).toBe("changes");
  });

  it("the default publish note names the person, never a review id", async () => {
    const { id } = await createAndSubmit("Published Doc");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/approve`, {}, reviewer.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const v = (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}/versions`, undefined, dev.apiKey)).data.versions as any[];
    const notes = v.map((x) => String(x.changeNote ?? x.change_note ?? "")).join("\n");
    expect(notes).toMatch(/Published by Reviewer/);
    expect(notes).not.toMatch(/review request [0-9a-f-]{8,}/i);
  });
});
