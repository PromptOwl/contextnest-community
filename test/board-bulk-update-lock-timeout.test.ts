/**
 * PO-697 — a bulk update that loses the vault lock part-way still answers per
 * row. The engine waits 60 s for the lock with no knob, so its own timeout
 * error is thrown here instead of waited for. Separate from
 * board-bulk-update-locks.test.ts, whose tests need the real lock throughout.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const lock = vi.hoisted(() => ({ root: null as string | null, taken: 0, refused: 0 }));
vi.mock("@promptowl/contextnest-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@promptowl/contextnest-engine")>();
  return {
    ...actual,
    withVaultLock: (async (root: string, fn: () => Promise<unknown>) => {
      // The first acquisition in the armed nest works; every later one times out.
      if (root === lock.root && ++lock.taken > 1) {
        lock.refused++;
        throw new actual.VaultLockTimeoutError(root);
      }
      return actual.withVaultLock(root, fn);
    }) as typeof actual.withVaultLock,
  };
});

type Row = { id: string; outcome: string; reason?: string };
const GROUP = 25;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let apiKey: string;
let nestId: string;
let root: string;
let ids: string[];

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  ({ apiKey } = await registerUser(app, "busy@test.com", "Busy"));
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Busy" }, apiKey)).data.nest.id;
  const documents = Array.from({ length: 2 * GROUP }, (_, i) => ({
    title: `Row ${String(i).padStart(3, "0")}`, content: `body ${i}`, tags: ["seeded"],
  }));
  ids = (await jsonRequest(app, "POST", `/nests/${nestId}/publish`, { documents }, apiKey)).data.node_ids;
  const { engineCache } = await import("../src/nodes/engine.js");
  root = (await engineCache.get(nestId)).storage.root;
}, 60_000);
afterAll(() => env.cleanup());

describe("PO-697 bulk update: the vault lock times out", () => {
  it("EX-4 a group that cannot get the vault lock is reported failed and the groups already written keep their results", async () => {
    expect(ids).toHaveLength(2 * GROUP);
    const files = (list: string[]) => Promise.all(list.map((id) => readFile(join(root, `${id}.md`), "utf-8")));
    const [first, second] = [ids.slice(0, GROUP), ids.slice(GROUP)];
    const before = await files(second);

    lock.root = root;
    let res: Awaited<ReturnType<typeof jsonRequest>>;
    try {
      res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/bulk-update`, { ids, patch: { add_tags: ["swept"] } }, apiKey);
    } finally {
      lock.root = null;
    }

    expect(lock.refused).toBeGreaterThan(0);
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ requested: 50, updated: GROUP, failed: GROUP, skipped: 0 });
    const rows = res.data.results as Row[];
    expect(rows.map((r) => r.id)).toEqual(ids);
    expect(rows.slice(0, GROUP).filter((r) => r.outcome !== "updated")).toEqual([]);
    expect(rows.slice(GROUP).filter((r) => r.outcome !== "failed")).toEqual([]);
    // The caller learns it can retry, for every row of the group.
    expect(rows[GROUP].reason).toMatch(/busy/i);
    expect(rows.slice(GROUP).filter((r) => !/busy/i.test(r.reason ?? ""))).toEqual([]);
    for (const id of first) {
      const { data } = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, apiKey);
      expect(data.node.tags).toContain("#swept");
    }
    expect(await files(second)).toEqual(before);
  });
});
