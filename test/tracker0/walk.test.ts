/**
 * Tracker 0 — findings of the independent walk (2026-12-18). Failing tests,
 * written from the stated behaviour:
 *
 *   W-B1a approving or publishing without changing content does not make the
 *         approver an author: a read-only reviewer steward approving V and A
 *         leaves ed's page with its write bridge
 *   W-B1b no silent hang: when the page has no bridge, a write message from
 *         the frame gets {ok:false, error:"read_only", message} at once
 *   W-B2  a comment made through the app shows where people (the task page's
 *         comment list) and agents (MCP context_comments) read comments
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  boot, buildNest, loadPage, loadFrame, framePath, openApp, asSession, write, callTool, readWriteKey, APP_HTML,
  T1, A, V,
  type Ctx, type Nest, type User,
} from "./fixture.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await boot();
}, 120_000);
afterAll(() => ctx?.env.cleanup());

async function req(f: Nest, who: User, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await ctx.app.request(`/nests/${f.nestId}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${who.apiKey}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
}
const ok = (r: { status: number; data: any }, what: string) => expect(r.status, `${what}: ${JSON.stringify(r.data)}`).toBeLessThan(300);

/**
 * n1, then self-approval off and a nest-scope reviewer steward `steward`
 * (rd, a READ collaborator, unless the caller passes a writer). o edits A and
 * V without changing what the view binds and submits both for review.
 */
async function resubmitted(steward: User) {
  const f = await buildNest(ctx);
  const { u } = ctx;
  ok(await req(f, u.o, "PATCH", "/settings", { allow_self_approve: false }), "self-approve off");
  ok(await req(f, u.o, "POST", "/stewards", { scope: "nest", email: steward.email, role: "reviewer" }, { "X-Confirm-Billing": "true" }), `steward ${steward.email}`);
  ok(await req(f, u.o, "PATCH", `/nodes/${A}`, { content: APP_HTML.replace("</body>", "<p>v2</p></body>"), submit_review: true }), "o edits A");
  ok(await req(f, u.o, "PATCH", `/nodes/${V}`, { content: "Tracker board, revised.", submit_review: true }), "o edits V");
  return f;
}
async function approve(f: Nest, who: User, id: string) {
  ok(await req(f, who, "POST", `/nodes/${id}/approve`, {}), `${who.email} approves ${id}`);
}
async function published(f: Nest, id: string) {
  const n = (await f.rest(ctx.u.o, "GET", `/nodes/${id}`)).data.node;
  expect(n.status, `${id} published`).toBe("published");
}

describe("W-B1a approving is not authoring", () => {
  it("W-B1a control: when a writer (admin ad) approves o's resubmitted V and A, ed's view page carries the write bridge", async () => {
    const f = await resubmitted(ctx.u.ad);
    await approve(f, ctx.u.ad, A);
    await approve(f, ctx.u.ad, V);
    await published(f, A);
    await published(f, V);
    const page = await loadPage(f, asSession(ctx.u.ed));
    expect(page.status).toBe(200);
    expect(page.config, "cn-write-config with a writer as approver").not.toBeNull();
  });

  it("W-B1a a reviewer steward with READ access only (rd) approves o's resubmitted V and A, changing no content → ed's view page still carries the write bridge (cn-write-config and a write token)", async () => {
    const f = await resubmitted(ctx.u.rd);
    await approve(f, ctx.u.rd, A);
    await approve(f, ctx.u.rd, V);
    await published(f, A);
    await published(f, V);
    const page = await loadPage(f, asSession(ctx.u.ed));
    expect(page.status).toBe(200);
    expect(page.config, "approving without changing content must not make rd an author").not.toBeNull();
    expect(page.config.frames.h.token).toBeTruthy();
  });

  it("W-B1a control: if the read-only steward rd EDITS A's content and that version is approved, the bridge is withheld (every content author needs write access)", async () => {
    // A read collaborator can't PATCH (403), so rd edits while briefly holding write, then is back to read
    // before the approval: rd is a content author of A with read access only.
    const f = await resubmitted(ctx.u.rd);
    await approve(f, ctx.u.rd, A);
    await approve(f, ctx.u.rd, V);
    ok(await f.rest(ctx.u.o, "PATCH", `/collaborators/${f.collab[ctx.u.rd.email]}`, { permission: "write" }), "rd write");
    const edit = await req(f, ctx.u.rd, "PATCH", `/nodes/${A}`, { content: APP_HTML.replace("</body>", "<p>rd</p></body>"), submit_review: true });
    ok(edit, "rd edits A's content");
    ok(await f.rest(ctx.u.o, "PATCH", `/collaborators/${f.collab[ctx.u.rd.email]}`, { permission: "read" }), "rd read again");
    await approve(f, ctx.u.ad, A);
    await published(f, A);
    const page = await loadPage(f, asSession(ctx.u.ed));
    expect(page.config, "rd authored A's content").toBeNull();
  });
});

describe("W-B1b no silent hang without a bridge", () => {
  it('W-B1b viewer o, the trust rule withholds the bridge (artifact author ed downgraded to read, as EX-76): a nest-write posted by the frame gets an immediate {type:"nest-write-result", ok:false, error:"read_only"} with a plain-words message that names no person or email', async () => {
    const f = await buildNest(ctx);
    ok(await f.rest(ctx.u.o, "PATCH", `/collaborators/${f.collab[ctx.u.ed.email]}`, { permission: "read" }), "downgrade ed");
    const page = await loadPage(f, asSession(ctx.u.o));
    expect(page.status).toBe(200);
    expect(page.config, "no bridge for this viewer (EX-76)").toBeNull();
    const run = runPageScripts(page.body);
    run.post({ type: "nest-write", block: "t", token: null, id: "req-1", base_version: 4, ops: [{ op: "update", task: T1, set: { due: "2026-12-31" } }] });
    await new Promise((r) => setTimeout(r, 20));
    const res = run.results.at(-1);
    expect(res, `a result arrives (page has ${run.scriptCount} inline script(s))`).toBeTruthy();
    expect(res).toMatchObject({ type: "nest-write-result", ok: false, error: "read_only" });
    expect(typeof res.message).toBe("string");
    expect(res.message.trim().length).toBeGreaterThan(0);
    expect(res.message).not.toMatch(/@/);
    for (const name of ["Owner", "Admin", "Editor", "Reader", "Ana"]) expect(res.message).not.toContain(name);
  });
});

describe("W-B1c opening a task in a read-only app (fix-check walk)", () => {
  it('W-B1c viewer o, the trust rule withholds the bridge (artifact author ed downgraded to read, as EX-76; kill switches off): a nest-open for T1 from the frame is honored as with the full bridge (EX-77): {type:"nest-open-result", ok:true, node:"nodes/tracker/fix-login"} and the top window goes to /nest/n1?doc=nodes%2Ftracker%2Ffix-login, with no read_only answer for it', async () => {
    const f = await buildNest(ctx);
    ok(await f.rest(ctx.u.o, "PATCH", `/collaborators/${f.collab[ctx.u.ed.email]}`, { permission: "read" }), "downgrade ed");
    const page = await loadPage(f, asSession(ctx.u.o));
    expect(page.status).toBe(200);
    expect(page.config, "no bridge for this viewer (EX-76)").toBeNull();
    const frame = await loadFrame(f, asSession(ctx.u.o), page.frameSrc("h") ?? framePath(f));
    expect(frame.status).toBe(200);
    const run = runPageScripts(page.body);
    run.post({ type: "nest-open", token: frame.token, id: "open-1", node: T1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(run.results.at(-1), `a result arrives (page has ${run.scriptCount} inline script(s)): ${JSON.stringify(run.results)}`).toMatchObject({
      type: "nest-open-result",
      ok: true,
      node: T1,
    });
    expect(run.results.some((r) => r?.error === "read_only" || r?.type === "nest-write-result"), "no read_only answer for an open").toBe(false);
    expect(run.navigations).toHaveLength(1);
    expect(run.navigations[0]).toContain(`/nest/${f.nestId}?doc=nodes%2Ftracker%2Ffix-login`);
    expect(run.navigations[0].startsWith("replace:")).toBe(false);
  });
});

describe("W-B2 a comment made through the app is visible", () => {
  it('W-B2 editor ed\'s frame posts {op:"comment", task:T1, body:"Repro on iOS 18"} (ok:true, 201) → it appears in the task page\'s comment list (GET …/fix-login/annotations) and in MCP context_comments for T1', async () => {
    const f = await buildNest(ctx);
    // Control: a comment made on the task page itself shows in both places.
    ok(await req(f, ctx.u.o, "POST", `/nodes/${T1}/annotations`, { body: "Page comment control" }), "task-page comment");
    const key = await readWriteKey(f, ctx.u.ed);
    const pageList = async () => JSON.stringify((await req(f, ctx.u.o, "GET", `/nodes/${T1}/annotations`)).data);
    const mcpList = async () => {
      const r = await callTool(f, key, "context_comments", { id: T1 });
      return `${r.text} ${JSON.stringify(r.data ?? null)}`;
    };
    expect(await pageList(), "control: task page list").toContain("Page comment control");
    expect(await mcpList(), "control: MCP context_comments").toContain("Page comment control");

    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "comment", task: T1, body: "Repro on iOS 18" }]));
    expect(bridge.results("h").at(-1)).toMatchObject({ ok: true, status: 201 });
    expect(await pageList(), "the task page's comment list").toContain("Repro on iOS 18");
    expect(await mcpList(), "MCP context_comments").toContain("Repro on iOS 18");
  });
});

/**
 * Run every inline executable <script> of the view page against a fake window
 * (no cn-write-config present means no bridge config), and post one message
 * from the html block's frame.
 */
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
  // Every JSON data script the page carries, by id (cn-write-config, when present, among them).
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
    scriptCount: scripts.length,
    results: posted,
    navigations,
    post: (data: any) => handlers.forEach((h) => h({ data, source: frameWin, origin: "null" })),
  };
}

void V;
