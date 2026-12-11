import { describe, it, expect, beforeEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

beforeEach(() => setupTestEnv());

// Production, 2026-12-07: a document whose file said `status: rejected` (an
// agent "archived" it with context_update { status: "archived" }, which engine
// 3.x stores as rejected without archiving it) was moved, submitted for review
// and shown to the reviewer as "Waiting for review". Approve then failed with
// the engine's `Document "…" is rejected — change status before publishing`,
// because neither submit nor approve looked at the file's status. Three
// records disagreed: the review row (pending), node_versions (pending_review)
// and the file (rejected). Only "edit and approve" worked, because a save
// revives a rejected file.

async function setup() {
  const app = await createTestApp("key");
  const owner = await registerUser(app, "owner@acme.com", "Owner");
  const author = await registerUser(app, "author@acme.com", "Author");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Drift" }, owner.apiKey);
  const nestId = nest.data.nest.id as string;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "author@acme.com", permission: "write" }, owner.apiKey);
  const created = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title: "Seed sessions not demos", content: "# Seed sessions\n\nbody", status: "draft" },
    author.apiKey,
  );
  const nodeId = created.data.node.id as string;
  // The reviewer approves (the owner can't approve others' work unless the
  // nest allows it), as in approve-publish-first.test.ts.
  const reviewer = await registerUser(app, "reviewer@acme.com", "Reviewer");
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "reviewer@acme.com", permission: "read" }, owner.apiKey);
  const { getDb } = await import("../src/db/client.js");
  await getDb().run(
    `INSERT INTO stewards (id, nest_id, scope, node_pattern, user_email, role, assigned_by)
     VALUES ('st-drift', ?, 'nest', '*', 'reviewer@acme.com', 'reviewer', 'owner@acme.com')`,
    [nestId],
  );
  return { app, owner: reviewer, author, nestId, nodeId };
}

async function fileStatus(nestId: string, nodeId: string): Promise<string> {
  const { engineCache } = await import("../src/nodes/engine.js");
  const { storage } = await engineCache.get(nestId);
  return String((await storage.readDocument(nodeId)).frontmatter.status);
}

/** What the agent's pre-PO-1493 context_update { status: "archived" } left on disk. */
async function markFileRejected(nestId: string, nodeId: string) {
  const { engineCache } = await import("../src/nodes/engine.js");
  const { storage } = await engineCache.get(nestId);
  const doc = await storage.readDocument(nodeId);
  await storage.patchFrontmatter(doc, { status: "rejected" as any });
}

describe("review status drift: file says rejected, review says pending", () => {
  it("PO-1683 EX-1: the agent's status write really does leave the file rejected and still submittable", async () => {
    const { app, author, nestId, nodeId } = await setup();
    // The real write path: an edit that names status rejected (what the
    // engine turns "archived" into) keeps the document live in the DB.
    const upd = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`,
      { content: "# Seed sessions\n\n## Archive\n- superseded", status: "rejected", changeNote: "Archived as superseded" },
      author.apiKey,
    );
    expect(upd.status).toBeLessThan(300);
    expect(await fileStatus(nestId, nodeId)).toBe("rejected");
    const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    expect(sub.status).toBeLessThan(300);
    // Submitting is the intent to publish it: the file must stop saying rejected.
    expect(await fileStatus(nestId, nodeId)).not.toBe("rejected");
  });

  it("PO-1683 EX-2, PO-1724 EX-3: a reviewer can approve a pending review whose file says rejected (heals existing stuck documents)", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    // The stuck production state: submitted before this fix, file rejected.
    await markFileRejected(nestId, nodeId);

    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {}, owner.apiKey);
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(res.data.review.status).toBe("approved");
    expect(await fileStatus(nestId, nodeId)).toBe("published");
    const node = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, undefined, owner.apiKey);
    expect(node.data.node.status).toBe("published");
  });

  it("PO-1683 EX-3: an archived document in review is refused in plain words, not the engine's", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    const { engineCache } = await import("../src/nodes/engine.js");
    const { storage } = await engineCache.get(nestId);
    const doc = await storage.readDocument(nodeId);
    await storage.patchFrontmatter(doc, {
      status: "rejected" as any,
      archived: { at: new Date().toISOString(), by: "owner@acme.com" } as any,
    });
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {}, owner.apiKey);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.data.error).not.toMatch(/change status before publishing/);
    expect(res.data.error).toMatch(/archived/i);
    expect(res.data.error).toMatch(/restore/i);
  });

  it("PO-1683 EX-4: approving something no longer in review says what happened and what to do", async () => {
    const { app, owner, nestId, nodeId } = await setup();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {}, owner.apiKey);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.data.error).not.toBe("No pending review for this node");
    expect(res.data.error).toMatch(/isn.t waiting for review/i);
    expect(res.data.code).toBe("NOT_IN_REVIEW");
  });

  it("PO-1683 EX-4: rejecting something no longer in review says the same, not the raw refusal", async () => {
    const { app, owner, nestId, nodeId } = await setup();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "no" }, owner.apiKey);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.data.error).toMatch(/isn.t waiting for review/i);
  });
});

describe("MCP context_approve / context_reject resolve the document by id", () => {
  it("PO-1683 EX-5: approves by id, and refuses a title two documents share instead of picking one", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    // A second document with the same title in another folder (an archived copy).
    const copy = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Seed sessions not demos", content: "copy", folder: "archive", status: "draft" },
      author.apiKey,
    );
    expect(copy.status).toBeLessThan(300);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);

    const ambiguous = await callTool(app, nestId, owner.apiKey, "context_approve", { title: "Seed sessions not demos" });
    expect(ambiguous).toMatch(/share the title/);

    const byId = await callTool(app, nestId, owner.apiKey, "context_approve", { id: nodeId });
    expect(byId).toMatch(/^Approved/);
  });
});

async function callTool(app: any, nestId: string, apiKey: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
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
  if (body.error) return JSON.stringify(body.error);
  return body.result.content.map((c: any) => c.text).join("");
}

describe("scripts/review-consistency-check.mjs (local diagnostic, read-only)", () => {
  it("PO-1683 EX-8: finds a pending review whose file says rejected, and a version flagged pending with no review", async () => {
    const { app, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    await markFileRejected(nestId, nodeId);
    const other = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Orphan flag", content: "x", status: "draft" },
      author.apiKey,
    );
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE node_versions SET status = 'pending_review' WHERE nest_id = ? AND node_id = ?", [
      nestId,
      other.data.node.id,
    ]);
    const { execFileSync } = await import("node:child_process");
    const before = Buffer.from(JSON.stringify(await getDb().all("SELECT * FROM node_versions ORDER BY nest_id, node_id, version")));
    const out = execFileSync(process.execPath, ["scripts/review-consistency-check.mjs", "--json", "--nest", nestId], {
      env: { ...process.env, DB_DRIVER: "sqlite" },
      encoding: "utf8",
    });
    const report = JSON.parse(out);
    const kinds = report.issues.map((i: any) => `${i.kind} ${i.node_id}`);
    expect(kinds).toContain(`FILE_REJECTED_IN_REVIEW ${nodeId}`);
    expect(kinds).toContain(`VERSION_PENDING_NO_REVIEW ${other.data.node.id}`);
    // Read-only: nothing moved.
    expect(await fileStatus(nestId, nodeId)).toBe("rejected");
    const after = Buffer.from(JSON.stringify(await getDb().all("SELECT * FROM node_versions ORDER BY nest_id, node_id, version")));
    expect(after.equals(before)).toBe(true);
  });
});

// Red team 2026-12-07, two follow-ups on the same alignment.
describe("the file's status follows the review when it closes (PO-1723)", () => {
  /** A document whose rejected file was put in review by submit. */
  async function inReviewAfterDrift() {
    const s = await setup();
    await markFileRejected(s.nestId, s.nodeId);
    const sub = await jsonRequest(s.app, "POST", `/nests/${s.nestId}/nodes/${s.nodeId}/submit-review`, {}, s.author.apiKey);
    expect(sub.status, JSON.stringify(sub.data)).toBe(201);
    expect(await fileStatus(s.nestId, s.nodeId)).toBe("pending_review");
    return s;
  }

  it("PO-1723 EX-1: a send-back takes the file out of review", async () => {
    const { app, owner, nestId, nodeId } = await inReviewAfterDrift();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "tighten it" }, owner.apiKey);
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(await fileStatus(nestId, nodeId)).toBe("draft");
  });

  it("PO-1723 EX-2: a withdraw takes the file out of review", async () => {
    const { app, author, nestId, nodeId } = await inReviewAfterDrift();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/cancel-review`, {}, author.apiKey);
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(await fileStatus(nestId, nodeId)).toBe("draft");
  });

  it("PO-1723 EX-4: a sent-back document can be submitted and approved again", async () => {
    const { app, owner, author, nestId, nodeId } = await inReviewAfterDrift();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "tighten it" }, owner.apiKey);
    const again = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    expect(again.status, JSON.stringify(again.data)).toBe(201);
    const ok = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {}, owner.apiKey);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(await fileStatus(nestId, nodeId)).toBe("published");
  });

  it("PO-1723 EX-3: a file that says draft during review is not rewritten by a send-back", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    expect(sub.status, JSON.stringify(sub.data)).toBe(201);
    const before = await fileStatus(nestId, nodeId);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "tighten it" }, owner.apiKey);
    expect(await fileStatus(nestId, nodeId)).toBe(before);
  });

  // #768 walk-through W-3: the document page called a send-back "Rejected"
  // and the Stream named the reviewer by email. The file says draft (EX-1);
  // the read says how the review ended, so the page can say "Sent back".
  it("PO-1723 EX-1 / W-3: after a send-back the read says draft with kind changes; a reject for good says rejected with kind reject", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "tighten it" }, owner.apiKey);
    const back = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${nodeId}`, undefined, author.apiKey);
    expect(back.data.node.status).toBe("draft");
    expect(back.data.node.resolutionKind).toBe("changes");
    expect(await fileStatus(nestId, nodeId)).toBe("draft");

    await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${nodeId}`, { content: "# Seed sessions\n\nbody v2" }, author.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "no", kind: "reject" }, owner.apiKey);
    const gone = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${nodeId}`, undefined, author.apiKey);
    expect(gone.data.node.status).toBe("rejected");
    expect(gone.data.node.resolutionKind).toBe("reject");
  });

  it("W-3: the Stream names who sent it back by display name, with how it ended", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "tighten it" }, owner.apiKey);
    process.env.EXPERIMENTAL_DOC_STREAM = "true";
    const stream = await jsonRequest(app, "GET", "/me/stream", undefined, author.apiKey).finally(() => {
      delete process.env.EXPERIMENTAL_DOC_STREAM;
    });
    expect(stream.status, JSON.stringify(stream.data)).toBe(200);
    const sentBack = stream.data.items.find((i: any) => i.nodeId === nodeId && i.rejection);
    expect(sentBack?.rejection).toMatchObject({ by: "Reviewer", kind: "changes", note: "tighten it" });
  });
});

describe("an author's own \"rejected\" withdraws the open review (PO-1724)", () => {
  it("PO-1724 EX-1, EX-2: the review is withdrawn, and Approve publishes nothing", async () => {
    const { app, owner, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    const upd = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`,
      { status: "rejected", changeNote: "This was wrong, pulling it" },
      author.apiKey,
    );
    expect(upd.status, JSON.stringify(upd.data)).toBeLessThan(300);
    expect(await fileStatus(nestId, nodeId)).toBe("rejected");
    const { getDb } = await import("../src/db/client.js");
    const reviews = (await getDb().all("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as Array<{ status: string }>;
    expect(reviews.map((r) => r.status)).toEqual(["cancelled"]);

    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/approve`, {}, owner.apiKey);
    expect(res.status).toBe(403);
    expect(res.data.code).toBe("NOT_IN_REVIEW");
    expect(await fileStatus(nestId, nodeId)).toBe("rejected");
  });

  it("PO-1724 EX-4: the author can submit it again", async () => {
    const { app, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, { status: "rejected" }, author.apiKey);
    const again = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    expect(again.status, JSON.stringify(again.data)).toBe(201);
    expect(await fileStatus(nestId, nodeId)).toBe("pending_review");
  });
});

// Review finding on #742: the withdraw that rides on "rejected" ran under the
// node lock with no withdraw check, so an editor who neither submitted the
// review nor may decide it withdrew someone else's review. With stewardship
// on they cannot write at all (locked); with it off they can, so that is the
// case pinned here.
describe("a non-submitter's \"rejected\" does not withdraw someone else's review", () => {
  it("PO-1724 (red team): the review stays pending for its reviewer", async () => {
    const { app, owner: editor, author, nestId, nodeId } = await setup();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    // The setup's reviewer becomes a plain editor: write access, no steward
    // role, so neither the submitter nor someone who may decide. (A fourth
    // registration in this file trips the register rate limit.)
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("DELETE FROM stewards WHERE id = 'st-drift'");
    await getDb().run("UPDATE nest_collaborators SET permission = 'write' WHERE nest_id = ? AND user_id = ?", [nestId, editor.userId]);
    // Stewardship off: an editor's write is no longer locked by the review.
    await getDb().run("UPDATE nests SET stewardship_enabled = 0 WHERE id = ?", [nestId]);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/cancel-review`, {}, editor.apiKey)).status).toBe(403);
    const upd = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, { status: "rejected" }, editor.apiKey);
    expect(upd.status, JSON.stringify(upd.data)).toBeLessThan(300);
    const reviews = (await getDb().all("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as Array<{ status: string }>;
    expect(reviews.map((r) => r.status)).toEqual(["pending"]);
  });
});
