import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
} from "./helpers.js";
import {
  clampAnchor,
  projectThreadsToMarkdown,
  MAX_CONTEXT_CHARS,
  MAX_QUOTE_CHARS,
} from "../src/annotations/projection.js";
import { listThreads, derivedAnnotationsId } from "../src/annotations/service.js";
import { listNodesForCallerByEmail } from "../src/nodes/service.js";
import type { AnnotationThread } from "../src/annotations/types.js";

// ═══════════════════════════════════════════════════════════════════════════
// Pure projection (no app / no DB)
// ═══════════════════════════════════════════════════════════════════════════

describe("annotations: anchor + markdown projection", () => {
  it("clampAnchor returns null when there is no quote", () => {
    expect(clampAnchor(null)).toBeNull();
    expect(clampAnchor({ quote: "   " })).toBeNull();
  });

  it("clampAnchor caps context windows and keeps a valid line", () => {
    const before = "x".repeat(500);
    const after = "y".repeat(500);
    const a = clampAnchor({ quote: "  hi  ", before, after, line: 42 });
    expect(a).not.toBeNull();
    expect(a!.quote).toBe("hi");
    expect(a!.before.length).toBe(MAX_CONTEXT_CHARS);
    expect(a!.after.length).toBe(MAX_CONTEXT_CHARS);
    expect(a!.line).toBe(42);
  });

  it("clampAnchor drops a non-positive/invalid line", () => {
    expect(clampAnchor({ quote: "hi", before: "", after: "", line: 0 })!.line).toBeUndefined();
    expect(clampAnchor({ quote: "hi", before: "", after: "", line: -3 })!.line).toBeUndefined();
  });

  it("projects open threads before resolved, with hidden anchors", () => {
    const threads: AnnotationThread[] = [
      {
        id: "t-resolved",
        nestId: "n",
        nodeId: "nodes/deck",
        snapshotVersion: 1,
        anchor: { quote: "47 logos", before: "grew ", after: " net" },
        status: "resolved",
        createdBy: "a@x.com",
        createdAt: "2026-06-26 14:20:00",
        resolvedBy: "a@x.com",
        resolvedAt: "2026-06-26 14:55:00",
        comments: [
          { id: "c1", author: "a@x.com", body: "net or gross?", createdAt: "2026-06-26 14:20:00" },
        ],
      },
      {
        id: "t-open",
        nestId: "n",
        nodeId: "nodes/deck",
        snapshotVersion: 1,
        anchor: { quote: "MRR of $400K", before: "reflects ", after: " across", line: 42 },
        status: "open",
        createdBy: "b@x.com",
        createdAt: "2026-06-26 14:02:00",
        resolvedBy: null,
        resolvedAt: null,
        comments: [
          { id: "c2", author: "b@x.com", body: "Should be ARR not MRR.", createdAt: "2026-06-26 14:02:00" },
        ],
      },
    ];

    const md = projectThreadsToMarkdown("Q3 Deck", threads);
    expect(md).toContain("# Q3 Deck — Annotations");
    // Open sorts first
    expect(md.indexOf("🟠 OPEN")).toBeLessThan(md.indexOf("✅ RESOLVED"));
    // Hidden, machine-readable anchor carries quote + context
    expect(md).toContain('quote "MRR of $400K"');
    expect(md).toContain("〈MRR of $400K〉");
    expect(md).toContain("line 42");
    // Comment bodies present for the agent to read
    expect(md).toContain("Should be ARR not MRR.");
    expect(md).toContain("✅ RESOLVED (a@x.com, 2026-06-26 14:55:00)");
  });

  it("renders an empty state when there are no threads", () => {
    expect(projectThreadsToMarkdown("Empty", [])).toContain("_No annotations yet._");
  });

  it("clampAnchor caps the quote length", () => {
    const huge = "z".repeat(MAX_QUOTE_CHARS + 5000);
    const a = clampAnchor({ quote: huge, before: "", after: "" });
    expect(a!.quote.length).toBe(MAX_QUOTE_CHARS);
  });

  it("neutralizes --> so a quote can't break out of the anchor comment", () => {
    const md = projectThreadsToMarkdown("Deck", [
      {
        id: "t1",
        nestId: "n",
        nodeId: "nodes/deck",
        snapshotVersion: 1,
        anchor: { quote: "evil --> out", before: "", after: "" },
        status: "open",
        createdBy: "a@x.com",
        createdAt: "2026-06-26 14:00:00",
        resolvedBy: null,
        resolvedAt: null,
        comments: [{ id: "c1", author: "a@x.com", body: "hi", createdAt: "2026-06-26 14:00:00" }],
      },
    ]);
    // The raw comment-closing sequence must not survive inside the anchor line.
    const anchorLine = md.split("\n").find((l) => l.includes("<!-- anchor:"))!;
    expect(anchorLine).not.toContain("--></");
    expect(anchorLine).not.toContain("evil --> out");
    expect(anchorLine).toContain("evil -→ out");
  });

  it("groups threads by snapshot, newest snapshot first", () => {
    const mk = (
      id: string,
      v: number | null,
      status: "open" | "resolved",
    ): AnnotationThread => ({
      id,
      nestId: "n",
      nodeId: "nodes/deck",
      snapshotVersion: v,
      anchor: null,
      status,
      createdBy: "a@x.com",
      createdAt: "2026-06-26 14:00:00",
      resolvedBy: null,
      resolvedAt: null,
      comments: [{ id: `c-${id}`, author: "a@x.com", body: `body-${id}`, createdAt: "2026-06-26 14:00:00" }],
    });
    const md = projectThreadsToMarkdown("Deck", [
      mk("old", 1, "resolved"),
      mk("new", 2, "open"),
    ]);
    expect(md).toContain("## Snapshot v2");
    expect(md).toContain("## Snapshot v1");
    // Newest snapshot heading precedes the older one.
    expect(md.indexOf("## Snapshot v2")).toBeLessThan(md.indexOf("## Snapshot v1"));
  });

  it("PO-26 leaves out a reader's comment that is waiting or rejected", () => {
    const thread = (id: string, statuses: Array<"approved" | "pending" | "rejected">): AnnotationThread => ({
      id,
      nestId: "n",
      nodeId: "nodes/deck",
      snapshotVersion: 1,
      anchor: null,
      status: "open",
      createdBy: "a@b.com",
      createdAt: "2026-12-25",
      resolvedBy: null,
      resolvedAt: null,
      moderationStatus: statuses[0],
      comments: statuses.map((s, i) => ({
        id: `${id}-${i}`,
        author: "a@b.com",
        body: `${id}_${s}`,
        createdAt: "2026-12-25",
        moderationStatus: s,
      })),
    });
    const md = projectThreadsToMarkdown("Deck", [thread("MIXED", ["approved", "pending", "rejected"]), thread("HELD", ["pending"])]);
    expect(md).toContain("MIXED_approved");
    expect(md).not.toMatch(/_pending|_rejected/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// API integration
// ═══════════════════════════════════════════════════════════════════════════

describe("annotations: hosted artifact + threaded comments", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let alice: { apiKey: string; userId: string; email: string };
  let nestId: string;
  let nodeId: string;

  const HTML = "<!doctype html><html><body><h1>Slide 3</h1><p>MRR of $400K</p></body></html>";

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("open");
    alice = await registerUser(app, "alice@acme.com", "Alice");

    const nest = await jsonRequest(app, "POST", "/nests", { name: "Decks" }, alice.apiKey);
    nestId = nest.data.nest.id;

    const node = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Q3 Deck", content: HTML, type: "artifact" },
      alice.apiKey,
    );
    nodeId = node.data.node.id; // "nodes/q3-deck"
  });

  afterAll(() => env.cleanup());

  it("serves the artifact HTML with a sandbox CSP", async () => {
    const res = await app.request(`/nests/${nestId}/nodes/${nodeId}/hosted`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") || "").toContain("text/html");
    expect(res.headers.get("content-security-policy") || "").toContain("sandbox");
    const text = await res.text();
    expect(text).toContain("Slide 3");
    // Plain /hosted (Open in new tab, the annotate text fetch) stays the
    // artifact's own bytes — no viewer bridge.
    expect(text.trim()).toBe(HTML);
    expect(text).not.toContain("data-cn-bridge");
  });

  it("?embed=1 adds the viewer's place/highlight bridge, still sandboxed", async () => {
    const res = await app.request(`/nests/${nestId}/nodes/${nodeId}/hosted?embed=1`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy") || "").toContain("sandbox allow-scripts");
    const text = await res.text();
    // The artifact comes first and untouched (a prepended script would push
    // a doctype'd page into quirks mode); the bridge follows it.
    expect(text.startsWith(HTML)).toBe(true);
    expect(text.indexOf("data-cn-bridge")).toBeGreaterThan(text.indexOf("</html>"));
    expect(text).toContain("cn-place");
  });

  it("only embed=1 turns the bridge on — embed=true / embed= serve the plain page", async () => {
    for (const q of ["embed=true", "embed=", "embed=0"]) {
      const res = await app.request(`/nests/${nestId}/nodes/${nodeId}/hosted?${q}`, {
        headers: { Authorization: `Bearer ${alice.apiKey}` },
      });
      expect(res.status).toBe(200);
      expect((await res.text()).trim()).toBe(HTML);
    }
  });

  it("creates an anchored thread, threads replies, resolves and reopens", async () => {
    // Create thread
    const created = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${nodeId}/annotations`,
      {
        body: "Should be ARR not MRR.",
        anchor: { quote: "MRR of $400K", before: "reflects ", after: " across", line: 42 },
      },
      alice.apiKey,
    );
    expect(created.status).toBe(201);
    const threadId = created.data.thread.id;
    expect(created.data.thread.status).toBe("open");
    expect(created.data.thread.anchor.quote).toBe("MRR of $400K");
    expect(created.data.thread.comments).toHaveLength(1);

    // Reply
    const replied = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${nodeId}/annotations/${threadId}/comments`,
      { body: "Agreed, regenerate with ARR." },
      alice.apiKey,
    );
    expect(replied.status).toBe(200);
    expect(replied.data.thread.comments).toHaveLength(2);

    // Resolve
    const resolved = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${nodeId}/annotations/${threadId}/resolve`,
      {},
      alice.apiKey,
    );
    expect(resolved.data.thread.status).toBe("resolved");
    expect(resolved.data.thread.resolvedBy).toBe("alice@acme.com");

    // Reopen
    const reopened = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${nodeId}/annotations/${threadId}/reopen`,
      {},
      alice.apiKey,
    );
    expect(reopened.data.thread.status).toBe("open");
    expect(reopened.data.thread.resolvedBy).toBeNull();

    // List
    const list = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes/${nodeId}/annotations`,
      undefined,
      alice.apiKey,
    );
    expect(list.data.threads).toHaveLength(1);
  });

  // The route is mounted under /nodes and the id carries its own "nodes/"
  // prefix, so the viewer's URL used to name the segment twice. Both spellings
  // serve the same artifact; the doubled one stays valid for old links.
  it("serves /hosted whether or not the URL repeats the nodes/ segment", async () => {
    const doubled = await app.request(
      `/nests/${nestId}/nodes/${nodeId}/hosted`,
      { headers: { Authorization: `Bearer ${alice.apiKey}` } },
    );
    const single = await app.request(
      `/nests/${nestId}/nodes/${nodeId.replace(/^nodes\//, "")}/hosted`,
      { headers: { Authorization: `Bearer ${alice.apiKey}` } },
    );
    expect(doubled.status).toBe(200);
    expect(single.status).toBe(200);
    expect(await single.text()).toBe(await doubled.text());
  });

  // Regression: node ids are multi-segment paths ("nodes/<folder>/<slug>").
  // A foldered artifact's id has 2+ slashes, and the greedy /:nodeId{.+} param
  // used to let the bare node catch-all shadow /hosted + /annotations, so
  // opening any document inside a folder 404'd ("Node not found: …/hosted").
  it("serves /hosted + threads /annotations for an artifact inside a folder", async () => {
    const foldered = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Nested Deck", content: HTML, type: "artifact", folder: "campaigns/q3" },
      alice.apiKey,
    );
    const fid = foldered.data.node.id;
    expect(fid).toBe("nodes/campaigns/q3/nested-deck"); // 3 slashes

    // /hosted must render the HTML, not fall through to the bare catch-all.
    const hosted = await app.request(`/nests/${nestId}/nodes/${fid}/hosted`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    expect(hosted.status).toBe(200);
    expect(await hosted.text()).toContain("Slide 3");

    // /annotations must return the (empty) thread list, not "Node not found".
    const empty = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes/${fid}/annotations`,
      undefined,
      alice.apiKey,
    );
    expect(empty.status).toBe(200);
    expect(empty.data.threads).toEqual([]);

    // Create + reply so the /annotations/:threadId/comments suffix is exercised
    // for a foldered id too (it must beat governance's greedy /:nodeId/comments).
    const created = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${fid}/annotations`,
      { body: "note on nested deck" },
      alice.apiKey,
    );
    expect(created.status).toBe(201);
    const threadId = created.data.thread.id;

    const replied = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${fid}/annotations/${threadId}/comments`,
      { body: "reply on nested deck" },
      alice.apiKey,
    );
    expect(replied.status).toBe(200);
    expect(replied.data.thread.comments).toHaveLength(2);
  });

  it("projects threads into a derived node the nest can pull", async () => {
    // The feedback + anchor are readable as ordinary node content, so MCP /
    // context assembly pulls them into the next iteration for free.
    const derivedId = derivedAnnotationsId(nodeId);
    const derived = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes/${derivedId}`,
      undefined,
      alice.apiKey,
    );
    expect(derived.status).toBe(200);
    expect(derived.data.node.content).toContain("Should be ARR not MRR.");
    expect(derived.data.node.content).toContain('quote "MRR of $400K"');

    // ...but commenting is not authoring: the projection stays out of the
    // user-facing listing and the nest's document count.
    const nodes = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes`,
      undefined,
      alice.apiKey,
    );
    expect(
      nodes.data.nodes.some((n: any) => n.id === derivedId),
    ).toBe(false);

    // MCP is the surface the projection exists for — it still sees it.
    const forAgent = await listNodesForCallerByEmail(nestId, alice.email);
    expect(forAgent.some((n) => n.id === derivedId)).toBe(true);
  });

  it("does NOT create a derived node when annotating a plain document", async () => {
    // Comments on a hand-written document live in SQLite only — no derived
    // `— Annotations` node (which would itself be annotatable → recursion).
    const doc = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Plain Doc", content: "# hello world", type: "document" },
      alice.apiKey,
    );
    const docId = doc.data.node.id;

    const created = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${docId}/annotations`,
      { body: "a note on the doc" },
      alice.apiKey,
    );
    expect(created.status).toBe(201);

    // The thread persists and is listable…
    const list = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes/${docId}/annotations`,
      undefined,
      alice.apiKey,
    );
    expect(list.data.threads).toHaveLength(1);

    // …but no derived annotations node was minted for the document.
    const nodes = await jsonRequest(
      app,
      "GET",
      `/nests/${nestId}/nodes`,
      undefined,
      alice.apiKey,
    );
    const derived = nodes.data.nodes.find(
      (n: any) => n.title === "Plain Doc — Annotations",
    );
    expect(derived).toBeUndefined();
  });

  it("purges threads + derived node when the source node is deleted", async () => {
    // Fresh artifact so we don't disturb the shared fixture.
    const art = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Temp Deck", content: HTML, type: "artifact" },
      alice.apiKey,
    );
    const tempId = art.data.node.id;

    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${tempId}/annotations`,
      { body: "please clean me up" },
      alice.apiKey,
    );

    // Pre-delete: a thread exists in SQLite and the derived node was minted.
    // Checked on the agent-facing listing — the user-facing one hides it.
    expect(await listThreads(nestId, tempId)).toHaveLength(1);
    const derivedId = derivedAnnotationsId(tempId);
    let forAgent = await listNodesForCallerByEmail(nestId, alice.email);
    expect(forAgent.some((n) => n.id === derivedId)).toBe(true);

    const del = await jsonRequest(
      app,
      "DELETE",
      `/nests/${nestId}/nodes/${tempId}`,
      undefined,
      alice.apiKey,
    );
    expect(del.status).toBe(200);

    // Post-delete: threads purged (no orphan rows) and derived node gone.
    expect(await listThreads(nestId, tempId)).toHaveLength(0);
    forAgent = await listNodesForCallerByEmail(nestId, alice.email);
    expect(forAgent.some((n) => n.id === derivedId)).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Frozen snapshot + hardening (artifact kind, strict CSP, read-tier perms)
// ═══════════════════════════════════════════════════════════════════════════

describe("annotations: frozen snapshot + hardening", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let alice: { apiKey: string; userId: string; email: string };
  let nestId: string;
  let artifactId: string;

  const V1 = "<!doctype html><html><body><h1>Slide 3</h1><p>MRR of $400K</p></body></html>";
  const V2 = "<!doctype html><html><body><h1>Slide 3</h1><p>ARR of $4.8M</p></body></html>";

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("open");
    alice = await registerUser(app, "alice@acme.com", "Alice");

    const nest = await jsonRequest(app, "POST", "/nests", { name: "Decks" }, alice.apiKey);
    nestId = nest.data.nest.id;

    const node = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Pitch", content: V1, type: "artifact" },
      alice.apiKey,
    );
    artifactId = node.data.node.id;
  });

  afterAll(() => env.cleanup());

  it("serves a strict CSP that blocks exfiltration", async () => {
    const res = await app.request(`/nests/${nestId}/nodes/${artifactId}/hosted`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") || "";
    expect(csp).toContain("sandbox");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
  });

  it("404s /hosted for a non-artifact (markdown) node", async () => {
    const doc = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Just A Doc", content: "# hello", type: "document" },
      alice.apiKey,
    );
    const docId = doc.data.node.id;
    const res = await app.request(`/nests/${nestId}/nodes/${docId}/hosted`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    expect(res.status).toBe(404);
  });

  it("freezes snapshots: ?v= serves the old HTML after a re-gen", async () => {
    // Capture the first published snapshot version.
    const before = await app.request(`/nests/${nestId}/nodes/${artifactId}/hosted`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    const v1 = Number(before.headers.get("X-Artifact-Snapshot"));
    expect(v1).toBeGreaterThan(0);
    expect(await before.text()).toContain("MRR of $400K");

    // Re-generate the artifact (new version → new snapshot).
    await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${artifactId}`,
      { content: V2 },
      alice.apiKey,
    );

    // Default /hosted now serves the new approved snapshot…
    const latest = await app.request(`/nests/${nestId}/nodes/${artifactId}/hosted`, {
      headers: { Authorization: `Bearer ${alice.apiKey}` },
    });
    const latestHtml = await latest.text();
    expect(latestHtml).toContain("ARR of $4.8M");
    expect(latestHtml).not.toContain("MRR of $400K");

    // …but the pinned old snapshot still serves the frozen HTML annotations
    // were anchored against.
    const frozen = await app.request(
      `/nests/${nestId}/nodes/${artifactId}/hosted?v=${v1}`,
      { headers: { Authorization: `Bearer ${alice.apiKey}` } },
    );
    expect(await frozen.text()).toContain("MRR of $400K");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Read-tier permission: a read-only collaborator can annotate
// ═══════════════════════════════════════════════════════════════════════════

describe("annotations: read-only collaborator can annotate", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let alice: { apiKey: string; userId: string; email: string };
  let bob: { apiKey: string; userId: string; email: string };
  let nestId: string;
  let artifactId: string;

  const HTML = "<!doctype html><html><body><p>hello</p></body></html>";

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key");
    alice = await registerUser(app, "owner@acme.com", "Alice");
    bob = await registerUser(app, "reader@acme.com", "Bob");

    const nest = await jsonRequest(app, "POST", "/nests", { name: "Shared" }, alice.apiKey);
    nestId = nest.data.nest.id;

    const node = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Board", content: HTML, type: "artifact" },
      alice.apiKey,
    );
    artifactId = node.data.node.id;

    // Bob gets read-only access.
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: bob.email, permission: "read" },
      alice.apiKey,
    );
  });

  afterAll(() => env.cleanup());

  it("lets a read-only collaborator create + resolve a thread", async () => {
    const created = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${artifactId}/annotations`,
      { body: "Typo in the header." },
      bob.apiKey,
    );
    expect(created.status).toBe(201);
    const threadId = created.data.thread.id;

    const resolved = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${artifactId}/annotations/${threadId}/resolve`,
      {},
      bob.apiKey,
    );
    expect(resolved.status).toBe(200);
    expect(resolved.data.thread.status).toBe("resolved");
  });

  it("embed=1 doesn't loosen access: a non-member still can't load the artifact", async () => {
    const stranger = await registerUser(app, "stranger@acme.com", "Stranger");
    const res = await app.request(`/nests/${nestId}/nodes/${artifactId}/hosted?embed=1`, {
      headers: { Authorization: `Bearer ${stranger.apiKey}` },
    });
    // 404, not 403: a private nest doesn't confirm it exists to a non-member.
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("data-cn-bridge");
  });

  it("still blocks a read-only collaborator from editing the node", async () => {
    const res = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${artifactId}`,
      { content: "<p>hacked</p>" },
      bob.apiKey,
    );
    expect(res.status).toBe(403);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// IDOR: a thread can only be mutated through its own nest/node URL
// ═══════════════════════════════════════════════════════════════════════════

describe("annotations: thread scope is enforced (no cross-node hijack)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let alice: { apiKey: string; userId: string; email: string };
  let nestId: string;
  let artA: string;
  let artB: string;
  let threadInB: string;

  const HTML = "<!doctype html><html><body><p>x</p></body></html>";

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("open");
    alice = await registerUser(app, "alice@acme.com", "Alice");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Decks" }, alice.apiKey);
    nestId = nest.data.nest.id;

    const a = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`,
      { title: "Deck A", content: HTML, type: "artifact" }, alice.apiKey);
    artA = a.data.node.id;
    const b = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`,
      { title: "Deck B", content: HTML, type: "artifact" }, alice.apiKey);
    artB = b.data.node.id;

    const t = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${artB}/annotations`,
      { body: "thread on B" }, alice.apiKey);
    threadInB = t.data.thread.id;
  });

  afterAll(() => env.cleanup());

  it("404s when commenting on B's thread via A's URL", async () => {
    const res = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${artA}/annotations/${threadInB}/comments`,
      { body: "hijack" },
      alice.apiKey,
    );
    expect(res.status).toBe(404);
  });

  it("404s when resolving B's thread via A's URL", async () => {
    const res = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${artA}/annotations/${threadInB}/resolve`,
      {},
      alice.apiKey,
    );
    expect(res.status).toBe(404);
    // And B's thread is untouched.
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${artB}/annotations`, undefined, alice.apiKey);
    expect(list.data.threads[0].status).toBe("open");
  });
});

describe("annotations: per-nest comment counts (document-list sorting)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let alice: { apiKey: string; userId: string; email: string };
  let nestId: string;

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("open");
    alice = await registerUser(app, "alice@acme.com", "Alice");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Sortable" }, alice.apiKey);
    nestId = nest.data.nest.id;

    // Two docs: "Popular" gets 2 comment threads, "Quiet" gets none.
    const popular = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Popular", content: "# Popular\n\nlots to say" }, alice.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Quiet", content: "# Quiet" }, alice.apiKey);

    for (const body of ["first note", "second note"]) {
      const made = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${popular.data.node.id}/annotations`, { body }, alice.apiKey);
      // po-1215: the second thread gets a reply and is resolved.
      if (body === "second note") {
        const at = `/nests/${nestId}/nodes/${popular.data.node.id}/annotations/${made.data.thread.id}`;
        await jsonRequest(app, "POST", `${at}/comments`, { body: "a reply" }, alice.apiKey);
        await jsonRequest(app, "POST", `${at}/resolve`, {}, alice.apiKey);
      }
    }
  });

  afterAll(() => env.cleanup());

  it("returns per-node comment counts for the nest", async () => {
    const res = await jsonRequest(app, "GET", `/nests/${nestId}/comment-counts`, undefined, alice.apiKey);
    expect(res.status).toBe(200);
    expect(res.data.counts["nodes/popular"].count).toBe(2);
    expect(res.data.counts["nodes/popular"]).toMatchObject({ open: 1, comments: 3 });
    expect(res.data.counts["nodes/popular"].lastAt).toBeTruthy();
    // A node with no comments simply isn't in the map.
    expect(res.data.counts["nodes/quiet"]).toBeUndefined();
  });
});
