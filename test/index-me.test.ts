/**
 * PO-1983 D1: an app signed in with ContextNest can ask who the person is.
 *
 * GET /index?format=json carries a `me` object — the person the credential
 * speaks for — next to the nests it already lists. `me` is exactly
 * { id, email, name }: no roles, no keys, nothing else. An anonymous caller
 * gets no `me`.
 *
 * One `it` per approved example (EX-1..EX-5, Misha 2026-12-20), plus a
 * session-cookie regression and the "nothing beyond id, email, name" rule.
 * REST tokens are minted straight into the grant store (issueTokens), as
 * rest-oauth-po-1969.test.ts does, so a failure is about /index, not about
 * the authorize flow.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
} from "./helpers.js";

const BASE = "https://nest.example.com";

type User = { apiKey: string; userId: string; email: string; cookie: string };
type Me = { id: string; email: string; name: string };
type IndexBody = { count: number; nests: Array<{ id: string; name: string }>; me?: Me };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let store: typeof import("../src/auth/oauth-store.js");

let misha: User; // owner of N, N2
let stacey: User; // owner of PUB (public), member of nothing of Misha's

let N = ""; // Misha's main nest
let N2 = ""; // another nest Misha owns
let PUB = ""; // Stacey's public nest

/** Mint a token straight into the grant store, as /oauth/token would. */
async function mint(user: User, opts: { scope?: string; resource?: string } = {}) {
  const issued = await store.issueTokens({
    userId: user.userId,
    clientId: "po-1983-app",
    clientName: "Product canvas",
    scope: opts.scope ?? "nests:read nests:write",
    resource: opts.resource ?? BASE,
    withRefresh: false,
  });
  return issued.accessToken;
}

/** GET /index?format=json with the given headers; status + parsed body. */
async function index(headers: Record<string, string> = {}) {
  const res: Response = await app.request("/index?format=json", { headers });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, text, data: data as IndexBody | null };
}

const asBearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function expectMe(body: IndexBody | null, user: User, name: string) {
  expect(body, "JSON body").toBeTruthy();
  expect(body!.me, "`me` present").toBeDefined();
  expect(body!.me!.id).toBe(user.userId);
  expect(body!.me!.email).toBe(user.email);
  expect(body!.me!.name).toBe(name);
}

const nestIds = (body: IndexBody | null) => (body?.nests ?? []).map((n) => n.id);

beforeAll(async () => {
  env = setupTestEnv();
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = BASE;
  app = await createTestApp("key");
  store = await import("../src/auth/oauth-store.js");

  misha = await registerUser(app, "misha@po1983.test", "Misha");
  stacey = await registerUser(app, "stacey@po1983.test", "Stacey");
  await resetAuthRateLimit();

  N = (await jsonRequest(app, "POST", "/nests", { name: "Engineering Ops" }, misha.apiKey)).data.nest.id;
  N2 = (await jsonRequest(app, "POST", "/nests", { name: "Strategy Vault" }, misha.apiKey)).data.nest.id;
  PUB = (await jsonRequest(app, "POST", "/nests", { name: "Public Handbook" }, stacey.apiKey)).data.nest.id;
  {
    const v = await jsonRequest(
      app,
      "PATCH",
      `/nests/${PUB}/visibility`,
      { visibility: "public", acknowledge_public: true },
      stacey.apiKey,
    );
    expect(v.status, JSON.stringify(v.data)).toBe(200);
  }
}, 120_000);

afterAll(() => {
  delete process.env.MCP_OAUTH_ENABLED;
  delete process.env.PUBLIC_BASE_URL;
  env.cleanup();
});

describe("PO-1983 D1: GET /index tells a signed-in app who the person is", () => {
  it("EX-1: Misha's REST OAuth token gets `me` (id, email, name) plus the nests as today", async () => {
    const r = await index(asBearer(await mint(misha)));
    expect(r.status).toBe(200);
    expectMe(r.data, misha, "Misha");
    // The nests are still listed, as today.
    const ids = nestIds(r.data);
    expect(ids).toContain(N);
    expect(ids).toContain(N2);
    expect(r.data!.count).toBe(r.data!.nests.length);
  });

  it("EX-2: a nest-bound REST token gets `me` = Misha, and only the one nest is listed", async () => {
    const r = await index(asBearer(await mint(misha, { resource: `${BASE}/nests/${N}` })));
    expect(r.status).toBe(200);
    expectMe(r.data, misha, "Misha");
    expect(nestIds(r.data)).toEqual([N]);
  });

  it("EX-3: a cnst_ key gets `me` = the key's owner", async () => {
    expect(stacey.apiKey.startsWith("cnst_")).toBe(true);
    const r = await index(asBearer(stacey.apiKey));
    expect(r.status).toBe(200);
    expectMe(r.data, stacey, "Stacey");
    expect(nestIds(r.data)).toContain(PUB);
    expect(nestIds(r.data)).not.toContain(N);
  });

  it("EX-4: (denied) an anonymous caller gets no `me`; the response is as today", async () => {
    const r = await index();
    // Key mode: anonymous /index is refused today (agent-entrypoint.test.ts),
    // and stays refused.
    expect(r.status).toBe(401);
    expect(r.data?.me).toBeUndefined();
    expect(r.text).not.toContain('"me"');
    expect(r.text).not.toContain(misha.email);
    expect(r.text).not.toContain(stacey.email);
  });

  it("EX-5: a token with only nests:read gets `me`", async () => {
    const r = await index(asBearer(await mint(misha, { scope: "nests:read" })));
    expect(r.status).toBe(200);
    expectMe(r.data, misha, "Misha");
    expect(nestIds(r.data)).toContain(N);
  });

  it("Session: a signed-in browser session gets `me` too", async () => {
    const r = await index({ Cookie: misha.cookie });
    expect(r.status).toBe(200);
    expectMe(r.data, misha, "Misha");
    expect(nestIds(r.data)).toContain(N);
  });

  it("`me` carries only id, email and name: no roles, no keys, for every kind of caller", async () => {
    const callers: Array<[string, Record<string, string>]> = [
      ["REST token", asBearer(await mint(misha))],
      ["nest-bound token", asBearer(await mint(misha, { resource: `${BASE}/nests/${N}` }))],
      ["nests:read token", asBearer(await mint(misha, { scope: "nests:read" }))],
      ["cnst_ key", asBearer(misha.apiKey)],
      ["session", { Cookie: misha.cookie }],
    ];
    for (const [label, headers] of callers) {
      const r = await index(headers);
      expect(r.status, label).toBe(200);
      expect(r.data?.me, label).toBeDefined();
      expect(Object.keys(r.data!.me!).sort(), label).toEqual(["email", "id", "name"]);
      // No secret of any kind rides along.
      expect(r.text, label).not.toContain(misha.apiKey);
      expect(r.text, label).not.toMatch(/cnst_[a-z0-9]{8,}/i);
    }
  });
});

// EX-4 on the open/public-read path: the caller is open mode's shared
// anonymous user, so /index answers 200 with the nests as today and no `me`.
// Last in the file: it swaps `app` for an open-mode app on the same data.
describe("PO-1983 D1: EX-4 in open mode, anonymous GET /index gets no `me`", () => {
  beforeAll(async () => {
    app = await createTestApp("open");
  }, 120_000);

  it("EX-4: (denied) open mode, no credential: 200, nests listed, no `me`", async () => {
    const r = await index();
    expect(r.status).toBe(200);
    expect(r.data?.me).toBeUndefined();
    expect(r.text).not.toContain('"me"');
    expect(nestIds(r.data)).toContain(PUB);
    expect(r.data!.count).toBe(r.data!.nests.length);
  });
});
