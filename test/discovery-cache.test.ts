import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers";

beforeEach(() => setupTestEnv());

/**
 * Discovery reads every markdown file in the nest, so it is cached per nest
 * (see DISCOVERY_TTL_MS in src/nodes/engine.ts). The risk a cache adds is
 * serving a document set that a write already invalidated — that is what these
 * cover, not the speedup.
 */
describe("document discovery cache", () => {
  it("serves a write made through the API, not the pre-write document set", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "cache@example.com");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Cache" }, user.apiKey);
    const nestId = nest.data.nest.id;

    // Populate the cache.
    const before = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey);
    const countBefore = before.data.count;

    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Fresh Doc", content: "# Fresh Doc\n\nbody" },
      user.apiKey,
    );

    // Same TTL window as the read above — only invalidation can make this pass.
    const after = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey);
    expect(after.data.count).toBe(countBefore + 1);
    expect(after.data.nodes.some((n: any) => n.title === "Fresh Doc")).toBe(true);
  });

  /**
   * A write used to clear the whole set, so the next reader re-crawled the
   * nest — and one MCP create asks for the set three times. On a Cloud Storage
   * mount that is a round trip per document, which is what pushed writes past
   * the MCP client's 60s timeout on a 500-node nest. Writes now fold the one
   * changed document into the cached set instead.
   */
  it("folds a write into the cached set instead of re-crawling", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "crawl@example.com");

    const engineMod = await import("@promptowl/contextnest-engine");
    let crawls = 0;
    const realDiscover = (engineMod.NestStorage.prototype as any).discoverDocuments;
    (engineMod.NestStorage.prototype as any).discoverDocuments = function (...a: any[]) {
      crawls++;
      return realDiscover.apply(this, a);
    };

    try {
      const nest = await jsonRequest(app, "POST", "/nests", { name: "Crawl" }, user.apiKey);
      const nestId = nest.data.nest.id;
      const { engineCache } = await import("../src/nodes/engine.js");
      const { storage } = await engineCache.get(nestId);

      await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/nodes`,
        { title: "Warm Doc", content: "# Warm Doc\n\nbody" },
        user.apiKey,
      );
      await storage.discoverDocuments();

      crawls = 0;
      const created = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/nodes`,
        { title: "Second Doc", content: "# Second Doc\n\nbody" },
        user.apiKey,
      );
      expect(created.status).toBe(201);

      const docs = await storage.discoverDocuments();
      expect(docs.map((d) => d.id)).toContain("nodes/second-doc");
      // Sorted, as a real crawl returns them — callers page off this order.
      expect(docs.map((d) => d.id)).toEqual([...docs.map((d) => d.id)].sort());
      expect(crawls).toBe(0);

      await jsonRequest(
        app,
        "DELETE",
        `/nests/${nestId}/nodes/${encodeURIComponent("nodes/second-doc")}`,
        undefined,
        user.apiKey,
      );
      const after = await storage.discoverDocuments();
      expect(after.map((d) => d.id)).not.toContain("nodes/second-doc");
      expect(crawls).toBe(0);
    } finally {
      (engineMod.NestStorage.prototype as any).discoverDocuments = realDiscover;
    }
  });

  /**
   * A write that THROWS is folded in by reading the document back, since only
   * disk knows what it left. On a network mount that read can fail transiently
   * — and "unreadable" must not be mistaken for "deleted", or a document would
   * vanish from every listing for the rest of the TTL.
   */
  it("re-crawls instead of dropping a document whose read-back fails", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "readfail@example.com");

    const engineMod = await import("@promptowl/contextnest-engine");
    let crawls = 0;
    let armed = false;
    let failNextRead = false;
    const realDiscover = (engineMod.NestStorage.prototype as any).discoverDocuments;
    const realRead = (engineMod.NestStorage.prototype as any).readDocument;
    const realWrite = (engineMod.NestStorage.prototype as any).writeDocument;
    (engineMod.NestStorage.prototype as any).discoverDocuments = function (...a: any[]) {
      crawls++;
      return realDiscover.apply(this, a);
    };
    // The write lands on disk but reports failure, so the cache must read the
    // document back — and that read-back fails too, and nothing else.
    (engineMod.NestStorage.prototype as any).writeDocument = async function (...a: any[]) {
      const out = await realWrite.apply(this, a);
      if (armed) {
        failNextRead = true;
        throw new Error("EIO: write reported failure");
      }
      return out;
    };
    (engineMod.NestStorage.prototype as any).readDocument = function (...a: any[]) {
      // Not DocumentNotFoundError — a mount hiccup, which says nothing about
      // whether the document is there.
      if (failNextRead) {
        failNextRead = false;
        return Promise.reject(new Error("EIO: read failed"));
      }
      return realRead.apply(this, a);
    };

    try {
      const nest = await jsonRequest(app, "POST", "/nests", { name: "ReadFail" }, user.apiKey);
      const nestId = nest.data.nest.id;
      const { engineCache } = await import("../src/nodes/engine.js");
      const { storage } = await engineCache.get(nestId);
      await storage.discoverDocuments();

      armed = true;
      // The create writes the document; the cache's read-back of it fails.
      await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/nodes`,
        { title: "Flaky Doc", content: "# Flaky Doc\n\nbody" },
        user.apiKey,
      ).catch(() => null);
      armed = false;
      failNextRead = false;

      // Treating the failed read as a delete dropped the document from the
      // cached set, and the rest of the create then read that set back — so
      // the document stayed missing from every listing until the TTL expired.
      const docs = await storage.discoverDocuments();
      expect(docs.map((d) => d.id)).toContain("nodes/flaky-doc");
    } finally {
      (engineMod.NestStorage.prototype as any).discoverDocuments = realDiscover;
      (engineMod.NestStorage.prototype as any).readDocument = realRead;
      (engineMod.NestStorage.prototype as any).writeDocument = realWrite;
    }
  });

  /**
   * Folding a SUCCESSFUL write in parses the text that was just written rather
   * than reading the file back — one round trip per write on a network mount.
   * The cached set and the DB index must still match what is on disk.
   */
  it("folds a successful write in without reading it back from disk", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "noreadback@example.com");
    const { NestStorage, serializeDocument } = await import("@promptowl/contextnest-engine");
    // Installed before the nest exists: the cache binds readDocument when the
    // nest's storage is first built.
    const realRead = (NestStorage.prototype as any).readDocument;
    let counting = false;
    let readBacks = 0;
    (NestStorage.prototype as any).readDocument = function (...a: any[]) {
      if (counting) readBacks++;
      return realRead.apply(this, a);
    };
    let nestId = "";
    let nodeId = "";
    let storage: InstanceType<typeof NestStorage>;
    try {
      const nest = await jsonRequest(app, "POST", "/nests", { name: "NoReadBack" }, user.apiKey);
      nestId = nest.data.nest.id;
      const created = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/nodes`,
        { title: "Before", content: "# Before\n\nbody" },
        user.apiKey,
      );
      nodeId = created.data.node.id;
      const { engineCache } = await import("../src/nodes/engine.js");
      ({ storage } = await engineCache.get(nestId));
      await storage.discoverDocuments();
      const node = await storage.readDocument(nodeId);
      node.frontmatter.title = "After";

      counting = true;
      await storage.writeDocument(nodeId, serializeDocument(node));
      counting = false;
    } finally {
      (NestStorage.prototype as any).readDocument = realRead;
    }
    const { getDb } = await import("../src/db/client.js");

    expect(readBacks).toBe(0);
    const cached = (await storage.discoverDocuments()).find((d) => d.id === nodeId);
    expect(cached?.frontmatter.title).toBe("After");
    expect(cached).toEqual(await storage.readDocument(nodeId));
    const row = (await getDb().get(
      "SELECT title FROM node_index WHERE nest_id = ? AND node_id = ?",
      [nestId, nodeId],
    )) as { title: string } | undefined;
    expect(row?.title).toBe("After");
  });

  it("stops listing a document once it is deleted", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "cache2@example.com");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Cache2" }, user.apiKey);
    const nestId = nest.data.nest.id;

    const created = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Doomed Doc", content: "# Doomed Doc\n\nbody" },
      user.apiKey,
    );
    const nodeId = created.data.node.id;

    // Warm the cache with the document present.
    const listed = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey);
    expect(listed.data.nodes.some((n: any) => n.id === nodeId)).toBe(true);

    await jsonRequest(
      app,
      "DELETE",
      `/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}`,
      undefined,
      user.apiKey,
    );

    const after = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey);
    expect(after.data.nodes.some((n: any) => n.id === nodeId)).toBe(false);
  });

  it("serves a write to concurrent readers, not a crawl that predates it", async () => {
    // Identical crawls are collapsed into one shared promise, so a write has to
    // drop the in-flight one too — otherwise every reader that arrives after
    // the write joins a walk that started before it and misses the document.
    const app = await createTestApp("key");
    const user = await registerUser(app, "cache3@example.com");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Cache3" }, user.apiKey);
    const nestId = nest.data.nest.id;

    // Warm the cache, then read again in parallel with the write landing.
    await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey);
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Parallel Doc", content: "# Parallel Doc\n\nbody" },
      user.apiKey,
    );

    const reads = await Promise.all(
      Array.from({ length: 5 }, () =>
        jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey),
      ),
    );
    for (const r of reads) {
      expect(r.data.nodes.some((n: any) => n.title === "Parallel Doc")).toBe(true);
    }
  });
});

/**
 * PO-2024: DISCOVERY_TTL_MS sets how long a nest's discovered set stays fresh.
 * Only Date is faked, so the DB and file I/O still run on real timers.
 */
describe("PO-2024 discovery TTL setting", () => {
  afterEach(() => {
    delete process.env.DISCOVERY_TTL_MS;
    vi.useRealTimers();
  });

  /** Patch the crawl counter in before the nest's storage is built, then warm its cache. */
  async function warmNest(email: string, opts: { hold?: Promise<void> } = {}) {
    const app = await createTestApp("key");
    const user = await registerUser(app, email);
    const engineMod = await import("@promptowl/contextnest-engine");
    const proto = engineMod.NestStorage.prototype as any;
    const realDiscover = proto.discoverDocuments;
    const state = { crawls: 0, gate: null as Promise<void> | null };
    proto.discoverDocuments = async function (...a: any[]) {
      state.crawls++;
      if (state.gate) await state.gate;
      return realDiscover.apply(this, a);
    };
    const restore = () => {
      proto.discoverDocuments = realDiscover;
    };
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Ttl" }, user.apiKey);
    const nestId = nest.data.nest.id;
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Seed Doc", content: "# Seed Doc\n\nbody" },
      user.apiKey,
    );
    const { engineCache } = await import("../src/nodes/engine.js");
    const { storage } = await engineCache.get(nestId);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
    // The warm-up: a list read through the app (it also builds the nest index)
    // and the crawl behind it; its timestamp is the fake "last crawl" time.
    await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, user.apiKey);
    const warm = await storage.discoverDocuments();
    await vi.waitFor(() => expect(state.crawls).toBeGreaterThan(0));
    state.crawls = 0;
    const at = (seconds: number) =>
      vi.setSystemTime(new Date(Date.parse("2026-12-22T10:00:00Z") + seconds * 1000));
    return { app, user, nestId, storage, warm, state, restore, at };
  }

  const flush = () => new Promise<void>((r) => setImmediate(r));

  it("EX-1 with no DISCOVERY_TTL_MS a list read 31 s after the last crawl starts a background crawl", async () => {
    // Given DISCOVERY_TTL_MS is not set
    delete process.env.DISCOVERY_TTL_MS;
    const n = await warmNest("ttl-ex1@example.com");
    try {
      // When a list read comes 31 s after the last crawl
      n.at(31);
      const docs = await n.storage.discoverDocuments();
      // Then a background crawl starts, as before (and the cached list is served)
      expect(docs.map((d) => d.id)).toEqual(n.warm.map((d) => d.id));
      await vi.waitFor(() => expect(n.state.crawls).toBe(1));
    } finally {
      n.restore();
    }
  });

  it("EX-2 with DISCOVERY_TTL_MS=900000 a list read 31 s after the last crawl serves the cache and starts no crawl", async () => {
    // Given DISCOVERY_TTL_MS=900000
    process.env.DISCOVERY_TTL_MS = "900000";
    const n = await warmNest("ttl-ex2@example.com");
    try {
      // When a list read comes 31 s after the last crawl
      n.at(31);
      const docs = await n.storage.discoverDocuments();
      await flush();
      // Then no crawl starts; the cached list is served
      expect(docs.map((d) => d.id)).toEqual(n.warm.map((d) => d.id));
      expect(n.state.crawls, "a crawl started inside the 900 s TTL").toBe(0);
      // Stored state: a REST list read is served from the same cache, still no crawl.
      const listed = await jsonRequest(n.app, "GET", `/nests/${n.nestId}/nodes`, undefined, n.user.apiKey);
      expect(listed.status).toBe(200);
      expect(listed.data.nodes.some((x: any) => x.title === "Seed Doc")).toBe(true);
      await flush();
      expect(n.state.crawls, "a crawl started inside the 900 s TTL").toBe(0);
    } finally {
      n.restore();
    }
  });

  it("EX-3 with DISCOVERY_TTL_MS=900000 a list read 901 s after the last crawl serves the cached list at once and starts one background crawl", async () => {
    // Given DISCOVERY_TTL_MS=900000
    process.env.DISCOVERY_TTL_MS = "900000";
    const n = await warmNest("ttl-ex3@example.com");
    let release = () => {};
    n.state.gate = new Promise<void>((r) => (release = r));
    try {
      // When a list read comes 901 s after the last crawl (the crawl is held open)
      n.at(901);
      const first = await Promise.race([
        n.storage.discoverDocuments(),
        new Promise<"waited-for-crawl">((r) => setTimeout(() => r("waited-for-crawl"), 2000)),
      ]);
      // Then the cached list is served at once, before the crawl finishes
      expect(first).not.toBe("waited-for-crawl");
      expect((first as any[]).map((d) => d.id)).toEqual(n.warm.map((d) => d.id));
      // ... and one background crawl starts; a second read joins it.
      await n.storage.discoverDocuments();
      expect(n.state.crawls).toBe(1);
    } finally {
      release();
      n.state.gate = null;
      n.restore();
    }
  });

  it("EX-4 with DISCOVERY_TTL_MS=900000 a document created through the app shows in the next list read with no crawl", async () => {
    // Given DISCOVERY_TTL_MS=900000
    process.env.DISCOVERY_TTL_MS = "900000";
    const n = await warmNest("ttl-ex4@example.com");
    try {
      // When a person creates a document through the app
      const created = await jsonRequest(
        n.app,
        "POST",
        `/nests/${n.nestId}/nodes`,
        { title: "Ttl Doc", content: "# Ttl Doc\n\nbody" },
        n.user.apiKey,
      );
      expect(created.status).toBe(201);
      // Then the next list read shows it at once, with no crawl
      const docs = await n.storage.discoverDocuments();
      expect(docs.map((d) => d.id)).toContain(created.data.node.id);
      const listed = await jsonRequest(n.app, "GET", `/nests/${n.nestId}/nodes`, undefined, n.user.apiKey);
      expect(listed.data.nodes.some((x: any) => x.title === "Ttl Doc")).toBe(true);
      await flush();
      expect(n.state.crawls).toBe(0);
    } finally {
      n.restore();
    }
  });

  it("EX-5 DISCOVERY_TTL_MS of 0, negative, non-numeric or empty falls back to 30000", async () => {
    const { config } = await import("../src/config.js");
    for (const bad of ["0", "-5", "abc", ""]) {
      // Given DISCOVERY_TTL_MS is a bad value; When the server reads the setting
      process.env.DISCOVERY_TTL_MS = bad;
      // Then it uses 30000
      expect(config.DISCOVERY_TTL_MS, `DISCOVERY_TTL_MS="${bad}"`).toBe(30000);
    }
    delete process.env.DISCOVERY_TTL_MS;
    expect(config.DISCOVERY_TTL_MS, "DISCOVERY_TTL_MS unset").toBe(30000);
    process.env.DISCOVERY_TTL_MS = "900000";
    expect(config.DISCOVERY_TTL_MS).toBe(900000);
  });
});
