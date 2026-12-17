/**
 * Tracker 0 — the shared fixture of the approved examples (PRD v3.1,
 * 2026-12-17), built through the public REST routes only, plus the harness
 * that runs the shipped write bridge (WRITE_BRIDGE_JS) against a fake window.
 *
 * Fixture (PRD "Fixtures used by every row"):
 *   Nest n1, governed, private; task_rules (the whole object; see R2-1)
 *   {exclusive_namespaces:["stage"], default_stage_tag:"stage:todo",
 *   stage_order:["todo","doing","done"], ticket_numbering:true,
 *   ticket_prefix:"TRK"}, set before T1; fields estimate/severity/qa_url
 *   (task), region (document only), age (time_in_status, task).
 *   T1 nodes/tracker/fix-login "Fix login" (400 code points, v4, updated
 *   2026-12-15T10:00:00Z), T2 nodes/tracker/write-docs "Write docs" (40 code
 *   points, parent T1, v2, updated 2026-12-14T09:00:00Z), T3
 *   nodes/hr/review-salaries (#tracker #stage:todo; every member reads it, the
 *   folder grantees gr/gw don't), T4 nodes/ops/rotate-keys (#stage:todo only:
 *   readable, never a row), created in that order; doc D nodes/tracker/notes.
 *   Artifact A nodes/tracker/app (approved v1 by ed). View V
 *   nodes/tracker/board-view (approved v2 by o, `view:app`). Board b-1
 *   "Tracker board" (shared tag board on `stage`, todo rank [T1]).
 *   Folder grantees gr (read) and gw (write) on nodes/tracker exist only inside
 *   the rows that name them (`withGrant`), and are removed after.
 *
 * The clock: updated_at and time-in-status come from `Date`; the fixture fakes
 * only `Date` (vi.useFakeTimers({ toFake: ["Date"] })) while it writes — the
 * seam is recorded in questions.md Q2.
 *
 * "b-1" in the examples is the board's label: boards get a server id, so the
 * layout names the real id and the expectations use it.
 */
import { expect, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "../helpers.js";

export type User = { apiKey: string; userId: string; email: string; cookie: string };

export const T1 = "nodes/tracker/fix-login";
export const T2 = "nodes/tracker/write-docs";
export const T3 = "nodes/hr/review-salaries";
export const T4 = "nodes/ops/rotate-keys";
export const D = "nodes/tracker/notes";
export const A = "nodes/tracker/app";
export const V = "nodes/tracker/board-view";
export const VIA = `${V}@2;${A}@1;h;t`;
export const SELECT = "type:task + #tracker";

export const T1_UPDATED = "2026-12-15T10:00:00Z";
export const T2_UPDATED = "2026-12-14T09:00:00Z";

/** VIEW_TASK_FIELDS, as the public interfaces list them. */
export const TASK_FIELDS = [
  "title", "body", "excerpt", "status", "stage", "columns", "rank_key", "rank", "assignee", "due",
  "priority", "parent", "tags", "ticket", "fields", "version", "updated_at",
];

/** 400 code points, with an astral character (2 UTF-16 units) as the 280th code point. */
const PREFIX = "Users on Safari can't sign in…"; // 30 code points
export const T1_BODY = PREFIX + "x".repeat(249) + "😀" + "y".repeat(120);
export const T1_EXCERPT = PREFIX + "x".repeat(249) + "😀";
export const T2_BODY = "Document the login fix for support staff."; // 40 code points

/** The app the artifact serves. Inert in Vitest; in Playwright it posts nest-open on a click. */
export const APP_HTML = `<!doctype html><html><head><script>
(function(){var tok=null;try{tok=JSON.parse(document.getElementById("nest-write-token").textContent)}catch(e){}
var data={};try{data=JSON.parse(document.getElementById("nest-data").textContent)}catch(e){}
window.addEventListener("message",function(ev){var d=ev.data||{};if(d.type==="nest-open-result"||d.type==="nest-write-result"){
var o=document.getElementById("result");if(o)o.textContent=JSON.stringify(d)}});
document.addEventListener("DOMContentLoaded",function(){var rows=(data.t&&data.t.rows)||[];var ul=document.getElementById("rows");
rows.forEach(function(r){var b=document.createElement("button");b.textContent=r.title;b.setAttribute("data-node",r.id);
b.onclick=function(){parent.postMessage({type:"nest-open",token:tok,id:"open-1",node:r.id},"*")};var li=document.createElement("li");li.appendChild(b);ul.appendChild(li)});
var on=document.getElementById("open-on-load");if(on)on.onclick=function(){};});
})();
</script></head><body><ul id="rows"></ul><pre id="result"></pre></body></html>`;

export interface Users {
  o: User; ad: User; ed: User; rd: User; rm: User; sa: User; or: User; pu: User; ana: User; gr: User; gw: User;
}

export interface Ctx {
  env: ReturnType<typeof setupTestEnv>;
  app: any;
  u: Users;
}

/** One app per test file: the principals of the examples. */
export async function boot(): Promise<Ctx> {
  const env = setupTestEnv();
  const app = await createTestApp("key", { superAdmins: ["sa@t.test"] });
  const people: [keyof Users, string, string][] = [
    ["o", "o@t.test", "Owner"],
    ["ad", "ad@t.test", "Admin"],
    ["ed", "ed@t.test", "Editor"],
    ["rd", "rd@t.test", "Reader"],
    ["rm", "rm@t.test", "Removed"],
    ["sa", "sa@t.test", "Superadmin"],
    ["or", "or@t.test", "Org Reader"],
    ["pu", "pu@t.test", "Public Reader"],
    ["ana", "ana@t.test", "Ana"],
    ["gr", "gr@t.test", "Grant Reader"],
    ["gw", "gw@t.test", "Grant Writer"],
  ];
  const u = {} as Users;
  let n = 0;
  for (const [k, email, name] of people) {
    if (n++ % 3 === 0) await resetAuthRateLimit();
    u[k] = (await registerUser(app, email, name)) as User;
  }
  await resetAuthRateLimit();
  return { env, app, u };
}

export interface Layout {
  select?: string;
  fields?: string[];
  limit?: number;
  /** "b-1" = the fixture board; "private" = a private board created by o. */
  board?: "b-1" | "private";
}

export interface NestOpts {
  layout?: Layout;
  /** T1's severity in its approved v4 (EX-10 sets "low"). */
  t1Severity?: "high" | "low";
  /** T1 prime by tag `#prime` or by the metadata flag (EX-50..52). */
  t1Prime?: "tag" | "flag";
  /** b-1's `tag:stage::todo` rank (default [T1]). */
  rankTodo?: string[];
  /** Add rm as a write member (EX-69). */
  withRm?: boolean;
  /** A second html block `h2` writing to `t` as well (EX-59): html ids become h1 and h2. */
  twoWriters?: boolean;
  visibility?: "private" | "org" | "public";
  /** false: build n1 without V (REST-only rows that never load the view: EX-44, EX-47, EX-72, EX-90). */
  view?: boolean;
}

export interface Nest {
  ctx: Ctx;
  nestId: string;
  boardId: string;
  privateBoardId: string | null;
  enc: string;
  /** Request helpers bound to this nest. */
  rest: (who: User, method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>;
  node: (id: string, who?: User) => Promise<any>;
  /** Collaborator row ids by email. */
  collab: Record<string, string>;
}

/** Fake only Date while `fn` runs, starting at `iso`. */
export async function at<T>(iso: string, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

async function must(r: Promise<{ status: number; data: any }>, what: string, ok = (s: number) => s < 300) {
  const res = await r;
  expect(ok(res.status), `${what}: ${res.status} ${JSON.stringify(res.data)}`).toBe(true);
  return res.data;
}

let nestSeq = 0;

/** Build n1 as examples.md describes, in a fresh nest of this app. */
export async function buildNest(ctx: Ctx, opts: NestOpts = {}): Promise<Nest> {
  const { app, u } = ctx;
  const req = (who: User, method: string, path: string, body?: unknown) => jsonRequest(app, method, path, body, who.apiKey);
  const nestId = (await must(req(u.o, "POST", "/nests", { name: `Tracker ${++nestSeq}` }), "create n1")).nest.id as string;
  const base = `/nests/${nestId}`;
  const rest = (who: User, method: string, path: string, body?: unknown) => req(who, method, `${base}${path}`, body);

  // answers Q19 names PATCH /nests/n1; that route answers 2xx but ignores ticket_prefix today (T1 got
  // #ticket:t1-1), so the fixture sends the same whole object to PATCH /nests/n1/settings
  // (questions.md Round 2, R2-1). Sent before T1.
  await must(
    rest(u.o, "PATCH", "/settings", {
      task_rules: {
        exclusive_namespaces: ["stage"],
        default_stage_tag: "stage:todo",
        stage_order: ["todo", "doing", "done"],
        ticket_numbering: true,
        ticket_prefix: "TRK",
      },
    }),
    "n1 task_rules",
  );
  if (opts.t1Prime === "tag") await must(rest(u.o, "PATCH", "/settings", { prime_tags: ["prime"] }), "n1 prime tags");
  // answers Q16: n1 is private.
  await must(rest(u.o, "PATCH", "/visibility", { visibility: "private" }), "n1 private");
  const members: [User, string][] = [[u.ad, "admin"], [u.ed, "write"], [u.rd, "read"], [u.ana, "write"]];
  if (opts.withRm) members.push([u.rm, "write"]);
  const collab: Record<string, string> = {};
  for (const [who, permission] of members) {
    const added = await must(rest(u.o, "POST", "/collaborators", { email: who.email, permission }), `add ${who.email}`);
    collab[who.email] = added.collaborator.id;
  }

  // A, written by ed, approved v1: ed publishes it before the nest is governed.
  const art = await must(rest(u.ed, "POST", "/nodes", { title: "App", type: "artifact", folder: "tracker", content: APP_HTML }), "create A");
  expect(art.node.id).toBe(A);
  await must(rest(u.o, "PATCH", "/settings", { stewardship_enabled: true, allow_self_approve: true }), "govern n1");

  for (const def of [
    { key: "estimate", label: "Estimate", type: "number", unit: "points", applies_to: ["task"] },
    { key: "severity", label: "Severity", type: "select", options: ["low", "high"], applies_to: ["task"] },
    { key: "qa_url", label: "QA URL", type: "url", applies_to: ["task"] },
    { key: "region", label: "Region", type: "text", applies_to: ["document"] },
    { key: "age", label: "Age", type: "time_in_status", applies_to: ["task"] },
  ]) {
    await must(rest(u.o, "POST", "/fields", def), `field ${def.key}`);
  }

  // T1: created first (ticket trk-1), four versions, the last at T1_UPDATED.
  const sev = opts.t1Severity ?? "high";
  await at("2026-12-15T09:00:00Z", async () => {
    const created = await must(
      rest(u.o, "POST", "/nodes", {
        title: "Fix login",
        content: "Users on Safari can't sign in.",
        type: "task",
        folder: "tracker",
        tags: ["tracker", "stage:todo"],
        assignee: "ana@t.test",
        due: "2026-12-20",
        priority: "high",
        fields: { estimate: 3, severity: sev },
      }),
      "create T1",
    );
    expect(created.node.id).toBe(T1);
    await must(rest(u.o, "PATCH", `/nodes/${T1}`, { content: "Users on Safari can't sign in…" }), "T1 v2");
  });
  if (!opts.t1Prime) {
    await at("2026-12-15T09:30:00Z", () => must(rest(u.o, "PATCH", `/nodes/${T1}`, { content: "Users on Safari can't sign in… (repro)" }), "T1 v3"));
    await at(T1_UPDATED, () => must(rest(u.o, "PATCH", `/nodes/${T1}`, { content: T1_BODY }), "T1 v4"));
  } else {
    // A prime edit is a draft (v3); approving it publishes v4.
    await at(T1_UPDATED, async () => {
      const v3: Record<string, unknown> = { content: T1_BODY };
      if (opts.t1Prime === "tag") v3.tags = ["#tracker", "#stage:todo", "#prime"];
      if (opts.t1Prime === "flag") v3.prime = true;
      await must(rest(u.o, "PATCH", `/nodes/${T1}`, v3), "T1 v3 (prime)");
      await must(rest(u.o, "POST", `/nodes/${T1}/submit-review`, {}), "T1 v3 submit");
      await must(rest(u.o, "POST", `/nodes/${T1}/approve`, { note: "ok" }), "T1 approve → v4");
    });
  }
  expect((await rest(u.o, "GET", `/nodes/${T1}`)).data.node.version, "T1 is at v4").toBe(4);
  const t1Tags = (await rest(u.o, "GET", `/nodes/${T1}`)).data.node.tags;
  expect(t1Tags, `task_rules applied: T1 is #ticket:trk-1 (tags ${JSON.stringify(t1Tags)})`).toContain("#ticket:trk-1");
  // ana was on the nest when T1 was assigned; the roster (EX-20) is o, ad, ed and rd.
  await must(rest(u.o, "DELETE", `/collaborators/${collab["ana@t.test"]}`), "remove ana");

  await at(T2_UPDATED, async () => {
    const t2 = await must(
      rest(u.o, "POST", "/nodes", {
        title: "Write docs",
        content: "Document the login fix for support team.",
        type: "task",
        folder: "tracker",
        tags: ["tracker", "stage:doing"],
        parent: T1,
      }),
      "create T2",
    );
    expect(t2.node.id).toBe(T2);
    await must(rest(u.o, "PATCH", `/nodes/${T2}`, { content: T2_BODY }), "T2 v2");
  });

  const t3 = await must(
    rest(u.o, "POST", "/nodes", {
      title: "Review salaries",
      content: "Confidential.",
      type: "task",
      folder: "hr",
      tags: ["tracker", "stage:todo"],
    }),
    "create T3",
  );
  expect(t3.node.id).toBe(T3);

  const t4 = await must(
    rest(u.o, "POST", "/nodes", { title: "Rotate keys", content: "Quarterly.", type: "task", folder: "ops", tags: ["stage:todo"] }),
    "create T4",
  );
  expect(t4.node.id).toBe(T4);

  const d = await must(
    rest(u.o, "POST", "/nodes", { title: "Notes", content: "Tracker notes.", folder: "tracker", tags: ["tracker"], fields: { region: "EMEA" } }),
    "create D",
  );
  expect(d.node.id).toBe(D);

  const board = await must(
    rest(u.o, "POST", "/boards", { name: "Tracker board", config: { dimension: "tag", tagNamespace: "stage" } }),
    "create b-1",
  );
  const boardId = board.board.id as string;
  await must(rest(u.o, "POST", `/boards/${boardId}/rank`, { key: "tag:stage::todo", order: opts.rankTodo ?? [T1] }), "rank b-1");
  let privateBoardId: string | null = null;
  if (opts.layout?.board === "private") {
    privateBoardId = (await must(rest(u.o, "POST", "/boards", { name: "Mine", private: true }), "private board")).board.id;
  }

  // V, written by o, approved v2.
  if (opts.view !== false) await buildView(rest, u.o, opts, boardId, privateBoardId);

  if (opts.visibility && opts.visibility !== "private") {
    await must(
      rest(u.o, "PATCH", "/visibility", { visibility: opts.visibility, ...(opts.visibility === "public" ? { acknowledge_public: true } : {}) }),
      `visibility ${opts.visibility}`,
    );
  }

  const node = async (id: string, who: User = u.o) => (await rest(who, "GET", `/nodes/${id}`)).data?.node;
  return { ctx, nestId, boardId, privateBoardId, enc: encodeURIComponent(nestId), rest, node, collab };
}

type Rest = (who: User, method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>;

async function buildView(rest: Rest, o: User, opts: NestOpts, boardId: string, privateBoardId: string | null) {
  const data = layoutData(opts.layout, boardId, privateBoardId);
  const html = opts.twoWriters
    ? [
        { id: "h1", html: { ref: A, data_from: ["t"], write_to: ["t"] } },
        { id: "h2", html: { ref: A, data_from: ["t"], write_to: ["t"] } },
      ]
    : [{ id: "h", html: { ref: A, data_from: ["t"], write_to: ["t"] } }];
  const view = await must(
    rest(o, "POST", "/nodes", {
      title: "Board View",
      type: "view",
      folder: "tracker",
      content: "Tracker.",
      tags: ["view:app"],
      view: { blocks: [{ id: "t", data }, ...html] },
    }),
    "create V (needs the engine's data {select} arm)",
  );
  expect(view.node.id).toBe(V);
  await must(rest(o, "PATCH", `/nodes/${V}`, { content: "Tracker board." }), "V v2");
}

export function layoutData(layout: Layout = {}, boardId: string, privateBoardId: string | null = null) {
  const data: Record<string, unknown> = { select: layout.select ?? SELECT };
  if (layout.fields) data.fields = layout.fields;
  if (layout.limit !== undefined) data.limit = layout.limit;
  if (layout.board === "b-1") data.board = boardId;
  if (layout.board === "private") data.board = privateBoardId;
  return data;
}

/**
 * Run `fn` while `who` (gr or gw) holds a folder grant on nodes/tracker
 * (answers Q1): POST /nests/n1/grants {target_type:"folder",
 * target:"nodes/tracker", email, role}. The row first asserts that the grantee
 * gets 404 on T3, and the grant is removed after (DELETE /nests/n1/grants/:id),
 * because the people roster counts grant holders (EX-20).
 */
export async function withGrant<T>(f: Nest, who: User, role: "read" | "write", fn: () => Promise<T>): Promise<T> {
  const g = await f.rest(f.ctx.u.o, "POST", "/grants", { target_type: "folder", target: "nodes/tracker", email: who.email, role });
  expect(g.status, `grant ${role} to ${who.email}: ${JSON.stringify(g.data)}`).toBeLessThan(300);
  const id = g.data?.grant?.id ?? g.data?.id;
  expect(id, `grant id in ${JSON.stringify(g.data)}`).toBeTruthy();
  try {
    await expectHidden(f, who);
    return await fn();
  } finally {
    await f.rest(f.ctx.u.o, "DELETE", `/grants/${id}`);
  }
}

/** Fixture precondition for the grantee rows: `who` must not read T3 (answers Q1). */
export async function expectHidden(f: Nest, who: User, id = T3) {
  const r = await f.rest(who, "GET", `/nodes/${id}`);
  expect(r.status, `fixture precondition (answers Q1): ${who.email} must not read ${id}`).toBe(404);
}

// ── Serving ─────────────────────────────────────────────────────────────────

export type Auth = { cookie?: string; key?: string } | null;

export const asSession = (who: User): Auth => ({ cookie: who.cookie });
export const asKey = (key: string): Auth => ({ key });

function headersFor(auth: Auth, extra: Record<string, string> = {}) {
  const h: Record<string, string> = { ...extra };
  if (auth?.cookie) h.Cookie = auth.cookie;
  if (auth?.key) h.Authorization = `Bearer ${auth.key}`;
  return h;
}

export const pagePath = (f: Nest, viewId = V, q = "?mode=app") => `/nests/${f.nestId}/nodes/${viewId}/view/hosted${q}`;
export const framePath = (f: Nest, block = "h", viewId = V, q = "") =>
  `/nests/${f.nestId}/nodes/${viewId}/view/blocks/${block}/hosted${q}`;

export interface Page {
  status: number;
  body: string;
  csp: string;
  config: any;
  /** The src of the frame for html block `id`, from the page's own markup. */
  frameSrc: (id: string) => string | null;
}

export async function loadPage(f: Nest, auth: Auth, viewId = V, q = "?mode=app"): Promise<Page> {
  const res = await f.ctx.app.request(pagePath(f, viewId, q), { headers: headersFor(auth) });
  const body = await res.text();
  return {
    status: res.status,
    body,
    csp: res.headers.get("content-security-policy") ?? "",
    config: writeConfig(body),
    frameSrc: (id: string) => {
      const tags = body.match(/<iframe [^>]*>/g) ?? [];
      const tag = tags.find((t) => t.includes(`data-cn-block="${id}"`));
      const m = tag ? /src="([^"]+)"/.exec(tag) : null;
      return m ? m[1].replace(/&amp;/g, "&") : null;
    },
  };
}

export interface Frame {
  status: number;
  body: string;
  data: any;
  raw: string;
  token: string | null;
}

export async function loadFrame(f: Nest, auth: Auth, src: string): Promise<Frame> {
  const res = await f.ctx.app.request(src, { headers: headersFor(auth, { "Sec-Fetch-Dest": "iframe" }) });
  const body = await res.text();
  const nd = /<script type="application\/json" id="nest-data">([\s\S]*?)<\/script>/.exec(body);
  const tk = /<script type="application\/json" id="nest-write-token">([\s\S]*?)<\/script>/.exec(body);
  return {
    status: res.status,
    body,
    raw: nd?.[1] ?? "",
    data: nd ? JSON.parse(nd[1]) : null,
    token: tk ? JSON.parse(tk[1]) : null,
  };
}

/** The page, then the html block's frame from the page's markup (block `h` unless named). */
export async function loadApp(f: Nest, auth: Auth, opts: { viewId?: string; q?: string; block?: string } = {}) {
  const page = await loadPage(f, auth, opts.viewId ?? V, opts.q ?? "?mode=app");
  const src = page.frameSrc(opts.block ?? "h") ?? framePath(f, opts.block ?? "h", opts.viewId ?? V);
  const frame = await loadFrame(f, auth, src);
  return { page, frame };
}

export function writeConfig(body: string): any {
  const m = /<script type="application\/json" id="cn-write-config">([\s\S]*?)<\/script>/.exec(body);
  return m ? JSON.parse(m[1]) : null;
}

/** A view of this nest with its own layout for the `t` block, approved v1 by o. */
export async function extraView(f: Nest, title: string, blocks: unknown[]): Promise<string> {
  const r = await f.rest(f.ctx.u.o, "POST", "/nodes", { title, type: "view", folder: "tracker", content: title, view: { blocks } });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}

// ── MCP ─────────────────────────────────────────────────────────────────────

let rpcId = 1;
export async function mcp(f: Nest, key: string, method: string, params: Record<string, unknown>) {
  const res = await f.ctx.app.request(`/nests/${f.nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(key) },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return body;
}

export async function callTool(f: Nest, key: string, name: string, args: Record<string, unknown>) {
  const body = await mcp(f, key, "tools/call", { name, arguments: args });
  const result = body.result ?? {};
  return {
    isError: !!result.isError,
    text: (result.content ?? []).map((c: any) => c.text).join(""),
    data: result.structuredContent,
    raw: body,
  };
}

let keySeq = 0;

export async function readOnlyKey(f: Nest, who: User): Promise<string> {
  const r = await jsonRequest(f.ctx.app, "POST", "/auth/keys", { label: `ro-${++keySeq}`, nest_id: f.nestId, capability: "read" }, who.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data.api_key as string;
}

export async function readWriteKey(f: Nest, who: User): Promise<string> {
  const r = await jsonRequest(f.ctx.app, "POST", "/auth/keys", { label: `rw-${++keySeq}`, nest_id: f.nestId }, who.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data.api_key as string;
}

// ── The write bridge, run for real against a fake window ─────────────────────

type Posted = { msg: any; target: string };
export interface FakeFrame {
  postMessage: (msg: any, target: string) => void;
  posted: Posted[];
}
const fakeFrame = (): FakeFrame => {
  const w: FakeFrame = { posted: [], postMessage: (msg, target) => w.posted.push({ msg, target }) };
  return w;
};

export interface FetchCall {
  url: string;
  init: any;
}

export type FetchImpl = (url: string, init: any) => Promise<{ status: number; json: () => Promise<any> }>;

/** Forwards the bridge's fetch to the app with the viewer's session cookie (what the browser adds). */
export function serverFetch(f: Nest, viewer: User): FetchImpl {
  return async (url, init) => {
    const headers = { ...(init?.headers ?? {}), Cookie: viewer.cookie };
    return f.ctx.app.request(url, { method: init?.method ?? "GET", headers, body: init?.body });
  };
}

/** A fetch that answers from a queue of canned responses (default 200 {}). */
export function cannedFetch(answers: Array<{ status: number; body: any }> = []): FetchImpl {
  return async () => {
    const a = answers.shift() ?? { status: 200, body: {} };
    return { status: a.status, json: () => Promise.resolve(a.body) };
  };
}

export interface Bridge {
  frames: Record<string, FakeFrame>;
  calls: FetchCall[];
  navigations: string[];
  gesture: { active: boolean };
  now: { t: number };
  /** Post a message from html block `from` (opaque origin), then let every fetch settle. */
  post: (from: string, data: any) => Promise<void>;
  /** Post without waiting (to test what happens while a write is in flight). */
  postNow: (from: string, data: any) => void;
  settle: () => Promise<void>;
  results: (from: string) => any[];
  hold: () => () => void;
}

/**
 * Load WRITE_BRIDGE_JS with the page's own config. The fake window gives the
 * bridge everything a browser page would: `navigator.userActivation` (the
 * gesture), `window.top.location` (navigation), `Date` (the per-page budget)
 * and `fetch`. questions.md Q3 records the globals this assumes.
 */
export async function loadBridge(config: unknown, fetchImpl: FetchImpl, frameIds: string[] = ["h"]): Promise<Bridge> {
  const { WRITE_BRIDGE_JS } = await import("../../src/views/write.js");
  expect(typeof WRITE_BRIDGE_JS, "WRITE_BRIDGE_JS").toBe("string");
  const frames: Record<string, FakeFrame> = {};
  for (const id of frameIds) frames[id] = fakeFrame();
  const iframes = Object.entries(frames).map(([id, win]) => ({
    contentWindow: win,
    getAttribute: (name: string) => (name === "data-cn-block" ? id : null),
    dataset: { cnBlock: id },
  }));
  let handler: ((ev: any) => void) | null = null;
  const calls: FetchCall[] = [];
  const pending = new Set<Promise<unknown>>();
  const navigations: string[] = [];
  const gesture = { active: true };
  const now = { t: 1_000_000 };
  let gate: Promise<void> | null = null;
  const location = {
    assign: (u: string) => navigations.push(String(u)),
    replace: (u: string) => navigations.push(`replace:${String(u)}`),
    set href(u: string) {
      navigations.push(String(u));
    },
    get href() {
      return "http://localhost/";
    },
    origin: "http://localhost",
  };
  const navigator = {
    get userActivation() {
      return { isActive: gesture.active, hasBeenActive: gesture.active };
    },
  };
  const top: any = { location, postMessage: () => {} };
  const window: any = {
    addEventListener: (type: string, fn: (ev: any) => void) => {
      if (type === "message") handler = fn;
    },
    navigator,
    top,
    parent: top,
    location,
  };
  top.top = top;
  const document = {
    getElementById: (id: string) =>
      id === "cn-write-config" ? { textContent: typeof config === "string" ? config : JSON.stringify(config) } : null,
    querySelectorAll: (sel: string) => (sel.includes("iframe") ? iframes : []),
    querySelector: (sel: string) => (sel.includes("iframe") ? iframes[0] : null),
  };
  const fetch = (url: string, init: any) => {
    calls.push({ url: String(url), init });
    const p = (async () => {
      if (gate) await gate;
      return fetchImpl(String(url), init);
    })();
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => {});
    return p;
  };
  const DateFake = { now: () => now.t };
  new Function("window", "document", "fetch", "Date", "navigator", "top", "location", "parent", WRITE_BRIDGE_JS)(
    window, document, fetch, DateFake, navigator, top, location, top,
  );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    for (let i = 0; i < 50; i++) {
      if (pending.size) await Promise.allSettled([...pending]);
      await tick();
      if (!pending.size) {
        await tick();
        if (!pending.size) return;
      }
    }
  };
  const postNow = (from: string, data: any) => handler && handler({ data, source: frames[from], origin: "null" });
  return {
    frames,
    calls,
    navigations,
    gesture,
    now,
    postNow,
    settle,
    post: async (from, data) => {
      postNow(from, data);
      await settle();
    },
    results: (from) => frames[from].posted.map((p) => p.msg),
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
  };
}

/** The page config and token for `viewer`, and a bridge whose fetch reaches the app as `viewer`. */
export async function openApp(f: Nest, viewer: User, opts: { fetch?: FetchImpl; frameIds?: string[] } = {}) {
  const page = await loadPage(f, asSession(viewer));
  expect(page.status, page.body.slice(0, 300)).toBe(200);
  expect(page.config, "the page carries cn-write-config").not.toBeNull();
  const ids = opts.frameIds ?? ["h"];
  const bridge = await loadBridge(page.config, opts.fetch ?? serverFetch(f, viewer), ids);
  const token = (id = ids[0]) => page.config.frames[id].token as string;
  return { page, bridge, token };
}

/** A nest-write message from the examples' defaults. */
export function write(token: string, ops: unknown[], extra: Record<string, unknown> = {}) {
  return { type: "nest-write", block: "t", token, id: "req-1", ...extra, ops };
}
export const update = (token: string, set: Record<string, unknown>, extra: Record<string, unknown> = {}, task = T1) =>
  write(token, [{ op: "update", task, set }], { base_version: 4, ...extra });
export const open = (token: string, node: string) => ({ type: "nest-open", token, id: "open-1", node });

/** Header names lowercased, values as strings. */
export function headerMap(h: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  const entries: [string, unknown][] =
    typeof h.forEach === "function" && !Array.isArray(h) && !(h.constructor === Object)
      ? (() => {
          const e: [string, unknown][] = [];
          h.forEach((v: unknown, k: string) => e.push([k, v]));
          return e;
        })()
      : Object.entries(h);
  for (const [k, v] of entries) out[k.toLowerCase()] = String(v);
  return out;
}

export async function comments(f: Nest, id = T1) {
  const r = await f.rest(f.ctx.u.o, "GET", `/nodes/${id}/comments`);
  return (r.data?.comments ?? []) as any[];
}

export async function versions(f: Nest, id = T1, who: User = f.ctx.u.o) {
  const r = await f.rest(who, "GET", `/nodes/${id}/versions`);
  return (r.data?.versions ?? r.data ?? []) as any[];
}

export async function boardRanks(f: Nest) {
  const r = await f.rest(f.ctx.u.o, "GET", "/boards");
  return r.data.boards.find((b: any) => b.id === f.boardId).config.ranks as Record<string, string[]>;
}
