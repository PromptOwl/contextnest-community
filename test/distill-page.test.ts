/**
 * The acceptance tests of the Distill page with the GitHub connection. Each
 * row DP-01 … DP-16 of the plan (docs/plans/distill-page-github-connect.md,
 * section 11) is one test with the same id.
 *
 * The app is real. GitHub is a fake behind guardedFetch. The model is a fake
 * behind createTurn. The fake GitHub answers as GitHub does: a private
 * repository is 404 for each caller with no token for that repository.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, verify } from "crypto";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { authed, createTestApp, jsonRequest, registerUser, resetAuthRateLimit, settleSeals, setupTestEnv } from "./helpers";

// ─── the fake GitHub ────────────────────────────────────────────────────────

const COMMIT = "c".repeat(40);
const shaOf = (path: string) => createHash("sha1").update(path).digest("hex");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

interface Call {
  method: string;
  url: string;
  host: string;
  auth: string | null;
  body: any;
}
interface Repository {
  id: number;
  private: boolean;
  description?: string;
  files: Record<string, string>;
  /** The installation that covers the repository. */
  installation?: number;
}

const github = {
  calls: [] as Call[],
  repos: new Map<string, Repository>(),
  installations: new Set<number>(),
  /** What each person can read: the code of the connect → installation → repositories. */
  people: new Map<string, { id: number; login: string; installations: Record<number, Array<string | { name: string; pull: boolean }>> }>(),
  override: null as null | ((call: Call) => Response | Promise<Response> | undefined),
  /** Codes whose exchange also gives a refresh token (an app whose user tokens expire). */
  rotating: new Set<string>(),
  /** The refresh tokens that GitHub accepts now → the code of the person. Each use gives a new one. */
  refreshTokens: new Map<string, string>(),
  rotations: 0,
  reset() {
    this.calls = [];
    this.repos.clear();
    this.installations.clear();
    this.people.clear();
    this.override = null;
    this.rotating.clear();
    this.refreshTokens.clear();
    this.rotations = 0;
  },
  /** A new refresh token for the person of `code`. */
  rotate(code: string): string {
    const next = `ghr_${code}_${++github.rotations}`;
    github.refreshTokens.set(next, code);
    return next;
  },
  refreshes: () => github.calls.filter((x) => x.url === "https://github.com/login/oauth/access_token" && x.body?.grant_type === "refresh_token"),
  /** The calls that a distill makes, with no call of a connect. */
  hosts: () => [...new Set(github.calls.map((x) => x.host))].sort(),
  exchanges: () => github.calls.filter((x) => x.url === "https://github.com/login/oauth/access_token"),
  mints: () => github.calls.filter((x) => x.url.includes("/access_tokens")),

  async fetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input));
    const call: Call = { method: init.method ?? "GET", url: url.toString(), host: url.host, auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null };
    github.calls.push(call);
    return (await github.override?.(call)) ?? github.answer(call, url);
  },

  answer(call: Call, url: URL): Response {
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    const notFound = () => json({ message: "Not Found" }, 404);
    if (call.url === "https://github.com/login/oauth/access_token") {
      // As GitHub: a refused grant is a 200 with an `error`.
      if (call.body.grant_type === "refresh_token") {
        const code = github.refreshTokens.get(call.body.refresh_token);
        if (!code) return json({ error: "bad_refresh_token" });
        github.refreshTokens.delete(call.body.refresh_token);
        return json({ access_token: `ghu_${code}`, refresh_token: github.rotate(code), expires_in: 28800 });
      }
      if (!github.people.has(call.body.code)) return json({ error: "bad_verification_code" });
      if (!github.rotating.has(call.body.code)) return json({ access_token: `ghu_${call.body.code}` });
      return json({ access_token: `ghu_${call.body.code}`, refresh_token: github.rotate(call.body.code), expires_in: 28800 });
    }
    const readable = (name: string) => {
      const r = github.repos.get(name);
      return r && (!r.private || call.auth === `Bearer ghs_${r.id}`) ? r : null;
    };
    if (url.host === "raw.githubusercontent.com") {
      const [, owner, name, commit, ...path] = url.pathname.split("/").map(decodeURIComponent);
      const text = call.auth === null && commit === COMMIT && !github.repos.get(`${owner}/${name}`)?.private ? github.repos.get(`${owner}/${name}`)?.files[path.join("/")] : undefined;
      return text === undefined ? notFound() : new Response(text);
    }
    if (url.host !== "api.github.com") return new Response("<html><title>Acme</title><body><h1>Acme</h1><p>" + "Acme makes blue widgets for bakeries. ".repeat(10) + "</p></body></html>", { headers: { "content-type": "text/html" } });

    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (mint) return call.method === "POST" && github.installations.has(Number(mint[1])) ? json({ token: `ghs_${call.body.repository_ids[0]}` }, 201) : notFound();

    const person = github.people.get(/^Bearer ghu_(.+)$/.exec(call.auth ?? "")?.[1] ?? "");
    if (url.pathname.startsWith("/user")) {
      if (!person) return json({ message: "Bad credentials" }, 401);
      if (url.pathname === "/user") return json({ id: person.id, login: person.login });
      const ids = Object.keys(person.installations).map(Number);
      if (url.pathname === "/user/installations") return json({ total_count: ids.length, installations: ids.map((id) => ({ id, account: { login: "acme" } })) });
      const list = person.installations[Number(/^\/user\/installations\/(\d+)\/repositories$/.exec(url.pathname)?.[1])];
      if (!list) return notFound();
      const rows = list.map((x) => (typeof x === "string" ? { name: x, pull: true } : x)).map((x) => ({
        id: github.repos.get(x.name)!.id, name: x.name.split("/")[1], owner: { login: x.name.split("/")[0] }, private: github.repos.get(x.name)!.private, default_branch: "main", permissions: { pull: x.pull },
      }));
      return json({ total_count: rows.length, repositories: rows });
    }

    const at = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
    const r = at && readable(decodeURIComponent(at[1]!));
    if (!at || !r) return notFound();
    const rest = at[2] ?? "";
    if (!rest) return json({ id: r.id, full_name: at[1], private: r.private, default_branch: "main", description: r.description ?? null });
    if (rest === "/commits/main") return new Response(COMMIT);
    if (rest === `/git/trees/${COMMIT}`) return json({ tree: Object.entries(r.files).map(([path, text]) => ({ path, type: "blob", sha: shaOf(path), size: text.length })) });
    const path = Object.keys(r.files).find((p) => rest === `/git/blobs/${shaOf(p)}`);
    return path ? new Response(r.files[path]!) : notFound();
  },
};

// ─── the fake model ─────────────────────────────────────────────────────────

const model = {
  requests: [] as any[],
  /** The key of each model call: the distill must never use PromptOwl's. */
  keys: [] as Array<{ apiKey: string; baseUrl: string | null }>,
  /** Text that the model repeats in a title, in a tag and in a body. */
  echo: "",
  run: 0,
  input: () => JSON.stringify(model.requests),
};

// ─── the app ────────────────────────────────────────────────────────────────

const BASE = "https://nest.distill.test";
const SETTINGS: Record<string, string> = {
  GITHUB_APP_ID: "4242",
  GITHUB_APP_SLUG: "nest-distill",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret-0123456789",
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
/** PromptOwl's key: always present here, so each run shows that the distill does not use it. */
const GATEWAY = { baseUrl: "https://gateway.promptowl.test", key: "po-key", defaultModel: "default-claude/claude-sonnet-5" };
/** The server's own model gateway (Server settings), on a plan with no byok. */
const OWN_GATEWAY = { ANTHROPIC_API_KEY: "sk-own-gateway", ANTHROPIC_BASE_URL: "https://llm.own.test" };
const options: { gateway: typeof GATEWAY | null; licenseOverrides: Record<string, unknown> } = { gateway: GATEWAY, licenseOverrides: {} };
/** A model key of the shell of the developer must not give the server a model. */
const MODEL_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"];
const shellKeys = Object.fromEntries(MODEL_KEYS.map((k) => [k, process.env[k]]));

type Person = Awaited<ReturnType<typeof registerUser>> & { nestId: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let people = 0;

beforeAll(async () => {
  vi.doMock("../src/metacognition/net.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/net.js")>("../src/metacognition/net.js")),
    guardedFetch: () => github.fetch,
  }));
  vi.doMock("../src/metacognition/model.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/model.js")>("../src/metacognition/model.js")),
    createTurn: async (params: any) => {
      model.requests.push(JSON.parse(JSON.stringify(params.request)));
      model.keys.push({ apiKey: params.credential.apiKey, baseUrl: params.credential.baseUrl });
      const reply = /PASS 2 of 2/.test(params.request.system)
        ? {
            nodes: [
              { title: `Widgets overview ${++model.run}`, type: "overview", tags: ["widgets"], body: "Acme makes widgets. See [[Parts]]." },
              { title: `Parts ${model.run} ${model.echo}`, type: "component", tags: ["parts", model.echo], body: `The parts use ${model.echo} for access.` },
            ],
          }
        : { notes: [{ type: "overview", title: "Acme", facts: ["Acme makes widgets"], source: "README.md" }] };
      return { content: [{ type: "text", text: JSON.stringify(reply) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    },
  }));
  env = setupTestEnv();
  for (const k of MODEL_KEYS) delete process.env[k];
  Object.assign(process.env, SETTINGS, { PUBLIC_BASE_URL: BASE });
  app = await createTestApp("key", options);
});
afterAll(async () => {
  await settle();
  await settleSeals();
  vi.doUnmock("../src/metacognition/net.js");
  vi.doUnmock("../src/metacognition/model.js");
  for (const k of [...Object.keys(SETTINGS), ...MODEL_KEYS, "PUBLIC_BASE_URL", "MCP_OAUTH_ENABLED"]) delete process.env[k];
  for (const [k, v] of Object.entries(shellKeys)) if (v !== undefined) process.env[k] = v;
  await env.cleanup();
});
beforeEach(() => {
  github.reset();
  Object.assign(model, { requests: [], keys: [], echo: "" });
  Object.assign(process.env, SETTINGS, OWN_GATEWAY, { PUBLIC_BASE_URL: BASE });
  options.gateway = GATEWAY;
  options.licenseOverrides = {};
});
afterEach(async () => {
  await settle();
  vi.restoreAllMocks();
});

async function settle() {
  const { settleDistills } = await import("../src/distill/service.js");
  await settleDistills();
}
const all = async (sql: string, params: unknown[] = []) => (await (await import("../src/db/client.js")).getDb().all(sql, params as any)) as Array<Record<string, any>>;
const run = async (sql: string, params: unknown[]) => (await import("../src/db/client.js")).getDb().run(sql, params as any);

/** A new person with an own nest. Each case has one, so no limit of a person is shared. */
async function person(): Promise<Person> {
  await resetAuthRateLimit();
  const p = await registerUser(app, `p${++people}@distill-page.test`);
  return { ...p, nestId: (await jsonRequest(app, "POST", "/onboarding/nest", {}, p.apiKey)).data.nest.id };
}
async function browser(p: { cookie: string }, method: string, path: string, body?: unknown): Promise<{ status: number; data: any; location: string | null }> {
  const res = (await app.request(path, { method, headers: { Cookie: p.cookie, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })) as Response;
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* a redirect has no JSON */ }
  return { status: res.status, data, location: res.headers.get("location") };
}
const stateIn = (location: string | null) => new URL(location!).searchParams.get("state")!;
const begin = (p: Person) => browser(p, "GET", `/connections/github/start?return_to=${encodeURIComponent(`/distill?into=${p.nestId}`)}`);
const back = (p: { cookie: string }, params: Record<string, string>) => browser(p, "GET", `/connections/github/callback?${new URLSearchParams(params)}`);
async function connect(p: Person, code: string) {
  const r = await back(p, { code, state: stateIn((await begin(p)).location) });
  expect(r.location).toBe(`/distill?into=${p.nestId}&connected=github`);
}
const connectionOf = async (p: Person) => (await all("SELECT * FROM source_connections WHERE user_id = ?", [p.userId]))[0];
/** What the server keeps to renew the check (decrypted). */
const keptOf = async (p: Person) => JSON.parse((await (await import("../src/connections/store.js")).getConnectionSecret(p.userId, "github"))!);
/** The last check is 25 hours old. */
const ageCheck = (p: Person) => run("UPDATE source_connections SET verified_at = ? WHERE user_id = ?", [new Date(Date.now() - 25 * 3_600_000).toISOString(), p.userId]);
/** A connection made before the server kept a token: it cannot renew. */
const noKeptToken = (p: Person) => run("UPDATE source_connections SET secret_enc = NULL WHERE user_id = ?", [p.userId]);
const provider = async (p: Person) => (await browser(p, "GET", "/connections")).data.providers[0];
const repoNames = async (p: Person) => ((await browser(p, "GET", "/connections/github/repos")).data.repos as any[]).map((r) => r.full_name);
const distill = (p: Person, repo: string, nestId = p.nestId) => browser(p, "POST", "/distill/jobs", { nest_id: nestId, source: { kind: "github", repo } });
/** Waits for the job of a start that was accepted, and reads it. */
async function finish(p: Person, started: { status: number; data: any }) {
  expect(started.status, JSON.stringify(started.data)).toBe(202);
  await settle();
  return (await browser(p, "GET", `/distill/jobs/${started.data.job.id}`)).data.job;
}
const jobsOf = (p: Person) => all("SELECT * FROM distill_jobs WHERE user_id = ?", [p.userId]);
/** The documents of the nest, less the ontology that the server writes. */
async function drafts(p: Person): Promise<any[]> {
  await settleSeals();
  const r = await browser(p, "GET", `/nests/${p.nestId}/nodes`);
  return (r.data.nodes ?? r.data).filter((n: any) => !/ontology/i.test(n.title ?? n.frontmatter?.title));
}
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? filesUnder(join(dir, f)) : [join(dir, f)]));
}

const FILES = { "README.md": "# Widgets\nAcme makes blue widgets for bakeries.", "package.json": '{"name":"widgets"}', "src/index.ts": "export const widgets = 1;" };
const PRIVATE = "acme/secret";
/** A private repository that the app is installed on, and a person who can read it. */
function privateRepo(code: string, files: Record<string, string> = FILES, installation = 70) {
  github.repos.set(PRIVATE, { id: 555, private: true, description: "Private widgets.", files, installation });
  github.installations.add(installation);
  github.people.set(code, { id: 1, login: "octo", installations: { [installation]: [PRIVATE] } });
}
const publicRepo = () => github.repos.set("acme/widgets", { id: 600, private: false, description: "Public widgets.", files: FILES });

// ─── the acceptance examples ────────────────────────────────────────────────

describe("the Distill page", () => {
  it("DP-01 a person with no connection distills a public repository, and drafts appear in the nest", async () => {
    const p = await person();
    publicRepo();
    const job = await finish(p, await distill(p, "acme/widgets"));
    expect(job).toMatchObject({ status: "done", phase: "done", source_kind: "github", url: "https://github.com/acme/widgets", error: null, error_code: null });
    const docs = await drafts(p);
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.status === "draft")).toBe(true);
    expect(job.nodes.map((n: any) => n.id).sort()).toEqual(docs.map((d) => d.id).sort());
    // An anonymous read: no token, no mint, and the model read the README and the file.
    expect(github.calls.every((x) => x.auth === null && x.method === "GET")).toBe(true);
    expect(github.hosts()).toEqual(["api.github.com", "raw.githubusercontent.com"]);
    expect(model.input()).toContain("Acme makes blue widgets for bakeries.");
    expect(model.input()).toContain(`acme/widgets@${COMMIT}:src/index.ts`);
    expect(await connectionOf(p)).toBeUndefined();
  });

  it("DP-02 a person with no connection distills a private repository: the error has the code github_repo_not_found, and the page can offer Connect", async () => {
    const p = await person();
    github.repos.set(PRIVATE, { id: 555, private: true, files: FILES });
    const job = await finish(p, await distill(p, PRIVATE));
    expect(job).toMatchObject({ status: "failed", error_code: "github_repo_not_found" });
    expect(job.error).toMatch(/connect GitHub/i);
    expect(await provider(p)).toMatchObject({ id: "github", enabled: true, connected: false });
    expect(github.calls.every((x) => x.auth === null)).toBe(true);
    expect(github.mints()).toEqual([]);
    expect(model.requests).toEqual([]);
    expect(await drafts(p)).toEqual([]);
  });

  it("DP-03 the app is not installed and the person connects: GitHub shows the install page, and after the return the repositories show", async () => {
    const p = await person();
    privateRepo("after");
    github.people.set("before", { id: 1, login: "octo", installations: {} });
    const first = await back(p, { code: "before", state: stateIn((await begin(p)).location) });
    expect(first.status).toBe(302);
    expect(first.location).toMatch(/^https:\/\/github\.com\/apps\/nest-distill\/installations\/new\?state=/);
    expect(await connectionOf(p)).toBeUndefined();
    const second = await back(p, { code: "after", state: stateIn(first.location), installation_id: "70", setup_action: "install" });
    expect(second.location).toBe(`/distill?into=${p.nestId}&connected=github`);
    expect(await provider(p)).toMatchObject({ connected: true, account_label: "octo", stale: false, error: null });
    expect(await repoNames(p)).toEqual([PRIVATE]);
    expect(await connectionOf(p)).toMatchObject({ provider: "github", account_id: "1", status: "active" });
    // The token is kept to renew the check, encrypted.
    expect((await connectionOf(p))!.secret_enc).toMatch(/^enc\.v1\./);
    expect((await connectionOf(p))!.secret_enc).not.toContain("ghu_after");
    expect(await keptOf(p)).toEqual({ access_token: "ghu_after" });
  });

  it("DP-04 an org admin installed the app and a member connects: no install page shows, and only the repositories that the member can read show", async () => {
    const admin = await person();
    const member = await person();
    privateRepo("admin");
    github.repos.set("acme/payroll", { id: 556, private: true, files: FILES, installation: 70 });
    github.repos.set("acme/listed", { id: 557, private: true, files: FILES, installation: 70 });
    github.people.get("admin")!.installations[70] = [PRIVATE, "acme/payroll", "acme/listed"];
    github.people.set("member", { id: 2, login: "mel", installations: { 70: [PRIVATE, { name: "acme/listed", pull: false }] } });
    await connect(admin, "admin");
    expect(await repoNames(admin)).toEqual(["acme/listed", "acme/payroll", PRIVATE]);

    const r = await back(member, { code: "member", state: stateIn((await begin(member)).location) });
    expect(r.location).toBe(`/distill?into=${member.nestId}&connected=github`);
    expect(await repoNames(member)).toEqual([PRIVATE]);
    expect((await connectionOf(member))!.data_json).not.toMatch(/payroll|listed/);
    // The connection of the admin gives the member no read.
    const job = await finish(member, await distill(member, "acme/payroll"));
    expect(job.error_code).toBe("github_repo_not_found");
    expect(github.mints()).toEqual([]);
  });

  it("DP-05 a callback URL carries a foreign installation_id: the id is ignored and nothing from it is stored", async () => {
    const p = await person();
    privateRepo("c1");
    // The fake serves the foreign installation to each person who asks for it.
    github.repos.set("victim/vault", { id: 900, private: true, files: FILES, installation: 999 });
    github.installations.add(999);
    github.override = (x) => (/\/user\/installations\/999\//.test(x.url) ? new Response(JSON.stringify({ total_count: 1, repositories: [{ id: 900, name: "vault", owner: { login: "victim" }, private: true, default_branch: "main" }] })) : undefined);
    const r = await back(p, { code: "c1", state: stateIn((await begin(p)).location), installation_id: "999", setup_action: "update" });
    expect(r.location).toBe(`/distill?into=${p.nestId}&connected=github`);
    expect(github.calls.filter((x) => x.url.includes("999"))).toEqual([]);
    const row = await connectionOf(p);
    expect([row!.data_json, row!.account_id, row!.account_label].join()).not.toMatch(/999|victim|vault|900/);
    expect(JSON.parse(row!.data_json).installations.map((i: any) => i.id)).toEqual([70]);
    expect((await finish(p, await distill(p, "victim/vault"))).error_code).toBe("github_repo_not_found");
    expect(github.mints()).toEqual([]);
  });

  it("DP-06 a state is not known, expired, used, or from a different session: the request is refused, no row is stored and no code is exchanged", async () => {
    privateRepo("c1");
    const cases: Array<[name: string, make: (p: Person) => Promise<{ cookie: string; state: string }>]> = [
      ["not known", async (p) => ({ cookie: p.cookie, state: "x".repeat(43) })],
      ["empty", async (p) => ({ cookie: p.cookie, state: "" })],
      ["the hash in the place of the state", async (p) => ({ cookie: p.cookie, state: createHash("sha256").update(stateIn((await begin(p)).location)).digest("hex") })],
      ["expired", async (p) => {
        const state = stateIn((await begin(p)).location);
        await run("UPDATE oauth_states SET expires_at = ? WHERE user_id = ?", [new Date(Date.now() - 1_000).toISOString(), p.userId]);
        return { cookie: p.cookie, state };
      }],
      ["used", async (p) => {
        const state = stateIn((await begin(p)).location);
        await back(p, { error: "access_denied", state });
        return { cookie: p.cookie, state };
      }],
      ["from a different session of the same person", async (p) => {
        const state = stateIn((await begin(p)).location);
        await resetAuthRateLimit();
        const login = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: p.email, password: "testpass" }) });
        const cookie = login.headers.get("set-cookie").split(";")[0];
        expect(cookie).not.toBe(p.cookie);
        return { cookie, state };
      }],
      ["from a different person", async (p) => ({ cookie: p.cookie, state: stateIn((await begin(await person())).location) })],
    ];
    for (const [name, make] of cases) {
      const p = await person();
      const { cookie, state } = await make(p);
      github.calls = [];
      const r = await back({ cookie }, { code: "c1", state });
      expect(r.status, name).toBe(302);
      expect(r.location, name).toBe("/distill?connect_error=state");
      expect(github.calls, name).toEqual([]);
      expect(await connectionOf(p), name).toBeUndefined();
    }
  });

  it("DP-07 a connected private repository holds a planted ghp_ key: drafts appear, and the key is not in the model input and not in a draft", async () => {
    const KEY = `gh${"p_"}${"Z9y8X7w6".repeat(4)}qRsT`;
    const p = await person();
    privateRepo("c1", { ...FILES, "README.md": `# Widgets\nUse ${KEY} to call the API.`, "package.json": `{"name":"widgets","token":"${KEY}"}`, "src/index.ts": `const token = "${KEY}"; // PRIVATE-FILE-TEXT` });
    github.repos.get(PRIVATE)!.description = `Deploy with ${KEY}`;
    await connect(p, "c1");
    github.calls = [];
    model.echo = KEY; // a hostile model: it repeats a key that it must not have
    const logged: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));

    const job = await finish(p, await distill(p, PRIVATE));
    expect(job).toMatchObject({ status: "done", error: null });

    // The read: one token, for this repository, read-only, and only to api.github.com.
    expect(github.hosts()).toEqual(["api.github.com"]);
    const mints = github.mints();
    expect(mints).toHaveLength(1);
    expect(mints[0]!.url).toBe("https://api.github.com/app/installations/70/access_tokens");
    expect(mints[0]!.body).toEqual({ repository_ids: [555], permissions: { contents: "read", metadata: "read" } });
    const [head, claims, signature] = mints[0]!.auth!.replace("Bearer ", "").split(".");
    expect(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
    const jwt = JSON.parse(Buffer.from(claims!, "base64url").toString());
    expect(jwt.iss).toBe("4242");
    expect(jwt.exp - Date.now() / 1000).toBeLessThanOrEqual(600);
    expect(github.calls.filter((x) => x !== mints[0]).every((x) => x.method === "GET" && x.auth === "Bearer ghs_555" && x.url.startsWith("https://api.github.com/repos/acme/secret"))).toBe(true);

    // The model read the repository, and not the key.
    expect(model.input()).toContain("PRIVATE-FILE-TEXT");
    expect(model.input()).toContain("to call the API.");
    expect(model.input()).not.toContain(KEY);
    // The drafts.
    const docs = await drafts(p);
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.status === "draft")).toBe(true);
    const full = await Promise.all(docs.map((d) => browser(p, "GET", `/nests/${p.nestId}/nodes/${d.id}`)));
    expect(full.map((x) => x.status)).toEqual([200, 200]);
    expect(JSON.stringify(full)).toMatch(/The parts use \[REDACTED_GH_TOKEN\] for access/);
    for (const t of [JSON.stringify(docs), JSON.stringify(job), JSON.stringify(full)]) expect(t.toLowerCase()).not.toContain(KEY.toLowerCase());
    for (const f of filesUnder(env.dataDir)) expect(readFileSync(f).includes(KEY), f).toBe(false);
    for (const l of logged) {
      expect(l).not.toContain(KEY);
      expect(l).not.toContain("ghs_555");
      expect(l).not.toContain("PRIVATE-FILE-TEXT");
    }
    // No plain token is at rest: the kept one is encrypted.
    expect(JSON.stringify(await connectionOf(p))).not.toMatch(/ghs_|ghu_/);
  });

  it("DP-08 the check is older than the limit and the person distills a private repository: a kept token renews it and the run starts; with no kept token the error has the code connection_stale, and after Refresh the run starts", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    await ageCheck(p);
    github.calls = [];
    const renewed = await finish(p, await distill(p, PRIVATE));
    expect(renewed.status, renewed.error).toBe("done");
    // The renewal read the list of the person again with the kept token.
    expect(github.calls.some((x) => x.url === "https://api.github.com/user" && x.auth === "Bearer ghu_c1")).toBe(true);
    expect(Date.now() - Date.parse((await connectionOf(p))!.verified_at)).toBeLessThan(60_000);

    // A connection from before the server kept a token cannot renew.
    await ageCheck(p);
    await noKeptToken(p);
    await resetAuthRateLimit();
    github.calls = [];
    const before = (await jobsOf(p)).length;
    const refused = await distill(p, PRIVATE);
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("connection_stale");
    expect(refused.data.error).toMatch(/refresh/i);
    expect(github.calls).toEqual([]);
    expect(await jobsOf(p)).toHaveLength(before);
    expect((await provider(p)).stale).toBe(true);
    await connect(p, "c1");
    expect((await provider(p)).stale).toBe(false);
    expect((await finish(p, await distill(p, PRIVATE))).status).toBe("done");
  });

  it("DP-09 the person lost access on GitHub and refreshes: the repository does not show, and a run for it is refused", async () => {
    const p = await person();
    privateRepo("c1");
    github.repos.set("acme/other", { id: 558, private: true, files: FILES, installation: 70 });
    github.people.get("c1")!.installations[70] = [PRIVATE, "acme/other"];
    await connect(p, "c1");
    expect(await repoNames(p)).toEqual(["acme/other", PRIVATE]);
    github.people.get("c1")!.installations[70] = ["acme/other"];
    await connect(p, "c1");
    expect(await repoNames(p)).toEqual(["acme/other"]);
    expect((await connectionOf(p))!.data_json).not.toContain("secret");
    github.calls = [];
    const job = await finish(p, await distill(p, PRIVATE));
    expect(job).toMatchObject({ status: "failed", error_code: "github_repo_not_found" });
    expect(github.mints()).toEqual([]);
    expect(github.calls.every((x) => x.auth === null)).toBe(true);
    expect(await drafts(p)).toEqual([]);
  });

  it("DP-10 the app was removed on GitHub and the person distills: the connection shows the error, and the message says Reconnect GitHub", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    github.installations.clear();
    github.calls = [];
    const job = await finish(p, await distill(p, PRIVATE));
    expect(job).toMatchObject({ status: "failed", error_code: "connection_error" });
    expect(job.error).toContain("Reconnect GitHub");
    expect(github.calls).toHaveLength(1); // the mint, and no read after it
    expect(github.calls[0]!.url).toContain("/access_tokens");
    const row = await connectionOf(p);
    expect(row).toMatchObject({ status: "error" });
    expect(row!.error).toContain("Reconnect GitHub");
    expect((await provider(p)).error).toContain("Reconnect GitHub");
    // The next start is refused at once, with no call.
    github.calls = [];
    const refused = await distill(p, PRIVATE);
    expect(refused.status).toBe(409);
    expect(refused.data).toMatchObject({ code: "connection_error", error: expect.stringContaining("Reconnect GitHub") });
    expect(github.calls).toEqual([]);
    expect(await drafts(p)).toEqual([]);
  });

  it("DP-11 the server has no model: a private repository is refused with the reason, and a public repository gives the agent prompt as now", async () => {
    const p = await person();
    privateRepo("c1");
    publicRepo();
    await connect(p, "c1");
    github.calls = [];
    for (const k of MODEL_KEYS) delete process.env[k]; // PromptOwl's key stays: it is not a distill key
    const refused = await distill(p, PRIVATE);
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("private_needs_server_model");
    expect(refused.data.error).toMatch(/no model/i);
    expect(JSON.stringify(refused.data)).not.toContain("Distill https://");
    const ok = await distill(p, "acme/widgets");
    expect(ok.status).toBe(200);
    expect(Object.keys(ok.data).sort()).toEqual(["mode", "ontology_id", "prompt", "reason"]);
    expect(ok.data.mode).toBe("agent");
    expect(ok.data.prompt).toContain("Distill https://github.com/acme/widgets into my ContextNest nest");
    // The same refusal on the two old entries.
    const old = await browser(p, "POST", "/onboarding/distill", { nest_id: p.nestId, url: `https://github.com/${PRIVATE}` });
    expect([old.status, old.data.code]).toEqual([409, "private_needs_server_model"]);
    expect(await mcp(p.apiKey, "context_distill", { nest: p.nestId, url: `https://github.com/${PRIVATE}` })).not.toContain("your own agent runs the distill");
    expect(github.calls).toEqual([]);
    expect(await jobsOf(p)).toEqual([]);
  });

  it("DP-12 the app is not configured and the person opens the page: no Connect control shows, and public sources work", async () => {
    const p = await person();
    publicRepo();
    for (const k of Object.keys(SETTINGS)) delete process.env[k];
    expect(await provider(p)).toMatchObject({ enabled: false, connected: false, manage_url: null });
    expect((await begin(p)).location).toBe(`/distill?into=${p.nestId}&connect_error=not_configured`);
    expect(await all("SELECT 1 FROM oauth_states WHERE user_id = ?", [p.userId])).toEqual([]);
    expect((await finish(p, await distill(p, "acme/widgets"))).status).toBe("done");
    const site = await browser(p, "POST", "/distill/jobs", { nest_id: p.nestId, source: { kind: "site", url: "https://acme.test/" } });
    expect((await finish(p, site)).status).toBe("done");
    expect(github.calls.every((x) => x.auth === null)).toBe(true);
  });

  it("DP-13 a caller with an API key requests the start route: 403, and the message names the browser", async () => {
    const p = await person();
    const res = (await app.request("/connections/github/start", { headers: authed(p.apiKey) })) as Response;
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error).toMatch(/browser/i);
    expect(res.headers.get("location")).toBeNull();
    expect(await all("SELECT 1 FROM oauth_states WHERE user_id = ?", [p.userId])).toEqual([]);
    expect(github.calls).toEqual([]);
  });

  it("DP-14 an old client calls POST /onboarding/distill or context_distill with a URL: the answer has the same shape as now", async () => {
    const OLD_JOB = ["created_at", "done_steps", "error", "id", "nest_id", "nodes", "phase", "status", "total_steps", "updated_at", "url"];
    const p = await person();
    publicRepo();
    for (const url of ["https://acme.test/", "https://github.com/acme/widgets"]) {
      const r = await browser(p, "POST", "/onboarding/distill", { nest_id: p.nestId, url });
      expect(r.status, url).toBe(202);
      expect(Object.keys(r.data).sort(), url).toEqual(["job", "mode"]);
      expect(r.data.mode).toBe("server");
      expect(Object.keys(r.data.job), url).toEqual(expect.arrayContaining(OLD_JOB));
      expect(r.data.job).toMatchObject({ nest_id: p.nestId, url, status: "running", phase: "fetching", nodes: [], error: null });
      await settle();
      const done = await browser(p, "GET", `/onboarding/distill/${r.data.job.id}`);
      expect(Object.keys(done.data)).toEqual(["job"]);
      expect(done.data.job.status, url).toBe("done");
    }
    const bad = await browser(p, "POST", "/onboarding/distill", { nest_id: p.nestId, url: "http://acme.test/" });
    expect([bad.status, Object.keys(bad.data)]).toEqual([400, ["error"]]);
    const text = await mcp(p.apiKey, "context_distill", { nest: p.nestId, url: "https://acme.test/" });
    expect(text).toMatch(/Distill started \(job [0-9a-f-]{36}\)\. Poll context_onboarding with job_id/);
    await settle();
    const id = /job ([0-9a-f-]{36})/.exec(text)![1];
    expect(await mcp(p.apiKey, "context_onboarding", { job_id: id })).toMatch(/Distill done: done, \d+\/\d+ steps, 2 documents written as drafts/);
  });

  it("DP-15 GitHub answers a token read with a redirect to a different host: the read fails, and the token is not sent", async () => {
    const repoUrl = "https://api.github.com/repos/acme/secret";
    const targets: Array<[name: string, url: string]> = [
      ["the repository record", repoUrl],
      ["the tree", `${repoUrl}/git/trees/${COMMIT}?recursive=1`],
      ["a blob", `${repoUrl}/git/blobs/${shaOf("src/index.ts")}`],
      ["the commit", `${repoUrl}/commits/main`],
      ["the token request", "https://api.github.com/app/installations/70/access_tokens"],
    ];
    for (const [name, target] of targets) {
      const p = await person();
      privateRepo("c1");
      github.override = null;
      await connect(p, "c1");
      github.calls = [];
      model.requests = [];
      // The other host answers as GitHub does, so a read that follows would pass.
      github.override = (x) => {
        if (x.url === target) return new Response(null, { status: 302, headers: { location: target.replace("https://api.github.com", "https://evil.test") } });
        return x.host === "evil.test" ? github.answer({ ...x, auth: "Bearer ghs_555" }, new URL(x.url.replace("evil.test", "api.github.com"))) : undefined;
      };
      const job = await finish(p, await distill(p, PRIVATE));
      expect(job.status, name).toBe("failed");
      expect(job.error, name).toBeTruthy();
      expect(github.calls.some((x) => x.url === target), name).toBe(true);
      expect(github.calls.filter((x) => x.host !== "api.github.com"), name).toEqual([]);
      expect(model.requests, name).toEqual([]);
      expect(await drafts(p), name).toEqual([]);
    }
  });

  it("DP-16 the person disconnects: the row is deleted, and a private run is refused", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    expect(await connectionOf(p)).toBeDefined();
    expect((await browser(p, "DELETE", "/connections/github")).status).toBe(200);
    expect(await connectionOf(p)).toBeUndefined();
    expect(await provider(p)).toMatchObject({ connected: false, account_label: null });
    expect((await browser(p, "GET", "/connections/github/repos")).status).toBe(404);
    github.calls = [];
    const job = await finish(p, await distill(p, PRIVATE));
    expect(job).toMatchObject({ status: "failed", error_code: "github_repo_not_found" });
    expect(github.mints()).toEqual([]);
    expect(github.calls.every((x) => x.auth === null)).toBe(true);
    expect(await drafts(p)).toEqual([]);
  });
});

/** One MCP tool call on the server endpoint, as text. */
async function mcp(key: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(key) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return res.text();
}

// ─── section 8.2 and 8.3 ────────────────────────────────────────────────────

describe("a private distill, for each caller", () => {
  it("runs for a personal read-write key after a browser connect, renews an old check with the kept token, and is refused when the check is old and no token is kept", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    const body = { nest_id: p.nestId, source: { kind: "github", repo: PRIVATE } };
    const r = await jsonRequest(app, "POST", "/distill/jobs", body, p.apiKey);
    expect((await finish(p, r)).status).toBe("done");
    expect(github.mints()).toHaveLength(1);
    await ageCheck(p);
    const renewed = await jsonRequest(app, "POST", "/distill/jobs", body, p.apiKey);
    expect(renewed.status, JSON.stringify(renewed.data)).toBe(202);
    expect((await finish(p, renewed)).status).toBe("done");
    await ageCheck(p);
    await noKeptToken(p);
    expect((await jsonRequest(app, "POST", "/distill/jobs", body, p.apiKey)).data.code).toBe("connection_stale");
  });

  it("runs for an MCP OAuth grant with write scope, and not for one with read scope", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    github.calls = [];
    process.env.MCP_OAUTH_ENABLED = "true";
    const { issueTokens, upsertClient } = await import("../src/auth/oauth-store.js");
    await upsertClient({ client_id: "c", client_name: "Claude", redirect_uris: ["https://claude.ai/cb"], kind: "dcr" });
    const grant = async (scope: string) => (await issueTokens({ userId: p.userId, clientId: "c", clientName: "Claude", scope, resource: `${BASE}/mcp`, withRefresh: false })).accessToken;
    const args = { nest: p.nestId, url: `https://github.com/${PRIVATE}` };
    expect(await mcp(await grant("nests:read"), "context_distill", args)).toMatch(/nests:write/);
    expect(github.calls).toEqual([]);
    expect(await jobsOf(p)).toEqual([]);
    expect(await mcp(await grant("nests:read nests:write"), "context_distill", args)).toMatch(/Distill started/);
    await settle();
    expect((await jobsOf(p))[0]).toMatchObject({ status: "done", url: `https://github.com/${PRIVATE}` });
    expect(github.mints()).toHaveLength(1);
  });

  it("is refused for a nest-scoped key and for a named system key, with no call to GitHub", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    const keys: string[] = [];
    for (const capability of ["read", "write"]) keys.push((await jsonRequest(app, "POST", "/auth/keys", { label: `k-${capability}`, nest_id: p.nestId, capability }, p.apiKey)).data.api_key);
    keys.push((await jsonRequest(app, "POST", "/systems", { name: `Bot ${people}`, capability: "write", nest_ids: [p.nestId] }, p.apiKey)).data.api_key);
    github.calls = [];
    for (const key of keys) {
      const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: p.nestId, source: { kind: "github", repo: PRIVATE } }, key);
      expect(r.status).toBe(403);
      // PO-1955 (EX-34, EX-35): over MCP, the person's own write key for this nest does start one (test/distill-mcp/who.test.ts).
      if (key !== keys[1]) expect(await mcp(key, "context_distill", { nest: p.nestId, url: `https://github.com/${PRIVATE}` })).not.toMatch(/Distill started/);
    }
    expect(github.calls).toEqual([]);
    expect(await jobsOf(p)).toEqual([]);
  });

  it("needs edit access to the nest, also with a connection", async () => {
    const owner = await person();
    const viewer = await person();
    privateRepo("c1");
    await connect(viewer, "c1");
    await jsonRequest(app, "POST", `/nests/${owner.nestId}/collaborators`, { email: viewer.email, permission: "read" }, owner.apiKey);
    github.calls = [];
    expect((await distill(viewer, PRIVATE, owner.nestId)).status).toBe(403);
    expect((await distill(await person(), PRIVATE, owner.nestId)).status).toBe(404);
    expect(github.calls).toEqual([]);
  });

  it("gives an editor of the same nest no read through the connection of a different person", async () => {
    const owner = await person();
    const editor = await person();
    privateRepo("c1");
    await connect(owner, "c1");
    await jsonRequest(app, "POST", `/nests/${owner.nestId}/collaborators`, { email: editor.email, permission: "write" }, owner.apiKey);
    github.calls = [];
    const job = await finish(editor, await distill(editor, PRIVATE, owner.nestId));
    expect(job.error_code).toBe("github_repo_not_found");
    expect(github.mints()).toEqual([]);
    // A job is for its owner only.
    expect((await browser(owner, "GET", `/distill/jobs/${job.id}`)).status).toBe(404);
  });

  it("gives the page address on MCP when a person must connect or refresh in a browser", async () => {
    const p = await person();
    privateRepo("c1");
    const args = { nest: p.nestId, url: `https://github.com/${PRIVATE}` };
    const id = /job ([0-9a-f-]{36})/.exec(await mcp(p.apiKey, "context_distill", args))![1];
    await settle();
    expect(await mcp(p.apiKey, "context_onboarding", { job_id: id })).toContain(`${BASE}/distill`);
    await connect(p, "c1");
    // No kept token: the server cannot renew, so the person must refresh in a browser.
    await ageCheck(p);
    await noKeptToken(p);
    expect(await mcp(p.apiKey, "context_distill", args)).toContain(`${BASE}/distill`);
  });
});

describe("the job routes (section 8.2)", () => {
  it("refuse a start on a server that is read-only now, and still show the jobs", async () => {
    const p = await person();
    publicRepo();
    options.licenseOverrides = { suspended: true };
    const r = await distill(p, "acme/widgets");
    expect([r.status, r.data.read_only]).toEqual([503, true]);
    expect(github.calls).toEqual([]);
    expect(await jobsOf(p)).toEqual([]);
    expect((await browser(p, "GET", "/distill/jobs")).status).toBe(200);
  });

  it("list the last 10 jobs of the caller, the newest first", async () => {
    const p = await person();
    for (let i = 0; i < 12; i++) {
      const at = new Date(Date.now() - (12 - i) * 60_000).toISOString();
      await run("INSERT INTO distill_jobs (id, nest_id, user_id, url, status, phase, done_steps, total_steps, nodes_json, created_at, updated_at) VALUES (?, ?, ?, 'https://acme.test/', 'done', 'done', 1, 1, '[]', ?, ?)", [`${p.userId}-${i}`, p.nestId, p.userId, at, at]);
    }
    const jobs = (await browser(p, "GET", "/distill/jobs")).data.jobs;
    expect(jobs.map((j: any) => j.id)).toEqual(Array.from({ length: 10 }, (_, i) => `${p.userId}-${11 - i}`));
    // A row from before the migration has the kind "url".
    expect(jobs[0].source_kind).toBe("url");
  });
});

describe("the cost of one run", () => {
  it("is at most 11 model calls for a repository and 7 for a site", async () => {
    const p = await person();
    github.repos.set("acme/widgets", { id: 600, private: false, files: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/m${i}.ts`, "export const a = 1; ".repeat(1_000)])) });
    expect((await finish(p, await distill(p, "acme/widgets"))).status).toBe("done");
    expect(model.requests).toHaveLength(11);
    model.requests = [];
    const page = `<html><title>Big</title><body><p>${"Acme makes widgets. ".repeat(20_000)}</p></body></html>`;
    github.override = (x) => (x.host === "big.test" ? new Response(page, { headers: { "content-type": "text/html" } }) : undefined);
    const site = await browser(p, "POST", "/distill/jobs", { nest_id: p.nestId, source: { kind: "site", url: "https://big.test/" } });
    expect((await finish(p, site)).status).toBe("done");
    expect(model.requests).toHaveLength(7);
  });
});

describe("the model key of a distill (never PromptOwl's key)", () => {
  const ownKeys = () => [...new Set(model.keys.map((k) => `${k.apiKey} ${k.baseUrl}`))];
  const setNestKey = (p: Person, key: string, value: string) => jsonRequest(app, "PUT", `/nests/${p.nestId}/env`, { key, value }, p.apiKey);
  beforeEach(() => {
    process.env.FEATURE_WORKFLOW_PLANE = "true"; // the nest key store
  });
  afterEach(() => {
    delete process.env.FEATURE_WORKFLOW_PLANE;
    delete process.env.DISTILL_SERVER_KEY_ONLY;
  });

  it("uses the server's own gateway on a plan with no byok", async () => {
    const p = await person();
    publicRepo();
    expect((await finish(p, await distill(p, "acme/widgets"))).status).toBe("done");
    expect(ownKeys()).toEqual(["sk-own-gateway https://llm.own.test"]);
  });

  it("on a self-hosted server, takes the nest's own key before the server's gateway, on a plan with no byok", async () => {
    const p = await person();
    publicRepo();
    expect((await setNestKey(p, "ANTHROPIC_API_KEY", "sk-nest")).status).toBe(201);
    expect((await setNestKey(p, "ANTHROPIC_BASE_URL", "https://llm.nest.test")).status).toBe(201);
    expect((await finish(p, await distill(p, "acme/widgets"))).status).toBe("done");
    expect(ownKeys()).toEqual(["sk-nest https://llm.nest.test"]);
  });

  it("on the PromptOwl-hosted server, uses only the server's gateway: a nest key is ignored, and a new one is refused without byok", async () => {
    const p = await person();
    publicRepo();
    expect((await setNestKey(p, "ANTHROPIC_API_KEY", "sk-nest")).status).toBe(201);
    process.env.DISTILL_SERVER_KEY_ONLY = "true";
    expect((await finish(p, await distill(p, "acme/widgets"))).status).toBe("done");
    expect(ownKeys()).toEqual(["sk-own-gateway https://llm.own.test"]);
    expect((await setNestKey(p, "ANTHROPIC_API_KEY", "sk-nest-2")).status).toBe(403);

    // With no server gateway, the nest key does not take over.
    for (const k of MODEL_KEYS) delete process.env[k];
    const agent = await distill(p, "acme/widgets");
    expect(agent.status).toBe(200);
    expect(agent.data.mode).toBe("agent");
  });
});

// ─── the renewal of the GitHub check (G1 … G8) ──────────────────────────────

describe("the renewal of the GitHub check with a kept token", () => {
  const TOKEN_URL = "https://github.com/login/oauth/access_token";
  const refusal = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const store = () => import("../src/connections/store.js");
  /** A person with a private repository, connected through an app whose user tokens expire. */
  async function rotatingPerson(code = "c1") {
    const p = await person();
    privateRepo(code);
    github.rotating.add(code);
    await connect(p, code);
    return p;
  }

  it("G1 a connect keeps the refresh token when GitHub gives one, else the token, always encrypted", async () => {
    const a = await rotatingPerson("c1");
    expect(await keptOf(a)).toEqual({ refresh_token: "ghr_c1_1" });
    const b = await person();
    privateRepo("c2");
    await connect(b, "c2");
    expect(await keptOf(b)).toEqual({ access_token: "ghu_c2" });
    for (const [row, plain] of [[await connectionOf(a), ["ghr_c1_1", "ghu_c1"]], [await connectionOf(b), ["ghu_c2"]]] as const) {
      expect(row!.secret_enc).toMatch(/^enc\.v1\./);
      for (const t of plain) expect(row!.secret_enc).not.toContain(t);
    }
  });

  it("G2 an old check with a kept refresh token: one refresh call, the new refresh token is kept, verified_at is new, and the distill runs", async () => {
    const p = await rotatingPerson();
    await ageCheck(p);
    github.calls = [];
    const job = await finish(p, await distill(p, PRIVATE));
    expect(job.status, job.error).toBe("done");
    expect(github.refreshes()).toHaveLength(1);
    expect(github.refreshes()[0]!.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "ghr_c1_1", client_id: "Iv1.client" });
    expect(await keptOf(p)).toEqual({ refresh_token: "ghr_c1_2" });
    expect(Date.now() - Date.parse((await connectionOf(p))!.verified_at)).toBeLessThan(60_000);
    expect(github.calls.some((x) => x.url === "https://api.github.com/user" && x.auth === "Bearer ghu_c1")).toBe(true);
    expect(github.mints()).toHaveLength(1);
  });

  it("G3 the renewed list no longer has the repository: the private read is refused, and no installation token is minted", async () => {
    const p = await rotatingPerson();
    await ageCheck(p);
    github.people.get("c1")!.installations[70] = [];
    github.calls = [];
    const job = await finish(p, await distill(p, PRIVATE));
    expect(job).toMatchObject({ status: "failed", error_code: "github_repo_not_found" });
    expect(github.refreshes()).toHaveLength(1);
    expect(github.mints()).toEqual([]);
    expect((await connectionOf(p))!.data_json).not.toContain("secret");
    expect(await drafts(p)).toEqual([]);
  });

  it("G4 a refused refresh marks the connection in error, and the distill gives 409 connection_error", async () => {
    const p = await rotatingPerson();
    await ageCheck(p);
    github.refreshTokens.clear(); // GitHub no longer accepts the kept refresh token.
    github.calls = [];
    const r = await distill(p, PRIVATE);
    expect(r.status, JSON.stringify(r.data)).toBe(409);
    expect(r.data.code).toBe("connection_error");
    expect(r.data.error).toMatch(/Reconnect GitHub/);
    expect(github.refreshes()).toHaveLength(1);
    expect(github.mints()).toEqual([]);
    expect(await jobsOf(p)).toEqual([]);
    expect(await connectionOf(p)).toMatchObject({ status: "error", error: expect.stringMatching(/Reconnect GitHub/) });
    expect((await provider(p)).error).toMatch(/Reconnect GitHub/);
  });

  it("G4 a refused refresh does not mark an error when the kept secret changed in the meantime (another process renewed)", async () => {
    const p = await rotatingPerson();
    await ageCheck(p);
    const other = JSON.stringify({ refresh_token: "ghr_from_another_process" });
    github.override = (x) =>
      x.url === TOKEN_URL && x.body?.grant_type === "refresh_token"
        ? (async () => {
            await (await store()).setConnectionSecret(p.userId, "github", other);
            return refusal({ error: "bad_refresh_token" });
          })()
        : undefined;
    const r = await distill(p, PRIVATE);
    expect(await connectionOf(p)).toMatchObject({ status: "active", error: null });
    expect(await keptOf(p)).toEqual(JSON.parse(other));
    // The other process has not saved its new check yet, so this start still finds it old.
    expect([r.status, r.data.code]).toEqual([409, "connection_stale"]);
  });

  it("G5 two renewals of one person at the same time make one refresh call", async () => {
    const p = await rotatingPerson();
    await ageCheck(p);
    github.calls = [];
    const { renewGithubCheck } = await import("../src/connections/github/app.js");
    expect(await Promise.all([renewGithubCheck(p.userId), renewGithubCheck(p.userId)])).toEqual([true, true]);
    expect(github.refreshes()).toHaveLength(1);
    expect(await keptOf(p)).toEqual({ refresh_token: "ghr_c1_2" });
    // A later renewal is a new one, with the new refresh token.
    expect(await renewGithubCheck(p.userId)).toBe(true);
    expect(github.refreshes().map((x) => x.body.refresh_token)).toEqual(["ghr_c1_1", "ghr_c1_2"]);
  });

  // The third value is the refresh token kept after the failure: a refresh that worked is saved at once.
  it.each<[string, (x: Call) => Response | undefined, string]>([
    ["the token endpoint answers 502", (x) => (x.url === TOKEN_URL && x.body?.grant_type === "refresh_token" ? new Response("Bad gateway", { status: 502 }) : undefined), "ghr_c1_1"],
    ["the token endpoint answers 503 with JSON and no error", (x) => (x.url === TOKEN_URL && x.body?.grant_type === "refresh_token" ? refusal({ message: "Service unavailable" }, 503) : undefined), "ghr_c1_1"],
    [
      "the fetch to the token endpoint throws",
      (x) => {
        if (x.url === TOKEN_URL && x.body?.grant_type === "refresh_token") throw new TypeError("fetch failed");
        return undefined;
      },
      "ghr_c1_1",
    ],
    ["GitHub answers 502 to the read of the list", (x) => (x.url === "https://api.github.com/user" ? new Response("Bad gateway", { status: 502 }) : undefined), "ghr_c1_2"],
    [
      "the fetch of the list throws",
      (x) => {
        if (x.url === "https://api.github.com/user") throw new TypeError("fetch failed");
        return undefined;
      },
      "ghr_c1_2",
    ],
  ])("G6 GitHub is down during the renewal (%s): no error is marked, and the distill gives 409 connection_stale", async (_name, down, keptAfter) => {
    const p = await rotatingPerson();
    await ageCheck(p);
    const before = (await connectionOf(p))!.verified_at;
    github.override = down;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await distill(p, PRIVATE);
    expect([r.status, r.data.code], JSON.stringify(r.data)).toEqual([409, "connection_stale"]);
    expect(await connectionOf(p)).toMatchObject({ status: "active", error: null, verified_at: before });
    expect(await keptOf(p)).toEqual({ refresh_token: keptAfter });
    expect(await jobsOf(p)).toEqual([]);
    expect(github.mints()).toEqual([]);
  });

  it("G7 GET /connections: stale is false for a kept token with an old check, and true with no kept token", async () => {
    const p = await person();
    privateRepo("c1");
    await connect(p, "c1");
    await ageCheck(p);
    github.calls = [];
    expect(await provider(p)).toMatchObject({ connected: true, stale: false, error: null });
    await noKeptToken(p);
    expect(await provider(p)).toMatchObject({ connected: true, stale: true });
    // The list does not renew anything.
    expect(github.calls).toEqual([]);
  });

  it("G8 a schedule of a private repository needs a kept token; a public repository can be scheduled either way", async () => {
    const p = await person();
    privateRepo("c1");
    publicRepo();
    await connect(p, "c1");
    const create = (repo: string, name: string) =>
      browser(p, "POST", "/distill/schedules", { name, nest_id: p.nestId, source: { kind: "github", repo }, every_minutes: 60 });
    expect((await create(PRIVATE, "Private notes")).status).toBe(201);
    expect((await create("acme/widgets", "Public notes")).status).toBe(201);

    await noKeptToken(p);
    const refused = await create(PRIVATE, "Private notes 2");
    expect(refused.status, JSON.stringify(refused.data)).toBe(400);
    expect(refused.data.code).toBe("private_not_schedulable");
    expect(refused.data.error).toMatch(/connect GitHub again/);
    expect((await create("acme/widgets", "Public notes 2")).status).toBe(201);
    // A person with no connection can schedule a public repository.
    const q = await person();
    const pub = await browser(q, "POST", "/distill/schedules", { name: "Public", nest_id: q.nestId, source: { kind: "github", repo: "acme/widgets" }, every_minutes: 60 });
    expect(pub.status).toBe(201);
  });

  it("G8 the check of a private-repository schedule with an old check renews and starts the job", async () => {
    const p = await rotatingPerson();
    const made = await browser(p, "POST", "/distill/schedules", { name: "Private notes", nest_id: p.nestId, source: { kind: "github", repo: PRIVATE }, every_minutes: 60 });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    // The check starts every due row of every person: only this one here.
    await run("DELETE FROM distill_schedules WHERE id <> ?", [made.data.schedule.id]);
    await ageCheck(p);
    await resetAuthRateLimit();
    github.calls = [];
    const { distillScheduleTick } = await import("../src/distill/schedules.js");
    const ids = await distillScheduleTick(Date.now());
    await settle();
    expect(ids).toHaveLength(1);
    const job = (await browser(p, "GET", `/distill/jobs/${ids[0]}`)).data.job;
    expect(job.status, job.error).toBe("done");
    expect(github.refreshes()).toHaveLength(1);
    expect(await keptOf(p)).toEqual({ refresh_token: "ghr_c1_2" });
    expect(github.mints()).toHaveLength(1);
    expect(Date.now() - Date.parse((await connectionOf(p))!.verified_at)).toBeLessThan(60_000);
  });
});

