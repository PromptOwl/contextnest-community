/**
 * PO-2024 — a docs site rebuild that takes long must not stall page requests.
 * Past the rebuild wait, a page is served from the previous build, unless its
 * document was removed or made private: that page always waits for the
 * rebuild. The rebuild is held open by gating reconstructApproved, and the
 * wait is shortened with setRebuildWaitForTests so no test sleeps 2 s.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const gate = vi.hoisted(() => ({ hold: null as Promise<void> | null, fail: false }));

vi.mock("../src/governance/approved-body.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/governance/approved-body.js")>();
  return {
    ...real,
    reconstructApproved: async (...args: Parameters<typeof real.reconstructApproved>) => {
      if (gate.hold) await gate.hold;
      return real.reconstructApproved(...args);
    },
  };
});

// EX-14: a rebuild that fails as a whole (rendering throws), not one skipped document.
vi.mock("../src/site/markdown.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/site/markdown.js")>();
  return {
    ...real,
    renderMarkdown: (...args: Parameters<typeof real.renderMarkdown>) => {
      if (gate.fail) throw new Error("simulated render failure");
      return real.renderMarkdown(...args);
    },
  };
});

/** Hold every rebuild until the returned function is called. */
function holdRebuilds(): () => void {
  let release!: () => void;
  gate.hold = new Promise<void>((r) => (release = r));
  return () => {
    gate.hold = null;
    release();
  };
}

/** The setter the implementation adds. createTestApp resets modules, so it is
 *  read from the post-reset instance (see helpers.ts); a missing export fails
 *  on the example's Then, not on the import. */
let siteBuild: Record<string, any> = {};
const setRebuildWait = (ms: number) => siteBuild.setRebuildWaitForTests?.(ms);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function within<T>(p: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
  return Promise.race([p.then((value) => ({ done: true as const, value })), sleep(ms).then(() => ({ done: false as const }))]);
}

const HTML = { Accept: "text/html" };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string };

const get = (path: string) => app.request(`http://localhost${path}`, { headers: HTML }) as Promise<Response>;

/** A public reader-mode nest with a home page and a guide at /d/<key>/guides/guide. */
async function makeSite(name: string, guideText: string, build = true) {
  const nest = await jsonRequest(app, "POST", "/nests", { name }, owner.apiKey);
  const nestId = nest.data.nest.id as string;
  const add = (title: string, content: string, folder: string) =>
    jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content, folder }, owner.apiKey);
  await add("Welcome", "# Welcome\n\nHome page.", "docs");
  const guide = await add("Guide", `# Guide\n\n${guideText}`, "docs/guides");
  expect(guide.status, JSON.stringify(guide.data)).toBeLessThan(300);
  const vis = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
  expect(vis.status, JSON.stringify(vis.data)).toBe(200);
  const rm = await jsonRequest(app, "PATCH", `/nests/${nestId}/reader-mode`, { enabled: true, home_node: "nodes/docs/welcome" }, owner.apiKey);
  expect(rm.status, JSON.stringify(rm.data)).toBe(200);
  const slug = nest.data.nest.slug as string;
  const page = `/d/${slug}/guides/guide`;
  if (build) {
    const first = await get(page);
    expect(first.status).toBe(200);
    expect(await first.text()).toContain(guideText);
  }
  return { nestId, guideId: guide.data.node.id as string, page };
}

const edit = (nestId: string, nodeId: string, body: Record<string, unknown>) =>
  jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${nodeId}`, body, owner.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@site.test", "Owner");
  siteBuild = await import("../src/site/build.js");
  setRebuildWait(50);
}, 90_000);

afterAll(() => {
  setRebuildWait(2000);
  gate.hold = null;
  gate.fail = false;
  env?.cleanup?.();
});

describe("PO-2024 docs site serves the previous build during a slow rebuild", () => {
  it("EX-8 a slow rebuild serves the previous build at once, then the new text", async () => {
    // Given: a built docs site; a document is approved (an ungoverned edit auto-approves).
    const { nestId, guideId, page } = await makeSite("Stale Slow", "OLDTEXTEIGHT");
    const saved = await edit(nestId, guideId, { content: "# Guide\n\nNEWTEXTEIGHT" });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    const release = holdRebuilds(); // the rebuild takes longer than the wait
    try {
      // When: a page request comes.
      const res = await within(get(page), 1000);
      // Then: the previous build is served at once (200).
      expect(res.done, "the previous build is served at once while the rebuild runs").toBe(true);
      if (!res.done) return;
      expect(res.value.status).toBe(200);
      expect(await res.value.text()).toContain("OLDTEXTEIGHT");
    } finally {
      release();
    }
    // A request after the rebuild ends gets the new text.
    await vi.waitFor(
      async () => {
        const after = await get(page);
        expect(after.status).toBe(200);
        expect(await after.text()).toContain("NEWTEXTEIGHT");
      },
      { timeout: 10_000, interval: 50 },
    );
  }, 60_000);

  it("EX-9 a fast rebuild serves the new text", async () => {
    // Given: a built docs site; a document is approved; the rebuild ends inside the wait.
    const { nestId, guideId, page } = await makeSite("Stale Fast", "OLDTEXTNINE");
    const saved = await edit(nestId, guideId, { content: "# Guide\n\nNEWTEXTNINE" });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    setRebuildWait(5000);
    const release = holdRebuilds();
    try {
      // When: a page request comes.
      const pending = get(page);
      setTimeout(release, 20);
      const res = await pending;
      // Then: the new text is served.
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("NEWTEXTNINE");
      expect(html).not.toContain("OLDTEXTNINE");
    } finally {
      release();
      setRebuildWait(50);
    }
  }, 60_000);

  it("EX-10 the first request waits for the first build", async () => {
    // Given: a docs site with no build yet.
    const { page } = await makeSite("Stale First", "FIRSTBUILDTEXT", false);
    const release = holdRebuilds();
    try {
      // When: the first page request comes.
      const pending = get(page);
      // Then: the request waits for the build, as before.
      const early = await within(pending, 300);
      expect(early.done, "the first request waits for the first build").toBe(false);
      release();
      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("FIRSTBUILDTEXT");
    } finally {
      release();
    }
  }, 60_000);

  it.each([
    ["deleted", async (nestId: string, id: string) => jsonRequest(app, "DELETE", `/nests/${nestId}/nodes/${id}`, undefined, owner.apiKey)],
    ["made private", async (nestId: string, id: string) => edit(nestId, id, { tags: ["private"] })],
    ["rejected", async (nestId: string, id: string) => edit(nestId, id, { status: "rejected" })],
  ] as const)(
    "EX-11 a page whose document was %s is never served from the previous build",
    async (how, remove) => {
      // Given: a docs site; a published document is removed; the rebuild takes longer than the wait.
      const { nestId, guideId, page } = await makeSite(`Stale Gone ${how}`, `GONETEXT${how.replace(/\s/g, "")}`);
      const removed = await remove(nestId, guideId);
      expect(removed.status, JSON.stringify(removed.data)).toBeLessThan(300);
      const release = holdRebuilds();
      try {
        // When: a request for that page comes.
        const pending = get(page);
        // Then: the request waits for the rebuild…
        const early = await within(pending, 300);
        expect(early.done, "a removed page waits for the rebuild, never the previous build").toBe(false);
        release();
        // …and gets 404 or 410.
        const res = await pending;
        expect([404, 410]).toContain(res.status);
        expect(await res.text()).not.toContain(`GONETEXT${how.replace(/\s/g, "")}`);
      } finally {
        release();
      }
    },
    60_000,
  );

  it.each(["a deleted definition", "noindex set"] as const)(
    "EX-13 a glossary or site settings change waits for the rebuild and gets the current content (%s)",
    async (change) => {
      // Given: a docs site; a definition is deleted, or noindex is set; the rebuild takes longer than the wait.
      const { nestId, page } = await makeSite(`Stale Meta ${change}`, "METATEXT");
      const nestPath = (p: string) => `/nests/${nestId}${p}`;
      const slug = page.split("/")[2];
      const glossary = `/d/${slug}/glossary`;
      let target = page;
      if (change === "a deleted definition") {
        await jsonRequest(app, "POST", nestPath("/definitions"), { term: "Vault", definition: "Where documents live." }, owner.apiKey);
        const burrow = await jsonRequest(app, "POST", nestPath("/definitions"), { term: "Burrow", definition: "An old word." }, owner.apiKey);
        expect(burrow.status, JSON.stringify(burrow.data)).toBe(201);
        const before = await get(glossary);
        expect(before.status).toBe(200);
        expect(await before.text()).toContain('id="burrow"');
        const id = (burrow.data.definition?.id ?? burrow.data.id) as string;
        const del = await jsonRequest(app, "DELETE", nestPath(`/definitions/${id}`), undefined, owner.apiKey);
        expect(del.status, JSON.stringify(del.data)).toBe(200);
        target = glossary;
      } else {
        // The previous build has no noindex meta, so a stale answer is visible.
        const before = await (await get(page)).text();
        expect(before.match(/<meta name="robots"[^>]*>/)?.[0] ?? "").not.toContain("noindex");
        const set = await jsonRequest(app, "PATCH", nestPath("/site"), { settings: { noindex: true } }, owner.apiKey);
        expect(set.status, JSON.stringify(set.data)).toBe(200);
      }
      const release = holdRebuilds();
      try {
        // When: a request for the glossary or a page comes.
        // The rebuild is held for 300 ms, well past the 50 ms wait, so an answer
        // from the previous build would come first. (A rebuild that needs no
        // document reconstruct may finish at once; only the content decides.)
        const pending = get(target);
        setTimeout(release, 300);
        // Then: the request waits for the rebuild and gets the current content.
        const res = await pending;
        expect(res.status).toBe(200);
        const html = await res.text();
        if (change === "a deleted definition") {
          expect(html).toContain('id="vault"');
          expect(html).not.toContain('id="burrow"');
        } else {
          // The meta tag is part of the built page, so it tells a current build from the previous one.
          expect(html.match(/<meta name="robots"[^>]*>/)?.[0] ?? "", "the page is from the current build").toContain("noindex");
          expect(res.headers.get("x-robots-tag") ?? "").toContain("noindex");
        }
      } finally {
        release();
      }
    },
    60_000,
  );

  it("EX-14 a failed rebuild serves the previous build and logs the failure", async () => {
    // Given: a docs site with a previous build; a document gets a new approved version; the rebuild fails.
    const { nestId, guideId, page } = await makeSite("Stale Failed", "OLDTEXTFOURTEEN");
    const saved = await edit(nestId, guideId, { content: "# Guide\n\nNEWTEXTFOURTEEN" });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    const warn = vi.spyOn(console, "warn");
    gate.fail = true;
    try {
      // When: a page request comes.
      const res = await within(get(page), 5000);
      // Then: the previous build is served (200)…
      expect(res.done, "the request is answered").toBe(true);
      if (!res.done) return;
      expect(res.value.status, "the previous build is served").toBe(200);
      expect(await res.value.text()).toContain("OLDTEXTFOURTEEN");
      // …and the failure is logged.
      await vi.waitFor(() => {
        const logged = warn.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
        expect(logged).toContain("rebuild failed");
      }, { timeout: 5000, interval: 50 });
    } finally {
      gate.fail = false;
      warn.mockRestore();
    }
  }, 60_000);
});
