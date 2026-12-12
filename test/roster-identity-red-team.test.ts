/**
 * Rollup 4 G1 red team (2026-12-11), on the head that fixed the walk-through.
 *
 * R-1: naming someone by user id turned an id into their email. Ids are easy
 * to come by (GET /nests/:id gives the owner's), so on a shared deployment
 * POST /collaborators {user_id} answered the unconfirmed billing 409 with the
 * person's address, and POST /teams/:id/members {user_id} put it in the team.
 * Now an id is taken only for someone the caller already works with (the same
 * people the add-a-person directory offers them); any other id gets the same
 * answer as one that belongs to nobody.
 *
 * R-2: a steward on ONE document of a public nest read the whole roster
 * (/mentionable, and names in a comment's mentions), because canSeeRoster
 * counted any steward. A document or tag steward reaches the nest like a
 * share holder, so the roster is not theirs either.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let admin: User, priya: User, vic: User, carol: User, alice: User, steve: User, sam: User;
let fern: string, globex: string, commons: string, doc: string;

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);
const strip = (r: any) => ({ status: r.status, body: JSON.stringify(r.data) });

beforeAll(async () => {
  process.env.SHARED_DEPLOYMENT = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["admin@server.test"] });
  admin = await registerUser(app, "admin@server.test", "Server Admin");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic Reyes");
  carol = await registerUser(app, "carol@globex.test", "Carol Glob");
  await resetAuthRateLimit();
  alice = await registerUser(app, "alice@acme.test", "Alice Secret");
  steve = await registerUser(app, "steve@fernhill.test", "Steve Doc");
  await resetAuthRateLimit();
  sam = await registerUser(app, "sam@fernhill.test", "Sam Share");

  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  expect((await post(priya, `/nests/${fern}/collaborators`, { email: vic.email, permission: "read" })).status).toBeLessThan(300);
  globex = (await post(carol, "/nests", { name: "Globex" })).data.nest.id;
  // Alice owns a nest of her own, so her id is easy to read for anyone who can see it.
  const acme = (await post(alice, "/nests", { name: "Acme" })).data.nest.id;
  expect(acme).toBeTruthy();

  commons = (await post(priya, "/nests", { name: "Commons" })).data.nest.id;
  const pub = await jsonRequest(app, "PATCH", `/nests/${commons}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey);
  expect(pub.status, JSON.stringify(pub.data)).toBe(200);
  const d = await post(priya, `/nests/${commons}/nodes`, { title: "Handbook", content: "# Handbook" });
  doc = d.data.node.id;
  expect((await post(priya, `/nests/${commons}/collaborators`, { email: vic.email, permission: "read" })).status).toBeLessThan(300);
  const st = await post(priya, `/nests/${commons}/stewards`, { scope: "document", nodePattern: doc, email: steve.email, role: "reviewer" });
  expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);
  const g = await post(priya, `/nests/${commons}/grants`, { target_type: "document", target: doc, email: sam.email, role: "read" });
  expect(g.status, JSON.stringify(g.data)).toBe(201);
});

afterAll(() => {
  delete process.env.SHARED_DEPLOYMENT;
  env?.cleanup?.();
});

describe("R-1 a user id is not a way to learn an email", () => {
  it("POST /collaborators {user_id}: someone Carol doesn't work with answers like an id nobody has, with no address", async () => {
    const seen = await post(carol, `/nests/${globex}/collaborators`, { user_id: alice.userId, permission: "write" });
    const none = await post(carol, `/nests/${globex}/collaborators`, { user_id: "00000000-0000-4000-8000-000000000000", permission: "write" });
    expect(JSON.stringify(seen.data)).not.toContain(alice.email);
    expect(strip(seen)).toEqual(strip(none));
    // At a level with no billing step too.
    const read = await post(carol, `/nests/${globex}/collaborators`, { user_id: alice.userId, permission: "read" });
    expect(JSON.stringify(read.data)).not.toContain(alice.email);
    expect(strip(read)).toEqual(strip(await post(carol, `/nests/${globex}/collaborators`, { user_id: "00000000-0000-4000-8000-000000000000", permission: "read" })));
    expect((await get(carol, `/nests/${globex}/collaborators`)).data.collaborators ?? []).toHaveLength(0);
  });

  it("POST /teams/:id/members {user_id}: the same", async () => {
    const team = (await post(carol, "/teams", { name: "Globex Writers" })).data.team;
    const seen = await post(carol, `/teams/${team.id}/members`, { user_id: alice.userId, role: "viewer" });
    const none = await post(carol, `/teams/${team.id}/members`, { user_id: "00000000-0000-4000-8000-000000000000", role: "viewer" });
    expect(JSON.stringify(seen.data)).not.toContain(alice.email);
    expect(strip(seen)).toEqual(strip(none));
  });

  it("an id sent with an address is checked the same way (the id is what the add uses)", async () => {
    const team = (await post(carol, "/teams", { name: "Globex Both" })).data.team;
    const t = await post(carol, `/teams/${team.id}/members`, { user_id: alice.userId, email: "throwaway@globex.test", role: "viewer" });
    expect(JSON.stringify(t.data)).not.toContain(alice.email);
    const c = await post(carol, `/nests/${globex}/collaborators`, { user_id: alice.userId, email: "throwaway@globex.test", permission: "read" });
    expect(JSON.stringify(c.data)).not.toContain(alice.email);
    expect(strip(c)).toEqual(strip(await post(carol, `/nests/${globex}/collaborators`, { user_id: "00000000-0000-4000-8000-000000000000", email: "throwaway@globex.test", permission: "read" })));
  });

  it("an id is still taken for someone the caller already works with, and from a server admin", async () => {
    // Vic is on Priya's Fernhill, so Priya may name him by id on a new nest.
    const other = (await post(priya, "/nests", { name: "Other" })).data.nest.id;
    const r = await post(priya, `/nests/${other}/collaborators`, { user_id: vic.userId, permission: "read" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const a = await post(admin, `/nests/${(await post(admin, "/nests", { name: "Admin" })).data.nest.id}/collaborators`, { user_id: alice.userId, permission: "read" });
    expect(a.status, JSON.stringify(a.data)).toBe(201);
  });
});

describe("R-2 a steward on one document is not shown the roster", () => {
  it("/mentionable answers Steve as it answers Sam (a share on the same document)", async () => {
    const s = await get(steve, `/nests/${commons}/mentionable`);
    const g = await get(sam, `/nests/${commons}/mentionable`);
    expect(s.status).toBe(g.status);
    expect(JSON.stringify(s.data)).not.toContain(vic.email);
  });

  it("a comment from Steve naming a roster member and a stranger gets the same answer", async () => {
    const say = async (who: string) => {
      const r = await post(steve, `/nests/${commons}/nodes/${enc(doc)}/annotations`, { body: `@${who} please look` });
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      const { thread: _t, comment_id: _c, ...rest } = r.data;
      return rest;
    };
    const known = await say(vic.email);
    const unknown = await say("nobody@nowhere.test");
    expect(JSON.stringify(known)).not.toContain("Vic Reyes");
    expect(known.needs_access).toBeUndefined();
    expect(JSON.stringify(known).replace(vic.email, "X")).toEqual(JSON.stringify(unknown).replace("nobody@nowhere.test", "X"));
  });

  it("Steve is still listed as a steward, not a share holder: a channel's audience counts him (PO-1757)", async () => {
    const { listNestPeople } = await import("../src/nests/people-service.js");
    const people = await listNestPeople(commons);
    expect(people.find((p) => p.email === steve.email)).toMatchObject({ source: "steward", partial: true });
    expect(people.find((p) => p.email === sam.email)).toMatchObject({ source: "grant" });
    expect(people.find((p) => p.email === vic.email)?.partial).toBeUndefined();
  });
});
