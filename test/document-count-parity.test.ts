/**
 * Document counts agree with the file list (CU-wdqcq01uym).
 *
 * Commenting on an artifact creates the derived `— Annotations` projection —
 * a real vault node that every user-facing listing deliberately hides, so
 * that leaving a comment doesn't grow the nest's document count. The listings
 * honour that; three counts didn't, and read one high per commented artifact,
 * permanently. A count that never corrects itself reads as a stale cache.
 *
 * Every surface that reports "how many documents" is pinned here against the
 * one that was already right (`/overview`).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import { writeFileSync } from "fs";
import { setupTestEnv, createTestApp, jsonRequest, registerUser, settleSeals } from "./helpers.js";

let app: any;
let nestId: string;

/** Every "how many documents" answer the product gives, in one shot. */
async function counts(): Promise<{
  tile: number;
  banner: number;
  list: number;
  overview: number;
  stats: number;
  mcp: number | null;
  lastActivity: string | null;
}> {
  const tiles = await jsonRequest(app, "GET", "/nests");
  const tile = (tiles.data.nests as any[]).find((n) => n.id === nestId);
  const banner = (tiles.data.nests as any[]).reduce(
    (sum: number, n: any) => sum + n.document_count,
    0,
  );
  const list = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`);
  const overview = await jsonRequest(app, "GET", `/nests/${nestId}/overview`);
  const stats = await jsonRequest(app, "GET", "/stats");

  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "nest_index", arguments: {} },
    }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse(
        (await res.text())
          .split("\n")
          .find((l: string) => l.startsWith("data: "))!
          .slice("data: ".length),
      );
  const mcpText = String(body?.result?.content?.[0]?.text ?? "");
  const mcpMatch = /- documents: (\d+)/.exec(mcpText);

  return {
    tile: tile?.document_count,
    banner,
    list: (list.data.nodes as any[]).length,
    overview: overview.data.total ?? overview.data.counts?.documents,
    stats: stats.data.documents,
    mcp: mcpMatch ? Number(mcpMatch[1]) : null,
    lastActivity: tile?.last_activity ?? null,
  };
}

beforeAll(async () => {
  setupTestEnv();
  app = await createTestApp("open");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Counted" });
  nestId = nest.data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, {
    title: "Doc One",
    content: "# one",
  });
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, {
    title: "Doc Two",
    content: "# two",
  });
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, {
    title: "The Deck",
    content: "<h1>slide</h1>",
    type: "artifact",
  });
});

describe("document counts", () => {
  it("agree with each other before anything is commented on", async () => {
    const c = await counts();
    expect(c).toMatchObject({ tile: 3, list: 3, overview: 3, stats: 3, mcp: 3 });
    expect(c.banner).toBe(3);
  });

  it("do not move when an artifact is commented on", async () => {
    const before = await counts();
    const res = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/the-deck/annotations`,
      { body: "Slide needs a date." },
    );
    expect([200, 201]).toContain(res.status);

    const after = await counts();
    // The comment created a derived `— Annotations` node. It is a real node,
    // and the listings hide it; the counts must agree with the listings.
    expect(after.list).toBe(3);
    expect(after.tile).toBe(3);
    expect(after.banner).toBe(3);
    expect(after.overview).toBe(3);
    expect(after.stats).toBe(3);
    expect(after.mcp).toBe(3);

    // …but the nest is not untouched: a comment IS activity, and the card's
    // "recent activity" must still say so. This is why the count excludes the
    // derived node rather than the query excluding its rows.
    expect(after.lastActivity).toBeTruthy();
    if (before.lastActivity) {
      expect(
        after.lastActivity!.localeCompare(before.lastActivity),
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it("drop by exactly one when a file is deleted", async () => {
    await jsonRequest(app, "DELETE", `/nests/${nestId}/nodes/nodes/doc-two`);
    const c = await counts();
    expect(c).toMatchObject({ tile: 2, list: 2, overview: 2, stats: 2, mcp: 2 });
  });

  it("still counts a document whose own title ends in the derived suffix", async () => {
    // The exclusion is a suffix rule on the id, so a document a person
    // actually wrote with that shape of title is the one thing it could
    // wrongly hide. It is a real file: it counts, and it lists.
    const before = await counts();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, {
      title: "Meeting Annotations",
      content: "# notes",
    });
    const c = await counts();
    // Relative to what was there: a sibling above adds a file, and a test that
    // hardcodes a running total breaks on the next one added anywhere.
    expect(c.list).toBe(before.list + 1);
    expect(c.tile).toBe(before.tile + 1);
    expect(c.mcp).toBe(before.mcp! + 1);
  });

  it("po-1796: an archived document leaves the card count, as it leaves the list", async () => {
    const before = await counts();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/doc-one/archive`, {});
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    const c = await counts();
    expect(c.list).toBe(before.list - 1);
    expect(c.tile).toBe(c.list);
    expect(c.mcp).toBe(c.list);
    // Restore drops the archived key, so every count comes back.
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/doc-one/unarchive`, {})).status).toBe(200);
    const back = await counts();
    expect([back.list, back.tile, back.mcp]).toEqual([before.list, before.list, before.list]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Imported nests keep a file's case in its node id — the one place a REAL
// document can carry the derived suffix in a different case.
// ═══════════════════════════════════════════════════════════════════════════

describe("document counts on an imported nest", () => {
  let importedNest: string;

  beforeAll(async () => {
    const env = setupTestEnv();
    app = await createTestApp("open");
    const created = await jsonRequest(app, "POST", "/nests/import", {
      name: "Imported",
      files: [
        {
          path: "Notes.md",
          content: "---\ntitle: Notes\ntype: document\nstatus: published\n---\n\nbody\n",
        },
      ],
    });
    expect(created.status).toBe(201);
    importedNest = created.data.nest.id;
    nestId = importedNest;

    // The mixed-case id is written STRAIGHT INTO the vault, then REGISTERED.
    // Import used to preserve an uploaded path verbatim, but the engine
    // slugifies `files[]` paths now (PromptOwl/ContextNest#101, import
    // hygiene), which lowercases the id and collapses the `--` — destroying
    // the very case this test exists for. Registration is the other half of
    // import and takes its ids from disk discovery instead (flat-storage's
    // crawl: `ids.push(rel.replace(/\.md$/, ""))`), so the case survives. That
    // is also how this really happens: a folder sync, a CLI copy, or an
    // out-of-band write, picked up by the registration pass.
    writeFileSync(
      join(env.dataDir, "nests", importedNest, "Deck--Annotations.md"),
      "---\ntitle: Deck Annotations\ntype: document\nstatus: published\n---\n\nbody\n",
    );
    const registered = await jsonRequest(app, "POST", "/nests/import", {
      nestId: importedNest,
      finalize: true,
    });
    expect(registered.status).toBe(200);
  });

  it("counts a real document whose id ends in the suffix in another case", async () => {
    // The JS check is `endsWith("--annotations")` — case-sensitive — so
    // `Deck--Annotations` is NOT a projection, and every listing counts it.
    // SQLite's LIKE folds ASCII case and ignores COLLATE, so a LIKE-based
    // exclusion dropped this file from the card while every other surface
    // counted it — the same drift, from the other direction — and behaved
    // differently again on Postgres, whose LIKE is case-sensitive.
    const ids = await jsonRequest(app, "GET", `/nests/${importedNest}/nodes`);
    expect((ids.data.nodes as any[]).map((n) => n.id)).toContain(
      "Deck--Annotations",
    );

    const c = await counts();
    expect(c.list).toBe(2);
    expect(c.tile).toBe(2);
    expect(c.overview).toBe(2);
    expect(c.stats).toBe(2);
    expect(c.mcp).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// PO-2025: the dashboard reads document counts without a scan of every
// version. The per-version query below is the one GET /nests ran before the
// change; it is the oracle, kept here as a literal on purpose.
// ═══════════════════════════════════════════════════════════════════════════

describe("PO-2025 document counts without the per-version scan", () => {
  let app2: any;
  let owner: { apiKey: string; userId: string; email: string };
  let mainNest: string;
  let otherNest: string;

  /** Today's per-version count and last activity, for every nest. */
  async function oracle(): Promise<Map<string, { count: number; lastActivity: string | null }>> {
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    const suffix = db.dialect === "sqlite" ? "substr(v.node_id, -13)" : "right(v.node_id, 13)";
    const rows = (await db.all(
      `SELECT v.nest_id AS nest_id,
              COUNT(DISTINCT CASE
                WHEN ${suffix} <> ?
                 AND (v.node_id NOT LIKE 'nodes/conversations/%'
                  AND NOT (v.node_id LIKE 'nodes/channels/%' AND v.node_id NOT LIKE 'nodes/channels/%/%'
                    AND EXISTS (SELECT 1 FROM node_tag_index ct
                                 WHERE ct.nest_id = v.nest_id AND ct.node_id = v.node_id AND ct.tag_name = 'channel')))
                 AND NOT EXISTS (SELECT 1 FROM node_index arc
                   WHERE arc.nest_id = v.nest_id AND arc.node_id = v.node_id AND arc.frontmatter_json LIKE '%"archived":{%')
                THEN v.node_id END) AS c,
              MAX(v.created_at) AS last_activity
         FROM node_versions v GROUP BY v.nest_id`,
      ["--annotations"],
    )) as Array<{ nest_id: string; c: number | string; last_activity: string | null }>;
    return new Map(rows.map((r) => [r.nest_id, { count: Number(r.c), lastActivity: r.last_activity }]));
  }

  async function mcpNestIndex(): Promise<Array<{ id: string; document_count: number | null }>> {
    const res = await app2.request("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${owner.apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nest_index", arguments: {} } }),
    });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json")
      ? await res.json()
      : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
    return body.result.structuredContent.nests;
  }

  beforeAll(async () => {
    setupTestEnv();
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    app2 = await createTestApp("key");
    owner = await registerUser(app2, "owner@counts.test", "Owner");
    const mate = await registerUser(app2, "mate@counts.test", "Mate");
    mainNest = (await jsonRequest(app2, "POST", "/nests", { name: "Mixed" }, owner.apiKey)).data.nest.id;
    otherNest = (await jsonRequest(app2, "POST", "/nests", { name: "Plain" }, owner.apiKey)).data.nest.id;
    expect((await jsonRequest(app2, "POST", `/nests/${mainNest}/collaborators`, { email: mate.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);

    const create = async (nest: string, body: Record<string, unknown>) => {
      const r = await jsonRequest(app2, "POST", `/nests/${nest}/nodes`, body, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
      return r.data.node?.id ?? r.data.id;
    };
    // A document edited twice: three versions, one document.
    await create(mainNest, { title: "Edited", content: "# v1" });
    for (const v of ["# v2", "# v3"]) {
      const r = await jsonRequest(app2, "PATCH", `/nests/${mainNest}/nodes/nodes/edited`, { content: v }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
    }
    // An archived document.
    await create(mainNest, { title: "Old", content: "# old" });
    expect((await jsonRequest(app2, "POST", `/nests/${mainNest}/nodes/nodes/old/archive`, {}, owner.apiKey)).status).toBe(200);
    // A channel, and a plain document filed under channels/ (it counts).
    const ch = await jsonRequest(app2, "POST", `/nests/${mainNest}/channels`, { name: "ops" }, owner.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBe(201);
    await create(mainNest, { title: "x", content: "# filed under channels", folder: "channels" });
    // A conversation.
    const conv = await jsonRequest(app2, "POST", `/nests/${mainNest}/conversations`, { members: [mate.email] }, owner.apiKey);
    expect(conv.status, JSON.stringify(conv.data)).toBeLessThan(300);
    // A commented artifact: its `--annotations` projection must not count.
    await create(mainNest, { title: "Deck", content: "<h1>slide</h1>", type: "artifact" });
    const ann = await jsonRequest(app2, "POST", `/nests/${mainNest}/nodes/nodes/deck/annotations`, { body: "Add a date." }, owner.apiKey);
    expect([200, 201]).toContain(ann.status);
    // A second nest with plain documents, one edited.
    await create(otherNest, { title: "Alpha", content: "# a" });
    await create(otherNest, { title: "Beta", content: "# b" });
    expect((await jsonRequest(app2, "PATCH", `/nests/${otherNest}/nodes/nodes/beta`, { content: "# b2" }, owner.apiKey)).status).toBe(200);
    await settleSeals();

    // The fixture holds every kind of row the count must handle.
    const { getDb } = await import("../src/db/client.js");
    const ids = ((await getDb().all("SELECT DISTINCT node_id FROM node_versions WHERE nest_id = ?", [mainNest])) as Array<{ node_id: string }>).map((r) => r.node_id);
    expect(ids).toEqual(expect.arrayContaining(["nodes/edited", "nodes/old", "nodes/channels/ops", "nodes/channels/x", "nodes/deck"]));
    expect(ids.some((id) => id.startsWith("nodes/conversations/"))).toBe(true);
    expect(ids.some((id) => id.endsWith("--annotations"))).toBe(true);
    const edited = (await getDb().get("SELECT COUNT(*) AS n FROM node_versions WHERE nest_id = ? AND node_id = 'nodes/edited'", [mainNest])) as { n: number | string };
    expect(Number(edited.n)).toBeGreaterThanOrEqual(3);
  });

  afterAll(() => {
    delete process.env.TEAM_CHAT_ENABLED;
    delete process.env.EXPERIMENTAL_AGENT_STREAM;
  });

  it("EX-1 the dashboard count and last activity do not change for live, archived, channel, conversation and annotations documents with several versions", async () => {
    // Given the fixture; When the person opens the dashboard
    const res = await jsonRequest(app2, "GET", "/nests", undefined, owner.apiKey);
    expect(res.status).toBe(200);
    // Then each nest shows the count and last activity the per-version query gives
    const want = await oracle();
    for (const id of [mainNest, otherNest]) {
      const tile = (res.data.nests as any[]).find((n) => n.id === id);
      expect(tile, id).toBeTruthy();
      expect(tile.document_count, id).toBe(want.get(id)!.count);
      expect(tile.last_activity, id).toBe(want.get(id)!.lastActivity);
    }
    // Edited (once), x under channels/, deck: three documents.
    expect(want.get(mainNest)!.count).toBe(3);
    expect(want.get(otherNest)!.count).toBe(2);
  });

  it("EX-1 documentCountsByNest matches the per-version query on every nest of the fixture", async () => {
    // Given every nest of the fixture, the channel's own nest included
    const want = await oracle();
    const nestIds = [...want.keys()];
    expect(nestIds).toEqual(expect.arrayContaining([mainNest, otherNest]));
    // When the service counts them in one call
    const service: any = await import("../src/nests/service.js");
    expect(typeof service.documentCountsByNest, "documentCountsByNest is exported").toBe("function");
    const got: Map<string, { count: number; lastActivity: string | null }> = await service.documentCountsByNest(nestIds);
    // Then each count and last activity equals the per-version query
    for (const id of nestIds) {
      expect(got.get(id), id).toEqual(want.get(id));
    }
  });

  it("EX-2 the MCP nest index shows the same count as the dashboard for the same nests", async () => {
    // Given the same nests; When an agent calls the MCP nest index
    const index = await mcpNestIndex();
    const tiles = (await jsonRequest(app2, "GET", "/nests", undefined, owner.apiKey)).data.nests as any[];
    const want = await oracle();
    // Then each nest shows the same document count as before the change
    for (const id of [mainNest, otherNest]) {
      const row = index.find((n) => n.id === id);
      expect(row, id).toBeTruthy();
      expect(row!.document_count, id).toBe(want.get(id)!.count);
      expect(row!.document_count, id).toBe(tiles.find((n) => n.id === id).document_count);
    }
  });
});
