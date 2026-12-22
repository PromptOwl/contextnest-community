/**
 * Node move: POST /nests/:id/nodes/:nodeId/move relocates a document to
 * another folder. The id changes; version history, review state, annotations,
 * workflow edges, document grants, and tag index all follow. Wiki-links keep
 * resolving because the title (and leaf slug) don't change.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let alice: { apiKey: string; userId: string; email: string };
let nestId: string;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  alice = await registerUser(app, "alice@acme.com", "Alice");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Movable" }, alice.apiKey);
  nestId = nest.data.nest.id;
});

afterAll(() => env.cleanup());

const create = (title: string, folder?: string, content = `# ${title}`) =>
  jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title, content, ...(folder ? { folder } : {}), tags: ["move-test"] },
    alice.apiKey,
  );

const move = (nodeId: string, folder: string) =>
  jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes/${nodeId}/move`,
    { folder },
    alice.apiKey,
  );

describe("node move", () => {
  it("moves a root document into a nested folder", async () => {
    await create("Playbook");
    const res = await move("nodes/playbook", "GTM/Deals");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/gtm/deals/playbook");
    expect(res.data.previousId).toBe("nodes/playbook");

    // Old id is gone, new id serves the same content.
    const old = await jsonRequest(
      app, "GET", `/nests/${nestId}/nodes/nodes/playbook`, undefined, alice.apiKey,
    );
    expect(old.status).toBe(404);
    const moved = await jsonRequest(
      app, "GET", `/nests/${nestId}/nodes/nodes/gtm/deals/playbook`, undefined, alice.apiKey,
    );
    expect(moved.status).toBe(200);
    expect(moved.data.node.title).toBe("Playbook");
  });

  it("preserves version history across the move", async () => {
    await create("Versioned");
    await jsonRequest(
      app, "PATCH", `/nests/${nestId}/nodes/nodes/versioned`,
      { content: "# Versioned\n\nv2 body" }, alice.apiKey,
    );
    const res = await move("nodes/versioned", "archive");
    expect(res.status).toBe(200);

    const versions = await jsonRequest(
      app, "GET", `/nests/${nestId}/nodes/nodes/archive/versioned/versions`,
      undefined, alice.apiKey,
    );
    if (versions.status !== 200) console.log("versions body:", versions.data);
    expect(versions.status).toBe(200);
    const count = (versions.data.versions || versions.data).length;
    expect(count).toBeGreaterThanOrEqual(2);
  });

  it("moves an untagged document (empty tags round-trip as undefined)", async () => {
    await jsonRequest(
      app, "POST", `/nests/${nestId}/nodes`,
      { title: "Untagged", content: "# Untagged" }, alice.apiKey,
    );
    const res = await move("nodes/untagged", "loose");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/loose/untagged");
  });

  it("moving to the folder it is already in is a no-op", async () => {
    await create("Stay Put", "keep");
    const res = await move("nodes/keep/stay-put", "keep");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/keep/stay-put");
    expect(res.data.previousId).toBe("nodes/keep/stay-put");
  });

  it("moves a nested document back to the nest root with folder \"\"", async () => {
    await create("Rooted", "deep/inside");
    const res = await move("nodes/deep/inside/rooted", "");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/rooted");
  });

  it("409s when the target slug already exists", async () => {
    await create("Twin", "a");
    await create("Twin", "b");
    const res = await move("nodes/a/twin", "b");
    expect(res.status).toBe(409);
    // Source must be untouched after the refused move.
    const still = await jsonRequest(
      app, "GET", `/nests/${nestId}/nodes/nodes/a/twin`, undefined, alice.apiKey,
    );
    expect(still.status).toBe(200);
  });

  it("lets only one of two concurrent moves take the same destination", async () => {
    // Both sources share a leaf slug, so both moves derive the SAME
    // destination id — unlocked, both pass the free-destination check and one
    // silently overwrites the other.
    await create("Rival", "x");
    await create("Rival", "y");
    const [first, second] = await Promise.all([
      move("nodes/x/rival", "dest"),
      move("nodes/y/rival", "dest"),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const loser = first.status === 409 ? "nodes/x/rival" : "nodes/y/rival";
    const stillThere = await jsonRequest(
      app, "GET", `/nests/${nestId}/nodes/${loser}`, undefined, alice.apiKey,
    );
    expect(stillThere.status).toBe(200);
  });

  it("slugifies traversal segments instead of escaping the vault", async () => {
    await create("Traveler");
    const res = await move("nodes/traveler", "../../etc//passwd");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/etc/passwd/traveler");
  });

  it("rejects a move deeper than 8 levels", async () => {
    await create("Too Deep");
    const res = await move("nodes/too-deep", "a/b/c/d/e/f/g/h/i");
    expect(res.status).toBe(400);
  });

  it("rejects a missing folder field", async () => {
    await create("No Folder");
    const res = await jsonRequest(
      app, "POST", `/nests/${nestId}/nodes/nodes/no-folder/move`, {}, alice.apiKey,
    );
    expect(res.status).toBe(400);
  });

  it("404s for a nonexistent node", async () => {
    const res = await move("nodes/ghost", "anywhere");
    expect(res.status).toBe(404);
  });

  it("keeps [[Title]] wiki-links resolving after a move", async () => {
    await create("Link Target");
    await create("Linker", undefined, "# Linker\n\nSee [[Link Target]].");
    const res = await move("nodes/link-target", "moved/here");
    expect(res.status).toBe(200);

    const ctx = await jsonRequest(
      app, "POST", `/nests/${nestId}/context`,
      { selector: "[[Linker]]", hops: 1, max_tokens: 2000 }, alice.apiKey,
    );
    expect(ctx.status).toBe(200);
    expect(JSON.stringify(ctx.data)).toContain("Link Target");
  });

  it("strips a leading nodes/ segment on move, not just on create", async () => {
    // Same fix as the create-side regression in nested-folders.test.ts: both
    // callers share one folder-path helper, so move must not double-nest
    // either. A caller thinking in node ids writes "nodes/archive".
    await create("Prefixed Destination");
    const res = await move("nodes/prefixed-destination", "nodes/archive");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/archive/prefixed-destination");
  });

  it("lets an approver move a node while a review is pending", async () => {
    // Enable stewardship so submit-review works. The reviewer must not be
    // the nest owner (self-stewarding is rejected), so bring in bob.
    const bob = await registerUser(app, "bob@acme.com", "Bob");
    const enable = await jsonRequest(
      app, "POST", `/nests/${nestId}/stewards`,
      { scope: "nest", users: [{ email: bob.email, role: "reviewer" }] },
      alice.apiKey,
    );
    expect([200, 201]).toContain(enable.status);

    await create("Under Review");
    const submit = await jsonRequest(
      app, "POST", `/nests/${nestId}/nodes/nodes/under-review/submit-review`,
      { note: "please look" }, alice.apiKey,
    );
    expect([200, 201]).toContain(submit.status);

    // alice owns the nest, so she can reject the review and then move — the
    // lock only stops people who can't clear it (see admin-review-lock.test.ts).
    const res = await move("nodes/under-review", "elsewhere");
    expect(res.status).toBe(200);
    expect(res.data.node.id).toBe("nodes/elsewhere/under-review");
  });
});

describe("PO-697 a submit for review that overlaps a move", () => {
  let writer: { apiKey: string; email: string };
  let reviewer: { apiKey: string; email: string };
  let governed: string;
  let storage: any;
  /** Called at each write the vault makes, while a test is listening. */
  let onWrite: (() => void) | null = null;
  const call = (user: { apiKey: string }, method: string, path: string, body?: unknown) =>
    jsonRequest(app, method, `/nests/${governed}${path}`, body, user.apiKey);

  beforeAll(async () => {
    const { resetAuthRateLimit } = await import("./helpers.js");
    await resetAuthRateLimit(); // REGISTER_LIMIT is 3 per IP
    writer = await registerUser(app, "writer697@acme.com", "Writer");
    reviewer = await registerUser(app, "reviewer697@acme.com", "Reviewer");
    governed = (await jsonRequest(app, "POST", "/nests", { name: "Governed moves" }, alice.apiKey)).data.nest.id;
    for (const [email, permission] of [[writer.email, "write"], [reviewer.email, "read"]]) {
      expect((await call(alice, "POST", "/collaborators", { email, permission })).status).toBe(201);
    }
    // Published while the nest is ungoverned, so the writer's later edit is a draft on top.
    for (const title of ["Sent first", "Sent during"]) {
      expect((await call(alice, "POST", "/nodes", { title, content: "published body" })).status).toBe(201);
    }
    const steward = await call(alice, "POST", "/stewards", {
      scope: "nest", users: [{ email: reviewer.email, role: "reviewer" }],
    });
    expect(steward.status).toBe(201);
    const settings = await call(alice, "PATCH", "/settings", { stewardship_enabled: true, allow_self_approve: false });
    expect(settings.status).toBe(200);

    const { engineCache } = await import("../src/nodes/engine.js");
    ({ storage } = await engineCache.get(governed));
    const write = storage.writeDocument;
    storage.writeDocument = async (...args: unknown[]) => {
      onWrite?.();
      await new Promise((r) => setTimeout(r, 40));
      return write.apply(storage, args);
    };
  });

  it.each([
    { when: "sent before the move takes its locks", title: "Sent first", slug: "sent-first", duringWrite: false },
    { when: "sent while the move is writing", title: "Sent during", slug: "sent-during", duringWrite: true },
  ])("is never left on the old id ($when)", async ({ title, slug, duringWrite }) => {
    const oldId = `nodes/${slug}`;
    const edit = await call(writer, "PATCH", `/nodes/${oldId}`, { content: "draft body" });
    expect(edit.status).toBe(200);
    expect(edit.data.node.status).toBe("draft");

    const submit = () => call(writer, "POST", `/nodes/${oldId}/submit-review`, { note: "please look" });
    // Only the signal comes from inside the write: the submit must not inherit
    // the move's async context, which a second request never would.
    const writing = new Promise<void>((resolve) => (onWrite = resolve));
    const moving = call(writer, "POST", `/nodes/${oldId}/move`, { folder: "relocated" });
    const submitting = duringWrite
      ? Promise.race([writing, moving]).then(submit)
      : submit();
    const [moved, submitted] = await Promise.all([moving, submitting]);
    onWrite = null;

    // A refusal is a 4xx, never a crash, and the two never refuse each other.
    for (const res of [moved, submitted]) expect(res.status).toBeLessThan(500);
    expect([moved.status, submitted.status].some((s) => s < 300)).toBe(true);
    const id = moved.status === 200 ? moved.data.node.id : oldId;
    if (moved.status === 200) expect(id).toBe(`nodes/relocated/${slug}`);

    const { getDb } = await import("../src/db/client.js");
    const rows = (await getDb().all(
      "SELECT node_id, status FROM review_requests WHERE nest_id = ? AND node_id IN (?, ?)",
      [governed, oldId, `nodes/relocated/${slug}`],
    )) as Array<{ node_id: string; status: string }>;
    if (submitted.status >= 300) {
      expect(rows).toEqual([]);
      expect((await call(writer, "GET", `/nodes/${id}`)).data.node.content).toContain("draft body");
      return;
    }
    // Submitted: the one review is pending where the document is, and it can be decided there.
    expect(rows).toEqual([{ node_id: id, status: "pending" }]);
    const queue = await call(reviewer, "GET", `/review-queue?status=pending&node=${encodeURIComponent(id)}`);
    expect(queue.data.requests).toHaveLength(1);
    expect(queue.data.requests[0]).toMatchObject({ nodeId: id, title });
    const approved = await call(reviewer, "POST", `/nodes/${id}/approve`, { baseVersion: queue.data.requests[0].version });
    expect(approved.status).toBe(200);
    const node = (await call(alice, "GET", `/nodes/${id}`)).data.node;
    expect(node.status).toBe("published");
    expect(node.content).toContain("draft body");
  });
});
