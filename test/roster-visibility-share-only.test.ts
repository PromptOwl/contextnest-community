/**
 * Rollup 4 walk-through (2026-12-11), W-1, W-2 and W-9.
 *
 * W-1: Sam holds a read share on ONE document of Fernhill and nothing else.
 * GET /collaborators and /mentionable refuse him, so the roster is not his to
 * see. Commenting on that document (REST, and MCP context_comment, which is the
 * same fan-out) must not tell him anything the roster would: not a display
 * name, not who was notified, not who cannot edit (`needs_access`). An address
 * on the roster and an address nobody has must get the same answer.
 * The rule lives in ONE place, canSeeRoster (nests/people-service.ts).
 *
 * W-2: Mallory, removed from Fernhill, kept it: the DM and private-channel
 * membership rows outlived her removal and counted as a share, so Fernhill
 * stayed in GET /nests and GET /nests/:id answered 200 with the owner id.
 * Removing someone from a nest removes those rows with the collaborator row,
 * and migration 120 clears the ones already left behind.
 *
 * W-9: a system key named on a document is not offered a follow-up it cannot
 * take (Ask an owner answers it 404).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Database from "better-sqlite3";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, vic: User, sam: User, mallory: User, stranger: User;
let nestId: string;
let serviceLine: string;

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function tool(apiKey: string, name: string, args: Record<string, unknown>, nest = nestId): Promise<any> {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse(((await res.text()).split("\n").find((l: string) => l.startsWith("data: ")) ?? "data: {}").slice(6));
  return body.result ?? body;
}
const textOf = (r: any) => ((r?.content ?? []) as Array<{ text?: string }>).map((p) => p?.text ?? "").join("\n");

/** A REST comment's answer with the per-call ids taken out. */
async function restComment(u: User, address: string) {
  const r = await post(u, `/nests/${nestId}/nodes/${enc(serviceLine)}/annotations`, { body: `@${address} please look` });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const { thread: _t, comment_id: _c, ...rest } = r.data;
  return rest;
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Ortiz");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic Reyes");
  sam = await registerUser(app, "sam@fernhill.test", "Sam Share");
  await resetAuthRateLimit();
  mallory = await registerUser(app, "mallory@fernhill.test", "Mallory Stone");
  stranger = await registerUser(app, "stranger@elsewhere.test", "Stan Ger");
  await resetAuthRateLimit();

  nestId = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const [u, permission] of [
    [alex, "write"],
    [vic, "read"],
    [mallory, "write"],
  ] as const) {
    const r = await post(priya, `/nests/${nestId}/collaborators`, { email: u.email, permission });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const sl = await post(priya, `/nests/${nestId}/nodes`, { title: "Service Line", content: "# Service Line" });
  expect(sl.status, JSON.stringify(sl.data)).toBe(201);
  serviceLine = sl.data.node.id;
  const g = await post(priya, `/nests/${nestId}/grants`, { target_type: "document", target: serviceLine, email: sam.email, role: "read" });
  expect(g.status, JSON.stringify(g.data)).toBe(201);
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("W-1: a share-only person learns nothing about the roster by naming addresses", () => {
  it("control: the roster routes refuse Sam", async () => {
    expect((await get(sam, `/nests/${nestId}/collaborators`)).status).toBe(404);
    expect((await get(sam, `/nests/${nestId}/mentionable`)).status).toBe(404);
  });

  it("REST: naming a reader gives Sam no display name, no notified flag and no needs_access", async () => {
    const r = await restComment(sam, vic.email);
    expect(r.mentions).toEqual([]);
    expect(r).not.toHaveProperty("needs_access");
    expect(JSON.stringify(r)).not.toContain("Vic Reyes");
  });

  it("REST: an address on the roster and one nobody has get byte-identical answers", async () => {
    const known = await restComment(sam, vic.email);
    const editor = await restComment(sam, mallory.email);
    const nobody = await restComment(sam, "nobody@nowhere.test");
    const strangerAns = await restComment(sam, stranger.email);
    // The answers differ only by the address Sam typed, which he already knows.
    const norm = (o: unknown, a: string) => JSON.stringify(o).split(a).join("<addr>");
    expect(norm(known, vic.email)).toBe(norm(nobody, "nobody@nowhere.test"));
    expect(norm(editor, mallory.email)).toBe(norm(nobody, "nobody@nowhere.test"));
    expect(norm(strangerAns, stranger.email)).toBe(norm(nobody, "nobody@nowhere.test"));
  });

  it("MCP: the nest's MCP transport is closed to Sam, the same as to a stranger", async () => {
    const mine = await tool(sam.apiKey, "context_comment", { id: serviceLine, body: `@${vic.email} hi` });
    const theirs = await tool(stranger.apiKey, "context_comment", { id: serviceLine, body: `@${vic.email} hi` });
    expect(JSON.stringify(mine)).toBe(JSON.stringify(theirs));
    expect(JSON.stringify(mine)).not.toContain("Vic Reyes");
  });

  it("REST and MCP on a public nest: a share holder who reads it through its visibility is told nothing either", async () => {
    // Commons is public, so Sam reaches its MCP transport; his document share
    // put him in the people list, which used to count as "on the roster".
    const commons = (await post(priya, "/nests", { name: "Commons" })).data.nest.id as string;
    expect((await post(priya, `/nests/${commons}/collaborators`, { email: vic.email, permission: "read" })).status).toBeLessThan(300);
    const pub = await jsonRequest(app, "PATCH", `/nests/${commons}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey);
    expect(pub.status, JSON.stringify(pub.data)).toBeLessThan(300);
    const doc = (await post(priya, `/nests/${commons}/nodes`, { title: "Notes", content: "# Notes" })).data.node.id as string;
    expect((await post(priya, `/nests/${commons}/grants`, { target_type: "document", target: doc, email: sam.email, role: "read" })).status).toBe(201);
    expect((await get(sam, `/nests/${commons}/mentionable`)).status).toBe(403);

    const say = async (address: string) => {
      const r = await post(sam, `/nests/${commons}/nodes/${enc(doc)}/annotations`, { body: `@${address} please look` });
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      const { thread: _t, comment_id: _c, ...rest } = r.data;
      return rest;
    };
    const ask = async (address: string) => {
      const r = await tool(sam.apiKey, "context_comment", { id: doc, body: `@${address} please look` }, commons);
      expect(r.isError ?? false, textOf(r)).toBe(false);
      const { thread_id: _t, comment_id: _c, ...data } = (r.structuredContent ?? {}) as Record<string, unknown>;
      return { data, text: textOf(r).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "<id>") };
    };
    const norm = (o: unknown, a: string) => JSON.stringify(o).split(a).join("<addr>");
    const restKnown = await say(vic.email);
    expect(restKnown.mentions).toEqual([]);
    expect(restKnown).not.toHaveProperty("needs_access");
    expect(norm(restKnown, vic.email)).toBe(norm(await say("nobody@nowhere.test"), "nobody@nowhere.test"));
    const mcpKnown = await ask(vic.email);
    expect(mcpKnown.text).toContain("Comment"); // the call worked
    expect(mcpKnown.data).not.toHaveProperty("needs_access");
    expect(mcpKnown.text).not.toMatch(/Vic Reyes|reached|matched nobody|Cannot edit/i);
    expect(norm(mcpKnown, vic.email)).toBe(norm(await ask("nobody@nowhere.test"), "nobody@nowhere.test"));
  });

  it("control: a collaborator (Alex) still sees who his mention reached and who cannot edit", async () => {
    const r = await post(alex, `/nests/${nestId}/nodes/${enc(serviceLine)}/annotations`, { body: `@${vic.email} please look` });
    expect(r.status).toBe(201);
    expect(r.data.mentions).toEqual([expect.objectContaining({ kind: "person", display_name: "Vic Reyes" })]);
    expect((r.data.needs_access ?? []).map((n: { email: string }) => n.email)).toEqual([vic.email]);
  });
});

describe("W-9: a system key is not offered a follow-up it cannot take", () => {
  it("a write system key naming a reader gets no needs_access (Ask an owner would 404 for it)", async () => {
    const sys = await post(priya, "/systems", { name: "GitHub sync", capability: "write", nest_ids: [nestId] });
    expect(sys.status, JSON.stringify(sys.data)).toBe(201);
    const key = sys.data.api_key ?? sys.data.apiKey ?? sys.data.key;
    expect(key, JSON.stringify(sys.data)).toBeTruthy();
    const pricing = await post(priya, `/nests/${nestId}/nodes`, { title: "Pricing", content: "# Pricing" });
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${enc(pricing.data.node.id)}`, { content: `# Pricing\n\n@${vic.email}` }, key);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).not.toHaveProperty("needs_access");
  });
});

describe("W-3: an editor's ask for a reader reads right in My Work", () => {
  it("the owner's row names the asker by name; the reader never sees it as his own", async () => {
    const doc = (await post(priya, `/nests/${nestId}/nodes`, { title: "Quotes", content: "# Quotes" })).data.node.id as string;
    const ask = await post(alex, `/nests/${nestId}/access-requests`, { invite_email: vic.email, node_id: doc });
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    const owner = await get(priya, "/me/work");
    const row = (owner.data.items as Array<Record<string, unknown>>).find((w) => w.type === "access" && w.node_id === doc);
    expect(row, JSON.stringify(owner.data.items)).toBeTruthy();
    expect(row).toMatchObject({ requested_by: vic.email, requested_by_name: "Vic Reyes", invited_by: alex.email, invited_by_name: "Alex Ortiz", level: "write" });
    const mine = await get(vic, "/me/work");
    expect((mine.data.waiting as Array<{ type: string }>).filter((w) => w.type === "access")).toEqual([]);
    const asker = await get(alex, "/me/work");
    expect((asker.data.waiting as Array<{ type: string; node_id: string }>).some((w) => w.type === "access" && w.node_id === doc)).toBe(true);
  });
});

describe("W-11: a refused settings change gives a reader and an editor the same, right advice", () => {
  it("Vic (reader) and Alex (editor) get the same 403, and neither is pointed at an access request", async () => {
    const asVic = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { slack_link_access: "off" }, vic.apiKey);
    const asAlex = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { slack_link_access: "off" }, alex.apiKey);
    expect(asVic.status).toBe(403);
    expect(asAlex.status).toBe(403);
    expect(asVic.data.can_request_access).toBeUndefined();
    expect(asVic.data.error).not.toMatch(/request write access/i);
    expect(asVic.data.required_permission).toBe("admin");
    expect(asAlex.data.required_permission).toBe("admin");
  });
});

describe("W-2: someone removed from a nest keeps nothing", () => {
  async function removeMallory() {
    const list = await get(priya, `/nests/${nestId}/collaborators`);
    const row = (list.data.collaborators as Array<{ id: string; email?: string }>).find((c) => c.email === mallory.email);
    expect(row, JSON.stringify(list.data)).toBeTruthy();
    const r = await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row!.id}`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
  }

  it("after removal, Fernhill is gone from her list and answers her 404, as for a stranger", async () => {
    const dm = await post(alex, `/nests/${nestId}/conversations`, { members: [mallory.email] });
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
    expect((await post(alex, `/nests/${nestId}/channels`, { name: "leads", private: true })).status).toBeLessThan(300);
    expect((await post(alex, `/nests/${nestId}/channels/leads/members`, { member: mallory.email })).status).toBe(200);
    expect((await get(mallory, `/nests/${nestId}`)).status).toBe(200);

    await removeMallory();

    const list = await get(mallory, "/nests");
    expect(JSON.stringify(list.data)).not.toContain(nestId);
    const mine = await get(mallory, `/nests/${nestId}`);
    const theirs = await get(stranger, `/nests/${nestId}`);
    expect(mine.status).toBe(404);
    expect(mine.data).toEqual(theirs.data);
    // Every grant that came through her membership went with it.
    const { getDb } = await import("../src/db/client.js");
    const left = await getDb().all("SELECT target FROM grants WHERE nest_id = ? AND user_id = ?", [nestId, mallory.userId]);
    expect(left).toEqual([]);
  });

  it("a member who still reaches the nest keeps their DM (only orphaned membership rows go)", async () => {
    const { getDb } = await import("../src/db/client.js");
    const dm = await post(alex, `/nests/${nestId}/conversations`, { members: [vic.email] });
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
    const before = await getDb().all("SELECT target FROM grants WHERE nest_id = ? AND user_id = ?", [nestId, vic.userId]);
    expect(before.length).toBeGreaterThan(0);
    // Removing someone else leaves Vic's rows alone.
    const { dropOrphanChatMemberships } = await import("../src/chat/orphan-memberships.js");
    await dropOrphanChatMemberships(getDb(), { nestId, userId: vic.userId });
    const after = await getDb().all("SELECT target FROM grants WHERE nest_id = ? AND user_id = ?", [nestId, vic.userId]);
    expect(after).toEqual(before);
  });
});

describe("W-2 migration 120: membership rows already left behind are cleared once", () => {
  it("B-1 deletes a removed person's DM/private channel rows and self-joined public channel rows, keeps members' rows and real document shares", async () => {
    const { runMigrations } = await import("../src/db/migrations.js");
    const db = new Database(":memory:");
    runMigrations(db);
    db.prepare("DELETE FROM schema_migrations WHERE id = '120_orphan_chat_memberships'").run();
    const now = new Date().toISOString();
    db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES ('o','o@x.test','O','x'),('m','m@x.test','M','x'),('r','r@x.test','R','x'),('s','s@x.test','S','x')").run();
    db.prepare("INSERT INTO nests (id, name, slug, user_id) VALUES ('n','N','n','o')").run();
    db.prepare("INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by, granted_at) VALUES ('c','n','m','write','o',?)").run(now);
    const grant = db.prepare(
      "INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at) VALUES (?, 'n', 'document', ?, ?, 'read', 'o', ?, ?)",
    );
    grant.run("g1", "nodes/conversations/11111111-1111-1111-1111-111111111111", "r", now, now); // r was removed
    grant.run("g2", "nodes/channels/leads", "r", now, now); // r was removed
    grant.run("g3", "nodes/handover", "r", now, now); // a real share: kept
    grant.run("g4", "nodes/conversations/11111111-1111-1111-1111-111111111111", "m", now, now); // a member: kept
    // A public channel's share may be an owner's deliberate share to a guest
    // (POST /grants allows it there): the migration can't tell, so it stays.
    grant.run("g5", "nodes/channels/general", "r", now, now);
    // B-1 (walk-through 2): the row r made by joining a public channel
    // themselves (granted_by is r's own address) is never a guest share: cleared.
    db.prepare(
      "INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at) VALUES ('g6', 'n', 'document', 'nodes/channels/builds', 'r', 'read', 'R@x.test', ?, ?)",
    ).run(now, now);
    db.prepare("INSERT INTO node_tag_index (nest_id, node_id, tag_name) VALUES ('n', 'nodes/channels/leads', 'private')").run();
    // s is a document-scope steward, so still on the nest (addedToNest): their DM stays.
    db.prepare("INSERT INTO stewards (id, nest_id, scope, node_pattern, user_email, role, assigned_by) VALUES ('st', 'n', 'document', 'nodes/handover', 's@x.test', 'reviewer', 'o@x.test')").run();
    grant.run("g7", "nodes/conversations/11111111-1111-1111-1111-111111111111", "s", now, now);
    runMigrations(db);
    const ids = (db.prepare("SELECT id FROM grants ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toEqual(["g3", "g4", "g5", "g7"]);
    db.close();
  });
});
