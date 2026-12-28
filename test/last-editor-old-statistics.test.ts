/**
 * The "last editor" of each listed document (getLatestVersionAttributions).
 *
 * 1. It names the same versions as the grouped query it replaced
 *    (`groupedAnswer` below), with and without an upper version per document.
 * 2. On Postgres it seeks by index, one document at a time, also when the
 *    planner's statistics are from before most of the data. The grouped query
 *    then read the versions of every nest in the database.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const PG_URL = process.env.TEST_DATABASE_URL;
const BUMP = "system:auto-publish:%";
const DOCS = 300;

for (const driver of ["sqlite", "postgres"] as const) {
  const suite = driver === "sqlite" || PG_URL ? describe : describe.skip;
  suite(`the last editor of each document (${driver})`, () => {
    let env: ReturnType<typeof setupTestEnv>;
    let db: any;
    let service: typeof import("../src/governance/version-service.js");
    let nest: string;
    const others: string[] = [];
    const ids = Array.from({ length: DOCS }, (_, i) => `nodes/made-up-${i}`);

    beforeAll(async () => {
      if (driver === "postgres") process.env.TEST_SUITE_PG_URL = PG_URL;
      env = setupTestEnv();
      const app = await createTestApp("key");
      delete process.env.TEST_SUITE_PG_URL;
      const owner = await registerUser(app, "owner@example.com", "Owner");
      const make = async (name: string) => (await jsonRequest(app, "POST", "/nests", { name }, owner.apiKey)).data.nest.id as string;
      nest = await make("Mine");
      for (let i = 0; i < 8; i++) others.push(await make(`Other ${i}`));
      db = (await import("../src/db/client.js")).getDb();
      service = await import("../src/governance/version-service.js");
      // Every seventh newest version is an automatic one; every eleventh document has nothing else.
      await db.transaction(async (tx: any) => {
        for (const [i, id] of ids.entries()) {
          const last = 1 + ((i * 7) % 12);
          for (let v = 1; v <= last; v++) {
            const auto = i % 11 === 0 || (v === last && i % 7 === 0);
            await tx.run("INSERT INTO node_versions (nest_id, node_id, version, content_hash, author, status, change_note) VALUES (?, ?, ?, ?, ?, ?, ?)", [
              nest, id, v, "h", auto ? "system:auto-publish:owner@example.com" : v % 2 ? "owner@example.com" : "gone@example.com", "published", `note ${v}`]);
          }
        }
      });
      if (driver === "postgres") await db.exec("ANALYZE node_versions");
      for (const other of others) {
        for (let k = 0; k < 6; k++) {
          await db.run("INSERT INTO node_versions (nest_id, node_id, version, content_hash, author, status) SELECT ?, node_id, version + ?, content_hash, author, status FROM node_versions WHERE nest_id = ?", [other, k * 100, nest]);
        }
      }
    }, 120_000);
    afterAll(() => env.cleanup());

    /** The query as it was, in one piece. */
    async function groupedAnswer(wanted: string[], upTo?: Map<string, number>) {
      const list = upTo ? wanted.filter((id) => upTo.has(id)) : wanted;
      const match = `node_id IN (${list.map(() => "?").join(",")})` + (upTo ? ` AND (${list.map(() => "(node_id = ? AND version <= ?)").join(" OR ")})` : "");
      const rows = await db.all(
        `SELECT nv.node_id, nv.version, nv.author, nv.change_note FROM node_versions nv
           JOIN (SELECT node_id, MAX(version) AS v FROM node_versions
                  WHERE nest_id = ? AND ${match} AND author NOT LIKE ? ESCAPE '\\' GROUP BY node_id) latest
             ON latest.node_id = nv.node_id AND latest.v = nv.version
          WHERE nv.nest_id = ?`,
        [nest, ...list, ...(upTo ? list.flatMap((id) => [id, upTo.get(id)!]) : []), BUMP, nest],
      );
      return rows.map((r: any) => [r.node_id, Number(r.version), r.author, r.change_note]).sort();
    }
    const answer = async (wanted: string[], upTo?: Map<string, number>) =>
      [...(await service.getLatestVersionAttributions(nest, wanted, upTo))].map(([id, v]) => [id, v.version, v.editedBy, v.changeNote]).sort();

    it("names the versions the grouped query named", async () => {
      const wanted = [...ids, "nodes/not-there"];
      const got = await answer(wanted);
      expect(got.length).toBeGreaterThan(200);
      expect(got.length).toBeLessThan(DOCS);
      expect(got).toEqual(await groupedAnswer(wanted));
    });

    it("the same with an upper version for some documents", async () => {
      const upTo = new Map(ids.filter((_, i) => i % 3).map((id, i) => [id, i % 9] as [string, number]));
      const got = await answer(ids, upTo);
      expect(got.length).toBeGreaterThan(100);
      expect(got).toEqual(await groupedAnswer(ids, upTo));
    });

    if (driver === "postgres") {
      it("seeks by index when the statistics are old", async () => {
        const spy = vi.spyOn(db, "all");
        await service.getLatestVersionAttributions(nest, ids);
        const [sql, params] = spy.mock.calls.find(([q]: any) => /node_versions/.test(q))! as [string, any[]];
        spy.mockRestore();
        const plan = (await db.all(`EXPLAIN ${sql}`, params)).map((r: any) => r["QUERY PLAN"]).join("\n");
        expect(plan).not.toMatch(/Seq Scan on node_versions/);
        expect(plan).toMatch(/Index.* on node_versions/);
      });
    }
  });
}
