/**
 * PO-1568 review follow-ups (PR #803 review): a nest that turned stewardship
 * off, a write grantee's version history, and table-query on a hidden draft.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let viewer: User;
let grantee: User;
let nestId: string;
let offNest: string;

const ok = async (p: Promise<{ status: number; data: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data;
};
const as = (u: User, method: string, path: string, body?: unknown) => jsonRequest(app, method, path, body, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@rv.test", "Owner");
  viewer = await registerUser(app, "viewer@rv.test", "Viewer");
  grantee = await registerUser(app, "grantee@rv.test", "Grantee");
  await resetAuthRateLimit();

  // Governed nest: Notes v1 approved, v2 draft; a never-approved table.
  nestId = (await ok(as(owner, "POST", "/nests", { name: "Review" }))).nest.id;
  await ok(as(owner, "POST", `/nests/${nestId}/nodes`, { title: "Notes", content: "NOTES-V1" }));
  await ok(as(owner, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }));
  await ok(as(owner, "PATCH", `/nests/${nestId}/nodes/nodes/notes`, { content: "NOTES-V1\n\nNOTES-DRAFT-2" }));
  await ok(as(owner, "POST", `/nests/${nestId}/nodes`, { title: "Hidden Prices", type: "table", content: "| sku |\n| --- |\n| HID-1 |" }));
  for (const u of [viewer, grantee]) await ok(as(owner, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "read" }));
  await ok(as(owner, "POST", `/nests/${nestId}/grants`, { target_type: "document", target: "nodes/notes", email: grantee.email, role: "write" }));

  // A nest that was governed, left a pending draft, then turned stewardship off.
  offNest = (await ok(as(owner, "POST", "/nests", { name: "Was Governed" }))).nest.id;
  await ok(as(owner, "PATCH", `/nests/${offNest}/settings`, { stewardship_enabled: true }));
  await ok(as(owner, "POST", `/nests/${offNest}/nodes`, { title: "Leftover", content: "LEFTOVER-DRAFT" }));
  await ok(as(owner, "POST", `/nests/${offNest}/collaborators`, { email: viewer.email, permission: "read" }));
  await ok(as(owner, "PATCH", `/nests/${offNest}/settings`, { stewardship_enabled: false }));
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1568 review follow-ups", () => {
  it("PO-1568 R-1 a nest that turned stewardship off: a viewer reads a leftover draft", async () => {
    const r = await as(viewer, "GET", `/nests/${offNest}/nodes/nodes/leftover`);
    expect(r.status).toBe(200);
    expect(r.data.node.content).toContain("LEFTOVER-DRAFT");
    const list = (await as(viewer, "GET", `/nests/${offNest}/nodes`)).data.nodes.map((n: any) => n.id);
    expect(list).toContain("nodes/leftover");
  });

  it("PO-1568 R-2 a write grantee with nest read gets the draft body and the full version history", async () => {
    const body = await as(grantee, "GET", `/nests/${nestId}/nodes/nodes/notes`);
    expect(body.data.node.content).toContain("NOTES-DRAFT-2");
    const versions = await as(grantee, "GET", `/nests/${nestId}/nodes/nodes/notes/versions`);
    expect(versions.data.versions.map((v: any) => Number(v.version)).sort()).toEqual([1, 2]);
    // The plain viewer gets the approved body and v1 only.
    expect((await as(viewer, "GET", `/nests/${nestId}/nodes/nodes/notes`)).data.node.content).not.toContain("NOTES-DRAFT-2");
    const mine = await as(viewer, "GET", `/nests/${nestId}/nodes/nodes/notes/versions`);
    expect(mine.data.versions.map((v: any) => Number(v.version))).toEqual([1]);
  });

  it("PO-1568 R-3 table-query: a viewer on a never-approved table gets the same 404 as a missing table", async () => {
    const own = await as(owner, "POST", `/nests/${nestId}/table-query`, { table: "[[Hidden Prices]]", include_drafts: true });
    expect(JSON.stringify(own.data)).toContain("HID-1");
    for (const table of ["[[Hidden Prices]]", "nodes/hidden-prices"]) {
      const r = await as(viewer, "POST", `/nests/${nestId}/table-query`, { table, include_drafts: true });
      expect(JSON.stringify(r.data), table).not.toContain("HID-1");
      expect(r.status, table).toBe(404);
    }
    const missing = await as(viewer, "POST", `/nests/${nestId}/table-query`, { table: "[[No Such Table]]", include_drafts: true });
    expect(missing.status).toBe(404);
  });
});
