/**
 * Email a nest, rollup 1 — S3: the nest deep link `/mcp/nests/<id>`.
 *
 * PRD §5.9, §7.7, §10.5, §13, amendment A1 (EX-194). One server-level MCP; the
 * deep link is a route on it, scoped to one nest by its path. OAuth grants stay
 * person-wide.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  BASE,
  TEST_GATEWAY,
  model,
  installModelMock,
  uninstallModelMock,
  defaultEnv,
  clearEnv,
  callTool,
  listTools,
  initialize,
  mintKey,
  oauthToken,
  registerClient,
  signIn,
  authorize,
  rpc,
} from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

const NO_ACCESS = "You can't open this nest, or it doesn't exist. Ask the person who shared it to add you, then reconnect.";
const deep = (id: string) => `/mcp/nests/${id}`;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let sam: User;
let N: string;
let M: string;
let danaDeepToken: string | null = null;
/** Dana's deep-link OAuth token, fetched on first use so a missing flow fails each test on its own. */
async function danaTok() {
  danaDeepToken ??= await oauthToken(app, dana.email, { resource: `${BASE}${deep(N)}`, scope: "nests:read nests:write" });
  return danaDeepToken;
}

beforeAll(async () => {
  clearEnv();
  defaultEnv();
  installModelMock();
  env = setupTestEnv();
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  dana = await registerUser(app, "dana@example.com", "Dana Diaz");
  sam = await registerUser(app, "sam@example.com", "Sam Lee");
  await resetAuthRateLimit();

  N = (await jsonRequest(app, "POST", "/nests", { name: "Pricing research" }, priya.apiKey)).data.nest.id;
  M = (await jsonRequest(app, "POST", "/nests", { name: "Marketing plans" }, priya.apiKey)).data.nest.id;
  for (const nest of [N, M]) {
    const r = await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
  }
  const ctx = await jsonRequest(app, "POST", `/nests/${N}/publish`, { context_md: "# Pricing research\n\nCONTEXT_MD_SENTINEL: always cite the tiers doc." }, priya.apiKey);
  expect(ctx.status, JSON.stringify(ctx.data)).toBeLessThan(300);
  await jsonRequest(app, "POST", `/nests/${N}/nodes`, { title: "2027 pricing tiers", content: "The tiers are free, team and enterprise." }, priya.apiKey);
  await jsonRequest(app, "POST", `/nests/${M}/nodes`, { title: "Marketing tiers", content: "MARKETING_SENTINEL tiers for campaigns." }, priya.apiKey);
});

afterAll(async () => {
  uninstallModelMock();
  clearEnv();
  await env.cleanup();
});

beforeEach(() => {
  model.reset();
  model.text = "The tiers are free, team and enterprise [[2027 pricing tiers]].";
  defaultEnv();
});

describe("S3 deep link: discovery and the challenge", () => {
  it("EX-150 POST /mcp/nests/<N> with no credential: 401 with the per-path resource_metadata challenge", async () => {
    const r = await rpc(app, deep(N), "tools/list", {});
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp/nests/${N}", scope="nests:read nests:write offline_access"`,
    );
  });

  it("EX-151 GET /.well-known/oauth-protected-resource/mcp/nests/<N>: resource is the deep link, this server is the authorization server", async () => {
    const res = await app.request(`/.well-known/oauth-protected-resource/mcp/nests/${N}`);
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.resource).toBe(`${BASE}/mcp/nests/${N}`);
    expect(doc.authorization_servers).toEqual([BASE]);
  });

  it("EX-152 the same for a random UUID: the same shape and status (it never checks the nest exists)", async () => {
    const id = randomUUID();
    const a = await app.request(`/.well-known/oauth-protected-resource/mcp/nests/${N}`);
    const b = await app.request(`/.well-known/oauth-protected-resource/mcp/nests/${id}`);
    expect(b.status).toBe(a.status);
    const da = await a.json();
    const db = await b.json();
    expect(Object.keys(db).sort()).toEqual(Object.keys(da).sort());
    expect(db.resource).toBe(`${BASE}/mcp/nests/${id}`);
    const ca = await rpc(app, deep(N), "tools/list", {});
    const cb = await rpc(app, deep(id), "tools/list", {});
    expect(cb.status).toBe(ca.status);
    expect(cb.headers.get("www-authenticate")).toBe(ca.headers.get("www-authenticate")!.replace(N, id));
  });

  it("EX-153 a non-UUID id is 404 (route and metadata)", async () => {
    expect((await rpc(app, "/mcp/nests/abc", "tools/list", {})).status).toBe(404);
    expect((await app.request("/.well-known/oauth-protected-resource/mcp/nests/abc")).status).toBe(404);
  });

  it("EX-154 authorize with resource=…/mcp/nests/<N> shows the consent page; resource=https://evil.test/mcp is invalid_target", async () => {
    const clientId = await registerClient(app);
    const cookie = await signIn(app, dana.email);
    const ok = await authorize(app, clientId, cookie, { resource: `${BASE}/mcp/nests/${N}` });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("Connect Claude?");
    const bad = await authorize(app, clientId, cookie, { resource: "https://evil.test/mcp" });
    const body = `${bad.headers.get("location") ?? ""} ${await bad.text()}`;
    expect(body).toContain("invalid_target");
  });

  it("EX-164 a browser GET with no credential is a 302 to the nest with &connect=1", async () => {
    const res = await app.request(deep(N), { method: "GET", headers: { Accept: "text/html" } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${BASE}/?nest=${N}&connect=1`);
  });
});

describe("S3 deep link: scoped to one nest", () => {
  it("EX-155 initialize: the instructions start with the scoped greeting and include N's CONTEXT.md", async () => {
    const r = await initialize(app, deep(N), await danaTok());
    expect(r.status).toBe(200);
    const instr: string = r.body?.result?.instructions ?? "";
    expect(
      instr.startsWith(
        `This connection is scoped to the nest "Pricing research" (id ${N}). Every tool acts on it; you don't need to pass nest. Start with context_init. To ask Hootie, call context_ask_nest.`,
      ),
      instr.slice(0, 300),
    ).toBe(true);
    expect(instr).toContain("CONTEXT_MD_SENTINEL");
  });

  it("EX-156 tools/list includes context_init, context_ask_nest and context_search with nest optional, and no nest_create", async () => {
    const tools = await listTools(app, deep(N), await danaTok());
    const names = tools.map((t) => t.name);
    for (const n of ["context_init", "context_ask_nest", "context_search"]) {
      expect(names).toContain(n);
      const t = tools.find((x) => x.name === n);
      expect(t.inputSchema?.required ?? []).not.toContain("nest");
    }
    expect(names).not.toContain("nest_create");
    const withNest = tools.find((x) => x.name === "context_search");
    if (withNest.inputSchema?.properties?.nest) expect(withNest.inputSchema.properties.nest.description).toContain("Defaults to this connection's nest.");
  });

  it("EX-157 context_search { query: 'tiers' } searches N only", async () => {
    const r = await callTool(app, deep(N), "context_search", { query: "tiers" }, await danaTok());
    expect(r.isError, r.all).toBe(false);
    expect(r.all).toContain("2027 pricing tiers");
    expect(r.all).not.toContain("Marketing tiers");
    expect(r.all).not.toContain("MARKETING_SENTINEL");
  });

  it("EX-158 context_get { nest: '<M>' } on N's deep link: 'Nest not found or not accessible: \"<M>\". Use nest_index…'", async () => {
    const r = await callTool(app, deep(N), "context_get", { nest: M, id: "nodes/marketing-tiers" }, await danaTok());
    expect(r.isError).toBe(true);
    expect(r.all).toContain(`Nest not found or not accessible: \\"${M}\\". Use nest_index to see what these credentials can read.`);
    expect(r.all).not.toContain("MARKETING_SENTINEL");
  });

  it("EX-159 nest_index lists N only", async () => {
    const r = await callTool(app, deep(N), "nest_index", {}, await danaTok());
    expect(r.isError, r.all).toBe(false);
    expect(r.all).toContain(N);
    expect(r.all).not.toContain(M);
    expect(r.all).not.toContain("Marketing plans");
  });

  it("EX-160 context_init {} returns N's instructions", async () => {
    const r = await callTool(app, deep(N), "context_init", {}, await danaTok());
    expect(r.isError, r.all).toBe(false);
    expect(r.all).toContain("CONTEXT_MD_SENTINEL");
  });

  it("EX-162 the deep-link token also works on /mcp: nest_index lists all of Dana's nests", async () => {
    const r = await callTool(app, "/mcp", "nest_index", {}, await danaTok());
    expect(r.isError, r.all).toBe(false);
    expect(r.all).toContain(N);
    expect(r.all).toContain(M);
  });

  it("EX-168 context_ask_nest { question } with no nest is answered about N", async () => {
    const r = await callTool(app, deep(N), "context_ask_nest", { question: "What are the tiers?" }, await danaTok());
    expect(r.isError, r.all).toBe(false);
    expect(r.data.answer).toContain("free, team and enterprise");
    expect(r.data.cited.map((c: any) => c.title)).toEqual(["2027 pricing tiers"]);
    expect(r.text).toContain(`open the nest: ${BASE}/?nest=${N}`);
  });
});

describe("S3 deep link: no access", () => {
  it("EX-161 Sam, signed in but without access to N: initialize gives only the no-access sentence, tools/list is empty, every call returns it; a nonexistent UUID is identical", async () => {
    const tok = await oauthToken(app, sam.email, { resource: `${BASE}${deep(N)}`, scope: "nests:read nests:write" });
    const results: string[] = [];
    for (const id of [N, randomUUID()]) {
      const init = await initialize(app, deep(id), tok);
      expect(init.status).toBe(200);
      expect(init.body?.result?.instructions).toBe(NO_ACCESS);
      expect(await listTools(app, deep(id), tok)).toEqual([]);
      const call = await callTool(app, deep(id), "context_search", { query: "tiers" }, tok);
      expect(call.isError).toBe(true);
      expect(call.all).toContain(NO_ACCESS);
      expect(call.all).toContain("DOCUMENT_NOT_FOUND");
      results.push(call.all.replace(id, "<id>"));
    }
    expect(results[1]).toBe(results[0]);
  });

  it("EX-163 Dana's cnst_ key scoped to M, at /mcp/nests/<N>: the no-access sentence", async () => {
    const keyM = await mintKey(app, dana.apiKey, { nest_id: M });
    const init = await initialize(app, deep(N), keyM);
    expect(init.status).toBe(200);
    expect(init.body?.result?.instructions).toBe(NO_ACCESS);
    expect(await listTools(app, deep(N), keyM)).toEqual([]);
  });
});

describe("S3 deep link without OAuth", () => {
  it("EX-166 MCP_OAUTH_ENABLED off: POST with no credential is today's plain 401 with no challenge, and the metadata path is 404", async () => {
    process.env.MCP_OAUTH_ENABLED = "false";
    const plainMcp = await rpc(app, "/mcp", "tools/list", {});
    const r = await rpc(app, deep(N), "tools/list", {});
    expect(r.status).toBe(401);
    expect(r.status).toBe(plainMcp.status);
    expect(r.headers.get("www-authenticate") ?? "").not.toContain("resource_metadata");
    expect((await app.request(`/.well-known/oauth-protected-resource/mcp/nests/${N}`)).status).toBe(404);
  });

  it("EX-167 OAuth off, Dana's write key for N: context_ask_nest at the deep link is answered about N", async () => {
    process.env.MCP_OAUTH_ENABLED = "false";
    const keyN = await mintKey(app, dana.apiKey, { nest_id: N });
    const r = await callTool(app, deep(N), "context_ask_nest", { question: "What are the tiers?" }, keyN);
    expect(r.isError, r.all).toBe(false);
    expect(r.data.cited.map((c: any) => c.title)).toEqual(["2027 pricing tiers"]);
  });

  it("EX-167 (nest default on /mcp) a nest-scoped key on /mcp needs no nest argument", async () => {
    const keyN = await mintKey(app, dana.apiKey, { nest_id: N });
    const r = await callTool(app, "/mcp", "context_search", { query: "tiers" }, keyN);
    expect(r.isError, r.all).toBe(false);
    expect(r.all).toContain("2027 pricing tiers");
  });
});

describe("A1 the brandable name on the deep link", () => {
  let env2: ReturnType<typeof setupTestEnv>;
  let app2: any;
  let owner: User;
  let nest: string;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    process.env.HOOTIE_NAME = "Atlas";
    env2 = setupTestEnv();
    app2 = await createTestApp("key", { tier: "enterprise", features: ["byok", "hootie_branding"], gateway: TEST_GATEWAY });
    owner = await registerUser(app2, "owner@example.com", "Olive Owner");
    await resetAuthRateLimit();
    nest = (await jsonRequest(app2, "POST", "/nests", { name: "Branded nest" }, owner.apiKey)).data.nest.id;
  });
  afterAll(async () => {
    delete process.env.HOOTIE_NAME;
    await env2.cleanup();
  });

  it("EX-194 HOOTIE_NAME=Atlas: tools/list on /mcp/nests/<id> still names context_ask_nest, and its description says 'Ask Atlas…'", async () => {
    process.env.HOOTIE_NAME = "Atlas";
    const key = await mintKey(app2, owner.apiKey, { nest_id: nest });
    const tools = await listTools(app2, deep(nest), key);
    const t = tools.find((x) => x.name === "context_ask_nest");
    expect(t, "context_ask_nest on the deep link").toBeTruthy();
    expect(t.description).toMatch(/^Ask Atlas, this nest's assistant\./);
    expect(t.description).not.toContain("Hootie");
    const init = await initialize(app2, deep(nest), key);
    expect(init.body?.result?.instructions ?? "").toContain("To ask Atlas, call context_ask_nest.");
  });
});
