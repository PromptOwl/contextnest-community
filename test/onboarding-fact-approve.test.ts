import { describe, it, expect, beforeEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

beforeEach(() => setupTestEnv());

// PO-2066: on a brand-new account, "Looks right" on the welcome screen's
// "Check five facts" step failed with NOT_IN_REVIEW. Distill writes its
// documents as drafts (alwaysDraft) into the ungoverned nest that Create my
// nest makes, and nothing submits them for review, so the review-approve
// route has nothing to approve. Publishing the draft is what "Looks right"
// means there, and the owner can do that with an ordinary edit.
async function distilledDraft() {
  const app = await createTestApp("key");
  const pia = await registerUser(app, "pia@facts.test", "Pia");
  const made = await jsonRequest(app, "POST", "/onboarding/nest", {}, pia.apiKey);
  const nestId = made.data.nest.id as string;
  const { createNode } = await import("../src/nodes/service.js");
  // Written as Distill writes it (src/distill/service.ts).
  const res = await createNode(
    nestId,
    { title: "Acme sells widgets", content: "# Acme sells widgets\n\nBody", tags: ["#distill"], folder: "distill/acme", client: { agent: "distill" } },
    "pia@facts.test",
    { alwaysDraft: true, notifyMentions: false },
  );
  return { app, pia, nestId, nodeId: res.node.id as string };
}

describe("PO-2066 the first run's Looks right on a distilled fact", () => {
  it("EX-1 the distilled fact is a draft that is not in review, so the review-approve route refuses it", async () => {
    const { app, pia, nestId, nodeId } = await distilledDraft();
    const got = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, undefined, pia.apiKey);
    expect(got.data.node.status).toBe("draft");
    const ap = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}/approve`, { baseVersion: got.data.node.version }, pia.apiKey);
    expect(ap.status).toBe(403);
    expect(ap.data.code).toBe("NOT_IN_REVIEW");
  });

  it("EX-2 the owner publishes the draft with an edit that sets status published", async () => {
    const { app, pia, nestId, nodeId } = await distilledDraft();
    const pub = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, { status: "published", changeNote: "Checked on the welcome screen" }, pia.apiKey);
    expect(pub.status).toBe(200);
    expect(pub.data.node.status).toBe("published");
    expect(pub.data.node.content).toContain("Acme sells widgets");
  });

  it("EX-3 with review on, the owner's publish edit does not publish the draft", async () => {
    const { app, pia, nestId, nodeId } = await distilledDraft();
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, pia.apiKey);
    const pub = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, { status: "published" }, pia.apiKey);
    const got = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, undefined, pia.apiKey);
    // The edit is saved, but the draft waits for a reviewer: the welcome
    // screen checks the returned status and does not call it approved.
    expect(pub.status).toBe(200);
    expect(pub.data.node.status).not.toBe("published");
    expect(got.data.node.status).not.toBe("published");
  });

  it("EX-4 a reader of the nest cannot publish the draft", async () => {
    const { app, pia, nestId, nodeId } = await distilledDraft();
    const rae = await registerUser(app, "rae@facts.test", "Rae");
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "rae@facts.test", permission: "read" }, pia.apiKey);
    const pub = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, { status: "published" }, rae.apiKey);
    expect(pub.status).toBeGreaterThanOrEqual(400);
    const got = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`, undefined, pia.apiKey);
    expect(got.data.node.status).toBe("draft");
  });
});
