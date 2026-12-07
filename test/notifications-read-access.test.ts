/**
 * Inbox rows are written only for people who can read the node, but a person
 * can lose access afterwards (removed from the nest). The inbox must not keep
 * showing what a nest they can no longer read said (message text, nest name).
 * And a server admin never added to the nest, named in its channel, is not
 * notified at all.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const LICENSE_OWNER = "licowner@inb.test";
const GENERAL = encodeURIComponent("nodes/channels/general");
let env: ReturnType<typeof setupTestEnv>;
let app: any;
type User = { apiKey: string; userId: string; email: string };
let hiren: User, kim: User, admin: User;
let nestId: string;
const inbox = async (u: User) => (await jsonRequest(app, "GET", "/me/notifications", undefined, u.apiKey)).data.notifications as Array<{ nest_id: string; message: string }>;
const work = async (u: User) => (await jsonRequest(app, "GET", "/me/work?sections=notifications", undefined, u.apiKey)).data;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: LICENSE_OWNER });
  hiren = await registerUser(app, "hiren@inb.test", "Hiren Faldu");
  kim = await registerUser(app, "kim@inb.test", "Kim Former");
  admin = await registerUser(app, LICENSE_OWNER, "Lena Owner");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Project November" }, hiren.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: kim.email, permission: "write" }, hiren.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "x" }, hiren.apiKey)).status).toBeLessThan(300);
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("inbox rows follow read access at read time", () => {
  it("EX-5: a person removed from the nest no longer sees its inbox rows", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${GENERAL}/annotations`, { body: "@kim Project November budget" }, hiren.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect((await inbox(kim)).filter((n) => n.nest_id === nestId).length).toBeGreaterThan(0);

    const list = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, hiren.apiKey);
    const rows = (list.data.collaborators ?? list.data) as Array<{ id: string; email?: string; user_email?: string }>;
    const row = rows.find((x) => (x.email ?? x.user_email) === kim.email)!;
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, hiren.apiKey)).status).toBeLessThan(300);

    expect((await inbox(kim)).filter((n) => n.nest_id === nestId)).toEqual([]);
    expect(((await work(kim)).notifications ?? []).filter((n: any) => n.nest_id === nestId)).toEqual([]);
  });

  it("a server admin never added to the nest, @named in its channel, gets no inbox row", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${GENERAL}/annotations`, { body: "@lena Project November ping" }, hiren.apiKey);
    expect(r.status).toBe(201);
    expect(r.data.mentions[0]).toMatchObject({ name: "lena", kind: "nobody" });
    expect((await inbox(admin)).filter((n) => n.nest_id === nestId)).toEqual([]);
  });
});
