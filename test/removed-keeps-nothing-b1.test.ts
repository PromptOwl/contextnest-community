import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

// Rollup 4 walk-through 2, B-1: removing a collaborator dropped the chat
// membership rows (walk-through W-2), but a person removed from a team shared
// onto the nest, or who left the nest themselves, kept the read share made
// when they joined a public channel. The nest stayed in their list as
// "Shared by … · Viewer" and GET /nests/:id answered 200. Every path that
// takes a person's place in a nest away now runs one rule
// (nests/lost-access.ts settleLostAccess), so all of them leave the person
// exactly where someone who was never a member stands.

beforeEach(() => {
  setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
});
afterEach(() => {
  delete process.env.TEAM_CHAT_ENABLED;
});

const enc = encodeURIComponent;
const MADE_UP = "00000000-0000-4000-8000-000000000000";
type U = { apiKey: string; email: string; userId: string };

async function setup() {
  const app = await createTestApp("key");
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };
  const priya = await reg("priya@fernhill.test", "Priya Raman");
  const alex = await reg("alex@fernhill.test", "Alex Ortiz");
  const lena = await reg("lena@fernhill.test", "Lena Ford");
  const tess = await reg("tess@fernhill.test", "Tess Lane");
  const mallory = await reg("mallory@fernhill.test", "Mallory Stone");
  const sal = await reg("sal@fernhill.test", "Sal Ng");
  const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id as string;
  for (const [u, permission] of [[alex, "write"], [lena, "read"], [mallory, "write"]] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const team = await jsonRequest(app, "POST", "/teams", { name: "Fernhill crew" }, priya.apiKey);
  expect(team.status, JSON.stringify(team.data)).toBe(201);
  const teamId = team.data.team.id as string;
  const add = await jsonRequest(app, "POST", `/teams/${teamId}/members`, { user_id: tess.userId, role: "editor" }, priya.apiKey);
  expect(add.status, JSON.stringify(add.data)).toBe(201);
  const share = await jsonRequest(app, "POST", `/nests/${nestId}/teams`, { team_id: teamId }, priya.apiKey);
  expect(share.status, JSON.stringify(share.data)).toBe(201);
  const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "builds", purpose: "Build notes" }, priya.apiKey);
  expect(ch.status, JSON.stringify(ch.data)).toBeLessThan(300);
  for (const u of [lena, tess, mallory]) {
    const j = await jsonRequest(app, "POST", `/nests/${nestId}/channels/builds/join`, {}, u.apiKey);
    expect(j.status, JSON.stringify(j.data)).toBeLessThan(300);
    const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [u.email] }, alex.apiKey);
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
  }
  return { app, priya, lena, tess, mallory, sal, nestId, teamId };
}

/** Everything a person can learn about the nest, with the nest id masked so a
 *  real id and a made-up one compare. */
async function view(app: any, u: U, nestId: string) {
  const mask = (s: string) => s.split(nestId).join("<nest>").split(MADE_UP).join("<nest>");
  const one = async (method: string, path: string, body?: unknown) => {
    const r = await jsonRequest(app, method, path, body, u.apiKey);
    return `${r.status} ${mask(JSON.stringify(r.data))}`;
  };
  const list = await jsonRequest(app, "GET", "/nests", undefined, u.apiKey);
  return {
    inList: (list.data.nests as Array<{ id: string }>).some((n) => n.id === nestId),
    nest: await one("GET", `/nests/${nestId}`),
    nodes: await one("GET", `/nests/${nestId}/nodes`),
    builds: await one("GET", `/nests/${nestId}/nodes/${enc("nodes/channels/builds")}`),
    buildsChat: await one("GET", `/nests/${nestId}/nodes/${enc("nodes/channels/builds")}/annotations`),
    ask: (await jsonRequest(app, "POST", `/nests/${nestId}/access-requests`, { reason: "let me back" }, u.apiKey)).status,
  };
}

async function strangerView(app: any, u: U) {
  return view(app, u, MADE_UP);
}

async function membershipRows(nestId: string, userId: string) {
  const { getDb } = await import("../src/db/client.js");
  return (await getDb().all("SELECT target FROM grants WHERE nest_id = ? AND user_id = ?", [nestId, userId])) as Array<{ target: string }>;
}

describe("B-1: every removal leaves the person where a never-member stands", () => {
  it("B-1 control: before any removal, Tess and Lena reach Fernhill and #builds", async () => {
    const { app, tess, lena, nestId } = await setup();
    for (const u of [tess, lena]) {
      const v = await view(app, u, nestId);
      expect(v.inList).toBe(true);
      expect(v.nest.startsWith("200")).toBe(true);
    }
  });

  it("B-1 Tess removed from the shared team: nest gone, same answers as a made-up nest id, no channel share left", async () => {
    const { app, priya, tess, nestId, teamId } = await setup();
    const r = await jsonRequest(app, "DELETE", `/teams/${teamId}/members/${tess.userId}`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(await membershipRows(nestId, tess.userId)).toEqual([]);
    const v = await view(app, tess, nestId);
    expect(v.inList).toBe(false);
    expect(v).toEqual({ ...(await strangerView(app, tess)), inList: false });
  });

  it("B-1 Lena leaves Fernhill herself: nest gone, same answers as a made-up nest id, no channel share left", async () => {
    const { app, lena, nestId } = await setup();
    const r = await jsonRequest(app, "POST", `/me/nests/${nestId}/leave`, {}, lena.apiKey);
    expect(r.data).toEqual({ left: true });
    expect(await membershipRows(nestId, lena.userId)).toEqual([]);
    const v = await view(app, lena, nestId);
    expect(v.inList).toBe(false);
    expect(v).toEqual({ ...(await strangerView(app, lena)), inList: false });
  });

  it("B-1 the team unshared from the nest: its members keep nothing", async () => {
    const { app, priya, tess, nestId, teamId } = await setup();
    const r = await jsonRequest(app, "DELETE", `/nests/${nestId}/teams/${teamId}`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(await membershipRows(nestId, tess.userId)).toEqual([]);
    expect((await view(app, tess, nestId)).inList).toBe(false);
  });

  it("B-1 the team deleted: its members keep nothing", async () => {
    const { app, priya, tess, nestId, teamId } = await setup();
    const r = await jsonRequest(app, "DELETE", `/teams/${teamId}`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(await membershipRows(nestId, tess.userId)).toEqual([]);
    expect((await view(app, tess, nestId)).inList).toBe(false);
  });

  it("B-1 Mallory removed as a collaborator still matches a never-member (W-2 stays fixed)", async () => {
    const { app, priya, mallory, nestId } = await setup();
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, priya.apiKey);
    const row = (list.data.collaborators as Array<{ id: string; email?: string; user_email?: string }>).find((c) => (c.email ?? c.user_email) === mallory.email);
    const r = await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row!.id}`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    expect(await membershipRows(nestId, mallory.userId)).toEqual([]);
    expect(await view(app, mallory, nestId)).toEqual({ ...(await strangerView(app, mallory)), inList: false });
  });

  it("B-1 someone who still reaches the nest another way keeps their channel membership", async () => {
    const { app, priya, lena, nestId, teamId } = await setup();
    // Lena is a collaborator AND on the team; leaving the team is not leaving the nest.
    const add = await jsonRequest(app, "POST", `/teams/${teamId}/members`, { user_id: lena.userId, role: "viewer" }, priya.apiKey);
    expect(add.status, JSON.stringify(add.data)).toBe(201);
    const r = await jsonRequest(app, "DELETE", `/teams/${teamId}/members/${lena.userId}`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect((await membershipRows(nestId, lena.userId)).map((g) => g.target)).toContain("nodes/channels/builds");
    expect((await view(app, lena, nestId)).inList).toBe(true);
  });
});
