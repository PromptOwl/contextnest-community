/**
 * New → App (PO-1617), end to end on the server. The UI makes three nodes with
 * the payloads from ui/src/lib/app-starter.ts through the ordinary
 * `POST /nests/:id/nodes`; this proves those exact payloads give a working
 * app for an editor, and that governance and access are unchanged:
 *
 *  - EX-1: an editor's create gives a table, a page and a view tagged view:app
 *    whose layout has an html block (view_app.available).
 *  - EX-2: review off: the frame gets the table's rows and a write token, and
 *    an append through the rows endpoint lands (published).
 *  - EX-4: review on: the three are drafts; the page offers no write bridge
 *    and the frame runs nothing until the page is approved (PO-1925).
 *  - EX-5: a reader is refused (403) and makes nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";
import { createStarterApp, type NodePayload } from "../ui/src/lib/app-starter.js";

type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let vic: User;
let fernhill: string;
let oakfield: string;

/** The UI's create, as a given user, against the real app. */
const creator = (nestId: string, who: User) => async (p: NodePayload) => {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, p, who.apiKey);
  if (r.status !== 201) throw Object.assign(new Error(r.data?.error ?? `status ${r.status}`), { status: r.status });
  return r.data as { node: { id: string } };
};

const page = (nestId: string, viewId: string, who: User) =>
  // A browser session: an API key never gets the write bridge (Tracker 0 review R1-K).
  app.request(`/nests/${nestId}/nodes/${viewId}/view/hosted`, { headers: { Cookie: who.cookie } });
const frameSrc = (body: string) => /<iframe[^>]*src="([^"]+)"/.exec(body)?.[1].replace(/&amp;/g, "&") ?? null;
const frame = (src: string, who: User) => app.request(src, { headers: { ...authed(who.apiKey), "Sec-Fetch-Dest": "iframe" } });
const jsonIn = (html: string, id: string) => {
  const m = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`).exec(html);
  return m ? JSON.parse(m[1]) : null;
};

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  oakfield = (await jsonRequest(app, "POST", "/nests", { name: "Oakfield" }, priya.apiKey)).data.nest.id;
  for (const n of [fernhill, oakfield]) {
    await jsonRequest(app, "POST", `/nests/${n}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
    await jsonRequest(app, "POST", `/nests/${n}/collaborators`, { email: vic.email, permission: "read" }, priya.apiKey);
  }
  await jsonRequest(app, "PATCH", `/nests/${oakfield}/settings`, { stewardship_enabled: true }, priya.apiKey);
}, 90000);

afterAll(() => env.cleanup());

describe("New → App on a nest with review off (Fernhill)", () => {
  let made: { viewId: string; tableId: string; artifactId: string; title: string };

  it("EX-1: an editor makes the table, the page and the view; the view is an app tagged view:app", async () => {
    made = await createStarterApp(creator(fernhill, dana), "Leads");
    expect(made.title).toBe("Leads");
    const view = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${made.viewId}`, undefined, dana.apiKey);
    expect(view.status).toBe(200);
    expect(view.data.node.type).toBe("view");
    expect(view.data.node.view_app).toEqual({ available: true, default: true });
    const table = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${made.tableId}`, undefined, dana.apiKey);
    expect(table.data.node.type).toBe("table");
    const art = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${made.artifactId}`, undefined, dana.apiKey);
    expect(art.data.node.type).toBe("artifact");
  });

  it("EX-3: the same name again gets the next number", async () => {
    const again = await createStarterApp(creator(fernhill, dana), "Leads");
    expect(again.title).toBe("Leads 2");
  });

  it("EX-2: the frame gets the (empty) rows and a write token; an append through the rows endpoint lands", async () => {
    const res = await page(fernhill, made.viewId, dana);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('id="cn-write-config"');
    const src = frameSrc(body)!;
    const html = await (await frame(src, dana)).text();
    expect(typeof jsonIn(html, "nest-write-token")).toBe("string");
    expect(jsonIn(html, "nest-data")).toEqual({ d: { ok: true, kind: "data", columns: expect.any(Array), rows: [] } });
    // The bridge's own request, as the viewer.
    const w = await jsonRequest(
      app,
      "POST",
      `/nests/${fernhill}/nodes/${made.tableId}/rows`,
      { ops: [{ op: "append", row: { id: "r1", title: "Acme", notes: "warm" } }], submit_review: true },
      dana.apiKey,
    );
    expect(w.status, JSON.stringify(w.data)).toBe(200);
    expect(w.data.state).toBe("published");
    const html2 = await (await frame(frameSrc(await (await page(fernhill, made.viewId, dana)).text())!, dana)).text();
    expect(jsonIn(html2, "nest-data").d.rows).toEqual([{ id: "r1", title: "Acme", notes: "warm" }]);
  });

  it("EX-5: a reader cannot make an app; nothing is written", async () => {
    const err = await createStarterApp(creator(fernhill, vic), "Vic app").catch((e) => e);
    expect(err.made).toEqual([]);
    const list = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes`, undefined, priya.apiKey);
    expect(JSON.stringify(list.data)).not.toContain("Vic app");
    const direct = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "X", type: "table", content: "id:key,a" }, vic.apiKey);
    expect(direct.status).toBe(403);
  });
});

describe("New → App on a nest with review on (Oakfield)", () => {
  it("EX-4: an editor's three nodes are drafts; no write bridge; the unapproved page does not run", async () => {
    const made = await createStarterApp(creator(oakfield, dana), "Leads");
    for (const id of [made.tableId, made.artifactId, made.viewId]) {
      const n = await jsonRequest(app, "GET", `/nests/${oakfield}/nodes/${id}`, undefined, dana.apiKey);
      expect(n.data.node.status, id).not.toBe("published");
    }
    const res = await page(oakfield, made.viewId, dana);
    // A draft view is still served to its writer, without the bridge.
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain('id="cn-write-config"');
    const src = frameSrc(body);
    expect(src).toBeTruthy();
    const html = await (await frame(src!, dana)).text();
    expect(jsonIn(html, "nest-write-token")).toBeNull();
    // PO-1925: the page was never approved, so none of its code runs and no
    // data is handed to it; the frame says it is waiting for review.
    expect(jsonIn(html, "nest-data")).toBeNull();
    expect(html).not.toContain("<script");
    expect(html).toMatch(/waiting for review/i);
  });
});
