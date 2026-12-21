/**
 * Server admins do not see everyone's chat (Misha 2026-11-28).
 *
 * A superadmin, and the license owner, administer every nest — but in a nest
 * they were never added to (owner, collaborator, steward, team member) they
 * get NO chat: no channels, threads, messages, search hits, saved items,
 * event stream, unread, mentions or presence. Every chat route answers them
 * exactly as it answers a non-member: 404. Their document access and the
 * nest's chat switch (a management action with no content) are unchanged.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const LICENSE_OWNER = "licowner@sa.test";
const SUPER = "super@sa.test";
const GENERAL = "nodes/channels/general";
const enc = encodeURIComponent;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
type User = { apiKey: string; userId: string; email: string };
let hiren: User, kim: User, lic: User, sup: User, outsider: User;
let nestId: string;
let convId: string;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: LICENSE_OWNER, superAdmins: [SUPER] });
  hiren = await registerUser(app, "hiren@sa.test", "Hiren Faldu");
  kim = await registerUser(app, "kim@sa.test", "Kim Member");
  lic = await registerUser(app, LICENSE_OWNER, "Lena Owner");
  await resetAuthRateLimit();
  sup = await registerUser(app, SUPER, "Sully Super");
  outsider = await registerUser(app, "out@sa.test", "Otto Outsider");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Project November" }, hiren.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: kim.email, permission: "write" }, hiren.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "x" }, hiren.apiKey)).status).toBeLessThan(300);
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(GENERAL)}/annotations`, { body: "Project November budget" }, hiren.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const c = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [kim.email] }, hiren.apiKey);
  expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
  convId = c.data.conversation.id;
  const plan = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Plan", content: "# Plan" }, hiren.apiKey);
  expect(plan.status, JSON.stringify(plan.data)).toBe(201);
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);

/** Every chat read a member uses. */
function chatReads(): Array<[string, () => string]> {
  return [
    ["channel list", () => `/nests/${nestId}/channels`],
    ["channel", () => `/nests/${nestId}/channels/general`],
    ["channel members", () => `/nests/${nestId}/channels/general/members`],
    ["channel pins", () => `/nests/${nestId}/channels/general/pins`],
    ["channel search", () => `/nests/${nestId}/channels/search?q=budget`],
    ["channel node", () => `/nests/${nestId}/nodes/${enc(GENERAL)}`],
    ["channel threads", () => `/nests/${nestId}/nodes/${enc(GENERAL)}/annotations`],
    ["conversations", () => `/nests/${nestId}/conversations`],
    ["conversation", () => `/nests/${nestId}/conversations/${enc(convId)}`],
    ["presence", () => `/nests/${nestId}/chat/presence`],
    ["agent handles", () => `/nests/${nestId}/agent-handles`],
  ];
}

describe("EX-M: a nest member still has chat (control)", () => {
  it.each(chatReads())("member reads %s", async (_label, p) => {
    const path = p();
    const r = await get(kim, path);
    expect(r.status, `${path} ${JSON.stringify(r.data).slice(0, 200)}`).toBe(200);
  });
  it("member's unread lists the nest", async () => {
    expect((await get(kim, "/me/chat/unread")).data.nests.map((n: any) => n.nest_id)).toContain(nestId);
  });
});

describe.each([
  ["superadmin", () => sup],
  ["license owner", () => lic],
  ["outsider (control)", () => outsider],
])("EX-1..4: a %s never added to the nest gets no chat", (_who, who) => {
  it.each(chatReads())("%s answers 404", async (_label, p) => {
    const path = p();
    expect(path).not.toContain("undefined");
    const r = await get(who(), path);
    expect(r.status, `${path} ${JSON.stringify(r.data).slice(0, 200)}`).toBe(404);
  });

  it("no event stream", async () => {
    const r = await get(who(), `/nests/${nestId}/chat/events`);
    expect(r.status).toBe(404);
  });

  it("no unread, no My Work chat or mentions, no saved, no message search hits", async () => {
    const u = await get(who(), "/me/chat/unread");
    expect(u.data.nests.map((n: any) => n.nest_id)).not.toContain(nestId);
    const w = await get(who(), "/me/work");
    expect(JSON.stringify(w.data)).not.toContain("Project November budget");
    expect((w.data.chat?.nests ?? []).map((n: any) => n.nest_id)).not.toContain(nestId);
    const s = await get(who(), "/me/chat/search?q=budget");
    expect(JSON.stringify(s.data)).not.toContain("Project November budget");
  });

  it("cannot post in the channel", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(GENERAL)}/annotations`, { body: "hello" }, who().apiKey);
    expect(r.status).toBeGreaterThanOrEqual(403);
  });
});

describe("EX-3: server admins keep document and management access", () => {
  it.each([
    ["superadmin", () => sup],
    ["license owner", () => lic],
  ])("%s still reads the nest's documents", async (_w, who) => {
    const r = await get(who(), `/nests/${nestId}/nodes/${enc("nodes/plan")}`);
    expect(r.status, JSON.stringify(r.data).slice(0, 200)).toBe(200);
  });

  it("superadmin can read and flip the nest's chat switch", async () => {
    expect((await get(sup, `/nests/${nestId}/chat/settings`)).status).toBe(200);
    const off = await jsonRequest(app, "PATCH", `/nests/${nestId}/chat/settings`, { chat: false }, sup.apiKey);
    expect(off.status, JSON.stringify(off.data)).toBe(200);
    const on = await jsonRequest(app, "PATCH", `/nests/${nestId}/chat/settings`, { chat: true }, sup.apiKey);
    expect(on.status).toBe(200);
  });

  it("a superadmin who stewards only one document still gets no chat", async () => {
    const st = await jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "document", nodePattern: "nodes/plan", email: SUPER, role: "reviewer" }, hiren.apiKey);
    expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);
    expect((await get(sup, `/nests/${nestId}/channels/general`)).status).toBe(404);
  });

  it("a superadmin who IS added to the nest has chat like any member", async () => {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: SUPER, permission: "read" }, hiren.apiKey)).status).toBeLessThan(300);
    expect((await get(sup, `/nests/${nestId}/channels/general`)).status).toBe(200);
    (await import("../src/chat/unread-cache.js"))._resetUnreadCache();
    expect((await get(sup, "/me/chat/unread")).data.nests.map((n: any) => n.nest_id)).toContain(nestId);
  });
});
