/**
 * PO-697 — submitting for review appends the draft to the document's version
 * chain, while a queued seal may be reading that chain for a checkpoint. The
 * two must not interleave, and a document that is gone gets no review.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

type User = { apiKey: string; email: string };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let writer: User;
let nestId: string;
let storage: any;
let engine: typeof import("../src/nodes/engine.js");
let queue: typeof import("../src/nodes/seal-queue.js");
let getDb: typeof import("../src/db/client.js").getDb;

const call = (user: User, method: string, path: string, body?: unknown) =>
  jsonRequest(app, method, `/nests/${nestId}${path}`, body, user.apiKey);
const submit = (id: string) => call(writer, "POST", `/nodes/${id}/submit-review`, { note: "please look" });
const reviewRows = (id: string) =>
  getDb().all("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, id]);

const verify = async () => engine.engineApi.run<any>("context_verify", {}, await engine.opContext(nestId, owner.email));

/** Wait until every queued seal of the nest is written. */
async function drained() {
  for (let i = 0; i < 200 && (await queue.hasPendingSeals(nestId)); i++) await sleep(50);
  await queue.sealsSettled(nestId);
  expect(await queue.hasPendingSeals(nestId)).toBe(false);
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  engine = await import("../src/nodes/engine.js");
  queue = await import("../src/nodes/seal-queue.js");
  ({ getDb } = await import("../src/db/client.js"));
  owner = await registerUser(app, "owner@acme.com", "Owner");
  writer = await registerUser(app, "writer@acme.com", "Writer");
  const reviewer = await registerUser(app, "reviewer@acme.com", "Reviewer");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Governed" }, owner.apiKey)).data.nest.id;
  for (const [email, permission] of [[writer.email, "write"], [reviewer.email, "read"]]) {
    expect((await call(owner, "POST", "/collaborators", { email, permission })).status).toBe(201);
  }
  // Published while the nest is ungoverned, so a later edit is a draft on top.
  for (const title of ["Raced", "Gone"]) {
    expect((await call(owner, "POST", "/nodes", { title, content: "published body" })).status).toBe(201);
  }
  const steward = await call(owner, "POST", "/stewards", {
    scope: "nest", users: [{ email: reviewer.email, role: "reviewer" }],
  });
  expect(steward.status).toBe(201);
  const settings = await call(owner, "PATCH", "/settings", { stewardship_enabled: true, allow_self_approve: false });
  expect(settings.status).toBe(200);
  ({ storage } = await engine.engineCache.get(nestId));
  await drained();
});
afterAll(() => env.cleanup());

describe("PO-697 submit for review", () => {
  it("PO-697 a submit for review while a seal is running leaves the version chain verifiable", async () => {
    const id = "nodes/raced";
    expect(await verify()).toMatchObject({ valid: true });

    // Hold the checkpoint right after it read this document's history, until
    // the submit is done or, when it rightly waits for the seal, for HOLD_MS.
    const HOLD_MS = 2_000;
    const inCheckpoint = new AsyncLocalStorage<boolean>();
    const { withCheckpointLock, readHistory } = storage;
    let historyRead!: () => void;
    const reading = new Promise<void>((resolve) => (historyRead = resolve));
    let submitDone!: () => void;
    const submitSettled = new Promise<void>((resolve) => (submitDone = resolve));
    let holds = 0;
    storage.withCheckpointLock = (fn: () => Promise<unknown>) =>
      withCheckpointLock.call(storage, () => inCheckpoint.run(true, fn));
    storage.readHistory = async (...args: unknown[]) => {
      const history = await readHistory.apply(storage, args);
      if (args[0] === id && inCheckpoint.getStore() && holds++ === 0) {
        historyRead();
        await Promise.race([submitSettled, sleep(HOLD_MS)]);
      }
      return history;
    };
    let edited: any;
    let submitted: any;
    try {
      const editing = call(writer, "PATCH", `/nodes/${id}`, { content: "draft body" });
      // Sent from here, not from the hook: a real submit has its own async context.
      const submitting = Promise.all([editing, Promise.race([reading, sleep(5_000)])]).then(() => submit(id));
      void submitting.finally(submitDone).catch(() => {});
      [edited, submitted] = await Promise.all([editing, submitting]);
      await drained();
    } finally {
      storage.withCheckpointLock = withCheckpointLock;
      storage.readHistory = readHistory;
    }

    expect(edited.data.node.status).toBe("draft");
    // The seal really was inside its checkpoint when the submit was sent.
    expect(holds).toBeGreaterThan(0);
    expect(submitted.status).toBe(201);
    const verdict = await verify();
    expect(JSON.stringify(verdict)).not.toContain("cross_chain_mismatch");
    expect(verdict).toMatchObject({ valid: true });
    const history = await storage.readHistory(id);
    expect(history.versions.map((v: { version: number }) => v.version)).toContain(edited.data.node.version);
    expect(await reviewRows(id)).toEqual([{ status: "pending" }]);
  });

  it("PO-697 a submit for review of a document that no longer exists is refused and leaves no review row", async () => {
    // Its version rows are still there; the file is not (removed under the server).
    const id = "nodes/gone";
    await rm(join(storage.root, `${id}.md`));
    const res = await submit(id);
    expect(await reviewRows(id)).toEqual([]);
    expect(res.status).toBe(404);
  });
});
