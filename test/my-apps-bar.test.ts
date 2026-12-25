/**
 * Per-person app bar (Engineering Ops ticket "Per-person app bar: each person
 * pins and unpins the apps in their bar, kept on the server and the same
 * everywhere", build 1).
 *
 * The hosted apps' switcher shows the apps a person pinned, in their order, on
 * every device. The server keeps only the ordered list of app ids; it does not
 * know the apps, so unknown ids are kept as given. "Never set" (apps: null) is
 * not the same as an empty bar (apps: []): the apps show their defaults for
 * the first (EX-1).
 *
 *   GET /me/apps-bar           → { apps: string[] | null }
 *   PUT /me/apps-bar { apps }  → { apps }   (null resets to the defaults)
 *   MCP (server-level /mcp): context_my_apps (read), context_my_apps_set (write)
 *
 * EX-6: an agent reads and writes the person's bar over MCP; another person's
 * list can't be read or written. EX-7 is the apps' fallback when these tools
 * are missing; here: the tools are advertised and answer on a fresh server.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const BASE = "https://nest.example.com";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let store: typeof import("../src/auth/oauth-store.js");
let ana: User;
let ben: User;
let nestId: string;
let anaNestKey: string; // write key scoped to Ana's nest
let anaReadKey: string; // read-only key (always scoped to one nest)

const getBar = (key: string) => jsonRequest(app, "GET", "/me/apps-bar", undefined, key);
const putBar = (key: string, body: unknown) => jsonRequest(app, "PUT", "/me/apps-bar", body, key);

async function mcp(key: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return res.json();
  const line = (await res.text()).split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(line!.slice("data: ".length));
}

async function call(key: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(key, "tools/call", { name, arguments: args });
  expect(res.error).toBeUndefined();
  return {
    text: (res.result.content ?? []).map((c: any) => c.text).join(""),
    data: res.result.structuredContent,
    isError: !!res.result.isError,
  };
}

async function mint(user: User, scope: string, resource = BASE) {
  const issued = await store.issueTokens({
    userId: user.userId,
    clientId: "apps-bar-app",
    clientName: "Hosted apps",
    scope,
    resource,
    withRefresh: false,
  });
  return issued.accessToken;
}

function bearer(method: string, path: string, token: string, body?: unknown): Promise<Response> {
  return app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = BASE;
  app = await createTestApp("key");
  store = await import("../src/auth/oauth-store.js");
  await resetAuthRateLimit();
  ana = await registerUser(app, "ana@appsbar.test");
  ben = await registerUser(app, "ben@appsbar.test");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Ana bar nest" }, ana.apiKey);
  expect(nest.status).toBe(201);
  nestId = nest.data.id ?? nest.data.nest?.id;
  const wk = await jsonRequest(app, "POST", "/auth/keys", { label: "ana-nest", nest_id: nestId }, ana.apiKey);
  expect(wk.status, JSON.stringify(wk.data)).toBe(201);
  anaNestKey = wk.data.key ?? wk.data.apiKey ?? wk.data.api_key;
  const rk = await jsonRequest(app, "POST", "/auth/keys", { label: "ana-ro", nest_id: nestId, capability: "read" }, ana.apiKey);
  expect(rk.status, JSON.stringify(rk.data)).toBe(201);
  anaReadKey = rk.data.key ?? rk.data.apiKey ?? rk.data.api_key;
  expect(anaNestKey).toMatch(/^cnst_/);
  expect(anaReadKey).toMatch(/^cnst_/);
});

afterAll(() => {
  delete process.env.MCP_OAUTH_ENABLED;
  delete process.env.PUBLIC_BASE_URL;
  env?.cleanup?.();
});

describe("GET/PUT /me/apps-bar", () => {
  it("a person who never set a bar reads apps: null, so the apps show their defaults (EX-1)", async () => {
    const r = await getBar(ben.apiKey);
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ apps: null });
  });

  it("stores the ordered list per person and returns it in the same order on every read (EX-2, EX-3)", async () => {
    const put = await putBar(ana.apiKey, { apps: ["tracker", "proto", "canvas", "roadmap"] });
    expect(put.status, JSON.stringify(put.data)).toBe(200);
    expect(put.data).toEqual({ apps: ["tracker", "proto", "canvas", "roadmap"] });
    const reordered = await putBar(ana.apiKey, { apps: ["roadmap", "tracker", "proto", "canvas", "service-desk"] });
    expect(reordered.status).toBe(200);
    const r = await getBar(ana.apiKey);
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ apps: ["roadmap", "tracker", "proto", "canvas", "service-desk"] });
  });

  it("keeps ids the server doesn't know: it has no apps list", async () => {
    const put = await putBar(ana.apiKey, { apps: ["tracker", "some-future-app", "x_1"] });
    expect(put.status).toBe(200);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["tracker", "some-future-app", "x_1"]);
  });

  it("an empty bar is [] and stays distinct from never set; null resets to the defaults", async () => {
    expect((await putBar(ana.apiKey, { apps: [] })).status).toBe(200);
    expect((await getBar(ana.apiKey)).data).toEqual({ apps: [] });
    const reset = await putBar(ana.apiKey, { apps: null });
    expect(reset.status).toBe(200);
    expect(reset.data).toEqual({ apps: null });
    expect((await getBar(ana.apiKey)).data).toEqual({ apps: null });
  });

  it("one person's bar never changes another's", async () => {
    expect((await putBar(ana.apiKey, { apps: ["proto"] })).status).toBe(200);
    expect((await putBar(ben.apiKey, { apps: ["tracker", "factory"] })).status).toBe(200);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["proto"]);
    expect((await getBar(ben.apiKey)).data.apps).toEqual(["tracker", "factory"]);
  });

  it.each([
    ["more than 50 ids", { apps: Array.from({ length: 51 }, (_, i) => `app-${i}`) }],
    ["an id over 64 characters", { apps: ["a".repeat(65)] }],
    ["a duplicate id", { apps: ["tracker", "proto", "tracker"] }],
    ["an id that is not a slug", { apps: ["Tracker App"] }],
    ["an id with a slash", { apps: ["../admin"] }],
    ["an empty id", { apps: [""] }],
    ["a non-string id", { apps: ["tracker", 7] }],
    ["an object whose toString isn't a function", { apps: [{ toString: 1 }] }],
    ["an object id", { apps: [{}] }],
    ["a null id", { apps: [null] }],
    ["apps that is not a list", { apps: "tracker" }],
    ["no apps field", {}],
  ])("refuses %s with 400 and changes nothing", async (_label, body) => {
    expect((await putBar(ana.apiKey, { apps: ["canvas"] })).status).toBe(200);
    const r = await putBar(ana.apiKey, body);
    expect(r.status).toBe(400);
    expect(typeof r.data.error).toBe("string");
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["canvas"]);
  });

  it("accepts exactly 50 ids of 64 characters", async () => {
    const apps = Array.from({ length: 50 }, (_, i) => `${String(i).padStart(2, "0")}${"a".repeat(62)}`);
    expect(apps[0]).toHaveLength(64);
    const r = await putBar(ana.apiKey, { apps });
    expect(r.status).toBe(200);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(apps);
  });

  it("needs a signed-in person", async () => {
    const res = await app.request("/me/apps-bar");
    expect(res.status).toBe(401);
  });

  it("a key limited to one nest can't read or change the person-wide bar", async () => {
    expect((await getBar(anaNestKey)).status).toBe(403);
    expect((await putBar(anaNestKey, { apps: ["tracker"] })).status).toBe(403);
    expect((await putBar(anaReadKey, { apps: ["tracker"] })).status).toBe(403);
  });
});

describe("the stored bar", () => {
  it("an onboarding or Home write leaves the bar as it was", async () => {
    expect((await putBar(ana.apiKey, { apps: ["tracker", "proto"] })).status).toBe(200);
    const onboarding = await import("../src/onboarding/service.js");
    const briefing = await import("../src/hootie/briefing.js");
    await onboarding.dismissOnboarding(ana.userId);
    await onboarding.reopenOnboarding(ana.userId);
    await briefing.setProactive(ana.userId, false);
    await briefing.markVisit(ana.userId);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["tracker", "proto"]);
  });

  it("a corrupt stored value (not JSON, or not a list) reads as never set", async () => {
    const { getDb } = await import("../src/db/client.js");
    for (const bad of ["{not json", '{"apps":["tracker"]}', '"tracker"', "42"]) {
      await getDb().run("UPDATE user_onboarding SET apps_bar = ? WHERE user_id = ?", [bad, ana.userId]);
      expect((await getBar(ana.apiKey)).data, bad).toEqual({ apps: null });
    }
  });

  it("a write moves the row's updated_at", async () => {
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE user_onboarding SET updated_at = ? WHERE user_id = ?", ["2000-01-01T00:00:00.000Z", ana.userId]);
    expect((await putBar(ana.apiKey, { apps: ["canvas"] })).status).toBe(200);
    const row = (await getDb().get("SELECT updated_at FROM user_onboarding WHERE user_id = ?", [ana.userId])) as { updated_at: string };
    expect(row.updated_at > "2000-01-01T00:00:00.000Z").toBe(true);
  });

  it("a read-only key that isn't limited to a nest (an older key) reads but can't write", async () => {
    const { getDb } = await import("../src/db/client.js");
    const { insertApiKey } = await import("../src/auth/keys.js");
    const { randomUUID } = await import("node:crypto");
    const { apiKey } = await insertApiKey(getDb(), { id: randomUUID(), userId: ana.userId, nestId: null, label: "legacy-ro", capability: "read", origin: "manual" });
    expect((await putBar(ana.apiKey, { apps: ["canvas"] })).status).toBe(200);
    expect((await getBar(apiKey)).data.apps).toEqual(["canvas"]);
    const r = await putBar(apiKey, { apps: ["tracker"] });
    expect(r.status).toBe(403);
    expect(r.data.error).toMatch(/read-only/);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["canvas"]);
  });
});

describe("OAuth apps on REST", () => {
  it("an app with nests:read reads the bar; writing needs nests:write", async () => {
    expect((await putBar(ana.apiKey, { apps: ["tracker", "proto"] })).status).toBe(200);
    const ro = await mint(ana, "nests:read");
    const got = await bearer("GET", "/me/apps-bar", ro);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ apps: ["tracker", "proto"] });
    const refused = await bearer("PUT", "/me/apps-bar", ro, { apps: ["proto"] });
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("insufficient_scope");
    const rw = await mint(ana, "nests:read nests:write");
    const ok = await bearer("PUT", "/me/apps-bar", rw, { apps: ["proto"] });
    expect(ok.status).toBe(200);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["proto"]);
  });

  it("a token for one nest is limited to that nest, so not the bar", async () => {
    const bound = await mint(ana, "nests:read nests:write", `${BASE}/nests/${nestId}`);
    expect((await bearer("GET", "/me/apps-bar", bound)).status).toBe(403);
    expect((await bearer("PUT", "/me/apps-bar", bound, { apps: [] })).status).toBe(403);
  });

  it("an app token with no nests scope reads nothing", async () => {
    const none = await mint(ana, "offline_access");
    expect((await bearer("GET", "/me/apps-bar", none)).status).toBe(403);
  });
});

describe("MCP: context_my_apps and context_my_apps_set (EX-6)", () => {
  it("both tools are on the server-level /mcp, with annotations", async () => {
    const list = await mcp(ana.apiKey, "tools/list");
    const tools = list.result.tools as Array<{ name: string; annotations?: any }>;
    const read = tools.find((t) => t.name === "context_my_apps");
    const write = tools.find((t) => t.name === "context_my_apps_set");
    expect(read?.annotations?.readOnlyHint).toBe(true);
    expect(write?.annotations?.readOnlyHint).toBe(false);
  });

  it("an agent reads null for a person who never set a bar", async () => {
    const fresh = await registerUser(app, "cara@appsbar.test");
    const r = await call(fresh.apiKey, "context_my_apps");
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ apps: null });
  });

  it("an agent writes the ordered list and the person's bar changes on REST", async () => {
    const w = await call(ana.apiKey, "context_my_apps_set", { apps: ["service-desk", "tracker", "unknown-app"] });
    expect(w.isError, w.text).toBe(false);
    expect(w.data).toMatchObject({ apps: ["service-desk", "tracker", "unknown-app"] });
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["service-desk", "tracker", "unknown-app"]);
    const r = await call(ana.apiKey, "context_my_apps");
    expect(r.data).toMatchObject({ apps: ["service-desk", "tracker", "unknown-app"] });
  });

  it("another person's list can't be read or written: each call is the caller's own", async () => {
    expect((await putBar(ben.apiKey, { apps: ["factory"] })).status).toBe(200);
    await call(ana.apiKey, "context_my_apps_set", { apps: ["proto"], user: ben.userId });
    expect((await getBar(ben.apiKey)).data.apps).toEqual(["factory"]);
    const r = await call(ana.apiKey, "context_my_apps", { user: ben.userId });
    expect(r.data.apps).not.toEqual(["factory"]);
  });

  it("refuses a bad list as a tool error and changes nothing", async () => {
    expect((await putBar(ana.apiKey, { apps: ["canvas"] })).status).toBe(200);
    for (const apps of [["a", "a"], ["Bad Id"], [{ toString: 1 }], Array.from({ length: 51 }, (_, i) => `a${i}`), "tracker"]) {
      const r = await call(ana.apiKey, "context_my_apps_set", { apps });
      expect(r.isError).toBe(true);
    }
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["canvas"]);
  });

  it("an empty list empties the bar; null resets to the defaults", async () => {
    expect((await call(ana.apiKey, "context_my_apps_set", { apps: [] })).data).toMatchObject({ apps: [] });
    expect((await getBar(ana.apiKey)).data.apps).toEqual([]);
    expect((await call(ana.apiKey, "context_my_apps_set", { apps: null })).data).toMatchObject({ apps: null });
    expect((await getBar(ana.apiKey)).data.apps).toBeNull();
  });

  it("a read-only key can't write; a key for one nest can't reach the bar", async () => {
    expect((await putBar(ana.apiKey, { apps: ["canvas"] })).status).toBe(200);
    const ro = await call(anaReadKey, "context_my_apps_set", { apps: ["tracker"] });
    expect(ro.isError).toBe(true);
    const scoped = await call(anaNestKey, "context_my_apps_set", { apps: ["tracker"] });
    expect(scoped.isError).toBe(true);
    const scopedRead = await call(anaNestKey, "context_my_apps");
    expect(scopedRead.isError).toBe(true);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["canvas"]);
  });

  it("an MCP app with nests:read reads; writing needs nests:write", async () => {
    const ro = await mint(ana, "nests:read", `${BASE}/mcp`);
    const r = await call(ro, "context_my_apps");
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ apps: ["canvas"] });
    const w = await call(ro, "context_my_apps_set", { apps: ["tracker"] });
    expect(w.text).toMatch(/nests:write/);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["canvas"]);
    const rw = await mint(ana, "nests:read nests:write", `${BASE}/mcp`);
    const ok = await call(rw, "context_my_apps_set", { apps: ["tracker"] });
    expect(ok.isError, ok.text).toBe(false);
    expect((await getBar(ana.apiKey)).data.apps).toEqual(["tracker"]);
  });
});
