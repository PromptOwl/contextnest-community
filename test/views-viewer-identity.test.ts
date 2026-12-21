/**
 * PO-1770: a view app can know who is signed in, opt-in per view.
 *
 * A view tagged `view:viewer` (read from the SERVED view version) gets, in
 * each html block's frame, one inert element next to `nest-data`:
 *   <script type="application/json" id="nest-viewer">{"id","email","name"}</script>
 * for the person viewing only, under the same gate as the data (approved view
 * and artifact, trust rule), and never for a visibility-only reader. Without
 * the tag the frame is byte-for-byte what it was. `/p` never frames anything.
 *
 * Each `it` names the ticket example it covers (EX-n).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";
import { getDb } from "../src/db/client.js";

type User = { apiKey: string; userId: string; email: string };

const ART_HTML = "<!doctype html><html><head><script>/*app*/</script></head><body></body></html>";
const EVIL_NAME = "</script><script>alert(1)</script>\u2028Eve";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let ed: User;
let eve: User;
let noName: User;
let stranger: User;
let nestId: string;
let tagged: string;
let plain: string;
let draftTagged: string;
let tagInDraftOnly: string;
let overDraftArt: string;

const frame = (viewId: string, block = "h", n = nestId) => `/nests/${n}/nodes/${viewId}/view/blocks/${block}/hosted`;
const get = (path: string, who: User) => app.request(path, { headers: authed(who.apiKey) });

const VIEWER_RE = /<script type="application\/json" id="nest-viewer">([\s\S]*?)<\/script>/g;
function viewerOf(body: string): { count: number; json: any; raw: string } {
  const all = [...body.matchAll(VIEWER_RE)];
  const raw = all[0]?.[1] ?? "";
  return { count: all.length, json: raw ? JSON.parse(raw) : null, raw };
}

async function create(body: Record<string, unknown>, who: User = owner, n = nestId) {
  const r = await jsonRequest(app, "POST", `/nests/${n}/nodes`, body, who.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}
async function selfApprove(on: boolean, n = nestId) {
  const r = await jsonRequest(app, "PATCH", `/nests/${n}/settings`, { allow_self_approve: on }, owner.apiKey);
  expect(r.status).toBe(200);
}
async function addMember(email: string, permission: string, n = nestId) {
  const r = await jsonRequest(app, "POST", `/nests/${n}/collaborators`, { email, permission }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
}
const layout = (artId: string, tableId: string) => ({
  blocks: [
    { id: "d", data: { binding: tableId } },
    { id: "h", html: { ref: artId, data_from: ["d"], write_to: ["d"] } },
  ],
});

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "olivia@viewer.test", "Olivia Park");
  ed = await registerUser(app, "ed@viewer.test", "Ed Stone");
  await resetAuthRateLimit();
  eve = await registerUser(app, "eve@viewer.test", "Eve");
  noName = await registerUser(app, "noname@viewer.test", "Nobody");
  // Names registration would refuse, set the way an import or SSO could leave them.
  await getDb().run("UPDATE users SET name = ? WHERE id = ?", [EVIL_NAME, eve.userId]);
  await getDb().run("UPDATE users SET name = NULL WHERE id = ?", [noName.userId]);
  stranger = await registerUser(app, "carol@viewer.test", "Carol");
  await resetAuthRateLimit();
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Acme Ops" }, owner.apiKey);
  nestId = nest.data.nest.id;
  await jsonRequest(
    app,
    "PATCH",
    `/nests/${nestId}/settings`,
    { stewardship_enabled: true, allow_self_approve: true },
    owner.apiKey,
  );
  await addMember(ed.email, "write");
  await addMember(eve.email, "read");
  await addMember(noName.email, "read");

  const t = await create({ title: "Requests", type: "table", content: "id:key,title,assignee\nr1,Laptop," });
  const a = await create({ title: "Requests App", type: "artifact", content: ART_HTML });
  tagged = await create({ title: "Requests View", type: "view", content: "app", tags: ["view:viewer"], view: layout(a, t) });
  plain = await create({ title: "Plain View", type: "view", content: "app", view: layout(a, t) });
  tagInDraftOnly = await create({ title: "Later Tagged", type: "view", content: "app", view: layout(a, t) });

  await selfApprove(false);
  draftTagged = await create({ title: "Draft Tagged", type: "view", content: "draft", tags: ["view:viewer"], view: layout(a, t) });
  const draftArt = await create({ title: "Draft App", type: "artifact", content: ART_HTML });
  const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${tagInDraftOnly}`, { tags: ["view:viewer"] }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  await selfApprove(true);
  overDraftArt = await create({ title: "Over Draft Art", type: "view", content: "x", tags: ["view:viewer"], view: layout(draftArt, t) });
}, 60000);

afterAll(() => env.cleanup());

describe("EX-1 / EX-2: each person gets their own identity", () => {
  it("EX-1: Olivia's frame carries her id, email and name, once, before nest-data", async () => {
    const res = await get(frame(tagged), owner);
    expect(res.status).toBe(200);
    const body = await res.text();
    const v = viewerOf(body);
    expect(v.count).toBe(1);
    expect(v.json).toEqual({ id: owner.userId, email: owner.email, name: "Olivia Park" });
    expect(body.indexOf('id="nest-viewer"')).toBeLessThan(body.indexOf('id="nest-data"'));
    // Before the artifact's own first script, so the app can read it synchronously.
    expect(body.indexOf('id="nest-viewer"')).toBeLessThan(body.indexOf("/*app*/"));
  });

  it("EX-2: Ed gets Ed, never Olivia; the frame is private, no-store", async () => {
    const res = await get(frame(tagged), ed);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.text();
    expect(viewerOf(body).json).toEqual({ id: ed.userId, email: ed.email, name: "Ed Stone" });
    expect(body).not.toContain(owner.email);
    expect(body).not.toContain(owner.userId);
    expect(res.headers.get("etag")).toBeNull();
  });

  it("the JSON is escaped exactly like nest-data: a hostile name cannot leave its element", async () => {
    const body = await (await get(frame(tagged), eve)).text();
    const v = viewerOf(body);
    expect(v.count).toBe(1);
    expect(v.raw).not.toContain("<");
    expect(v.raw).not.toContain("\u2028");
    expect(v.raw).toContain("\\u003c/script>");
    expect(v.json.name).toBe(EVIL_NAME);
    expect((body.match(/<script>alert\(1\)/g) || []).length).toBe(0);
  });

  it("EX-9: a person with no display name gets their email as name", async () => {
    const body = await (await get(frame(tagged), noName)).text();
    expect(viewerOf(body).json).toEqual({ id: noName.userId, email: noName.email, name: noName.email });
  });
});

describe("EX-4: without the tag nothing changes", () => {
  it("the frame has no nest-viewer and is the artifact plus nest-data, byte for byte", async () => {
    const body = await (await get(frame(plain), owner)).text();
    expect(body).not.toContain("nest-viewer");
    const withoutData = body
      .replace(/<script type="application\/json" id="nest-write-token">[\s\S]*?<\/script>/, "")
      .replace(/<script type="application\/json" id="nest-data">[\s\S]*?<\/script>/, "");
    // The stored artifact body ends in the newline storage adds.
    expect(withoutData).toBe(`${ART_HTML}\n`);
  });
});

describe("EX-6: a non-member gets nothing", () => {
  it("Carol's frame request is 404 and carries no identity", async () => {
    const res = await get(frame(tagged), stranger);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("nest-viewer");
  });
});

describe("EX-8: only an approved, trusted serve carries it", () => {
  it("a draft-only tagged view: no nest-viewer (data withheld)", async () => {
    const body = await (await get(frame(draftTagged), owner)).text();
    expect(body).toContain('"withheld"');
    expect(body).not.toContain("nest-viewer");
  });
  it("the tag added only in a draft does not count: the served version has none", async () => {
    const body = await (await get(frame(tagInDraftOnly), owner)).text();
    expect(body).not.toContain('"withheld"');
    expect(body).not.toContain("nest-viewer");
  });
  it("a tagged approved view over a draft artifact: no nest-viewer", async () => {
    const body = await (await get(frame(overDraftArt), owner)).text();
    expect(body).not.toContain("nest-viewer");
  });
});

describe("EX-7 / EX-5: public readers get no identity", () => {
  let pubNest: string;
  let pubView: string;
  let pat: User;
  beforeAll(async () => {
    pat = await registerUser(app, "pat@viewer.test", "Pat");
    await resetAuthRateLimit();
    const n = await jsonRequest(app, "POST", "/nests", { name: "Public Ops" }, owner.apiKey);
    pubNest = n.data.nest.id;
    await jsonRequest(app, "PATCH", `/nests/${pubNest}/settings`, { stewardship_enabled: true, allow_self_approve: true }, owner.apiKey);
    await jsonRequest(app, "PATCH", `/nests/${pubNest}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
    const t = await create({ title: "Requests", type: "table", content: "id:key,title\nr1,Laptop" }, owner, pubNest);
    const a = await create({ title: "App", type: "artifact", content: ART_HTML }, owner, pubNest);
    pubView = await create(
      { title: "Public App", type: "view", content: "app", tags: ["view:viewer"], view: layout(a, t) },
      owner,
      pubNest,
    );
  }, 60000);

  it("EX-7: a visibility-only reader's frame has data but no nest-viewer; a member's has theirs", async () => {
    const res = await get(frame(pubView, "h", pubNest), pat);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('id="nest-data"');
    expect(body).not.toContain("nest-viewer");
    const mine = viewerOf(await (await get(frame(pubView, "h", pubNest), owner)).text());
    expect(mine.json?.id).toBe(owner.userId);
  });

  it("EX-5: the view on /p carries no frame and no nest-viewer", async () => {
    const pub = await jsonRequest(
      app,
      "POST",
      `/nests/${pubNest}/publications`,
      { node_id: pubView, access_mode: "public" },
      owner.apiKey,
    );
    expect(pub.status, JSON.stringify(pub.data)).toBe(201);
    for (const suffix of ["", "/view"]) {
      const body = await (await app.request(`/p/${pub.data.publish.slug}${suffix}`)).text();
      expect(body).not.toContain("<iframe");
      expect(body).not.toContain("nest-viewer");
      expect(body).not.toContain(owner.userId);
    }
  });
});

describe("EX-10 (agent): the app recipe says how to opt in", () => {
  it("APP_RECIPE names the tag and the element, and stays compact", async () => {
    const { APP_RECIPE } = await import("../src/views/app-recipe.js");
    expect(APP_RECIPE).toMatch(/view:viewer/);
    expect(APP_RECIPE).toMatch(/nest-viewer/);
    expect(APP_RECIPE.length).toBeLessThanOrEqual(900);
  });
});
