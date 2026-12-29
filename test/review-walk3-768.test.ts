/**
 * #768 third walk-through (W3-*): what a publish, a send-back and a refused
 * reject say on the server's side, read through the same routes the screens
 * use (GET .../versions for the history, GET /me/stream for Home's Stream).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let dana: { apiKey: string };
let rita: { apiKey: string };
let vic: { apiKey: string };
let nestId: string;
const DOC = "nodes/refund-policy";

const versions = async () =>
  (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${DOC}/versions`, undefined, dana.apiKey)).data.versions as any[];
const streamItems = async (who = rita) =>
  ((await jsonRequest(app, "GET", `/me/stream?nest=${nestId}`, undefined, who.apiKey)).data.items as any[]).filter(
    (i) => i.nodeId === DOC,
  );

async function editAndSubmit(content: string): Promise<number> {
  const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${DOC}`, { content }, dana.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  const s = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC}/submit-review`, {}, dana.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
  return s.data.review.version as number;
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_DOC_STREAM = "true";
  app = await createTestApp("key", { superAdmins: ["dana@acme.com"] });
  dana = await registerUser(app, "dana@acme.com", "Dana Editor");
  rita = await registerUser(app, "rita@acme.com", "Rita Reviewer");
  vic = await registerUser(app, "vic@acme.com", "Vic Viewer");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Pricing Handbook" }, dana.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "rita@acme.com", permission: "write" }, dana.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "vic@acme.com", permission: "read" }, dana.apiKey);
  // PO-1568: v1 is published before stewards exist, so the viewer can open the doc.
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Refund policy", content: "v1" }, dana.apiKey);
  const nestPath = join(env.dataDir, "nests", nestId);
  mkdirSync(nestPath, { recursive: true });
  writeFileSync(join(nestPath, "stewards.yaml"), "nest:\n  - email: rita@acme.com, role: reviewer, can_approve: true\n");
  await jsonRequest(app, "POST", `/nests/${nestId}/stewards/sync`, {}, dana.apiKey);
});
afterAll(() => {
  delete process.env.EXPERIMENTAL_DOC_STREAM;
  return env?.cleanup?.();
});

describe("#768 walk 3", () => {
  it("W3-15: a viewer's refused reject names reject, not approve", async () => {
    await editAndSubmit("v1 edited");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC}/reject`, { note: "x", kind: "reject" }, vic.apiKey);
    expect(r.status).toBe(403);
    const msg = JSON.stringify(r.data);
    expect(msg).not.toMatch(/approve/i);
    expect(msg).toMatch(/reject/i);
  });

  it("W3-6: a sent-back version resubmitted unchanged reads In review only, with no Sent back line", async () => {
    const back = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC}/reject`, { note: "Too long" }, rita.apiKey);
    expect(back.status, JSON.stringify(back.data)).toBe(200);
    const v = back.data.review.version as number;
    const again = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC}/submit-review`, {}, dana.apiKey);
    expect(again.status, JSON.stringify(again.data)).toBeLessThan(300);
    expect(again.data.review.version).toBe(v);
    const item = (await streamItems()).find((i) => i.version === v);
    expect(item).toMatchObject({ status: "pending_review", rejection: null });
  });

  it("W3-2, W3-4: one publish is one Stream card and one word in the history, by display name", async () => {
    // Close the open review first, then a fresh change to publish.
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC}/reject`, { note: "Again" }, rita.apiKey);
    const v = await editAndSubmit("v2 shortened");
    const ok = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC}/approve`, {}, rita.apiKey);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);

    // History: the reviewed version says who published it, by name; every
    // row names its writer by name; the publish record says the same words.
    const rows = await versions();
    const reviewed = rows.find((x) => x.version === v);
    expect(reviewed).toMatchObject({ resolutionStatus: "approved", resolvedByName: "Rita Reviewer", editedByName: "Dana Editor" });
    const record = rows.find((x) => x.version > v);
    expect(record).toMatchObject({ changeNote: "Published by Rita Reviewer", editedByName: "Rita Reviewer" });

    // Stream: Dana's change is the one card for the publish, and it says who
    // published it. The publish record is not a second card.
    const items = await streamItems();
    expect(items.filter((i) => i.version > v)).toEqual([]);
    const card = items.find((i) => i.version === v);
    expect(card).toMatchObject({ kind: "approved", authorName: "Dana Editor", publishedBy: "Rita Reviewer" });
    expect(items.some((i) => /^Published by/.test(i.changeNote ?? ""))).toBe(false);
  });
});
