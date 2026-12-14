/**
 * Source connections: the OAuth state, the GitHub flow (plan section 6), the
 * access table (plan section 8.3), the snapshot and its caps, and the secrets.
 * The plan is docs/plans/distill-page-github-connect.md.
 *
 * The app is real. Only the network is a fake: GitHub is behind guardedFetch.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync } from "crypto";
import { authed, createTestApp, jsonRequest, registerUser, resetAuthRateLimit, setupTestEnv, testDbDriver } from "./helpers";
import { safeReturnPath } from "../src/connections/oauth-state.js";
import { isStale } from "../src/connections/store.js";
import { isSecretSetting } from "../src/shared/secret-box.js";

// ─── the fake GitHub ────────────────────────────────────────────────────────

interface Repo {
  id: number;
  name: string;
  owner: { login: string };
  private: boolean;
  default_branch: string;
  permissions?: { pull: boolean };
}
interface Installation {
  id: number;
  account: string;
  suspended?: boolean;
  /** Rows, or the answer of a refusal. */
  repos: Repo[] | (() => Response);
}
interface Account {
  id: number;
  login: string;
  installations: Installation[];
}
interface Call {
  method: string;
  url: string;
  auth: string | null;
  body: any;
}

const repo = (id: number, full: string, more: Partial<Repo> = {}): Repo => {
  const [owner, name] = full.split("/") as [string, string];
  return { id, name, owner: { login: owner }, private: true, default_branch: "main", permissions: { pull: true }, ...more };
};
const many = (n: number, from = 1) => Array.from({ length: n }, (_, i) => repo(from + i, `acme/r${String(from + i).padStart(5, "0")}`));

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

/** A code is accepted when it names an account. The token of the person is `ghu_<code>`. */
const github = {
  calls: [] as Call[],
  accounts: new Map<string, Account>(),
  /** Runs at the moment of the code exchange. */
  onExchange: null as null | ((code: string) => Promise<void> | void),
  override: null as null | ((call: Call) => Response | undefined),
  reset() {
    this.calls = [];
    this.accounts.clear();
    this.onExchange = null;
    this.override = null;
  },
  exchanges() {
    return this.calls.filter((x) => x.url === "https://github.com/login/oauth/access_token");
  },
  async fetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input));
    const call: Call = { method: init.method ?? "GET", url: url.toString(), auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null };
    github.calls.push(call);
    const o = github.override?.(call);
    if (o) return o;
    if (call.url === "https://github.com/login/oauth/access_token") {
      await github.onExchange?.(call.body.code);
      return github.accounts.has(call.body.code) ? json({ access_token: `ghu_${call.body.code}`, token_type: "bearer" }) : json({ error: "bad_verification_code", code: call.body.code });
    }
    if (url.origin !== "https://api.github.com") return new Response("no such host", { status: 404 });
    const account = github.accounts.get(/^Bearer ghu_(.+)$/.exec(call.auth ?? "")?.[1] ?? "");
    if (!account) return json({ message: "Bad credentials" }, 401);
    const page = <T>(rows: T[]) => {
      const size = Number(url.searchParams.get("per_page") ?? 30);
      const n = Number(url.searchParams.get("page") ?? 1);
      return rows.slice((n - 1) * size, n * size);
    };
    if (url.pathname === "/user") return json({ id: account.id, login: account.login });
    if (url.pathname === "/user/installations") {
      const rows = account.installations.map((i) => ({ id: i.id, account: { login: i.account }, suspended_at: i.suspended ? "2026-01-01T00:00:00Z" : null }));
      return json({ total_count: rows.length, installations: page(rows) });
    }
    const list = /^\/user\/installations\/(\d+)\/repositories$/.exec(url.pathname);
    const found = list && account.installations.find((i) => i.id === Number(list[1]));
    if (!found) return json({ message: "Not Found" }, 404);
    return typeof found.repos === "function" ? found.repos() : json({ total_count: found.repos.length, repositories: page(found.repos) });
  },
};

// ─── the app ────────────────────────────────────────────────────────────────

const BASE = "https://nest.connect.test";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SETTINGS: Record<string, string> = {
  GITHUB_APP_ID: "4242",
  GITHUB_APP_SLUG: "nest-distill",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret-0123456789",
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const applySettings = () => Object.assign(process.env, SETTINGS, { PUBLIC_BASE_URL: BASE });
const clearSettings = () => {
  for (const k of [...Object.keys(SETTINGS), "PUBLIC_BASE_URL"]) delete process.env[k];
};

type Person = Awaited<ReturnType<typeof registerUser>>;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let people = 0;

beforeAll(() => {
  vi.doMock("../src/metacognition/net.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/net.js")>("../src/metacognition/net.js")),
    guardedFetch: () => github.fetch,
  }));
});
afterAll(() => {
  vi.doUnmock("../src/metacognition/net.js");
  clearSettings();
});
beforeEach(() => {
  github.reset();
  applySettings();
});

/** The server admin of the test, as a browser. The first caller registers it. */
async function rootCookie(): Promise<string> {
  await resetAuthRateLimit();
  const body = JSON.stringify({ email: "root@connect.test", password: "testpass", name: "Root" });
  const post = (path: string) => app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  let res = await post("/auth/login");
  if (res.status !== 200) res = await post("/auth/register");
  return res.headers.get("set-cookie").split(";")[0];
}
async function person(name = "p"): Promise<Person> {
  await resetAuthRateLimit();
  return registerUser(app, `${name}${++people}@connect.test`);
}
const db = async () => (await import("../src/db/client.js")).getDb();
const all = async (sql: string, params: unknown[] = []) => (await (await db()).all(sql, params as any)) as Array<Record<string, any>>;
const connectionOf = async (p: Person) => (await all("SELECT * FROM source_connections WHERE user_id = ?", [p.userId]))[0];
const statesOf = (p: Person) => all("SELECT * FROM oauth_states WHERE user_id = ? ORDER BY created_at, step", [p.userId]);
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers }) as Promise<Response>;
const asBrowser = (p: Person) => ({ Cookie: p.cookie });
const start = async (p: Person, query = "") => get(`/connections/github/start${query}`, asBrowser(p));
const stateIn = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("state")!;
const callback = (headers: Record<string, string>, params: Record<string, string>) => get(`/connections/github/callback?${new URLSearchParams(params)}`, headers);
/** The path and the query of a redirect that stays in the app. */
const here = (res: Response) => {
  expect(res.status).toBe(302);
  const to = res.headers.get("location")!;
  expect(to.startsWith("/") && !to.startsWith("//"), to).toBe(true);
  return to;
};
/** One complete connect: start, then the return of GitHub with `code`. */
async function connect(p: Person, code: string, query = ""): Promise<Response> {
  return callback(asBrowser(p), { code, state: stateIn(await start(p, query)) });
}
const snapshotOf = async (p: Person) => JSON.parse((await connectionOf(p))!.data_json) as { installations: Array<{ id: number; account: string; repos: any[] }>; truncated: boolean };

// ─── pure code ──────────────────────────────────────────────────────────────

describe("safeReturnPath", () => {
  it.each([
    "//evil.test",
    "/.//evil.test",
    "/\t/evil.test",
    "/\n/evil.test",
    "/\r/evil.test",
    "\t//evil.test",
    "/a/..//evil.test",
    "/%2e//evil.test",
    "https://evil.test",
    "https:evil.test",
    "\\\\evil.test",
    "/\\evil.test",
    "/distill\\..\\..\\evil",
    "javascript:alert(1)",
    "distill",
    " /distill",
    "",
    null,
    undefined,
    `/${"a".repeat(1_000)}`,
  ])("refuses %j", (path) => {
    expect(safeReturnPath(path)).toBeNull();
  });

  it.each([
    ["/distill", "/distill"],
    ["/distill?into=n1&repo=a%2Fb", "/distill?into=n1&repo=a%2Fb"],
    ["/distill?next=https://evil.test", "/distill?next=https://evil.test"],
    ["/a/../distill", "/distill"],
  ])("keeps %s", (path, out) => {
    expect(safeReturnPath(path)).toBe(out);
  });

  it("never gives a path that a browser reads as a different host", () => {
    const parts = ["/", "\\", ".", "..", "\t", "\n", "%2f", "%5c", "@", ":", "evil.test", "?", "#", " "];
    for (const a of parts) for (const b of parts) for (const c of parts) for (const d of ["evil.test", "/evil.test"]) {
      const out = safeReturnPath(`/${a}${b}${c}${d}`);
      if (out !== null) expect(new URL(out, BASE).host, JSON.stringify([a, b, c, d])).toBe("nest.connect.test");
    }
  });
});

describe("the age of a check", () => {
  const at = (hours: number) => isStale({ verified_at: new Date(Date.now() - hours * 3_600_000).toISOString() } as any);
  it("is too old after 24 hours, and when it is not a date", () => {
    expect([at(0), at(23.9), at(24.1), at(1_000)]).toEqual([false, false, true, true]);
    expect(isStale({ verified_at: "not a date" } as any)).toBe(true);
  });
});

describe("the secret settings", () => {
  it("holds the client secret and the private key", () => {
    expect(["GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY"].map(isSecretSetting)).toEqual([true, true]);
  });
});

// ─── key mode ───────────────────────────────────────────────────────────────

describe("connections", () => {
  beforeAll(async () => {
    env = setupTestEnv();
    applySettings();
    app = await createTestApp("key", { superAdmins: ["root@connect.test"] });
  });
  afterAll(async () => {
    await env.cleanup();
  });

  describe("the start route", () => {
    it("redirects to the authorize page with the client, the callback and a state, and stores only the hash of the state", async () => {
      const p = await person();
      const res = await start(p, "?return_to=/distill%3Finto%3Dn1");
      expect(res.status).toBe(302);
      const to = new URL(res.headers.get("location")!);
      expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize");
      expect(to.searchParams.get("client_id")).toBe("Iv1.client");
      expect(to.searchParams.get("redirect_uri")).toBe(`${BASE}/connections/github/callback`);
      const state = to.searchParams.get("state")!;
      expect(state.length).toBeGreaterThanOrEqual(43); // 256 bits
      const rows = await statesOf(p);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ state_hash: createHash("sha256").update(state).digest("hex"), provider: "github", return_to: "/distill?into=n1", step: null, used_at: null });
      expect(JSON.stringify(rows)).not.toContain(state);
      expect(JSON.stringify(rows)).not.toContain(p.cookie.split("=")[1]!);
      expect(Date.parse(rows[0]!.expires_at) - Date.parse(rows[0]!.created_at)).toBeGreaterThan(9.9 * 60_000);
      expect(Date.parse(rows[0]!.expires_at) - Date.parse(rows[0]!.created_at)).toBeLessThan(10.1 * 60_000);
      expect(github.calls).toEqual([]);
    });

    it.each(["//evil.test", "/.//evil.test", "/\t/evil.test", "https://evil.test", "/\\evil.test"])("goes to /distill after a connect when return_to is %j", async (path) => {
      const p = await person();
      github.accounts.set("c1", { id: 1, login: "octo", installations: [{ id: 7, account: "acme", repos: many(1) }] });
      expect(here(await connect(p, "c1", `?return_to=${encodeURIComponent(path)}`))).toBe("/distill?connected=github");
    });

    it.each([
      ["is not set", ""],
      ["is a private address", "https://10.0.0.4"],
      ["is not https", "http://nest.connect.test"],
      ["is a loopback address that is not http or https", "ftp://localhost:3838"],
    ])("refuses before the redirect when PUBLIC_BASE_URL %s", async (_name, url) => {
      const p = await person();
      process.env.PUBLIC_BASE_URL = url;
      expect(here(await start(p))).toBe("/distill?connect_error=base_url");
      expect(await statesOf(p)).toEqual([]);
    });

    it.each(["http://localhost:3838", "http://127.0.0.1:3838", "http://[::1]:3838"])(
      "goes to GitHub for a local server at %s, opened at the same address",
      async (url) => {
        const p = await person();
        process.env.PUBLIC_BASE_URL = url;
        const res = await get("/connections/github/start", { ...asBrowser(p), Host: new URL(url).host } as any);
        expect(res.headers.get("location")).toMatch(/^https:\/\/github\.com\//);
        expect(decodeURIComponent(res.headers.get("location")!)).toContain(`${url}/connections/github/callback`);
        // Opened at another loopback name: GitHub would return to the wrong address.
        const other = url.includes("localhost") ? "127.0.0.1:3838" : "localhost:3838";
        expect(here(await get("/connections/github/start", { ...asBrowser(p), Host: other } as any))).toBe("/distill?connect_error=base_url");
      },
    );

    it("refuses when the browser opened a different host", async () => {
      const p = await person();
      for (const headers of [{ Host: "127.0.0.1:3838" }, { "X-Forwarded-Host": "other.test" }]) {
        expect(here(await get("/connections/github/start", { ...asBrowser(p), ...headers } as any))).toBe("/distill?connect_error=base_url");
      }
      expect((await get("/connections/github/start", { ...asBrowser(p), Host: "nest.connect.test" })).headers.get("location")).toMatch(/^https:\/\/github\.com\//);
    });

    it("allows 10 starts in one hour for each person", async () => {
      const p = await person();
      const other = await person();
      for (let i = 0; i < 10; i++) expect((await start(p)).headers.get("location")).toMatch(/^https:\/\/github\.com\//);
      expect(here(await start(p, "?return_to=/distill%3Finto%3Dn1"))).toBe("/distill?into=n1&connect_error=rate_limited");
      expect(await statesOf(p)).toHaveLength(10);
      expect((await start(other)).headers.get("location")).toMatch(/^https:\/\/github\.com\//);
    });

    it("does not count a start that a wrong setting refuses", async () => {
      const p = await person();
      process.env.PUBLIC_BASE_URL = "";
      for (let i = 0; i < 12; i++) await start(p);
      applySettings();
      expect((await start(p)).headers.get("location")).toMatch(/^https:\/\/github\.com\//);
    });

    it("gives 404 for a provider that does not exist", async () => {
      const p = await person();
      expect((await get("/connections/gitlab/start", asBrowser(p))).status).toBe(404);
      expect((await get("/connections/gitlab/callback?code=x", asBrowser(p))).status).toBe(404);
      expect((await app.request("/connections/gitlab", { method: "DELETE", headers: asBrowser(p) })).status).toBe(404);
    });

    it.each(Object.keys(SETTINGS))("is off when %s is not set", async (name) => {
      const p = await person();
      delete process.env[name];
      const list = await jsonAs(p, "/connections");
      expect(list.providers[0]).toMatchObject({ id: "github", enabled: false, connected: false, manage_url: null });
      expect(here(await start(p))).toBe("/distill?connect_error=not_configured");
      expect(await statesOf(p)).toEqual([]);
    });
  });

  const jsonAs = async (p: Person, path: string) => (await get(path, asBrowser(p))).json() as Promise<any>;

  // ─── the state ────────────────────────────────────────────────────────────

  describe("the OAuth state", () => {
    const module = () => import("../src/connections/oauth-state.js");
    const session = (userId: string, hash = "h1") => ({ userId, hash });

    it("is used one time when five callers race", async () => {
      const { consumeState, mintState } = await module();
      const state = await mintState(session("race"), "github", "/distill");
      const got = await Promise.all(Array.from({ length: 5 }, () => consumeState(session("race"), "github", state)));
      expect(got.filter(Boolean)).toEqual([{ return_to: "/distill", step: null }]);
    });

    it("exchanges one code when two callbacks race", async () => {
      const p = await person();
      github.accounts.set("race", { id: 1, login: "octo", installations: [{ id: 7, account: "acme", repos: many(1) }] });
      const state = stateIn(await start(p));
      const got = await Promise.all([1, 2].map(() => callback(asBrowser(p), { code: "race", state })));
      expect(got.map(here).sort()).toEqual(["/distill?connect_error=state", "/distill?connected=github"]);
      expect(github.exchanges()).toHaveLength(1);
    });

    it("is refused for a different provider, person, session, and after its life, and the correct session can still use it", async () => {
      const { consumeState, mintState } = await module();
      const state = await mintState(session("owner"), "github", "/distill");
      expect(await consumeState(session("owner"), "google", state)).toBeNull();
      expect(await consumeState(session("thief"), "github", state)).toBeNull();
      expect(await consumeState(session("owner", "h2"), "github", state)).toBeNull();
      expect(await consumeState(session("owner", ""), "github", state)).toBeNull();
      expect(await consumeState(session("owner"), "github", `${state}x`)).toBeNull();
      expect(await consumeState(session("owner"), "github", state)).toEqual({ return_to: "/distill", step: null });
      const old = await mintState(session("owner"), "github", "/distill");
      await (await db()).run("UPDATE oauth_states SET expires_at = ? WHERE used_at IS NULL AND user_id = 'owner'", [new Date(Date.now() - 1_000).toISOString()]);
      expect(await consumeState(session("owner"), "github", old)).toBeNull();
    });

    it("deletes the expired rows at the next mint", async () => {
      const { mintState } = await module();
      await mintState(session("gone"), "github", "/distill");
      await (await db()).run("UPDATE oauth_states SET expires_at = ? WHERE user_id = 'gone'", [new Date(Date.now() - 1_000).toISOString()]);
      await mintState(session("new"), "github", "/distill");
      expect(await all("SELECT 1 FROM oauth_states WHERE user_id = 'gone'")).toEqual([]);
    });

    it("is consumed before the code exchange (rule 4)", async () => {
      const p = await person();
      github.accounts.set("c1", { id: 1, login: "octo", installations: [{ id: 7, account: "acme", repos: many(1) }] });
      let usedAtExchange: unknown = "not called";
      github.onExchange = async () => {
        usedAtExchange = (await statesOf(p))[0]!.used_at;
      };
      await connect(p, "c1");
      expect(usedAtExchange).toEqual(expect.any(String));
    });
  });

  // ─── rules 5 to 9 ─────────────────────────────────────────────────────────

  describe("the GitHub flow", () => {
    const withInstall = (id = 1): Account => ({ id, login: `octo${id}`, installations: [{ id: 70 + id, account: "acme", repos: [repo(500 + id, "acme/secret")] }] });
    const noInstall = (id = 1): Account => ({ id, login: `octo${id}`, installations: [] });

    it("ignores installation_id and setup_action of the query (rule 5)", async () => {
      const p = await person();
      github.accounts.set("c1", withInstall());
      const state = stateIn(await start(p));
      expect(here(await callback(asBrowser(p), { code: "c1", state, installation_id: "999", setup_action: "install" }))).toBe("/distill?connected=github");
      expect(github.calls.some((x) => x.url.includes("999"))).toBe(false);
      expect((await snapshotOf(p)).installations.map((i) => i.id)).toEqual([71]);
    });

    it("goes to the install page with a new after_install state when there is no installation (rule 6)", async () => {
      const p = await person();
      github.accounts.set("c1", noInstall());
      const res = await connect(p, "c1", "?return_to=/distill%3Finto%3Dn1");
      expect(res.status).toBe(302);
      const to = new URL(res.headers.get("location")!);
      expect(to.origin + to.pathname).toBe("https://github.com/apps/nest-distill/installations/new");
      const open = (await statesOf(p)).filter((r) => !r.used_at);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ step: "after_install", return_to: "/distill?into=n1", state_hash: createHash("sha256").update(to.searchParams.get("state")!).digest("hex") });
      expect(await connectionOf(p)).toBeUndefined();
    });

    it("completes when GitHub sends the state back after the install", async () => {
      const p = await person();
      github.accounts.set("c1", noInstall());
      const state = stateIn(await connect(p, "c1", "?return_to=/distill%3Finto%3Dn1"));
      github.accounts.set("c2", withInstall());
      expect(here(await callback(asBrowser(p), { code: "c2", state, installation_id: "71", setup_action: "install" }))).toBe("/distill?into=n1&connected=github");
      expect((await snapshotOf(p)).installations[0]!.repos.map((r) => r.name)).toEqual(["secret"]);
    });

    it.each([
      ["no state", {}],
      ["a state that is not known", { state: "unknown" }],
    ])("starts one more round after an install that returns with %s, and exchanges no code of that return (rule 7)", async (_name, extra) => {
      const p = await person();
      github.accounts.set("c1", noInstall());
      await connect(p, "c1", "?return_to=/distill%3Finto%3Dn1");
      github.accounts.set("c2", withInstall());
      const before = github.exchanges().length;
      const back = here(await callback(asBrowser(p), { code: "c2", installation_id: "71", setup_action: "install", ...extra }));
      expect(github.exchanges()).toHaveLength(before);
      expect(await connectionOf(p)).toBeUndefined();
      const to = new URL(back, BASE);
      expect(to.pathname).toBe("/connections/github/start");
      expect(Object.fromEntries(to.searchParams)).toEqual({ return_to: "/distill?into=n1", step: "after_install" });
      expect((await statesOf(p)).every((r) => r.used_at)).toBe(true);
      // The second round is a normal one, and it keeps the step.
      const round = await get(back, asBrowser(p));
      expect(round.headers.get("location")).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize/);
      expect((await statesOf(p)).find((r) => !r.used_at)).toMatchObject({ step: "after_install" });
      expect(here(await callback(asBrowser(p), { code: "c2", state: stateIn(round) }))).toBe("/distill?into=n1&connected=github");
    });

    it("uses an open install row one time only (rule 7)", async () => {
      const p = await person();
      github.accounts.set("c1", noInstall());
      await connect(p, "c1");
      const got = await Promise.all([1, 2, 3].map(() => callback(asBrowser(p), { code: "c2" })));
      const paths = got.map(here);
      expect(paths.filter((x) => x.startsWith("/connections/github/start"))).toHaveLength(1);
      expect(paths.filter((x) => x === "/distill?connect_error=state")).toHaveLength(2);
    });

    it("ends with connect_error=state when there is no open install row, and does not restart (rule 7)", async () => {
      const p = await person();
      github.accounts.set("c1", withInstall());
      await start(p); // an open row of a normal round is not an install in progress
      expect(here(await callback(asBrowser(p), { code: "c1" }))).toBe("/distill?connect_error=state");
      expect(github.calls).toEqual([]);
      expect(await connectionOf(p)).toBeUndefined();
    });

    it("does not use the open install row of a different person, a different session, or an expired one (rule 7)", async () => {
      const p = await person();
      const thief = await person();
      github.accounts.set("c1", noInstall());
      await connect(p, "c1");
      expect(here(await callback(asBrowser(thief), { code: "x" }))).toBe("/distill?connect_error=state");
      await resetAuthRateLimit();
      const login = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: p.email, password: "testpass" }) });
      const second = { Cookie: login.headers.get("set-cookie").split(";")[0] };
      expect(here(await callback(second, { code: "x" }))).toBe("/distill?connect_error=state");
      expect((await statesOf(p)).filter((r) => !r.used_at)).toHaveLength(1);
      await (await db()).run("UPDATE oauth_states SET expires_at = ? WHERE user_id = ? AND used_at IS NULL", [new Date(Date.now() - 1_000).toISOString(), p.userId]);
      expect(here(await callback(asBrowser(p), { code: "x" }))).toBe("/distill?connect_error=state");
    });

    it("ends with no_installation on a second round with no installation (rule 8)", async () => {
      const p = await person();
      github.accounts.set("c1", noInstall());
      const state = stateIn(await connect(p, "c1", "?return_to=/distill%3Finto%3Dn1"));
      expect(here(await callback(asBrowser(p), { code: "c1", state }))).toBe("/distill?into=n1&connect_error=no_installation");
      expect((await statesOf(p)).every((r) => r.used_at)).toBe(true);
      expect(await connectionOf(p)).toBeUndefined();
    });

    it.each([true, false])("has no loop for a person who never installs (GitHub returns the state after the install: %s)", async (returnsState) => {
      const p = await person();
      github.accounts.set("c1", noInstall());
      // A browser and a GitHub that approve each page and never install.
      let url = "/connections/github/start?return_to=/distill";
      let installPages = 0;
      let hops = 0;
      for (; hops < 20 && !url.startsWith("/distill"); hops++) {
        if (url.startsWith("https://github.com/login/oauth/authorize")) {
          url = `/connections/github/callback?code=c1&state=${new URL(url).searchParams.get("state")}`;
        } else if (url.startsWith("https://github.com/apps/")) {
          installPages++;
          url = `/connections/github/callback?code=c1&setup_action=request${returnsState ? `&state=${new URL(url).searchParams.get("state")}` : ""}`;
        } else url = (await get(url, asBrowser(p))).headers.get("location")!;
      }
      expect(url).toBe("/distill?connect_error=no_installation");
      expect(installPages).toBe(1);
    });

    it("sends a browser with no session to the page, not to JSON (rule 9)", async () => {
      const p = await person();
      const state = stateIn(await start(p));
      for (const headers of [{}, { Cookie: `cnst_session=${"0".repeat(64)}` }, { Cookie: "cnst_session=bad" }, authed(p.apiKey)]) {
        const res = await callback(headers as any, { code: "c1", state });
        expect(here(res)).toBe("/distill?connect_error=session");
        expect(res.headers.get("content-type") ?? "").not.toMatch(/json/);
      }
      expect(github.calls).toEqual([]);
      expect((await statesOf(p))[0]!.used_at).toBeNull();
    });

    it("reports a cancel and a return with no code, and exchanges nothing", async () => {
      const p = await person();
      expect(here(await callback(asBrowser(p), { error: "access_denied", state: stateIn(await start(p)) }))).toBe("/distill?connect_error=denied");
      expect(here(await callback(asBrowser(p), { state: stateIn(await start(p)) }))).toBe("/distill?connect_error=oauth");
      expect(github.calls).toEqual([]);
    });

    it("keeps the connection that exists when a refresh fails", async () => {
      const p = await person();
      github.accounts.set("c1", withInstall());
      await connect(p, "c1");
      const before = await connectionOf(p);
      expect(here(await connect(p, "bad"))).toBe("/distill?connect_error=oauth");
      expect(await connectionOf(p)).toEqual(before);
    });

    it("keeps one row for each person, and a refresh replaces the snapshot and clears the error", async () => {
      const p = await person();
      github.accounts.set("c1", withInstall(1));
      await connect(p, "c1");
      const { markConnectionError } = await import("../src/connections/store.js");
      await markConnectionError(p.userId, "github", "Reconnect GitHub.");
      expect((await jsonAs(p, "/connections")).providers[0].error).toBe("Reconnect GitHub.");
      github.accounts.set("c2", withInstall(2));
      await connect(p, "c2");
      expect(await all("SELECT 1 FROM source_connections WHERE user_id = ?", [p.userId])).toHaveLength(1);
      const row = await connectionOf(p);
      expect(row).toMatchObject({ account_id: "2", account_label: "octo2", status: "active", error: null });
      // The kept token of the last connect, encrypted: the server renews the check with it.
      expect(row!.secret_enc).toMatch(/^enc\.v1\./);
      expect(row!.secret_enc).not.toContain("ghu_c2");
      const { getConnectionSecret } = await import("../src/connections/store.js");
      expect(JSON.parse((await getConnectionSecret(p.userId, "github"))!)).toEqual({ access_token: "ghu_c2" });
      expect((await snapshotOf(p)).installations.map((i) => i.id)).toEqual([72]);
    });
  });

  // ─── the snapshot ─────────────────────────────────────────────────────────

  describe("the snapshot", () => {
    const account = (installations: Installation[]): Account => ({ id: 1, login: "octo", installations });
    const repoPages = (id: number) => github.calls.filter((x) => x.url.includes(`/user/installations/${id}/repositories`)).length;

    it("reads all pages of the repositories, with the token of the person, from api.github.com only", async () => {
      const p = await person();
      github.accounts.set("c1", account([{ id: 7, account: "acme", repos: many(250) }]));
      await connect(p, "c1");
      const s = await snapshotOf(p);
      expect(s.installations[0]!.repos).toHaveLength(250);
      expect(s.truncated).toBe(false);
      expect(repoPages(7)).toBe(3);
      const reads = github.calls.filter((x) => x.method === "GET");
      expect(reads.every((x) => x.auth === "Bearer ghu_c1" && x.url.startsWith("https://api.github.com/"))).toBe(true);
      expect(github.exchanges().every((x) => x.auth === null)).toBe(true);
    });

    it("keeps 20 installations and reports that the list is cut", async () => {
      const p = await person();
      github.accounts.set("c1", account(Array.from({ length: 25 }, (_, i) => ({ id: 100 + i, account: `org${i}`, repos: [repo(i + 1, `org${i}/r`)] }))));
      await connect(p, "c1");
      const s = await snapshotOf(p);
      expect(s.installations).toHaveLength(20);
      expect(s.truncated).toBe(true);
      expect(github.calls.some((x) => /\/user\/installations\/12[0-4]\//.test(x.url))).toBe(false);
    });

    it.each([
      [1_000, 1_000, false],
      [1_001, 1_000, true],
      [1_250, 1_000, true],
    ])("keeps at most 1,000 repositories (%i)", async (n, kept, cut) => {
      const p = await person();
      github.accounts.set("c1", account([{ id: 7, account: "acme", repos: many(n) }]));
      await connect(p, "c1");
      const s = await snapshotOf(p);
      expect(s.installations[0]!.repos).toHaveLength(kept);
      expect(s.truncated).toBe(cut);
      expect(repoPages(7)).toBe(10);
      expect((await jsonAs(p, "/connections/github/repos")).truncated).toBe(cut);
    });

    it("counts the 1,000 repositories over all installations", async () => {
      const p = await person();
      github.accounts.set("c1", account([
        { id: 7, account: "acme", repos: many(650) },
        { id: 8, account: "beta", repos: many(650, 10_000) },
        { id: 9, account: "gamma", repos: many(5, 20_000) },
      ]));
      await connect(p, "c1");
      const s = await snapshotOf(p);
      expect(s.installations.flatMap((i) => i.repos)).toHaveLength(1_000);
      expect(s.truncated).toBe(true);
    });

    it("leaves out a suspended installation, a repository with no read, and a name that GitHub cannot have", async () => {
      const p = await person();
      github.accounts.set("c1", account([
        { id: 7, account: "acme", repos: [repo(1, "acme/ok"), repo(2, "acme/no-read", { permissions: { pull: false } }), repo(3, "acme/x", { name: ".." }), repo(4, "acme/y", { owner: { login: "../user" } }), repo(5, "acme/z", { id: "5; DROP" as any })] },
        { id: 8, account: "beta", suspended: true, repos: [repo(6, "beta/hidden")] },
      ]));
      await connect(p, "c1");
      const s = await snapshotOf(p);
      expect(s.installations.map((i) => [i.id, i.repos.map((r) => `${r.owner}/${r.name}`)])).toEqual([[7, ["acme/ok"]]]);
      expect(Object.keys(s.installations[0]!.repos[0]).sort()).toEqual(["default_branch", "id", "name", "owner", "private"]);
    });

    it("keeps the other installations when one org refuses the token", async () => {
      const p = await person();
      github.accounts.set("c1", account([
        { id: 7, account: "sso", repos: () => json({ message: "Resource protected by organization SAML enforcement" }, 403) },
        { id: 8, account: "acme", repos: [repo(1, "acme/ok")] },
      ]));
      expect(here(await connect(p, "c1"))).toBe("/distill?connected=github");
      expect((await snapshotOf(p)).installations.map((i) => i.id)).toEqual([8]);
    });

    it("stores nothing when the quota of GitHub ends in the middle", async () => {
      const p = await person();
      github.accounts.set("c1", account([
        { id: 7, account: "acme", repos: [repo(1, "acme/ok")] },
        { id: 8, account: "beta", repos: () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }) },
      ]));
      expect(here(await connect(p, "c1"))).toBe("/distill?connect_error=oauth");
      expect(await connectionOf(p)).toBeUndefined();
    });

    it("stores nothing when GitHub redirects the token of the person to a different host", async () => {
      const p = await person();
      github.accounts.set("c1", account([{ id: 7, account: "acme", repos: many(1) }]));
      github.override = (x) => (new URL(x.url).pathname === "/user/installations" ? new Response(null, { status: 302, headers: { location: "https://evil.test/take" } }) : undefined);
      expect(here(await connect(p, "c1"))).toBe("/distill?connect_error=oauth");
      expect(github.calls.some((x) => x.url.includes("evil.test"))).toBe(false);
      expect(await connectionOf(p)).toBeUndefined();
    });

    it("lists the repositories by name, filters them, and gives at most 50 with the total", async () => {
      const p = await person();
      github.accounts.set("c1", account([{ id: 7, account: "acme", repos: [...many(60), repo(900, "Zeta/Public-Site", { private: false })] }]));
      await connect(p, "c1");
      const list = await jsonAs(p, "/connections/github/repos");
      expect(list.repos).toHaveLength(50);
      expect(list).toMatchObject({ total: 61, truncated: false });
      expect(list.repos[0]).toEqual({ full_name: "acme/r00001", private: true, default_branch: "main" });
      expect(await jsonAs(p, "/connections/github/repos?q=zeta%2FPUBLIC")).toEqual({ repos: [{ full_name: "Zeta/Public-Site", private: false, default_branch: "main" }], total: 1, truncated: false });
      expect(await jsonAs(p, "/connections/github/repos?q=.*")).toMatchObject({ repos: [], total: 0 });
    });
  });

  // ─── the access table (section 8.3) ───────────────────────────────────────

  describe("access", () => {
    let owner: Person;
    let nestId = "";
    const NAME = "acme/top-secret-plan";

    beforeAll(async () => {
      owner = await person("owner");
      nestId = (await jsonRequest(app, "POST", "/onboarding/nest", {}, owner.apiKey)).data.nest.id;
    });
    beforeEach(async () => {
      await resetAuthRateLimit();
      const { saveConnection } = await import("../src/connections/store.js");
      await saveConnection(owner.userId, "github", { accountId: "1", accountLabel: "octo-label", data: { installations: [{ id: 7, account: "acme", repos: [{ id: 1, owner: "acme", name: "top-secret-plan", private: true, default_branch: "main" }] }], truncated: false } });
    });

    /** The status and the text of each of the four routes. DELETE is the last one. */
    async function routes(headers: Record<string, string>) {
      const one = async (method: string, path: string) => {
        const res = (await app.request(path, { method, headers })) as Response;
        return { status: res.status, text: await res.text(), location: res.headers.get("location") };
      };
      const list = await one("GET", "/connections");
      const begin = await one("GET", "/connections/github/start");
      const repos = await one("GET", "/connections/github/repos");
      const remove = await one("DELETE", "/connections/github");
      return { list, begin, repos, remove };
    }
    const refuses = async (r: Awaited<ReturnType<typeof routes>>, status: number) => {
      expect([r.begin.status, r.repos.status, r.remove.status]).toEqual([status, status, status]);
      expect(await connectionOf(owner)).toBeDefined();
      for (const x of Object.values(r)) expect(x.text).not.toMatch(/top-secret-plan|octo-label/);
      expect(github.calls).toEqual([]);
    };

    it("a person in a browser session can list, connect, see the repositories and disconnect", async () => {
      const r = await routes(asBrowser(owner));
      expect(JSON.parse(r.list.text).providers).toEqual([
        { id: "github", enabled: true, connected: true, account_label: "octo-label", verified_at: expect.any(String), stale: false, error: null, manage_url: "https://github.com/apps/nest-distill/installations/new" },
        // No GOOGLE_DRIVE_CLIENT_ID or GOOGLE_DRIVE_CLIENT_SECRET in this suite.
        { id: "google", enabled: false, connected: false, account_label: null, verified_at: null, stale: false, error: null, manage_url: null },
      ]);
      expect(r.begin.status).toBe(302);
      expect(r.begin.location).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize/);
      expect(JSON.parse(r.repos.text).repos.map((x: any) => x.full_name)).toEqual([NAME]);
      expect(r.remove.status).toBe(200);
      expect(await connectionOf(owner)).toBeUndefined();
    });

    it("a personal read-write key can list, see the repositories and disconnect, and cannot connect", async () => {
      const states = (await statesOf(owner)).length;
      const r = await routes(authed(owner.apiKey));
      expect(JSON.parse(r.list.text).providers[0]).toMatchObject({ enabled: true, connected: true, account_label: "octo-label" });
      expect(r.begin.status).toBe(403);
      expect(JSON.parse(r.begin.text).error).toMatch(/browser/i);
      expect(r.repos.status).toBe(200);
      expect(r.remove.status).toBe(200);
      expect(await connectionOf(owner)).toBeUndefined();
      expect(await statesOf(owner)).toHaveLength(states);
    });

    it("a person can disconnect when the app is off now, and a second disconnect gives 404", async () => {
      delete process.env.GITHUB_APP_ID;
      expect((await app.request("/connections/github", { method: "DELETE", headers: asBrowser(owner) })).status).toBe(200);
      expect((await app.request("/connections/github", { method: "DELETE", headers: asBrowser(owner) })).status).toBe(404);
    });

    it("an MCP OAuth grant has no connection route (the grant is for MCP only)", async () => {
      process.env.MCP_OAUTH_ENABLED = "true";
      try {
        const { issueTokens, upsertClient } = await import("../src/auth/oauth-store.js");
        await upsertClient({ client_id: "c", client_name: "Claude", redirect_uris: ["https://claude.ai/cb"], kind: "dcr" });
        const t = await issueTokens({ userId: owner.userId, clientId: "c", clientName: "Claude", scope: "nests:read nests:write", resource: `${BASE}/mcp`, withRefresh: false });
        const r = await routes(authed(t.accessToken));
        expect(r.list.status).toBe(401);
        await refuses(r, 401);
      } finally {
        delete process.env.MCP_OAUTH_ENABLED;
      }
    });

    it.each(["read", "write"])("a nest-scoped %s key is refused on each route", async (capability) => {
      const k = await jsonRequest(app, "POST", "/auth/keys", { label: `k-${capability}`, nest_id: nestId, capability }, owner.apiKey);
      const r = await routes(authed(k.data.api_key));
      expect(r.list.status).toBe(403);
      await refuses(r, 403);
    });

    it("a read-only personal key is refused on start, on the repositories and on disconnect", async () => {
      // The key route makes no such key now. A row in the database can hold one.
      const k = await jsonRequest(app, "POST", "/auth/keys", { label: "ro" }, owner.apiKey);
      await (await db()).run("UPDATE api_keys SET capability = 'read' WHERE id = ?", [k.data.id]);
      const r = await routes(authed(k.data.api_key));
      expect([r.begin.status, r.repos.status, r.remove.status]).toEqual([403, 403, 403]);
      expect(JSON.parse(r.list.text).providers[0].enabled).toBe(false);
      for (const x of Object.values(r)) expect(x.text).not.toContain("top-secret-plan");
      expect(await connectionOf(owner)).toBeDefined();
    });

    it("a named system key sees no connection and is refused on the other routes", async () => {
      const sys = await jsonRequest(app, "POST", "/systems", { name: "Sync bot", capability: "write", nest_ids: [nestId] }, owner.apiKey);
      const r = await routes(authed(sys.data.api_key));
      if (r.list.status === 200) expect(JSON.parse(r.list.text).providers[0]).toMatchObject({ enabled: false, connected: false, account_label: null, manage_url: null });
      else expect(r.list.status).toBe(403);
      await refuses(r, 403);
    });

    it("a caller with no credential is refused on each route", async () => {
      const r = await routes({});
      expect(r.list.status).toBe(401);
      await refuses(r, 401);
    });

    it("a connection gives a different person nothing", async () => {
      const other = await person("other");
      const list = await jsonAs(other, "/connections");
      expect(list.providers[0]).toMatchObject({ enabled: true, connected: false, account_label: null, verified_at: null, stale: false });
      expect((await get("/connections/github/repos", asBrowser(other))).status).toBe(404);
      expect((await app.request("/connections/github", { method: "DELETE", headers: asBrowser(other) })).status).toBe(404);
      expect(await connectionOf(owner)).toBeDefined();
    });

    it("reports a check that is too old", async () => {
      await (await db()).run("UPDATE source_connections SET verified_at = ? WHERE user_id = ?", [new Date(Date.now() - 25 * 3_600_000).toISOString(), owner.userId]);
      expect((await jsonAs(owner, "/connections")).providers[0]).toMatchObject({ connected: true, stale: true });
    });

    it("the removal of a user by an admin deletes the connection of that user only", async () => {
      const root = { Cookie: await rootCookie() };
      const leaver = await person("leaver");
      github.accounts.set("c1", { id: 9, login: "leaver", installations: [{ id: 7, account: "acme", repos: many(1) }] });
      await connect(leaver, "c1");
      expect(await connectionOf(leaver)).toBeDefined();
      const state = stateIn(await start(leaver));
      const r = await app.request(`/auth/users/${leaver.userId}`, { method: "DELETE", headers: root });
      expect(r.status, await r.text()).toBe(200);
      expect(await connectionOf(leaver)).toBeUndefined();
      expect(await connectionOf(owner)).toBeDefined();
      // The browser of the removed user cannot finish a round that it started.
      expect(here(await callback(asBrowser(leaver), { code: "c1", state }))).toBe("/distill?connect_error=session");
      expect(await connectionOf(leaver)).toBeUndefined();
    });

    it("A2 the removal of a user by an admin deletes their distill schedules and each of their connections, also one with a kept token", async () => {
      const root = { Cookie: await rootCookie() };
      const leaver = await person("leaver");
      github.accounts.set("c2", { id: 10, login: "leaver2", installations: [{ id: 7, account: "acme", repos: many(1) }] });
      github.override = (x) => (x.url.includes("access_token") ? json({ access_token: "ghu_c2", refresh_token: "ghr_kept-refresh-A2", token_type: "bearer" }) : undefined);
      await connect(leaver, "c2");
      const { saveConnection } = await import("../src/connections/store.js");
      await saveConnection(leaver.userId, "google", { accountId: "perm-1", accountLabel: "leaver@gmail.test", data: {}, secret: "1//google-refresh-A2" });
      const rows = () => all("SELECT provider, secret_enc FROM source_connections WHERE user_id = ? ORDER BY provider", [leaver.userId]);
      expect((await rows()).map((r) => [r.provider, typeof r.secret_enc])).toEqual([["github", "string"], ["google", "string"]]);
      // A person who owns a nest cannot be removed: the leaver edits the nest of the owner.
      const shared = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: leaver.email, permission: "write" }, owner.apiKey);
      expect(shared.status, JSON.stringify(shared.data)).toBeLessThan(300);
      const now = new Date().toISOString();
      const addSchedule = (id: string, userId: string, nest: string) =>
        db().then((d) =>
          d.run("INSERT INTO distill_schedules (id, user_id, nest_id, name, source_json, every_minutes, created_at, updated_at) VALUES (?, ?, ?, 'Notes', ?, 60, ?, ?)", [id, userId, nest, JSON.stringify({ kind: "site", url: "https://acme.test/" }), now, now]),
        );
      await addSchedule("dsch_leaver_a2", leaver.userId, nestId);
      await addSchedule("dsch_owner_a2", owner.userId, nestId);

      const r = await app.request(`/auth/users/${leaver.userId}`, { method: "DELETE", headers: root });
      expect(r.status, await r.text()).toBe(200);
      expect(await rows()).toEqual([]);
      expect(await all("SELECT id FROM distill_schedules WHERE user_id = ?", [leaver.userId])).toEqual([]);
      // The rows of other people stay.
      expect(await all("SELECT id FROM distill_schedules WHERE id = 'dsch_owner_a2'")).toHaveLength(1);
      expect(await connectionOf(owner)).toBeDefined();
      await (await db()).run("DELETE FROM distill_schedules WHERE id = 'dsch_owner_a2'", []);
    });
  });

  // ─── secrets ──────────────────────────────────────────────────────────────

  describe("secrets", () => {
    const logged: string[] = [];
    beforeEach(() => {
      logged.length = 0;
      for (const m of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
      }
    });
    afterEach(() => vi.restoreAllMocks());

    const CODE = "oauth-code-5f3e";
    const TOKEN = `ghu_${CODE}`;
    const KEY_LINE = SETTINGS.GITHUB_APP_PRIVATE_KEY!.split("\n")[5]!;
    const SECRETS = () => [CODE, TOKEN, SETTINGS.GITHUB_APP_CLIENT_SECRET!, KEY_LINE];
    const textOf = async (res: Response) => `${res.status} ${JSON.stringify([...res.headers])} ${await res.text()}`;
    const clean = (texts: string[]) => {
      for (const s of SECRETS()) for (const t of texts) expect(t.includes(s), `${s} in: ${t.slice(0, 300)}`).toBe(false);
    };

    it("are in no response, no log line and no database row of a connect", async () => {
      const p = await person();
      github.accounts.set(CODE, { id: 1, login: "octo", installations: [{ id: 7, account: "acme", repos: many(2) }] });
      const out = [await textOf(await connect(p, CODE))];
      for (const path of ["/connections", "/connections/github/repos"]) out.push(await textOf(await get(path, asBrowser(p))));
      expect(await connectionOf(p)).toBeDefined();
      clean(out);
      clean(logged);
      if (testDbDriver() === "sqlite") {
        const tables = (await all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => t.name as string);
        for (const t of tables) clean([JSON.stringify(await all(`SELECT * FROM "${t}"`).catch(() => []))]);
      }
    });

    it("A3 the kept GitHub token (the plain refresh token and its secret_enc text) is in no answer of /connections, /connections/github/repos or the callback", async () => {
      const p = await person();
      const REFRESH = "ghr_kept-refresh-token-A3";
      github.accounts.set(CODE, { id: 1, login: "octo", installations: [{ id: 7, account: "acme", repos: many(2) }] });
      github.override = (x) => (x.url.includes("access_token") ? json({ access_token: TOKEN, refresh_token: REFRESH, token_type: "bearer", expires_in: 28800 }) : undefined);
      const cb = await connect(p, CODE);
      expect(here(cb)).toMatch(/^\/distill\?connected=github/);
      const row = (await connectionOf(p))!;
      expect(row.secret_enc).toEqual(expect.any(String));
      expect(row.secret_enc).not.toContain(REFRESH);
      const out = [await textOf(cb)];
      for (const path of ["/connections", "/connections/github/repos"]) {
        for (const headers of [asBrowser(p), authed(p.apiKey)]) {
          const res = await get(path, headers);
          expect(res.status, path).toBe(200);
          out.push(await textOf(res));
        }
      }
      for (const t of out) {
        expect(t).not.toContain(REFRESH);
        expect(t).not.toContain(row.secret_enc);
      }
      clean(out);
      for (const line of logged) expect(line).not.toContain(REFRESH);
    });

    it.each<[string, (x: Call) => Response | undefined]>([
      ["the code exchange fails and repeats the request", (x) => (x.url.includes("access_token") ? json({ error: "bad", echo: x.body, access_token: "" }, 400) : undefined)],
      ["the code exchange answers with text", (x) => (x.url.includes("access_token") ? new Response(`oops ${TOKEN} ${CODE}`, { status: 200 }) : undefined)],
      ["the code exchange throws", (x) => { if (x.url.includes("access_token")) throw new Error("socket closed"); return undefined; }],
      ["GitHub refuses the token and repeats it", (x) => (x.url.endsWith("/user") ? json({ message: `Bad credentials ${TOKEN}` }, 401) : undefined)],
      ["GitHub answers with text that holds the token", (x) => (x.url.endsWith("/user") ? new Response(`<html>${TOKEN}</html>`) : undefined)],
      ["GitHub answers with null", (x) => (x.url.endsWith("/user") ? json(null) : undefined)],
      ["the list of installations fails", (x) => (x.url.includes("/user/installations") ? json({ message: TOKEN }, 500) : undefined)],
    ])("are in no response and no log line when %s", async (_name, override) => {
      const p = await person();
      github.accounts.set(CODE, { id: 1, login: "octo", installations: [{ id: 7, account: "acme", repos: many(2) }] });
      github.override = override;
      const res = await connect(p, CODE);
      expect(here(res)).toBe("/distill?connect_error=oauth");
      expect(await connectionOf(p)).toBeUndefined();
      clean([await textOf(res)]);
      clean(logged);
      expect(logged.join("\n")).toMatch(/connect failed/);
    });

    it("are not in the admin settings answer, and are not plain text in the database", async () => {
      const headers = { Cookie: await rootCookie(), "Content-Type": "application/json" };
      const patch = await app.request("/admin/settings", { method: "PATCH", headers, body: JSON.stringify({ github_app_client_secret: SETTINGS.GITHUB_APP_CLIENT_SECRET, github_app_private_key: SETTINGS.GITHUB_APP_PRIVATE_KEY }) });
      expect(patch.status).toBe(200);
      const read = await get("/admin/settings", headers);
      const body = await read.clone().json();
      expect(JSON.stringify(body)).toMatch(/"github_app_client_secret_set":true/);
      expect(JSON.stringify(body)).toMatch(/"github_app_private_key_set":true/);
      clean([await textOf(patch), await textOf(read)]);
      clean(logged);
      if (testDbDriver() === "sqlite") {
        for (const t of (await all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((x) => x.name as string)) clean([JSON.stringify(await all(`SELECT * FROM "${t}"`).catch(() => []))]);
      }
    });

    it("has an admin form that refuses a value that is not safe in a URL or a JWT", async () => {
      const headers = { Cookie: await rootCookie(), "Content-Type": "application/json" };
      for (const bad of [{ github_app_id: "12/../x" }, { github_app_slug: "../evil" }, { github_app_client_id: "a b" }, { github_app_client_secret: "a b" }, { github_app_private_key: "not a key" }]) {
        const r = await app.request("/admin/settings", { method: "PATCH", headers, body: JSON.stringify(bad) });
        expect(r.status, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
      }
      expect(process.env.GITHUB_APP_SLUG).toBe("nest-distill");
    });
  });
});

// ─── open mode ──────────────────────────────────────────────────────────────

describe("connections in OPEN mode", () => {
  beforeAll(async () => {
    env = setupTestEnv();
    applySettings();
    app = await createTestApp("open");
  });
  afterAll(async () => {
    await env.cleanup();
  });

  it("gives the anonymous caller no connection, no start, no repositories and no disconnect", async () => {
    const list = (await (await get("/connections")).json()) as any;
    expect(list.providers[0]).toMatchObject({ enabled: false, connected: false, account_label: null, manage_url: null });
    const begin = await get("/connections/github/start");
    expect(begin.status).toBe(403);
    expect(((await begin.json()) as any).error).toMatch(/browser/);
    expect((await get("/connections/github/repos")).status).toBe(403);
    expect((await app.request("/connections/github", { method: "DELETE" })).status).toBe(403);
    expect(await all("SELECT 1 FROM oauth_states")).toEqual([]);
  });

  it("refuses a distill of the anonymous caller, as now", async () => {
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Open nest" });
    const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nest.data.id ?? nest.data.nest?.id, source: { kind: "site", url: "https://acme.test/" } });
    expect(r.status).toBe(403);
    expect(github.calls).toEqual([]);
  });

  it("sends the return of GitHub to the page when there is no session", async () => {
    expect(here(await callback({}, { code: "c1", state: "x" }))).toBe("/distill?connect_error=session");
    expect(github.calls).toEqual([]);
  });
});
