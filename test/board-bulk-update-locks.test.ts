/**
 * PO-697 — a bulk update of up to 100 nodes returns inside the 60 s MCP window,
 * and other writers in the nest never deadlock on it or wait for all of it.
 *
 * Every test has its own nest: a deadlock holds that nest's vault lock for up
 * to 60 s, and must fail only the test that caused it. For the same reason the
 * engine is wrapped once, with one hook per nest, instead of per test.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const guard = vi.hoisted(() => ({ throwFor: null as string | null, threw: 0 }));
vi.mock("../src/governance/access-guard.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/governance/access-guard.js")>();
  return {
    ...actual,
    canReadNode: async (...args: Parameters<typeof actual.canReadNode>) => {
      if (guard.throwFor && args[1] === guard.throwFor) {
        guard.threw++;
        throw new Error("access check blew up");
      }
      return actual.canReadNode(...args);
    },
  };
});

type Row = { id: string; outcome: string; code?: string; reason?: string; version?: number };
type Hook = (id: string, run: () => Promise<unknown>) => Promise<unknown>;
type Nest = { nestId: string; ids: string[]; root: string };

const SLOW_OP_MS = 50;
/** Far above a healthy run, far below the 60 s a deadlock lasts. */
const PROMPT_MS = 12_000;
const TEST_MS = 15_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let apiKey: string;
let engine: typeof import("../src/nodes/engine.js");
let queue: typeof import("../src/nodes/seal-queue.js");
let originalRun: typeof engine.engineApi.run;
/** Vault root → what runs around each context_update in that nest. */
const hooks = new Map<string, Hook>();
const nests = {} as Record<"slow" | "running" | "later" | "opposite" | "other" | "throws" | "sealed" | "encoded" | "moved", Nest>;

async function seed(name: string, count: number, type = "document"): Promise<Nest> {
  const { data } = await jsonRequest(app, "POST", "/nests", { name }, apiKey);
  const nestId = data.nest.id as string;
  const documents = Array.from({ length: count }, (_, i) => ({
    title: `Row ${String(i).padStart(3, "0")}`,
    content: `original body ${i}`,
    tags: ["seeded"],
    type,
  }));
  const res = await jsonRequest(app, "POST", `/nests/${nestId}/publish`, { documents }, apiKey);
  expect(res.data.published).toBe(count);
  await drained(nestId);
  const { storage } = await engine.engineCache.get(nestId);
  return { nestId, ids: res.data.node_ids, root: storage.root };
}

/** Wait until every queued seal of the nest is written. */
async function drained(nestId: string) {
  for (let i = 0; i < 300 && (await queue.hasPendingSeals(nestId)); i++) await sleep(100);
  await queue.sealsSettled(nestId);
  expect(await queue.hasPendingSeals(nestId)).toBe(false);
}

const bulk = (n: Nest, ids: string[], tag: string) =>
  jsonRequest(app, "POST", `/nests/${n.nestId}/nodes/bulk-update`, { ids, patch: { add_tags: [tag] } }, apiKey);
const edit = (n: Nest, id: string, content: string) =>
  jsonRequest(app, "PATCH", `/nests/${n.nestId}/nodes/${id}`, { content }, apiKey);
const read = async (n: Nest, id: string) => {
  const { status, data } = await jsonRequest(app, "GET", `/nests/${n.nestId}/nodes/${id}`, undefined, apiKey);
  expect(status).toBe(200);
  return data.node;
};

/** Fails with the example's words when a call is stuck behind a lock. */
async function promptly<T>(what: string, call: Promise<T>): Promise<T> {
  call.catch(() => {}); // it may still settle after the test gave up on it
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${PROMPT_MS} ms: stuck on a lock`)), PROMPT_MS);
  });
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

/**
 * Slow every write in the nest, and start `compete` once the first one begins.
 * Only the signal comes from inside the hook: a request started there would
 * inherit the bulk's async context, and with it the claim to hold the lock.
 */
function slowWrites<T>(n: Nest, compete: () => Promise<T>): Promise<T> {
  let begun!: () => void;
  const firstWrite = new Promise<void>((resolve) => (begun = resolve));
  hooks.set(n.root, async (_id, run) => {
    begun();
    await sleep(SLOW_OP_MS);
    return run();
  });
  return firstWrite.then(compete);
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  // After createTestApp: it resets the module graph the app runs on.
  engine = await import("../src/nodes/engine.js");
  queue = await import("../src/nodes/seal-queue.js");
  ({ apiKey } = await registerUser(app, "bulk@test.com", "Bulk"));

  originalRun = engine.engineApi.run;
  engine.engineApi.run = (async (op: any, input: any, ctx: any) => {
    const run = () => originalRun(op, input, ctx) as Promise<unknown>;
    const hook = op === "context_update" ? hooks.get(ctx.storage.root) : undefined;
    return hook ? hook(input.id, run) : run();
  }) as typeof engine.engineApi.run;

  const sizes = { slow: 100, running: 30, later: 60, opposite: 40, other: 61, throws: 12, sealed: 60, encoded: 2, moved: 30 };
  await Promise.all(
    Object.entries(sizes).map(async ([name, count]) => {
      nests[name as keyof typeof nests] = await seed(name, count, name === "moved" ? "task" : undefined);
    }),
  );
}, 120_000);

afterAll(async () => {
  engine.engineApi.run = originalRun;
  await env.cleanup();
});

describe("PO-697 bulk update: time, locks and versions", () => {
  it("EX-1 100 tags-only rows on slow storage return in request order well inside 60 s", async () => {
    const n = nests.slow;
    const { storage } = await engine.engineCache.get(n.nestId);
    const write = storage.writeDocument;
    let slowed = 0;
    storage.writeDocument = async (...args: Parameters<typeof write>) => {
      slowed++;
      await sleep(200);
      return write.apply(storage, args);
    };
    // Not the order they were created or stored in.
    const ids = [...n.ids].reverse();
    try {
      const started = Date.now();
      const res = await app.request(`/nests/${n.nestId}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "context_bulk_update", arguments: { ids, patch: { add_tags: ["quick"] } } },
        }),
      });
      const text = await res.text();
      const elapsed = Date.now() - started;
      const line = text.split("\n").find((l: string) => l.startsWith("data: "));
      const { result } = JSON.parse(line ? line.slice(6) : text);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({ requested: 100, updated: 100, skipped: 0, failed: 0 });
      expect(result.structuredContent.results.map((r: Row) => r.id)).toEqual(ids);
      // One row at a time is at least 100 x 200 ms.
      expect(slowed).toBeGreaterThanOrEqual(100);
      expect(elapsed).toBeLessThan(20_000);
    } finally {
      storage.writeDocument = write;
    }
    const stored = await Promise.all(ids.map((id) => read(n, id)));
    expect(stored.filter((d) => !d.tags.includes("#quick")).map((d) => d.id)).toEqual([]);
  }, 60_000);

  async function editDuringBulk(n: Nest, id: string) {
    const versionBefore = (await read(n, id)).version;
    const editing = slowWrites(n, () => edit(n, id, "edited while the bulk ran"));
    const bulking = bulk(n, n.ids, "swept");
    const [edited, swept] = await Promise.all([promptly("the edit", editing), promptly("the bulk update", bulking)]);

    expect(edited.status).toBe(200);
    expect(swept.status).toBe(200);
    expect(swept.data.failed).toBe(0);
    const row = swept.data.results.find((r: Row) => r.id === id) as Row;
    const after = await read(n, id);
    expect(after.content).toContain("edited while the bulk ran");
    if (row.outcome === "updated") {
      expect(after.tags).toContain("#swept");
      expect(after.version).toBe(versionBefore + 2);
    } else {
      // Not applied is allowed only when the row says so.
      expect(row).toMatchObject({ outcome: "skipped", code: "conflict" });
      expect(row.reason).toBeTruthy();
      expect(after.version).toBe(versionBefore + 1);
    }
    // Nobody else's row is affected by the edit.
    expect(swept.data.results.filter((r: Row) => r.id !== id && r.outcome !== "updated")).toEqual([]);
  }

  it("EX-2 an edit to a node in the running group finishes and keeps both changes", async () => {
    // Past the rows already being written, inside the first group of 25.
    await editDuringBulk(nests.running, nests.running.ids[20]);
  }, TEST_MS);

  it("EX-2 an edit to a node in a later group finishes with no lock timeout", async () => {
    await editDuringBulk(nests.later, nests.later.ids.at(-1)!);
  }, TEST_MS);

  it("EX-2 two bulk updates over the same nodes in opposite order both finish", async () => {
    const n = nests.opposite;
    const second = slowWrites(n, () => bulk(n, [...n.ids].reverse(), "backward"));
    const first = bulk(n, n.ids, "forward");
    const [a, b] = await Promise.all([promptly("the first bulk", first), promptly("the second bulk", second)]);

    expect([a.status, b.status]).toEqual([200, 200]);
    const outcome = (r: { data: { results: Row[] } }, id: string) => r.data.results.find((x) => x.id === id)!;
    for (const id of n.ids) {
      const node = await read(n, id);
      let written = 0;
      for (const [res, tag] of [[a, "#forward"], [b, "#backward"]] as const) {
        const row = outcome(res, id);
        if (row.outcome === "updated") {
          written++;
          expect(node.tags).toContain(tag);
        } else {
          expect(row).toMatchObject({ outcome: "skipped", code: "conflict" });
          expect(node.tags).not.toContain(tag);
        }
      }
      expect(written).toBeGreaterThan(0);
      expect(node.version).toBe(1 + written);
    }
  }, TEST_MS);

  it("EX-2 a move of a task in the running group keeps the bulk's priority, due and assignee", async () => {
    const n = nests.moved;
    const { storage } = await engine.engineCache.get(n.nestId);
    const write = storage.writeDocument;
    storage.writeDocument = async (...args: Parameters<typeof write>) => {
      await sleep(40);
      return write.apply(storage, args);
    };
    // In the first group of 25, past the rows already being written.
    const id = n.ids[20];
    expect((await read(n, id)).type).toBe("task");
    const set = { priority: "high", due: "2026-12-01", assignee: "bulk@test.com" };

    const moving = slowWrites(n, () =>
      jsonRequest(app, "POST", `/nests/${n.nestId}/nodes/${id}/move`, { folder: "relocated" }, apiKey));
    const bulking = jsonRequest(app, "POST", `/nests/${n.nestId}/nodes/bulk-update`, {
      ids: n.ids, patch: { ...set, add_tags: ["swept"] },
    }, apiKey);
    const [moved, swept] = await Promise.all([promptly("the move", moving), promptly("the bulk update", bulking)]);

    expect(moved.status).toBe(200);
    expect(swept.status).toBe(200);
    const newId = moved.data.node.id as string;
    expect(newId).not.toBe(id);
    const row = swept.data.results[20] as Row;
    const after = await read(n, newId);
    if (row.outcome === "updated") {
      expect(after).toMatchObject(set);
      expect(after.tags).toContain("#swept");
      expect(Date.parse(after.moved_at)).not.toBeNaN();
    } else {
      expect(row).toMatchObject({ outcome: "skipped", code: expect.stringMatching(/^(not_found|conflict)$/) });
      for (const key of Object.keys(set)) expect(after[key]).toBeUndefined();
      expect(after.tags).not.toContain("#swept");
    }
    // The file and the newest version in history say the same.
    const history = await jsonRequest(app, "GET", `/nests/${n.nestId}/nodes/${newId}/versions`, undefined, apiKey);
    const newest = Math.max(...history.data.versions.map((v: { version: number }) => v.version));
    expect(after.version).toBe(newest);
    const sealed = await jsonRequest(app, "GET", `/nests/${n.nestId}/nodes/${newId}/versions/${newest}`, undefined, apiKey);
    const fields = (d: any) => ({ priority: d.priority, due: d.due, assignee: d.assignee });
    expect(fields(sealed.data.properties.other ?? {})).toEqual(fields(after));
    expect([...sealed.data.properties.tags].sort()).toEqual([...after.tags].sort());
    // The document left its old address, and nobody else's row is affected.
    expect((await jsonRequest(app, "GET", `/nests/${n.nestId}/nodes/${id}`, undefined, apiKey)).status).toBe(404);
    expect(swept.data.results.filter((r: Row, i: number) => i !== 20 && r.outcome !== "updated")).toEqual([]);
    for (const other of n.ids.filter((x) => x !== id)) expect(await read(n, other)).toMatchObject(set);
  }, TEST_MS);

  it("EX-3 a write to another node completes before the whole batch does", async () => {
    const n = nests.other;
    const outside = n.ids.at(-1)!;
    const batch = n.ids.slice(0, -1);
    const finished: string[] = [];
    const writing = slowWrites(n, async () => {
      const res = await edit(n, outside, "written during the bulk");
      finished.push("write");
      return res;
    });
    const bulking = bulk(n, batch, "swept").then((res) => {
      finished.push("bulk");
      return res;
    });
    const [written, swept] = await Promise.all([promptly("the other write", writing), promptly("the bulk update", bulking)]);

    expect(written.status).toBe(200);
    expect(swept.data).toMatchObject({ updated: batch.length, failed: 0 });
    expect(finished).toEqual(["write", "bulk"]);
    expect((await read(n, outside)).content).toContain("written during the bulk");
  }, TEST_MS);

  it("EX-4 a row whose access check throws is failed, the rest finish, and the lock is held until the last write", async () => {
    const n = nests.throws;
    const broken = n.ids[3];
    const rest = n.ids.filter((id) => id !== broken);
    const owner = () => readFile(join(n.root, ".versions", ".lock", "owner"), "utf-8").catch(() => null);
    const locks: Array<{ id: string; before: string | null; after: string | null }> = [];
    let inFlight = 0;
    hooks.set(n.root, async (id, run) => {
      inFlight++;
      try {
        const before = await owner();
        await sleep(SLOW_OP_MS);
        const result = await run();
        locks.push({ id, before, after: await owner() });
        return result;
      } finally {
        inFlight--;
      }
    });
    guard.threw = 0;
    guard.throwFor = broken;
    let res: Awaited<ReturnType<typeof bulk>>;
    let inFlightAtResponse: number;
    try {
      res = await promptly("the bulk update", bulk(n, n.ids, "survived"));
      inFlightAtResponse = inFlight;
    } finally {
      guard.throwFor = null;
    }

    expect(guard.threw).toBeGreaterThan(0);
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ updated: rest.length, failed: 1 });
    expect(res.data.results.map((r: Row) => r.id)).toEqual(n.ids);
    expect(res.data.results[3]).toMatchObject({ id: broken, outcome: "failed" });
    // No row outlives the response, and none wrote without the lock it started under.
    expect(inFlightAtResponse).toBe(0);
    expect(locks.map((l) => l.id).sort()).toEqual([...rest].sort());
    expect(locks.filter((l) => !l.before || l.before !== l.after)).toEqual([]);
    for (const id of rest) expect((await read(n, id)).tags).toContain("#survived");
    expect((await read(n, broken)).tags).not.toContain("#survived");
  }, TEST_MS);

  const versionsOf = async (n: Nest, id: string) => {
    const { status, data } = await jsonRequest(app, "GET", `/nests/${n.nestId}/nodes/${id}/versions`, undefined, apiKey);
    expect(status).toBe(200);
    return data.versions.length as number;
  };

  it("EX-5 each node gets exactly one new version, one checkpoint covers the batch, and the index matches", async () => {
    const n = nests.sealed;
    const { storage } = await engine.engineCache.get(n.nestId);
    const checkpoint = (await storage.readLatestCheckpoint())?.checkpoint ?? 0;
    const before = await Promise.all(n.ids.map((id) => versionsOf(n, id)));

    const res = await bulk(n, n.ids, "sealed-once");
    expect(res.status).toBe(200);
    expect(res.data.updated).toBe(n.ids.length);
    await drained(n.nestId);

    expect(await Promise.all(n.ids.map((id) => versionsOf(n, id)))).toEqual(before.map((v) => v + 1));
    const head = await storage.readLatestCheckpoint();
    expect(head?.checkpoint).toBe(checkpoint + 1);
    const version = Object.fromEntries((res.data.results as Row[]).map((r) => [r.id, r.version]));
    expect(head?.document_versions).toMatchObject(version);
    // Every batch node, and nothing else, carries the tag in context.yaml.
    const index = await readFile(join(n.root, "context.yaml"), "utf-8");
    expect(index.match(/sealed-once/g) ?? []).toHaveLength(n.ids.length);
  }, 30_000);

  it("EX-5 the same node sent encoded and plain is one row and one version", async () => {
    const n = nests.encoded;
    const [id, other] = n.ids;
    const before = await versionsOf(n, id);
    const res = await bulk(n, [id.replace("/", "%2F"), other, id], "once");

    expect(res.status).toBe(200);
    expect(res.data.results.map((r: Row) => [r.id, r.outcome])).toEqual([[id, "updated"], [other, "updated"]]);
    expect(res.data.updated).toBe(2);
    expect(await versionsOf(n, id)).toBe(before + 1);
    expect((await read(n, id)).tags).toContain("#once");
  }, TEST_MS);
});
