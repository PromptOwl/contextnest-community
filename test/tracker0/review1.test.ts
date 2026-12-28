/**
 * Tracker 0 — review round 1 (2026-12-17). One failing test per reviewer
 * finding, written blind from the finding's stated behaviour:
 *
 *   R1-B1 a view page with a write config keeps the deployment's FRAME_ANCESTORS
 *   R1-B2 an anonymous visitor of a PUBLIC nest gets the view page and its frames
 *   R1-S1 public / anonymous readers see no address in any user-type field
 *   R1-S2 ids with a space and a non-Latin-1 character round-trip through X-CN-Via-View
 *   R1-S3 nest-open falls back to the page's own location when top is another origin
 *   R1-K  a read-WRITE API key gets no bridge, as a read-only key doesn't
 *   R1-M  the server-level /mcp tool list includes context_board_rank
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  boot, buildNest, loadApp, loadPage, loadFrame, framePath, asSession, asKey, readWriteKey, open,
  update, T1,
  type Ctx, type Nest,
} from "./fixture.js";

const rowOf = (data: any, id: string) => data.t.rows.find((r: any) => r.id === id);

/** Add a user-type task field `reviewer` and set T1's to ed@t.test. */
async function reviewerOnT1(f: Nest) {
  const { u } = f.ctx;
  const def = await f.rest(u.o, "POST", "/fields", { key: "reviewer", label: "Reviewer", type: "user", applies_to: ["task"] });
  expect(def.status, JSON.stringify(def.data)).toBeLessThan(300);
  const p = await f.rest(u.o, "PATCH", `/nodes/${T1}`, { fields: { reviewer: "ed@t.test" } });
  expect(p.status, JSON.stringify(p.data)).toBe(200);
}

describe("R1-B1 FRAME_ANCESTORS on a page with a write config", () => {
  let ctx: Ctx;
  let f: Nest;
  beforeAll(async () => {
    process.env.FRAME_ANCESTORS = "https://app.promptowl.ai";
    ctx = await boot();
    f = await buildNest(ctx);
  }, 180_000);
  afterAll(() => {
    delete process.env.FRAME_ANCESTORS;
    ctx?.env.cleanup();
  });

  it('R1-B1 with FRAME_ANCESTORS="https://app.promptowl.ai", editor ed\'s view page (with cn-write-config) has a frame-ancestors CSP containing both \'self\' and https://app.promptowl.ai', async () => {
    const page = await loadPage(f, asSession(ctx.u.ed));
    expect(page.status).toBe(200);
    expect(page.config, "the page carries cn-write-config").not.toBeNull();
    const fa = page.csp.split(";").map((d) => d.trim()).filter((d) => d.startsWith("frame-ancestors")).join(" | ");
    expect(fa).toContain("'self'");
    expect(fa).toContain("https://app.promptowl.ai");
  });
});

describe("review round 1 on the shared fixture", () => {
  let ctx: Ctx;
  let f: Nest; // n1, private
  beforeAll(async () => {
    ctx = await boot();
    f = await buildNest(ctx);
  }, 180_000);
  afterAll(() => ctx?.env.cleanup());

  it("R1-B2 anonymous visitor, no session: a PUBLIC nest's view page (/view/hosted) and its block frame answer 200, as on base; a private nest's still answer 401 (EX-70)", async () => {
    for (const path of [loadPagePath(f), framePath(f)]) {
      const res = await ctx.app.request(path);
      expect(res.status, `private nest ${path}`).toBe(401);
    }
    const g = await buildNest(ctx, { visibility: "public" });
    const page = await loadPage(g, null);
    expect(page.status, "view page, anonymous, public nest").toBe(200);
    const frame = await loadFrame(g, null, page.frameSrc("h") ?? framePath(g));
    expect(frame.status, "block frame, anonymous, public nest").toBe(200);
  });

  it('R1-S1 public reader pu: with a user-type task field reviewer:"ed@t.test" on T1, no "@t.test" appears anywhere in nest-data (EX-12\'s rule covers every user-type field, not just assignee); member ed still sees it', async () => {
    const g = await buildNest(ctx, { visibility: "public" });
    await reviewerOnT1(g);
    const member = await loadApp(g, asSession(ctx.u.ed));
    expect(rowOf(member.frame.data, T1).fields.reviewer, "a member still sees the reviewer").toBe("ed@t.test");
    const { frame } = await loadApp(g, asSession(ctx.u.pu));
    expect(frame.status).toBe(200);
    expect(frame.data.t.ok, JSON.stringify(frame.data.t)).toBe(true);
    expect(rowOf(frame.data, T1).assignee).toBeNull();
    expect(frame.raw, "a person's address reaches a public reader through fields").not.toContain("@t.test");
  });

  it('R1-S1 anonymous reader of a public nest: with reviewer:"ed@t.test" on T1, the frame answers 200 and no "@t.test" appears anywhere in nest-data', async () => {
    const g = await buildNest(ctx, { visibility: "public" });
    await reviewerOnT1(g);
    const { page, frame } = await loadApp(g, null);
    expect(page.status, "view page, anonymous, public nest").toBe(200);
    expect(frame.status).toBe(200);
    expect(frame.raw).not.toContain("@t.test");
  });

  it('R1-S1 org reader or still sees reviewer:"ed@t.test" (n1 visibility org); a public reader in the same setup does not', async () => {
    const g = await buildNest(ctx, { visibility: "org" });
    await reviewerOnT1(g);
    const orgView = await loadApp(g, asSession(ctx.u.or));
    expect(rowOf(orgView.frame.data, T1).fields.reviewer, "org reader sees it").toBe("ed@t.test");
    const r = await g.rest(ctx.u.o, "PATCH", "/visibility", { visibility: "public", acknowledge_public: true });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    const { frame } = await loadApp(g, asSession(ctx.u.pu));
    expect(frame.raw).not.toContain("@t.test");
  });

  it("R1-K a request with a read-WRITE API key of ed: GET the view page with the key — 200, T1 in the frame's nest-data, no cn-write-config, CSP script-src 'none' (no API-key requests through the bridge, as for read-only keys, EX-71)", async () => {
    const key = await readWriteKey(f, ctx.u.ed);
    const page = await loadPage(f, asKey(key));
    expect(page.status).toBe(200);
    expect(page.config).toBeNull();
    expect(page.body).not.toContain("cn-write-config");
    expect(page.csp).toContain("script-src 'none'");
    const frame = await loadFrame(f, asKey(key), page.frameSrc("h") ?? framePath(f));
    expect(frame.status).toBe(200);
    expect(frame.data.t.rows.map((r: any) => r.id)).toContain(T1);
    expect(frame.token).toBeNull();
  });

  it("R1-M the server-level /mcp tools/list (ed's key) includes context_board_rank", async () => {
    const res = await ctx.app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${ctx.u.ed.apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = text.trim().startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    const names = (body.result?.tools ?? []).map((t: any) => t.name);
    expect(names).toContain("context_update");
    expect(names).toContain("context_board_rank");
  });

  it("R1-S3 nest-open when the top window is another origin (top.location.assign throws): the bridge falls back to the page's own location and returns {ok:true}", async () => {
    const page = await loadPage(f, asSession(ctx.u.ed));
    expect(page.config, "ed's page carries cn-write-config").not.toBeNull();
    // Control: the same harness with a same-origin top navigates top, as EX-77.
    const same = await runBridge(page.config, {});
    await same.post(open(page.config.frames.h.token, T1));
    expect(same.results.at(-1), "same-origin control").toMatchObject({ type: "nest-open-result", ok: true, node: T1 });
    expect(same.topNavigations).toHaveLength(1);

    const run = await runBridge(page.config, { crossOriginTop: true });
    await run.post(open(page.config.frames.h.token, T1));
    expect(run.results.at(-1), JSON.stringify(run.results.at(-1))).toMatchObject({ type: "nest-open-result", ok: true, node: T1 });
    expect(run.ownNavigations).toHaveLength(1);
    expect(run.ownNavigations[0]).toContain(`/nest/${f.nestId}?doc=nodes%2Ftracker%2Ffix-login`);
  });

  it('R1-S2 a view "Projects/Board View" and artifact "Projects/Café 計画 App" (a space and a non-Latin-1 character): the X-CN-Via-View value is header-safe, round-trips through parseViaHeader, and a bridge write with it is sent as for a plain id', async () => {
    const w = (await import("../../src/views/write.js")) as any;
    const view = { id: "Projects/Board View", version: 2 };
    const art = { id: "Projects/Café 計画 App", version: 1 };
    const raw = w.viaHeader(view, art, "h", "t") as string;
    expect([...raw].every((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) <= 0x7e), `header-safe (encoded): ${raw}`).toBe(true);
    const parsed = w.parseViaHeader(raw);
    expect(parsed, `parseViaHeader(${raw})`).not.toBeNull();
    expect(JSON.stringify(parsed)).toContain(JSON.stringify(view.id).slice(1, -1));
    expect(JSON.stringify(parsed)).toContain(JSON.stringify(art.id).slice(1, -1));

    // The bridge sends that value as-is; a real Headers object accepts it, and the write goes out.
    const page = await loadPage(f, asSession(ctx.u.ed));
    const config = JSON.parse(JSON.stringify(page.config));
    config.frames.h.targets.t.via = raw;
    const run = await runBridge(config, {});
    await run.post(update(config.frames.h.token, { due: "2026-12-31" }));
    expect(run.calls, JSON.stringify(run.results)).toHaveLength(1);
    expect(new Headers(run.calls[0].init.headers).get("x-cn-via-view")).toBe(raw);
    expect(run.results.at(-1)).toMatchObject({ type: "nest-write-result", ok: true });
  });
});

function loadPagePath(f: Nest) {
  return `/nests/${f.nestId}/nodes/nodes/tracker/board-view/view/hosted?mode=app`;
}

/**
 * Run the shipped WRITE_BRIDGE_JS against a fake window whose top can be
 * another origin: reading top.location throws and top.location.assign throws,
 * while the page's own `location` records navigations. Fetch answers
 * 200 {version:5, state:"published"} after checking the headers are valid.
 */
async function runBridge(config: unknown, opts: { crossOriginTop?: boolean }) {
  const { WRITE_BRIDGE_JS } = (await import("../../src/views/write.js")) as any;
  const frameWin: any = { posted: [] as any[], postMessage: (m: any) => frameWin.posted.push(m) };
  const iframe = { contentWindow: frameWin, getAttribute: (n: string) => (n === "data-cn-block" ? "h" : null), dataset: { cnBlock: "h" } };
  const ownNavigations: string[] = [];
  const topNavigations: string[] = [];
  const ownLocation = {
    assign: (u: string) => ownNavigations.push(String(u)),
    replace: (u: string) => ownNavigations.push(`replace:${u}`),
    set href(u: string) {
      ownNavigations.push(String(u));
    },
    get href() {
      return "http://localhost/nests/n1/nodes/nodes/tracker/board-view/view/hosted?mode=app";
    },
    origin: "http://localhost",
  };
  const denied = () => {
    const e = new Error("Blocked a frame with origin from accessing a cross-origin frame.");
    e.name = "SecurityError";
    throw e;
  };
  const topLocation = opts.crossOriginTop
    ? new Proxy({}, { get: () => denied(), set: () => denied() as never })
    : {
        assign: (u: string) => topNavigations.push(String(u)),
        set href(u: string) {
          topNavigations.push(String(u));
        },
        get href() {
          return "http://localhost/";
        },
        origin: "http://localhost",
      };
  const top: any = { location: topLocation, postMessage: () => {} };
  top.top = top;
  const navigator = { userActivation: { isActive: true, hasBeenActive: true } };
  let handler: ((ev: any) => void) | null = null;
  const window: any = {
    addEventListener: (t: string, fn: any) => {
      if (t === "message") handler = fn;
    },
    navigator,
    top,
    parent: top,
    location: ownLocation,
  };
  const document = {
    getElementById: (id: string) => (id === "cn-write-config" ? { textContent: JSON.stringify(config) } : null),
    querySelectorAll: (sel: string) => (sel.includes("iframe") ? [iframe] : []),
    querySelector: (sel: string) => (sel.includes("iframe") ? iframe : null),
  };
  const calls: { url: string; init: any }[] = [];
  const pending: Promise<unknown>[] = [];
  const fetch = (url: string, init: any) => {
    calls.push({ url: String(url), init });
    const p = (async () => {
      new Headers(init?.headers ?? {}); // throws on a value that is not a ByteString
      return { status: 200, json: async () => ({ version: 5, state: "published" }) };
    })();
    pending.push(p);
    return p;
  };
  const DateFake = { now: () => 1_000_000 };
  new Function("window", "document", "fetch", "Date", "navigator", "top", "location", "parent", WRITE_BRIDGE_JS)(
    window, document, fetch, DateFake, navigator, top, ownLocation, top,
  );
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.allSettled(pending);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return {
    calls,
    ownNavigations,
    topNavigations,
    get results() {
      return frameWin.posted as any[];
    },
    post: async (data: any) => {
      handler?.({ data, source: frameWin, origin: "null" });
      await settle();
    },
  };
}
