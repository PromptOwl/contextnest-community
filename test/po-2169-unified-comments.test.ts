import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
} from "./helpers.js";
import { getRawSqliteDb } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";

/**
 * po-2169: Unified comment store (REST comments -> annotation_threads /
 * annotation_comments).
 *
 * Covers AC-1 through AC-8:
 * - AC-1: REST POST .../comments appears in the web comments panel API (.../annotations)
 * - AC-2: Pre-migration REST comments + replies keep author, time, and text
 * - AC-3: Resolving via panel API makes REST GET .../comments return status "resolved"
 * - AC-4: Reopening via panel API makes REST GET .../comments return status "open"
 * - AC-5: Existing comment IDs remain valid for parentId and resolve routes
 * - AC-6: Re-running migrations produces no duplicate comments
 * - AC-7: Unauthorized reader cannot see comments exist
 * - AC-8: Activity log shows each REST comment exactly once
 */
describe("po-2169: unified comment store", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: { apiKey: string; userId: string; email: string };
  let outsider: { apiKey: string; userId: string; email: string };
  let nestId: string;
  let nodeId: string;

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", { superAdmins: ["owner@po2169.test"] });
    owner = await registerUser(app, "owner@po2169.test", "Owner");
    outsider = await registerUser(app, "outsider@po2169.test", "Outsider");

    const { data: nestData } = await jsonRequest(
      app,
      "POST",
      "/nests",
      { name: "Unified Comments Nest" },
      owner.apiKey,
    );
    nestId = nestData.nest.id;

    const { data: nodeData } = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Spec Doc", content: "# Spec\n\nUnified comments test." },
      owner.apiKey,
    );
    nodeId = nodeData.node.id;
  }, 30000);

  afterAll(() => env.cleanup());

  const restComments = (suffix = "") =>
    `/nests/${nestId}/nodes/${nodeId}/comments${suffix}`;
  const panelAnnotations = (suffix = "") =>
    `/nests/${nestId}/nodes/${nodeId}/annotations${suffix}`;

  it("AC-1, AC-3, AC-4: REST comment appears in panel API, and panel resolve/reopen sync back to REST", async () => {
    const created = await jsonRequest(
      app,
      "POST",
      restComments(),
      { body: "Posted via REST for panel", anchor: { start: 0, end: 4, text: "Spec" } },
      owner.apiKey,
    );
    expect(created.status).toBe(201);
    const id = created.data.comment.id;
    expect(created.data.comment.anchor).toEqual({ start: 0, end: 4, text: "Spec" });

    // AC-1: visible in the web comments panel API (.../annotations)
    const panel = await jsonRequest(app, "GET", panelAnnotations(), undefined, owner.apiKey);
    expect(panel.status).toBe(200);
    const thread = panel.data.threads.find((t: any) => t.id === id);
    expect(thread).toBeTruthy();
    expect(thread.comments[0].id).toBe(id);
    expect(thread.comments[0].body).toBe("Posted via REST for panel");
    expect(thread.status).toBe("open");

    // AC-3: resolve in panel -> REST returns resolved
    const resolved = await jsonRequest(
      app,
      "POST",
      panelAnnotations(`/${id}/resolve`),
      {},
      owner.apiKey,
    );
    expect(resolved.status).toBe(200);

    const restAfterResolve = await jsonRequest(app, "GET", restComments(), undefined, owner.apiKey);
    expect(restAfterResolve.status).toBe(200);
    const cResolved = restAfterResolve.data.comments.find((c: any) => c.id === id);
    expect(cResolved.status).toBe("resolved");
    expect(cResolved.resolvedBy).toBe("owner@po2169.test");

    // AC-4: reopen in panel -> REST returns open
    const reopened = await jsonRequest(
      app,
      "POST",
      panelAnnotations(`/${id}/reopen`),
      {},
      owner.apiKey,
    );
    expect(reopened.status).toBe(200);

    const restAfterReopen = await jsonRequest(app, "GET", restComments(), undefined, owner.apiKey);
    expect(restAfterReopen.status).toBe(200);
    const cReopened = restAfterReopen.data.comments.find((c: any) => c.id === id);
    expect(cReopened.status).toBe("open");
  });

  it("AC-2, AC-5, AC-6: migration copies legacy comments + nested replies, keeps IDs, and is idempotent", async () => {
    const db = getRawSqliteDb()!;
    const rootId = "legacy-root-2169";
    const replyId = "legacy-reply-2169";
    const nestedId = "legacy-nested-2169";

    db.prepare(
      `INSERT INTO comments (id, nest_id, node_id, author, body, status, created_at, anchor_text)
       VALUES (?, ?, ?, ?, ?, 'open', '2026-01-01 10:00:00', 'Unified')`,
    ).run(rootId, nestId, nodeId, "owner@po2169.test", "Legacy root comment");
    db.prepare(
      `INSERT INTO comments (id, nest_id, node_id, parent_id, author, body, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', '2026-01-01 10:01:00')`,
    ).run(replyId, nestId, nodeId, rootId, "owner@po2169.test", "Legacy first reply");
    db.prepare(
      `INSERT INTO comments (id, nest_id, node_id, parent_id, author, body, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', '2026-01-01 10:02:00')`,
    ).run(nestedId, nestId, nodeId, replyId, "owner@po2169.test", "Legacy nested reply");

    // Re-run migration 134 by clearing its marker once, then running a second time with marker intact
    db.prepare("DELETE FROM schema_migrations WHERE id = '134_unify_comments'").run();
    runMigrations(db);
    // Run again to verify idempotency (AC-6)
    db.prepare("DELETE FROM schema_migrations WHERE id = '134_unify_comments'").run();
    runMigrations(db);

    const panel = await jsonRequest(app, "GET", panelAnnotations(), undefined, owner.apiKey);
    expect(panel.status).toBe(200);
    const thread = panel.data.threads.find((t: any) => t.id === rootId);
    expect(thread).toBeTruthy();
    expect(thread.comments.map((c: any) => c.id)).toEqual([rootId, replyId, nestedId]);
    expect(thread.comments.map((c: any) => c.body)).toEqual([
      "Legacy root comment",
      "Legacy first reply",
      "Legacy nested reply",
    ]);
    expect(thread.comments[0].createdAt).toBe("2026-01-01 10:00:00");
    expect(thread.comments[0].author).toBe("owner@po2169.test");

    // AC-5: replying with pre-migration id as parentId works
    const newReply = await jsonRequest(
      app,
      "POST",
      restComments(),
      { body: "Reply to legacy ID", parentId: replyId },
      owner.apiKey,
    );
    expect(newReply.status).toBe(201);
    expect(newReply.data.comment.parentId).toBe(rootId);

    // AC-5: resolving pre-migration id works
    const resolved = await jsonRequest(
      app,
      "POST",
      restComments(`/${rootId}/resolve`),
      {},
      owner.apiKey,
    );
    expect(resolved.status).toBe(200);
    expect(resolved.data.comment.status).toBe("resolved");
  });

  it("AC-7: unauthorized reader cannot see comments exist", async () => {
    const rest = await jsonRequest(app, "GET", restComments(), undefined, outsider.apiKey);
    expect([403, 404]).toContain(rest.status);

    const panel = await jsonRequest(app, "GET", panelAnnotations(), undefined, outsider.apiKey);
    expect([403, 404]).toContain(panel.status);
  });

  it("AC-8: activity log shows each REST comment exactly once", async () => {
    const marker = "Unique REST comment for activity AC-8";
    const created = await jsonRequest(
      app,
      "POST",
      restComments(),
      { body: marker },
      owner.apiKey,
    );
    expect(created.status).toBe(201);

    const activity = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes/${nodeId}/activity`,
      undefined,
      owner.apiKey,
    );
    expect(activity.status).toBe(200);
    const hits = activity.data.activity.filter((e: any) => e.detail?.includes(marker));
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe("comment");
  });

  /** Insert legacy rows, then run the copy as an upgrade does. */
  const migrateLegacy = (rows: Array<Record<string, unknown>>) => {
    const db = getRawSqliteDb()!;
    for (const r of rows) {
      const row: Record<string, unknown> = { nest_id: nestId, node_id: nodeId, author: owner.email, created_at: "2026-01-02 10:00:00", ...r };
      const cols = Object.keys(row);
      db.prepare(`INSERT INTO comments (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...Object.values(row));
    }
    db.prepare("DELETE FROM schema_migrations WHERE id = '134_unify_comments'").run();
    runMigrations(db);
  };
  const list = async (path: string) => (await jsonRequest(app, "GET", path, undefined, owner.apiKey)).data;

  it("AC-2: the migration keeps offsets, resolution and replies at any depth", async () => {
    const deep = Array.from({ length: 40 }, (_, i) => ({ id: `deep-${i}`, body: `deep ${i}`, ...(i ? { parent_id: `deep-${i - 1}` } : {}) }));
    migrateLegacy([
      { id: "span", body: "span only", anchor_start: 3, anchor_end: 9 },
      { id: "quoted", body: "quoted", anchor_start: 3, anchor_end: 9, anchor_text: "Unified", status: "resolved", resolved_by: owner.email, resolved_at: "2026-01-02 11:00:00" },
      ...deep,
    ]);
    const { comments } = await list(restComments());
    const byId = (id: string) => comments.find((c: any) => c.id === id);
    expect(byId("span").anchor).toEqual({ start: 3, end: 9 });
    expect(byId("quoted")).toMatchObject({
      anchor: { start: 3, end: 9, text: "Unified" }, status: "resolved", resolvedBy: owner.email, resolvedAt: "2026-01-02 11:00:00",
    });
    expect(byId("deep-39").parentId).toBe("deep-0");

    const { threads } = await list(panelAnnotations());
    expect(threads.find((t: any) => t.id === "span").anchor).toBeNull();
    // All 40 share one second: the root still comes first.
    const thread = threads.find((t: any) => t.id === "deep-0");
    expect(thread.comments).toHaveLength(40);
    expect(thread.comments[0].id).toBe("deep-0");
  });

  it("AC-8: resolving a thread with replies logs one comment_resolved, on both activity logs", async () => {
    const root = (await jsonRequest(app, "POST", restComments(), { body: "resolve me once" }, owner.apiKey)).data.comment;
    await jsonRequest(app, "POST", restComments(), { body: "a reply", parentId: root.id }, owner.apiKey);
    expect((await jsonRequest(app, "POST", restComments(`/${root.id}/resolve`), {}, owner.apiKey)).status).toBe(200);
    const { activity } = await list(`/nests/${nestId}/activity`);
    const hits = activity.filter((e: any) => e.type === "comment_resolved" && e.refId === root.id);
    expect(hits).toHaveLength(1);
    expect(hits[0].detail).toBe("resolve me once");

    const { getScopedActivity } = await import("../src/governance/scoped-activity-service.js");
    const page = await getScopedActivity({ nestId, scope: { nodeId }, limit: 200, offset: 0 });
    expect(page.items.filter((i) => i.id === `cr:${root.id}`)).toHaveLength(1);
  });

  it("a REST reply reopens a resolved thread, as a panel reply does", async () => {
    const root = (await jsonRequest(app, "POST", restComments(), { body: "closed too soon" }, owner.apiKey)).data.comment;
    await jsonRequest(app, "POST", restComments(`/${root.id}/resolve`), {}, owner.apiKey);
    const reply = await jsonRequest(app, "POST", restComments(), { body: "one more thing", parentId: root.id }, owner.apiKey);
    expect(reply.data.comment).toMatchObject({ parentId: root.id, status: "open" });
  });

  it("chat messages stay out of the REST list and both activity logs", async () => {
    const db = getRawSqliteDb()!;
    const secret = "chat message that must not leak";
    for (const [id, node] of [["chat-c", "nodes/channels/ops"], ["chat-d", "nodes/conversations/11111111-1111-4111-8111-111111111111"]]) {
      db.prepare("INSERT INTO annotation_threads (id, nest_id, node_id, created_by) VALUES (?, ?, ?, ?)").run(id, nestId, node, owner.email);
      db.prepare("INSERT INTO annotation_comments (id, thread_id, author, body) VALUES (?, ?, ?, ?)").run(id, id, owner.email, secret);
    }
    const { getActivity, listComments } = await import("../src/governance/comment-service.js");
    const { getScopedActivity } = await import("../src/governance/scoped-activity-service.js");
    expect(JSON.stringify(await getActivity({ nestId, limit: 1000 }))).not.toContain(secret);
    expect(JSON.stringify(await getScopedActivity({ nestId, scope: {}, limit: 200, offset: 0 }))).not.toContain(secret);
    expect(await listComments(nestId, "nodes/channels/ops")).toEqual([]);
  });
});
