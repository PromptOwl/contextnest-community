/**
 * App mode for §1.12 views: a view whose html block is an app can be served
 * as just that app (`…/view/hosted?mode=app`), and the node read tells the UI
 * whether there is an app and whether the author made App the default (the
 * `#view:app` tag). Examples EX-1..EX-7 are on the Engineering Ops ticket
 * "[Community Nest] A view with an app opens as the app: App toggle and full
 * screen".
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  authed,
  resetAuthRateLimit,
} from "./helpers.js";
import { WRITE_BRIDGE_JS } from "../src/views/write.js";

type User = { apiKey: string; userId: string; email: string; cookie: string };

const ART_HTML = "<!doctype html><html><head><script>/*app*/</script></head><body></body></html>";
const T_CSV = "id:key,label,amount:number\nr1,Alpha,10\nr2,Beta,20";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let member: User;
let stranger: User;
let nestId: string;
let tId: string;
let aId: string;
let vId: string;
let noAppId: string;
let writeId: string;
let defaultId: string;

const page = (viewId: string, q = "") => `/nests/${nestId}/nodes/${viewId}/view/hosted${q}`;
const get = (path: string, who: User = member) => app.request(path, { headers: authed(who.apiKey) });

async function mk(body: Record<string, unknown>, who: User = owner) {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, body, who.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@appmode.test", "Owner");
  member = await registerUser(app, "member@appmode.test", "Member");
  stranger = await registerUser(app, "stranger@appmode.test", "Stranger");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "App Mode" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, owner.apiKey);
  const collab = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: member.email, permission: "read" }, owner.apiKey);
  expect(collab.status).toBeLessThan(300);

  await mk({ title: "Metric One", content: "one", tags: ["metric"] });
  tId = await mk({ title: "Pipeline", type: "table", content: T_CSV });
  aId = await mk({ title: "Dash", type: "artifact", content: ART_HTML });
  vId = await mk({
    title: "Board View",
    type: "view",
    content: "The board intro paragraph.",
    view: {
      blocks: [
        { id: "m", list: { select: "#metric" } },
        { id: "d", data: { binding: tId } },
        { callout: { text: "Numbers are preliminary" } },
        { id: "h", html: { ref: aId, data_from: ["d", "m"] } },
      ],
    },
  });
  noAppId = await mk({
    title: "Notes View",
    type: "view",
    content: "Just notes.",
    view: { blocks: [{ callout: { text: "no app here" } }, { id: "m", list: { select: "#metric" } }] },
  });
  writeId = await mk({
    title: "Write View",
    type: "view",
    content: "writes",
    view: { blocks: [{ id: "d", data: { binding: tId } }, { id: "h", html: { ref: aId, data_from: ["d"], write_to: ["d"] } }] },
  });
  defaultId = await mk({
    title: "Default App View",
    type: "view",
    content: "opens as the app",
    tags: ["view:app"],
    view: { blocks: [{ id: "h", html: { ref: aId } }] },
  });
}, 90000);

afterAll(() => env.cleanup());

describe("EX-1 / EX-2: ?mode=app serves only the app", () => {
  it("one sandboxed frame, none of the page around it, full-bleed", async () => {
    const res = await get(page(vId, "?mode=app"));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect((body.match(/<iframe /g) || []).length).toBe(1);
    expect(body).toContain('sandbox="allow-scripts allow-modals"');
    expect(body).toContain("/view/blocks/h/hosted");
    expect(body).not.toContain("<h1>");
    expect(body).not.toContain("The board intro paragraph.");
    expect(body).not.toContain("Numbers are preliminary");
    expect(body).not.toContain("cn-sources");
    expect(body).not.toContain("Metric One");
    expect(body).toContain("cn-app");
    // The document title stays the view's, for the tab.
    expect(body).toContain("<title>Board View</title>");
  });

  it("keeps the page's headers", async () => {
    const full = await get(page(vId));
    const appRes = await get(page(vId, "?mode=app"));
    expect(appRes.headers.get("content-security-policy")).toBe(full.headers.get("content-security-policy"));
    expect(appRes.headers.get("cache-control")).toBe("private, no-store");
    expect(appRes.headers.get("x-view-snapshot")).toBe(full.headers.get("x-view-snapshot"));
    expect(appRes.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("works with ?v= pinning", async () => {
    const res = await get(page(vId, "?v=1&mode=app"), owner);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("/view/blocks/h/hosted?v=1");
    expect(body).not.toContain("<h1>");
  });
});

describe("EX-3: a view with no html block", () => {
  it("serves the normal page", async () => {
    const full = await (await get(page(noAppId))).text();
    const appBody = await (await get(page(noAppId, "?mode=app"))).text();
    expect(appBody).toBe(full);
    expect(appBody).toContain("<h1>Notes View</h1>");
  });
});

describe("EX-4: access is the page's", () => {
  it("a non-member gets 404", async () => {
    const res = await get(page(vId, "?mode=app"), stranger);
    expect(res.status).toBe(404);
  });
});

describe("EX-5: write-back survives app mode", () => {
  it("the frame keeps its token and the page carries the bridge", async () => {
    // A browser session: an API key never gets the write bridge (Tracker 0 review R1-K).
    const res = await app.request(page(writeId, "?mode=app"), { headers: { Cookie: owner.cookie } });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/\/view\/blocks\/h\/hosted\?wt=[^"&]+&amp;av=\d+/);
    expect(body).toContain('data-cn-block="h"');
    expect(body).toContain(`<script>${WRITE_BRIDGE_JS}</script>`);
    expect(body).toContain('id="cn-write-config"');
    expect(body).not.toContain("<h1>");
  });
});

describe("EX-6 / EX-7: the node read says whether there is an app", () => {
  it("a reader gets view_app and still no block list", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${vId}`, undefined, member.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.node.view_app).toEqual({ available: true, default: false });
    expect(r.data.node.view).toBeUndefined();
  });

  it("no html block: available false", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${noAppId}`, undefined, member.apiKey);
    expect(r.data.node.view_app).toEqual({ available: false, default: false });
  });

  it("the #view:app tag makes App the default", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${defaultId}`, undefined, member.apiKey);
    expect(r.data.node.view_app).toEqual({ available: true, default: true });
  });

  it("a non-view node has no view_app", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${tId}`, undefined, member.apiKey);
    expect(r.data.node.view_app).toBeUndefined();
  });
});

describe("MCP read prose (parity)", () => {
  it("says whether a view has an app and how it opens", async () => {
    const { viewAppLine, viewAppInfo } = await import("../src/views/app-mode.js");
    expect(viewAppLine(viewAppInfo({ blocks: [{ callout: { text: "x" } }] }, []))).toMatch(/none/);
    expect(viewAppLine(viewAppInfo({ blocks: [{ html: { ref: "nodes/a" } }] }, ["#view:app"]))).toMatch(/opens as the app by default/);
    expect(viewAppLine(viewAppInfo({ blocks: [{ html: { ref: "nodes/a" } }] }, ["x"]))).toMatch(/Add the tag view:app/);
  });
});
