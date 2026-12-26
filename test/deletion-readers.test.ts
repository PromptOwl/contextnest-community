/**
 * PO-2082: the list of readers a deletion keeps (readersOfNode) says the same
 * as the access rules themselves for every way into a nest, and what
 * GET /changes does when that list can't settle it. Also what counts as a
 * nonce (PO-2133).
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { jsonRequest, settleSeals } from "./helpers.js";
import { onEachDatabase, type User } from "./client-trust-helpers.js";

onEachDatabase("PO-2082 who could read a deleted note", (s) => {
  const people: Record<string, User> = {};
  let owner: User;
  const changes = async (nestId: string, who: User) =>
    (await s.ok("GET", `/nests/${nestId}/changes?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`, undefined, who)).deleted;
  const remove = (nestId: string, id: string) => s.ok("DELETE", `/nests/${nestId}/nodes/${id}`, undefined, owner);
  const govern = (nestId: string) => s.ok("PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner);

  beforeAll(async () => {
    owner = people.owner = await s.register("owner@readers.test");
    for (const name of [
      "collab-read", "collab-write", "collab-admin", "team-viewer", "team-editor", "nest-viewer", "nest-editor", "nest-reviewer",
      "doc-viewer", "doc-editor", "tag-viewer", "tag-reviewer", "share-read", "share-write", "folder-share", "other-share", "outsider",
    ]) people[name] = await s.register(`${name}@readers.test`);
  }, 120_000);

  it.each([false, true])("the list is the access rule's answer for everybody (review on: %s)", async (governed) => {
    const nestId = await s.nest(owner, `Every way in ${governed}`);
    const db = await s.db();
    const { filterAccessible } = await import("../src/governance/access-guard.js");
    const { resolveNestAccess } = await import("../src/shared/access.js");
    const { readersOfNode } = await import("../src/governance/deletion-readers.js");

    const extra = { folder: "plans", tags: ["#topic"] };
    const published = await s.note(owner, nestId, "Published", extra);
    if (governed) await govern(nestId);
    const draft = await s.note(owner, nestId, "Draft", extra);
    const edited = await s.note(owner, nestId, "Edited", extra);
    await db.run("INSERT INTO approved_versions (nest_id, node_id, approved_version, approved_by) VALUES (?, ?, 1, ?) ON CONFLICT DO NOTHING", [nestId, edited, owner.email]);
    await s.ok("PATCH", `/nests/${nestId}/nodes/${edited}`, { append: "\nMore." }, owner);
    const written = await s.note(owner, nestId, "Written by a viewer", extra);
    await db.run("UPDATE node_versions SET author = ? WHERE nest_id = ? AND node_id = ?", [people["collab-read"].email, nestId, written]);
    const proposed = await s.note(owner, nestId, "Proposed", extra);
    const p = randomUUID();
    await db.run(
      "INSERT INTO surface_proposals (id, window_id, binding_id, nest_id, card_kind, state, expires_at) VALUES (?, ?, 'b', ?, 'single', 'posted', '2999-01-01')",
      [p, p, nestId],
    );
    await db.run(
      "INSERT INTO surface_proposal_items (id, proposal_id, nest_id, node_id, item_kind, op, target_folder, state) VALUES (?, ?, ?, ?, 'document', 'new', '', 'pending')",
      [randomUUID(), p, nestId, proposed],
    );
    const rule = await s.note(owner, nestId, "Rule", { type: "agent", folder: "agents/memory", tags: ["#topic"] });
    const nodes = [published, draft, edited, written, proposed, rule];
    await settleSeals();

    for (const [name, permission] of [["collab-read", "read"], ["collab-write", "write"], ["collab-admin", "admin"]]) {
      await s.ok("POST", `/nests/${nestId}/collaborators`, { email: people[name].email, permission }, owner);
    }
    const id = async (name: string) => ((await db.get("SELECT id FROM users WHERE email = ?", [people[name].email])) as { id: string }).id;
    const team = randomUUID();
    const members = [
      { userId: await id("team-viewer"), email: people["team-viewer"].email, role: "viewer" },
      { userId: await id("team-editor"), email: people["team-editor"].email, role: "editor" },
    ];
    await db.run("INSERT INTO teams (id, name, owner_id, members) VALUES (?, 'T', ?, ?)", [team, await id("owner"), JSON.stringify(members)]);
    await db.run("UPDATE nests SET shared_teams = ? WHERE id = ?", [JSON.stringify([{ teamId: team, teamName: "T" }]), nestId]);
    const steward = (name: string, role: string, scope: string, node: string | null, tag: string | null) =>
      db.run(
        "INSERT INTO stewards (id, nest_id, scope, node_pattern, tag_name, user_email, role, assigned_by, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 'x', 1)",
        [randomUUID(), nestId, scope, node, tag, people[name].email, role],
      );
    for (const role of ["viewer", "editor", "reviewer"]) await steward(`nest-${role}`, role, "nest", null, null);
    const tag = ((await db.get("SELECT tag_name FROM node_tag_index WHERE nest_id = ? AND node_id = ?", [nestId, published])) as { tag_name: string }).tag_name;
    await steward("tag-viewer", "viewer", "tag", null, tag);
    await steward("tag-reviewer", "reviewer", "tag", null, tag);
    const share = (name: string, type: string, target: string, role: string) =>
      s.ok("POST", `/nests/${nestId}/grants`, { target_type: type, target, email: people[name].email, role }, owner);
    for (const n of nodes) {
      await steward("doc-viewer", "viewer", "document", n, null);
      await steward("doc-editor", "editor", "document", n, null);
      await share("share-read", "document", n, "read");
      await share("share-write", "document", n, "write");
    }
    await share("folder-share", "folder", "nodes/plans", "read");
    // Covers the start of the name, not the folder.
    await share("other-share", "folder", "nodes/pla", "read");

    for (const n of nodes) {
      const listed = await readersOfNode(nestId, n);
      const allowed: string[] = [];
      const told: string[] = [];
      for (const [name, u] of Object.entries(people)) {
        const uid = await id(name);
        // Into the nest at all, then what the listing shows them of it.
        const access = await resolveNestAccess(nestId, uid);
        const enters = access.permission !== "none" || access.hasGrant;
        if (enters && (await filterAccessible(nestId, uid, u.email, [{ id: n }])).length) allowed.push(name);
        if (listed!.includes(uid)) told.push(name);
      }
      expect(told, n).toEqual(allowed);
      expect(told, n).not.toContain("outsider");
      expect(told.includes("nest-viewer"), n).toBe(n !== proposed && n !== rule && !(governed && (n === draft || n === written)));
    }
  }, 120_000);

  it("access: a member who came to a public nest later gets null: they may have read the note as a visitor", async () => {
    const nestId = await s.nest(owner, "Was public");
    const id = await s.note(owner, nestId, "Seen by visitors");
    await s.ok("PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner);
    await s.member(owner, nestId, people["collab-write"], "read");
    await remove(nestId, id);
    await s.member(owner, nestId, people["collab-read"], "read");
    expect(await changes(nestId, people["collab-read"])).toBeNull();
    expect((await changes(nestId, people["collab-write"])).map((d: any) => d.id)).toEqual([id]);
  });

  it("access: a note deleted, written again as a draft and deleted again gives a reader null, not silence", async () => {
    const nestId = await s.nest(owner, "Twice gone");
    await s.member(owner, nestId, people["collab-read"], "read");
    const id = await s.note(owner, nestId, "Plan");
    await remove(nestId, id);
    expect((await changes(nestId, people["collab-read"])).map((d: any) => d.id)).toEqual([id]);
    await govern(nestId);
    expect(await s.note(owner, nestId, "Plan")).toBe(id);
    await remove(nestId, id);
    expect(await changes(nestId, people["collab-read"])).toBeNull();
    expect((await changes(nestId, owner)).map((d: any) => d.id)).toEqual([id]);
  });

  it("access: an archived note was out of every reader's sight already: null, and never its name", async () => {
    const nestId = await s.nest(owner, "Archived first");
    await s.member(owner, nestId, people["collab-read"], "read");
    const id = await s.note(owner, nestId, "Old");
    await s.ok("POST", `/nests/${nestId}/nodes/${id}/archive`, {}, owner);
    await remove(nestId, id);
    expect(await changes(nestId, people["collab-read"])).toBeNull();
  });
});

onEachDatabase("PO-2133 what counts as a nonce", (s) => {
  let owner: User;
  let nestId: string;
  let page: string;
  beforeAll(async () => {
    owner = await s.register("owner@nonce-kinds.test");
    nestId = await s.nest(owner, "Kinds");
    page = await s.note(owner, nestId, "Page");
  }, 120_000);
  const send = (client: unknown, body = "Hello") =>
    jsonRequest(s.app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(page)}/annotations`, { body, client }, owner.apiKey);

  it.each([[7], [""], [{ a: 1 }], [true]])("%j is refused and nothing is written", async (nonce) => {
    const before = (await s.ok("GET", `/nests/${nestId}/nodes/${encodeURIComponent(page)}/annotations`, undefined, owner)).threads.length;
    expect((await send({ nonce })).status).toBe(400);
    expect((await s.ok("GET", `/nests/${nestId}/nodes/${encodeURIComponent(page)}/annotations`, undefined, owner)).threads).toHaveLength(before);
  });

  it("null is no nonce: two messages", async () => {
    const [a, b] = [await send({ nonce: null }), await send({ nonce: null })];
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.data.comment_id).not.toBe(b.data.comment_id);
  });

  it("the nonce is not kept with the attribution, which is; and it moves with its document", async () => {
    const nonce = randomUUID();
    const sent = await send({ nonce, agent: "scribe" }, "Attributed");
    const db = await s.db();
    const row = (await db.get("SELECT client_json FROM annotation_comments WHERE id = ?", [sent.data.comment_id])) as { client_json: string };
    expect(row.client_json).toContain("scribe");
    expect(row.client_json).not.toContain(nonce);
    expect(JSON.stringify(await db.all("SELECT * FROM api_events"))).not.toContain(nonce);
    page = (await s.ok("POST", `/nests/${nestId}/nodes/${page}/move`, { folder: "elsewhere" }, owner)).node.id;
    const again = await send({ nonce, agent: "scribe" }, "Attributed");
    expect(again.status).toBe(200);
    expect(again.data.comment_id).toBe(sent.data.comment_id);
  });
});
