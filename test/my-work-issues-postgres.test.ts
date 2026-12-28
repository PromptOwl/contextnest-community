/**
 * PO-2107 on Postgres: the My Work `issues` query runs there and pages by cursor.
 *
 * GATED: runs only when TEST_DATABASE_URL points at a reachable PostgreSQL
 * (the CI "Unit tests (Postgres)" job finds this file by that name).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

const PG_URL = process.env.TEST_DATABASE_URL;
const d = PG_URL ? describe : describe.skip;

d("PO-2107 on Postgres: My Work issues", () => {
  let env: ReturnType<typeof setupTestEnv>;

  beforeAll(() => {
    process.env.TEST_SUITE_PG_URL = PG_URL;
    env = setupTestEnv();
  });
  afterAll(async () => {
    await env?.cleanup();
    delete process.env.TEST_SUITE_PG_URL;
  });

  it("EX-1 EX-3 assigned and written tasks come back once each, page by page; a done one only when asked", async () => {
    const app = await createTestApp("key", { ownerEmail: "owner@acme.com" });
    const { getDb } = await import("../src/db/client.js");
    expect(getDb().dialect).toBe("postgres");
    const owner = await registerUser(app, "owner@acme.com", "Owner");
    await resetAuthRateLimit();
    const alice = await registerUser(app, "alice@acme.com", "Alice");
    const nest = (await jsonRequest(app, "POST", "/nests", { name: "Issues" }, owner.apiKey)).data.nest.id;
    const added = await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: alice.email, permission: "write" }, owner.apiKey);
    expect(added.status, JSON.stringify(added.data)).toBeLessThan(300);
    const create = async (apiKey: string, body: Record<string, unknown>) => {
      const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { content: "x", type: "task", ...body }, apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
      return r.data.node.id as string;
    };
    const open = [
      await create(owner.apiKey, { title: "Assigned one", assignee: alice.email }),
      await create(owner.apiKey, { title: "Assigned two", assignee: alice.email }),
      await create(alice.apiKey, { title: "Written", assignee: owner.email }),
    ];
    const done = await create(owner.apiKey, { title: "Finished", assignee: alice.email, tags: ["done"] });
    await create(owner.apiKey, { title: "Not hers", assignee: owner.email });
    await settleSeals();

    const walk = async (query: string) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const r: any = await jsonRequest(app, "GET", `/me/work?sections=issues&limit=2${query}${cursor ? `&cursor=${cursor}` : ""}`, undefined, alice.apiKey);
        expect(r.status, JSON.stringify(r.data)).toBe(200);
        seen.push(...r.data.issues.map((i: any) => i.node_id));
        cursor = r.data.issues_pagination.next_cursor;
      } while (cursor && seen.length < 20);
      return seen.sort();
    };
    expect(await walk("")).toEqual([...open].sort());
    expect(await walk("&include_done=1")).toEqual([...open, done].sort());
  }, 120_000);
});
