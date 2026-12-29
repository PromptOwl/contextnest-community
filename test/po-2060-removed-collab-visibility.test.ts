/**
 * po-2060: Removing a collaborator while a nest is org- or public-visible must
 * revoke their chat membership rows immediately, so switching the nest back
 * to private never lets them regain visibility of the nest or #general.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createTestApp, jsonRequest, registerUser, setupTestEnv } from "./helpers.js";
import { getDb } from "../src/db/client.js";

describe("po-2060 removed collaborator does not regain access after visibility change", () => {
  const env = setupTestEnv();
  let app: any;
  let priya: any;
  let dana: any;

  const post = (path: string, body: unknown, who: any) => jsonRequest(app, "POST", path, body, who.apiKey);
  const patch = (path: string, body: unknown, who: any) => jsonRequest(app, "PATCH", path, body, who.apiKey);
  const get = (path: string, who: any) => jsonRequest(app, "GET", path, undefined, who.apiKey);
  const del = (path: string, who: any) => jsonRequest(app, "DELETE", path, undefined, who.apiKey);

  const chatRows = (nestId: string) =>
    getDb().all(
      `SELECT id FROM grants WHERE nest_id = ? AND user_id = ? AND (target LIKE 'nodes/channels/%' OR target LIKE 'nodes/conversations/%')`,
      [nestId, dana.userId],
    );

  beforeAll(async () => {
    // Off in the test env; without #general Dana has no chat row to lose.
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.GENERAL_CHANNEL = "true";
    app = await createTestApp("key");
    priya = await registerUser(app, "priya@fernhill.test", "Priya");
    dana = await registerUser(app, "dana@fernhill.test", "Dana");
  });
  afterAll(() => {
    delete process.env.TEAM_CHAT_ENABLED;
    delete process.env.GENERAL_CHANNEL;
    return env.cleanup();
  });

  for (const vis of ["org", "public"] as const) {
    it(`removing a collaborator on a ${vis} nest and switching back to private revokes all visibility`, async () => {
      const nestRes = await post("/nests", { name: `PO2060-${vis}` }, priya);
      expect(nestRes.status).toBe(201);
      const nestId = nestRes.data.nest.id;

      // Widen visibility to org or public.
      const widen = await patch(
        `/nests/${nestId}/visibility`,
        { visibility: vis, ...(vis === "public" ? { acknowledge_public: true } : {}) },
        priya,
      );
      expect(widen.status).toBe(200);

      // Invite Dana (joins #general automatically via settleGainedAccess).
      const add = await post(
        `/nests/${nestId}/collaborators`,
        { email: dana.email, permission: "read" },
        priya,
      );
      expect(add.status).toBe(201);
      const collabId = add.data.collaborator?.id ?? add.data.id;
      expect(collabId).toBeTruthy();
      expect(await chatRows(nestId), "Dana is in #general").toHaveLength(1);

      // Remove Dana while nest is still org/public.
      const rem = await del(`/nests/${nestId}/collaborators/${collabId}`, priya);
      expect(rem.status).toBe(200);

      // Her chat membership rows must already be gone.
      expect(await chatRows(nestId)).toEqual([]);

      // Switch nest back to private.
      const narrow = await patch(`/nests/${nestId}/visibility`, { visibility: "private" }, priya);
      expect(narrow.status).toBe(200);

      // Dana must be a complete stranger: absent from /nests, 404 on nest & nodes.
      const list = await get("/nests", dana);
      expect((list.data.nests ?? []).find((n: any) => n.id === nestId)).toBeUndefined();
      expect((await get(`/nests/${nestId}`, dana)).status).toBe(404);
      expect((await get(`/nests/${nestId}/nodes`, dana)).status).toBe(404);
    });
  }

  it("sweeps pre-existing orphan chat grants when narrowing a nest to private", async () => {
    const nestRes = await post("/nests", { name: "PO2060-sweep" }, priya);
    const nestId = nestRes.data.nest.id;
    await patch(`/nests/${nestId}/visibility`, { visibility: "org" }, priya);

    // Simulate a legacy orphan grant left behind before this fix.
    const now = new Date().toISOString();
    await getDb().run(
      `INSERT INTO grants (id, nest_id, user_id, target_type, target, role, granted_by, created_at, updated_at)
       VALUES (?, ?, ?, 'document', 'nodes/channels/general', 'read', ?, ?, ?)`,
      [`orphan-${Date.now()}`, nestId, dana.userId, dana.email, now, now],
    );

    const narrow = await patch(`/nests/${nestId}/visibility`, { visibility: "private" }, priya);
    expect(narrow.status).toBe(200);

    expect((await get(`/nests/${nestId}`, dana)).status).toBe(404);
    expect((await get(`/nests/${nestId}/nodes`, dana)).status).toBe(404);
  });

  it("the nest does not become private when the sweep fails", async () => {
    const nestId = (await post("/nests", { name: "PO2060-atomic" }, priya)).data.nest.id;
    await patch(`/nests/${nestId}/visibility`, { visibility: "org" }, priya);
    await getDb().run(
      `INSERT INTO grants (id, nest_id, user_id, target_type, target, role, granted_by, created_at, updated_at)
       VALUES ('orphan-atomic', ?, ?, 'document', 'nodes/channels/general', 'read', ?, '2026-12-01', '2026-12-01')`,
      [nestId, dana.userId, dana.email],
    );
    await getDb().run("CREATE TRIGGER no_sweep BEFORE DELETE ON grants BEGIN SELECT RAISE(ABORT, 'no sweep'); END", []);
    try {
      expect((await patch(`/nests/${nestId}/visibility`, { visibility: "private" }, priya)).status).toBe(500);
    } finally {
      await getDb().run("DROP TRIGGER no_sweep", []);
    }
    expect(await getDb().get("SELECT visibility FROM nests WHERE id = ?", [nestId])).toEqual({ visibility: "org" });
  });

  it("keeps a channel the owner shared with a guest when the nest becomes private", async () => {
    const nestId = (await post("/nests", { name: "PO2060-guest" }, priya)).data.nest.id;
    await patch(`/nests/${nestId}/visibility`, { visibility: "org" }, priya);
    const share = await post(
      `/nests/${nestId}/grants`,
      { email: dana.email, target_type: "document", target: "nodes/channels/general", role: "read" },
      priya,
    );
    expect(share.status).toBe(201);

    expect((await patch(`/nests/${nestId}/visibility`, { visibility: "private" }, priya)).status).toBe(200);

    expect(await chatRows(nestId)).toHaveLength(1);
    expect((await get(`/nests/${nestId}/nodes/nodes/channels/general`, dana)).status).toBe(200);
  });

  it("migration 133 clears the rows on nests that are already private, and keeps guest shares", async () => {
    const { runMigrations } = await import("../src/db/migrations.js");
    const db = new Database(":memory:");
    runMigrations(db);
    db.prepare("DELETE FROM schema_migrations WHERE id = '133_orphan_chat_memberships_again'").run();
    db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES ('o','o@x.test','O','x'),('r','r@x.test','R','x')").run();
    db.prepare("INSERT INTO nests (id, name, slug, user_id) VALUES ('n','N','n','o')").run();
    const grant = db.prepare(
      "INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at) VALUES (?, 'n', 'document', ?, 'r', 'read', ?, '2026-12-01', '2026-12-01')",
    );
    grant.run("left-behind", "nodes/channels/general", "r@x.test");
    grant.run("guest-share", "nodes/channels/builds", "o@x.test");
    runMigrations(db);
    expect(db.prepare("SELECT id FROM grants").all()).toEqual([{ id: "guest-share" }]);
    db.close();
  });
});
