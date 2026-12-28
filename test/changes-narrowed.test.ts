/**
 * GET /nests/:id/changes looks only at the documents that can have changed.
 *
 * 1. With nothing new, or one new document, it does not read the versions of
 *    the whole nest, nor rebuild every approved text for a public reader.
 * 2. The answer is the one it gave when it listed the whole nest first: over
 *    many made-up nests, for every kind of caller, it equals `wholeNestAnswer`
 *    below, which is that earlier code.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
const PG_URL = process.env.TEST_DATABASE_URL;
/** Nine cover every mix of governed or not and private, public or org. */
const NESTS = Number(process.env.CHANGES_NESTS || 9);
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

/** Same numbers on every run, so a failure can be run again. */
function random(seed: number) {
  let a = seed + 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

for (const driver of ["sqlite", "postgres"] as const) {
  const suite = driver === "sqlite" || PG_URL ? describe : describe.skip;
  suite(`GET /changes, narrowed (${driver})`, () => {
    let env: ReturnType<typeof setupTestEnv>;
    let app: any;
    const u = {} as Record<"owner" | "editor" | "reader" | "steward" | "grantee" | "stranger", User>;

    const call = async (method: string, path: string, body: unknown, who?: User, below = 300) => {
      const r = await jsonRequest(app, method, path, body as any, who?.apiKey);
      expect(r.status, `${method} ${path} ${JSON.stringify(r.data)}`).toBeLessThan(below);
      return r.data;
    };
    const newNest = async (name: string) => (await call("POST", "/nests", { name }, u.owner)).nest.id as string;
    const newNode = async (nest: string, title: string, who = u.owner, folder?: string) =>
      (await call("POST", `/nests/${nest}/nodes`, { title, content: `# ${title}\n\nFirst.`, tags: ["#made-up"], ...(folder ? { folder } : {}) }, who)).node.id as string;

    beforeAll(async () => {
      if (driver === "postgres") process.env.TEST_SUITE_PG_URL = PG_URL;
      env = setupTestEnv();
      app = await createTestApp("key");
      delete process.env.TEST_SUITE_PG_URL;
      for (const name of ["owner", "editor", "reader", "steward", "grantee", "stranger"] as const) {
        await resetAuthRateLimit();
        u[name] = await registerUser(app, `${name}@example.com`, name);
      }
    }, 120_000);
    afterAll(() => env.cleanup());

    describe("does the work only for what can have changed", () => {
      let nest: string;
      let ids: string[];
      const later = () => new Date(Date.now() + 5_000).toISOString();

      /** Rows read from node_versions, and approved texts rebuilt, by one call. */
      const cost = async (since: string, who: User) => {
        const { getDb } = await import("../src/db/client.js");
        const { engineCache } = await import("../src/nodes/engine.js");
        const db = getDb();
        const { versions } = await engineCache.get(nest);
        let rows = 0;
        const all = db.all.bind(db);
        const spy = vi.spyOn(db, "all").mockImplementation(async (sql: string, params?: any) => {
          const r = await all(sql, params);
          if (/node_versions/.test(sql)) rows += r.length;
          return r as any;
        });
        const rebuilt = vi.spyOn(versions, "reconstructVersion");
        try {
          const data = await call("GET", `/nests/${nest}/changes?since=${encodeURIComponent(since)}`, undefined, who);
          return { data, rows, rebuilt: rebuilt.mock.calls.length };
        } finally {
          spy.mockRestore();
          rebuilt.mockRestore();
        }
      };

      beforeAll(async () => {
        nest = await newNest("Quiet");
        ids = [];
        for (let i = 0; i < 25; i++) ids.push(await newNode(nest, `Quiet ${i}`));
        await call("PATCH", `/nests/${nest}/visibility`, { visibility: "public", acknowledge_public: true }, u.owner);
        await settleSeals();
      }, 120_000);

      it("a member, nothing new: no version is read", async () => {
        const r = await cost(later(), u.owner);
        expect(r.data).toMatchObject({ created: [], updated: [], deleted: [] });
        expect(r.rows).toBe(0);
      });

      it("a public reader, nothing new: no approved text is rebuilt", async () => {
        const r = await cost(later(), u.stranger);
        expect(r.data).toMatchObject({ created: [], updated: [], deleted: null });
        expect(r.rebuilt).toBe(0);
      });

      it("one edited document costs one document", async () => {
        const { getDb } = await import("../src/db/client.js");
        const since = later();
        const stamp = new Date(Date.parse(since) + 60_000).toISOString();
        const row = (await getDb().get("SELECT frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?", [nest, ids[3]])) as { frontmatter_json: string };
        await getDb().run("UPDATE node_index SET frontmatter_json = ? WHERE nest_id = ? AND node_id = ?", [
          JSON.stringify({ ...JSON.parse(row.frontmatter_json), updated_at: stamp }), nest, ids[3]]);
        const r = await cost(since, u.owner);
        expect(r.data.updated.map((n: any) => n.id)).toEqual([ids[3]]);
        expect(r.data.updated[0].status).toBe("published");
        expect(r.rows).toBe(1);
      });
    });

    describe("gives the answer the whole-nest listing gave", () => {
      /** GET /changes as it was: list everything, then sort by date. */
      async function wholeNestAnswer(nestId: string, userId: string, sinceMs: number, includeContent: boolean) {
        const { listNodesForCaller } = await import("../src/nodes/service.js");
        const { isPublicReader, permissionLevel, resolveNestPermission } = await import("../src/shared/access.js");
        const { getDb } = await import("../src/db/client.js");
        const db = getDb();
        const all = await listNodesForCaller(nestId, userId, includeContent ? { withContent: true } : {});
        const publicReader = await isPublicReader(nestId, userId);
        const approvedRows = (await db.all("SELECT node_id, approved_at FROM approved_versions WHERE nest_id = ?", [nestId])) as Array<{ node_id: string; approved_at: string }>;
        const parseDbTs = (t: string) => Date.parse(t.includes("T") ? t : `${t.replace(" ", "T")}Z`);
        const approvedAt = new Map(approvedRows.map((r) => [r.node_id, parseDbTs(r.approved_at)]));
        const summarize = (n: (typeof all)[number], updated?: string) => ({
          id: n.id, title: n.title, type: n.type, status: n.status, tags: n.tags,
          created_at: n.created_at, updated_at: updated ?? n.updated_at,
          ...(includeContent ? { content: n.content } : {}),
        });
        const created: unknown[] = [];
        const updated: unknown[] = [];
        for (const n of all) {
          const createdAt = Date.parse(n.created_at || "");
          const isNew = !Number.isNaN(createdAt) && createdAt > sinceMs;
          const approvedMs = approvedAt.get(n.id);
          if (publicReader) {
            if (approvedMs === undefined) continue;
            const iso = new Date(approvedMs).toISOString();
            if (isNew) created.push(summarize(n, iso));
            else if (approvedMs > sinceMs) updated.push(summarize(n, iso));
            continue;
          }
          const updatedAt = Date.parse(n.updated_at || "");
          if (isNew) created.push(summarize(n));
          else if (!Number.isNaN(updatedAt) && updatedAt > sinceMs) updated.push(summarize(n));
          else if (approvedMs !== undefined && approvedMs > sinceMs) updated.push(summarize(n));
        }
        let deleted: unknown[] | null = null;
        if (permissionLevel(await resolveNestPermission(nestId, userId)) >= permissionLevel("write")) {
          const rows = (await db.all("SELECT node_id, deleted_by, deleted_at FROM node_deletions WHERE nest_id = ? AND deleted_at > ?", [
            nestId, new Date(sinceMs).toISOString()])) as Array<{ node_id: string; deleted_by: string | null; deleted_at: string }>;
          const live = new Set(all.map((n) => n.id));
          deleted = rows.filter((r) => !live.has(r.node_id)).map((r) => ({ id: r.node_id, deleted_by: r.deleted_by, deleted_at: r.deleted_at }));
        }
        return JSON.parse(JSON.stringify({ since: new Date(sinceMs).toISOString(), created, updated, deleted }));
      }

      /** One made-up nest: documents, drafts, approvals, shares, archived and
       *  deleted ones, then every date set at random over ten days. */
      async function makeNest(seed: number) {
        const rnd = random(seed);
        const chance = (p: number) => rnd() < p;
        const { getDb } = await import("../src/db/client.js");
        const { rebuildNodeIndex } = await import("../src/nodes/node-index.js");
        const db = getDb();
        const nest = await newNest(`Made up ${seed}`);
        const governed = seed % 3 !== 0;
        const visibility = (["private", "public", "org"] as const)[Math.floor(seed / 3) % 3];
        const before = await newNode(nest, "Before governance");
        if (governed) await call("PATCH", `/nests/${nest}/settings`, { stewardship_enabled: true, allow_self_approve: true }, u.owner);
        await call("POST", `/nests/${nest}/collaborators`, { email: u.editor.email, permission: "write" }, u.owner);
        await call("POST", `/nests/${nest}/collaborators`, { email: u.reader.email, permission: "read" }, u.owner);
        const ids = [before];
        for (let i = 0; i < 8; i++) ids.push(await newNode(nest, `Doc ${i}`, chance(0.4) ? u.editor : u.owner, chance(0.4) ? "shared" : undefined));
        if (governed) await call("POST", `/nests/${nest}/stewards`, { scope: "document", target: ids[1], nodePattern: ids[1], email: u.steward.email, role: "editor" }, u.owner);
        await call("POST", `/nests/${nest}/grants`, { target_type: "document", target: ids[2], email: u.grantee.email, role: chance(0.5) ? "write" : "read" }, u.owner);
        for (const id of ids) {
          const path = `/nests/${nest}/nodes/${id}`;
          if (chance(0.5)) await call("PATCH", path, { append: "\nSecond." }, chance(0.6) ? u.editor : u.owner);
          if (governed && chance(0.3)) {
            await jsonRequest(app, "POST", `${path}/submit-review`, {}, u.editor.apiKey);
            if (chance(0.6)) await jsonRequest(app, "POST", `${path}/approve`, {}, u.owner.apiKey);
          }
          const fate = rnd();
          if (fate < 0.12) await call("DELETE", path, undefined, u.owner);
          // Refused while a review is open: then it simply stays.
          else if (fate < 0.25) await jsonRequest(app, "POST", `${path}/archive`, {}, u.owner.apiKey);
        }
        await settleSeals();

        const when = () => T0 + Math.floor(rnd() * 10 * DAY);
        const written = (ms: number) => {
          const iso = new Date(ms).toISOString();
          const f = rnd();
          if (f < 0.6) return iso;
          if (f < 0.75) return iso.slice(0, 10);
          if (f < 0.9) return new Date(ms + 2 * 3_600_000).toISOString().replace("Z", "+02:00");
          return f < 0.95 ? "no date" : new Date(ms).toUTCString();
        };
        for (const id of ids) {
          const file = join(env.dataDir, "nests", nest, `${id}.md`);
          if (existsSync(file)) {
            let text = readFileSync(file, "utf8");
            for (const key of ["created_at", "updated_at"]) text = text.replace(new RegExp(`^${key}:.*$`, "m"), `${key}: "${written(when())}"`);
            writeFileSync(file, text);
            // A deletion on record for an id that is live again.
            if (chance(0.2)) await db.run("INSERT INTO node_deletions (nest_id, node_id, deleted_by, deleted_at) VALUES (?, ?, ?, ?)", [nest, id, u.owner.email, new Date(when()).toISOString()]);
          } else {
            await db.run("UPDATE node_deletions SET deleted_at = ? WHERE nest_id = ? AND node_id = ?", [new Date(when()).toISOString(), nest, id]);
          }
          const at = new Date(when()).toISOString();
          await db.run("UPDATE approved_versions SET approved_at = ? WHERE nest_id = ? AND node_id = ?", [chance(0.5) ? at : at.slice(0, 19).replace("T", " "), nest, id]);
        }
        if (visibility !== "private") await call("PATCH", `/nests/${nest}/visibility`, { visibility, acknowledge_public: true }, u.owner);
        await rebuildNodeIndex(nest);
        return nest;
      }

      it(`${NESTS} made-up nests, every caller, with and without content`, async () => {
        const seen = { created: 0, updated: 0, deleted: 0, empty: 0, refused: 0, answers: 0, statuses: new Set<string>() };
        for (let seed = 0; seed < NESTS; seed++) {
          const nest = await makeNest(seed);
          const rnd = random(1000 + seed);
          for (const [name, who] of Object.entries(u)) {
            for (const sinceMs of [T0 - DAY, T0 + Math.floor(rnd() * 10 * DAY), T0 + Math.floor(rnd() * 10 * DAY), T0 + 20 * DAY]) {
              for (const content of [false, true]) {
                const got = await jsonRequest(app, "GET", `/nests/${nest}/changes?since=${encodeURIComponent(new Date(sinceMs).toISOString())}${content ? "&include_content=1" : ""}`, undefined, who.apiKey);
                if (got.status !== 200) {
                  expect([403, 404]).toContain(got.status);
                  seen.refused++;
                  continue;
                }
                const { now: _now, ...answer } = got.data;
                expect(answer, `nest ${seed}, ${name}, since ${new Date(sinceMs).toISOString()}, content ${content}`)
                  .toEqual(await wholeNestAnswer(nest, who.userId, sinceMs, content));
                seen.answers++;
                seen.created += answer.created.length;
                seen.updated += answer.updated.length;
                seen.deleted += answer.deleted?.length ?? 0;
                if (!answer.created.length && !answer.updated.length) seen.empty++;
                for (const n of [...answer.created, ...answer.updated]) seen.statuses.add(n.status);
              }
            }
          }
        }
        // The comparison means something only if the nests held all of this.
        if (process.env.SHOW_SEEN) console.log(driver, seen);
        for (const k of ["created", "updated", "deleted", "empty", "refused"] as const) expect(seen[k], k).toBeGreaterThan(20);
        expect([...seen.statuses]).toEqual(expect.arrayContaining(["draft", "published", "pending_review"]));
      }, 300_000);
    });
  });
}
