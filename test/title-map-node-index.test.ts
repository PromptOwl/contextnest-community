/**
 * buildTitleMap reads titles from node_index, never by crawling the nest.
 *
 * Every review list (the nest queue, My Work, the feed, access and deletion
 * requests) and every review notification resolves titles through this one
 * helper. It used to call storage.discoverDocuments(), which parses every file
 * in the nest; on a Cloud Storage mount that is one network read per document,
 * and the 30-second discovery cache made the review queue's own 30-second poll
 * re-crawl the whole nest behind every reader. The title is already mirrored in
 * node_index on every write, so one indexed query answers it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { writeFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, settleSeals } from "./helpers.js";
import { engineCache } from "../src/nodes/engine.js";
import { buildDocContext, buildTitleMap, titleForNode } from "../src/governance/title-resolver.js";
import { getDb } from "../src/db/client.js";
import { deletionTargetTitle } from "../src/governance/review-service.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string };
let nestId: string;
const ids: string[] = [];

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "titles-owner@example.com");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Titles" }, owner.apiKey);
  nestId = nest.data.nest.id;
  for (const title of ["Alpha plan", "Beta notes", "Gamma log"]) {
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n` }, owner.apiKey);
    ids.push(res.data.node.id);
  }
  await settleSeals();
});

afterAll(() => env.cleanup());

describe("buildTitleMap", () => {
  it("answers from node_index without crawling the nest", async () => {
    const { storage } = await engineCache.get(nestId);
    const crawl = vi.spyOn(storage, "discoverDocuments");
    const titles = await buildTitleMap(nestId);
    expect(titles.get(ids[0])).toBe("Alpha plan");
    expect(titles.get(ids[2])).toBe("Gamma log");
    expect(crawl).not.toHaveBeenCalled();
    crawl.mockRestore();
  });

  it("limits the answer to the ids asked for", async () => {
    const titles = await buildTitleMap(nestId, [ids[1]]);
    expect([...titles.entries()]).toEqual([[ids[1], "Beta notes"]]);
    expect((await buildTitleMap(nestId, [])).size).toBe(0);
  });

  it("follows a rename made through the app", async () => {
    await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${ids[1]}`, { title: "Beta notes, renamed" }, owner.apiKey);
    expect((await buildTitleMap(nestId)).get(ids[1])).toBe("Beta notes, renamed");
    expect(await titleForNode(nestId, ids[1])).toBe("Beta notes, renamed");
    expect((await buildDocContext(nestId, ids[1])).docTitle).toBe("Beta notes, renamed");
  });

  it("leaves out rejected documents, as the live crawl did", async () => {
    await getDb().run("UPDATE node_index SET status = 'rejected' WHERE nest_id = ? AND node_id = ?", [nestId, ids[2]]);
    expect((await buildTitleMap(nestId)).has(ids[2])).toBe(false);
    await getDb().run("UPDATE node_index SET status = 'published' WHERE nest_id = ? AND node_id = ?", [nestId, ids[2]]);
  });

  it("keeps an untitled document in the map, with an empty title", async () => {
    // The map doubles as an existence check (My Drafts filters on .has()), so
    // an untitled document must still be a key; readers fall back to the id.
    await getDb().run("UPDATE node_index SET title = '' WHERE nest_id = ? AND node_id = ?", [nestId, ids[0]]);
    try {
      const titles = await buildTitleMap(nestId);
      expect(titles.has(ids[0])).toBe(true);
      expect(titles.get(ids[0])).toBe("");
      expect((await buildTitleMap(nestId, [ids[0]])).has(ids[0])).toBe(true);
      // No reader shows the empty title: each falls back to the id or slug.
      expect(await titleForNode(nestId, ids[0])).toBe(ids[0].split("/").pop());
      expect((await buildDocContext(nestId, ids[0])).docTitle).toBe(ids[0]);
      expect(await deletionTargetTitle({ nestId, nodeId: ids[0], targetType: "document" }, titles)).toBe(
        ids[0].split("/").pop(),
      );
    } finally {
      await getDb().run("UPDATE node_index SET title = 'Alpha plan' WHERE nest_id = ? AND node_id = ?", [nestId, ids[0]]);
    }
  });

  it("rebuilds a stale index from disk before answering (an out-of-band edit)", async () => {
    const file = join(env.dataDir, "nests", nestId, `${ids[0]}.md`);
    const { storage } = await engineCache.get(nestId);
    const node = await storage.readDocument(ids[0]);
    writeFileSync(file, node.rawContent.replace("title: Alpha plan", "title: Alpha plan (edited on disk)"));
    await getDb().run("UPDATE nests SET index_synced_at = NULL WHERE id = ?", [nestId]);
    (await engineCache.get(nestId)).dropDiscoveryCache();
    expect((await buildTitleMap(nestId)).get(ids[0])).toBe("Alpha plan (edited on disk)");
  });

  it("answers past the 500-id chunk a single statement can bind", async () => {
    const many = [...Array.from({ length: 600 }, (_, i) => `nodes/missing-${i}`), ids[2]];
    expect((await buildTitleMap(nestId, many)).get(ids[2])).toBe("Gamma log");
  });
});
