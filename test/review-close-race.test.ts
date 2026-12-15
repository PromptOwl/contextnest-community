import { describe, it, expect, beforeEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

// #768 review: closeReview takes the file out of review first, then closes the
// row and the version in one transaction. Another instance can close the
// review in between; the loser must not overwrite its verdict or the version.
beforeEach(() => setupTestEnv());

describe("a review closed by another instance during a send-back", () => {
  it("keeps the other verdict and version status, and the file is out of review", async () => {
    const app = await createTestApp("key");
    const owner = await registerUser(app, "owner@race.test", "Owner");
    const author = await registerUser(app, "author@race.test", "Author");
    const reviewer = await registerUser(app, "reviewer@race.test", "Reviewer");
    const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Race" }, owner.apiKey)).data.nest.id as string;
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: author.email, permission: "write" }, owner.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: reviewer.email, permission: "read" }, owner.apiKey);
    const nodeId = (await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Race", content: "# Race\n\nbody", status: "draft" }, author.apiKey)).data.node.id as string;
    const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, author.apiKey);
    expect(sub.status, JSON.stringify(sub.data)).toBeLessThan(300);

    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    // The owner may not decide others' work by default (review-status-drift.test.ts).
    await db.run(
      `INSERT INTO stewards (id, nest_id, scope, node_pattern, user_email, role, assigned_by)
       VALUES ('st-race', ?, 'nest', '*', ?, 'reviewer', ?)`,
      [nestId, reviewer.email, owner.email],
    );
    const versionsOf = async () => db.all("SELECT version, status FROM node_versions WHERE nest_id = ? AND node_id = ? ORDER BY version", [nestId, nodeId]);
    const before = await versionsOf();

    // The other instance closes the review while this one patches the file.
    const { engineCache } = await import("../src/nodes/engine.js");
    const { storage } = await engineCache.get(nestId);
    const patch = storage.patchFrontmatter.bind(storage);
    // A file in review says pending_review, so the send-back must patch it.
    await patch(await storage.readDocument(nodeId), { status: "pending_review" as any });
    storage.patchFrontmatter = (async (doc: any, fm: any) => {
      storage.patchFrontmatter = patch;
      await db.run(
        "UPDATE review_requests SET status = 'cancelled', resolved_by = 'other@instance' WHERE nest_id = ? AND node_id = ? AND status = 'pending'",
        [nestId, nodeId],
      );
      return patch(doc, fm);
    }) as typeof storage.patchFrontmatter;

    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/reject`, { note: "changes please" }, reviewer.apiKey);

    expect(storage.patchFrontmatter).toBe(patch); // the race ran
    const rows = (await db.all("SELECT status, resolved_by FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as any[];
    expect(rows).toEqual([{ status: "cancelled", resolved_by: "other@instance" }]);
    expect(await versionsOf()).toEqual(before);
    const live = await storage.readDocument(nodeId);
    expect(live.frontmatter.status).not.toBe("pending_review");
  });
});
