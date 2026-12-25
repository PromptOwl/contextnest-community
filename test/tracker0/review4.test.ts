/**
 * Tracker 0 — review round 4 (2026-12-18).
 *
 *   R4-1 a page without a write bridge honours nest-open only for rows the
 *        frame was actually shown: not when the frame's data is withheld
 *        (EX-81), and not for a document that was never a row of the frame
 *        (EX-76 setup: data trust passes, write trust refuses). A shown row
 *        still opens (W-B1c).
 *   via_view scope (coordinator ruling): `client.via_view` on annotation
 *        comments is shown to nest members only; public / anonymous readers
 *        and grant-only readers get comments with no `client` key.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  boot, buildNest, loadPage, loadFrame, framePath, asSession, openApp, write, withGrant, callTool, readOnlyKey,
  T1, T3, T4, D, A, VIA,
  type Ctx, type Nest, type User,
} from "./fixture.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await boot();
}, 120_000);
afterAll(() => ctx?.env.cleanup());

const settle = () => new Promise((r) => setTimeout(r, 20));
const okOpens = (run: { results: any[] }) => run.results.filter((r: any) => r?.type === "nest-open-result" && r.ok);

describe("R4-1 nest-open without a write bridge", () => {
  it("R4-1 EX-81 case: artifact A's v1 written by superadmin sa (not a member), viewer ed, frame data withheld: a tokenless nest-open for T1, sent with a gesture, gets no ok result and causes no navigation", async () => {
    const g = await buildNest(ctx);
    const { getDb } = await import("../../src/db/client.js");
    await getDb().run("UPDATE node_versions SET author = ? WHERE nest_id = ? AND node_id = ? AND version = 1", ["sa@t.test", g.nestId, A]);
    const page = await loadPage(g, asSession(ctx.u.ed));
    expect(page.status).toBe(200);
    expect(page.config).toBeNull();
    const frame = await loadFrame(g, asSession(ctx.u.ed), page.frameSrc("h") ?? framePath(g));
    expect(frame.data.t, "the frame was not shown the rows").toEqual({ ok: false, kind: "data", error: "withheld" });
    const run = runPageScripts(page.body);
    run.post({ type: "nest-open", id: "open-1", node: T1 });
    await settle();
    expect(run.navigations, `navigations ${JSON.stringify(run.navigations)}; results ${JSON.stringify(run.results)}`).toEqual([]);
    expect(okOpens(run)).toEqual([]);
  });

  async function downgraded() {
    const g = await buildNest(ctx);
    const r = await g.rest(ctx.u.o, "PATCH", `/collaborators/${g.collab[ctx.u.ed.email]}`, { permission: "read" });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    const page = await loadPage(g, asSession(ctx.u.o));
    expect(page.status).toBe(200);
    expect(page.config, "write trust refuses (EX-76)").toBeNull();
    const frame = await loadFrame(g, asSession(ctx.u.o), page.frameSrc("h") ?? framePath(g));
    expect(frame.data.t.ok, "data trust passes (EX-76)").toBe(true);
    return { g, page, frame };
  }

  it("R4-1 milder case (EX-76: data trust passes, write trust refuses), viewer o: a nest-open for documents o can read that were never shown in the frame (T4 nodes/ops/rotate-keys, not a row; doc D) gets no ok result and causes no navigation", async () => {
    const { g, page, frame } = await downgraded();
    const shown = frame.data.t.rows.map((r: any) => r.id);
    for (const id of [T4, D]) {
      expect((await g.rest(ctx.u.o, "GET", `/nodes/${id}`)).status, `o reads ${id}`).toBe(200);
      expect(shown, `${id} was never shown in the frame`).not.toContain(id);
      const run = runPageScripts(page.body);
      run.post({ type: "nest-open", token: frame.token, id: "open-1", node: id });
      await settle();
      expect(run.navigations, `${id}: navigations ${JSON.stringify(run.navigations)}; results ${JSON.stringify(run.results)}`).toEqual([]);
      expect(okOpens(run), id).toEqual([]);
    }
  });

  it("R4-1 control (W-B1c): in the same EX-76 setup, T1, a row the frame was shown, still opens: {type:\"nest-open-result\", ok:true, node:T1} and one navigation to /nest/n1?doc=nodes%2Ftracker%2Ffix-login", async () => {
    const { g, page, frame } = await downgraded();
    expect(frame.data.t.rows.map((r: any) => r.id)).toContain(T1);
    const run = runPageScripts(page.body);
    run.post({ type: "nest-open", token: frame.token, id: "open-1", node: T1 });
    await settle();
    expect(run.results.at(-1), JSON.stringify(run.results)).toMatchObject({ type: "nest-open-result", ok: true, node: T1 });
    expect(run.navigations).toHaveLength(1);
    expect(run.navigations[0]).toContain(`/nest/${g.nestId}?doc=nodes%2Ftracker%2Ffix-login`);
  });
});

describe("R4-1 folder-grant author (coordinator ruling)", () => {
  it("R4-1 folder-grant author: A's v1 written by gw (folder write grant on nodes/tracker only), viewer o: T3 nodes/hr/review-salaries (task, #tracker #stage:todo, outside gw's grant) is not a frame row, and a nest-open for it (gesture, token if any) gets no ok result and causes no navigation", async () => {
    const g = await buildNest(ctx);
    expect((await g.rest(ctx.u.o, "GET", `/nodes/${T3}`)).status, "o reads T3").toBe(200);
    const { getDb } = await import("../../src/db/client.js");
    await getDb().run("UPDATE node_versions SET author = ? WHERE nest_id = ? AND node_id = ? AND version = 1", ["gw@t.test", g.nestId, A]);
    await withGrant(g, ctx.u.gw, "write", async () => {
      // withGrant asserted gw gets 404 on T3.
      const page = await loadPage(g, asSession(ctx.u.o));
      expect(page.status).toBe(200);
      const frame = await loadFrame(g, asSession(ctx.u.o), page.frameSrc("h") ?? framePath(g));
      const t = frame.data?.t;
      if (t?.ok) {
        const ids = t.rows.map((r: any) => r.id);
        expect(ids, "data is resolved for gw and o together").not.toContain(T3);
      } else {
        expect(t, `the frame shows no rows: ${JSON.stringify(t)}`).toMatchObject({ ok: false });
      }
      const run = runPageScripts(page.body);
      const msg: Record<string, unknown> = { type: "nest-open", id: "open-1", node: T3 };
      if (frame.token) msg.token = frame.token;
      run.post(msg);
      await settle();
      expect(run.navigations, `config ${page.config ? "present" : "null"}; navigations ${JSON.stringify(run.navigations)}; results ${JSON.stringify(run.results)}`).toEqual([]);
      expect(okOpens(run)).toEqual([]);
    });
  });
});

describe("via_view scope on annotation comments", () => {
  /** n1 (visibility as given), with ed's comment on T1 made through the app. */
  async function commented(visibility: "private" | "public") {
    const g = await buildNest(ctx, { visibility });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "comment", task: T1, body: "Repro on iOS 18" }]));
    const res = bridge.results("h").at(-1);
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true, status: 201 });
    return { g, commentId: res.comment_id as string };
  }
  async function annotations(g: Nest, who: User | null) {
    const headers: Record<string, string> = who ? { Cookie: who.cookie } : {};
    const res = await ctx.app.request(`/nests/${g.nestId}/nodes/${T1}/annotations`, { headers });
    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, data, text };
  }
  /** Every object in the MCP result (structured content, or JSON text) whose id is `id`. */
  const mcpComment = (r: { text: string; data: any }, id: string) => {
    const found: any[] = [];
    const walk = (v: any) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        if (v.id === id) found.push(v);
        Object.values(v).forEach(walk);
      }
    };
    walk(r.data);
    try {
      walk(JSON.parse(r.text));
    } catch {}
    return found[0];
  };
  const commentIn = (data: any, id: string) =>
    (data?.threads ?? []).flatMap((t: any) => t.comments ?? []).find((c: any) => c.id === id);

  it("via_view scope: a nest member (reader rd) reading T1's annotations gets client.via_view equal to the via header", async () => {
    const { g, commentId } = await commented("private");
    const r = await annotations(g, ctx.u.rd);
    expect(r.status, r.text).toBe(200);
    const c = commentIn(r.data, commentId);
    expect(c, r.text).toBeTruthy();
    expect(c.client?.via_view).toBe(VIA);
  });

  it("via_view scope (fix-check walk 2): a nest member (reader rd) calling MCP context_comments on T1 with rd's key gets ed's app comment with client.via_view equal to the via header, as REST does (API.md)", async () => {
    const { g, commentId } = await commented("private");
    const key = await readOnlyKey(g, ctx.u.rd);
    const r = await callTool(g, key, "context_comments", { id: T1 });
    expect(r.isError, r.text).toBe(false);
    const all = `${r.text} ${JSON.stringify(r.data ?? null)}`;
    expect(all, "the comment is in the result").toContain("Repro on iOS 18");
    // The result's shape is the tool's own: a structured comment (found by id) must carry
    // client.via_view; a text-only result must show the via header in its text.
    const c = mcpComment(r, commentId);
    if (c) expect(c.client?.via_view, JSON.stringify(c)).toBe(VIA);
    else expect(r.text, `via_view in the text result: ${r.text}`).toContain(VIA);
  });

  it("via_view scope: an anonymous reader of a public nest gets ed's app comment on T1 with no client key", async () => {
    const { g, commentId } = await commented("public");
    const r = await annotations(g, null);
    expect(r.status, r.text).toBe(200);
    const c = commentIn(r.data, commentId);
    expect(c, `the comment is readable: ${r.text}`).toBeTruthy();
    expect(c).not.toHaveProperty("client");
    expect(r.text).not.toContain(VIA);
  });

  it("via_view scope: a folder grantee (gr, read grant on nodes/tracker) gets ed's app comment on T1 with no client key", async () => {
    const { g, commentId } = await commented("private");
    await withGrant(g, ctx.u.gr, "read", async () => {
      const r = await annotations(g, ctx.u.gr);
      expect(r.status, r.text).toBe(200);
      const c = commentIn(r.data, commentId);
      expect(c, `the comment is readable: ${r.text}`).toBeTruthy();
      expect(c).not.toHaveProperty("client");
      expect(r.text).not.toContain(VIA);
    });
  });
});

/** Run the view page's inline scripts against a fake window (R4 proof harness). */
function runPageScripts(html: string) {
  const scripts = [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .filter((m) => !/type\s*=\s*"application\/json"/.test(m[1] ?? "") && !/\ssrc\s*=/.test(m[1] ?? ""))
    .map((m) => m[2]);
  const posted: any[] = [];
  const frameWin: any = { postMessage: (m: any) => posted.push(m) };
  const iframe = { contentWindow: frameWin, getAttribute: (n: string) => (n === "data-cn-block" ? "h" : null), dataset: { cnBlock: "h" } };
  const handlers: ((ev: any) => void)[] = [];
  const navigations: string[] = [];
  const location = {
    assign: (u: string) => navigations.push(String(u)),
    replace: (u: string) => navigations.push(`replace:${u}`),
    set href(u: string) {
      navigations.push(String(u));
    },
    get href() {
      return "http://localhost/";
    },
    origin: "http://localhost",
  };
  const top: any = { location, postMessage: () => {} };
  top.top = top;
  const navigator = { userActivation: { isActive: true, hasBeenActive: true } };
  const window: any = { addEventListener: (t: string, fn: any) => t === "message" && handlers.push(fn), navigator, top, parent: top, location };
  const json = new Map([...html.matchAll(/<script type="application\/json" id="([^"]+)">([\s\S]*?)<\/script>/g)].map((m) => [m[1], m[2]]));
  const document = {
    getElementById: (id: string) => (json.has(id) ? { textContent: json.get(id) } : null),
    querySelectorAll: (sel: string) => (sel.includes("iframe") ? [iframe] : []),
    querySelector: (sel: string) => (sel.includes("iframe") ? iframe : null),
    addEventListener: () => {},
    readyState: "complete",
  };
  for (const src of scripts) {
    new Function("window", "document", "fetch", "navigator", "top", "location", "parent", src)(
      window, document, async () => ({ status: 500, json: async () => ({}) }), navigator, top, location, top,
    );
  }
  return {
    results: posted,
    navigations,
    post: (data: any) => handlers.forEach((h) => h({ data, source: frameWin, origin: "null" })),
  };
}
