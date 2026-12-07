/**
 * PO-1597: an @mention never changes who can read a nest.
 *
 * Before the fix, with the people directory on (PEOPLE_SUGGEST_ALL_USERS), a
 * write+ author who @mentioned someone off the nest added that person as a
 * `read` collaborator, with no sharing step. A removed member came back the
 * same way, and so did a server admin who was never added. Sharing is the one
 * way in: the collaborators screen or MCP `context_share_nest`.
 *
 * Example ids are the ones on the ticket (EX-1 … EX-7). The tests share one nest
 * and run in order: EX-3 removes Dana, EX-7 needs EX-1, EX-2 and EX-6 first.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const SUPER = "sal.super@fernhill.test";
const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, sal: User, sup: User;
let nestId: string;
const BUILDS = "nodes/channels/builds";

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);

async function collaborators(): Promise<string[]> {
  const r = await get(priya, `/nests/${nestId}/collaborators`);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return (r.data.collaborators as Array<{ email: string }>).map((c) => c.email.toLowerCase());
}

async function mentionsOf(u: User): Promise<number> {
  const r = await get(u, "/me/notifications");
  return ((r.data.notifications ?? []) as Array<{ kind: string; nest_id?: string }>).filter((n) => n.kind === "mention").length;
}

async function say(u: User, body: string) {
  const r = await post(u, `/nests/${nestId}/nodes/${enc(BUILDS)}/annotations`, { body });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
}

beforeAll(async () => {
  // The bug needs the directory on: with it off, an outsider never resolved.
  process.env.PEOPLE_SUGGEST_ALL_USERS = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: [SUPER] });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana Editor");
  sal = await registerUser(app, "sal@fernhill.test", "Sal Outsider");
  await resetAuthRateLimit();
  sup = await registerUser(app, SUPER, "Sully Super");
  await resetAuthRateLimit();

  nestId = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const [u, permission] of [
    [alex, "write"],
    [dana, "write"],
  ] as const) {
    const r = await post(priya, `/nests/${nestId}/collaborators`, { email: u.email, permission });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  expect((await post(priya, `/nests/${nestId}/channels`, { name: "builds", purpose: "Builds" })).status).toBeLessThan(300);
  expect((await post(priya, `/nests/${nestId}/nodes`, { title: "Service Line", content: "# Service Line" })).status).toBe(201);
});

afterAll(() => {
  delete process.env.PEOPLE_SUGGEST_ALL_USERS;
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1597: an @mention never grants nest access", () => {
  it("EX-1: the owner mentions an outsider in a channel: no collaborator row, no mention, no access", async () => {
    await say(priya, `Manual repro mention @${sal.email}`);
    expect(await collaborators()).not.toContain(sal.email);
    expect(await mentionsOf(sal)).toBe(0);
    expect((await get(sal, `/nests/${nestId}`)).status).toBe(404);
    expect((await get(sal, `/nests/${nestId}/channels/builds`)).status).toBe(404);
  });

  it("EX-2: the owner mentions an outsider in a document comment: same", async () => {
    const r = await post(priya, `/nests/${nestId}/nodes/nodes/service-line/annotations`, { body: `cc @${sal.email}` });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(await collaborators()).not.toContain(sal.email);
    expect(await mentionsOf(sal)).toBe(0);
    expect((await get(sal, `/nests/${nestId}/nodes/nodes/service-line`)).status).toBe(404);
  });

  it("EX-3: a removed member who is mentioned again does not come back", async () => {
    const list = await get(priya, `/nests/${nestId}/collaborators`);
    const row = (list.data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email.toLowerCase() === dana.email);
    expect(row).toBeTruthy();
    const del = await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row!.id}`, undefined, priya.apiKey);
    expect(del.status, JSON.stringify(del.data)).toBeLessThan(300);
    const before = await mentionsOf(dana);
    await say(alex, `@${dana.email} can you check the build?`);
    expect(await collaborators()).not.toContain(dana.email);
    expect(await mentionsOf(dana)).toBe(before);
    expect((await get(dana, `/nests/${nestId}`)).status).toBe(404);
  });

  it("EX-4: a server admin who was never added is mentioned: no mention, no collaborator row, still no chat", async () => {
    await say(priya, `@${SUPER} please look`);
    expect(await collaborators()).not.toContain(SUPER);
    expect(await mentionsOf(sup)).toBe(0);
    expect((await get(sup, `/nests/${nestId}/channels/builds`)).status).toBe(404);
  });

  it("EX-5: a mention of a member still reaches them (control)", async () => {
    const before = await mentionsOf(alex);
    await say(priya, `@${alex.email} ship it`);
    expect(await mentionsOf(alex)).toBe(before + 1);
  });

  it("EX-6: the owner can still share the nest on purpose", async () => {
    const r = await post(priya, `/nests/${nestId}/collaborators`, { email: sal.email, permission: "read" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect((await get(sal, `/nests/${nestId}`)).status).toBe(200);
  });

  // Review fix: the mentions in EX-1 and EX-2 reached nobody when they were
  // written, so they must not turn up later. Before, they were indexed for Sal
  // and appeared in their My Work and chat badge as soon as EX-6 shared the nest.
  it("EX-7: a mention written while they were off the nest does not appear once they are shared in", async () => {
    const work = await get(sal, "/me/work");
    expect(work.status, JSON.stringify(work.data)).toBe(200);
    const mine = ((work.data.mentions ?? []) as Array<{ nest_id: string }>).filter((m) => m.nest_id === nestId);
    expect(mine, JSON.stringify(mine)).toHaveLength(0);
    const unread = await get(sal, "/me/chat/unread");
    expect(unread.data.mentions ?? 0).toBe(0);
  });
});
