/**
 * Email a nest, rollup 1: the deny and hidden cells of the access table that
 * had no test (GAP R1-1 to R1-8).
 *
 * Source: Engineering Ops nest, "Email a nest 1 (PO-1933): examples and access
 * table", section "Coverage gaps". Spec: prd.md §11 (access table), D16, and
 * §21 A4 (public and visibility-only readers on the per-nest email routes).
 *
 * "Nothing changes" means no opt-out row for (nest, person), in whichever
 * store this branch keeps it: rollup 1's nest_email_optouts, or prd-s4 §8's
 * email_prefs(…,'off') once S4 lands.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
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
  mintKey,
  oauthToken,
  dbAll,
  dbGet,
} from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner of every nest here
let dana: User; // read collaborator on N
let stranger: User; // no access to N
let visitor: User; // reads PUB (public) and ORG (org visibility); never added
let ops: User; // license admin (server superadmin), not added
let N: string; // private nest "Pricing research"
let PUB: string; // public nest
let ORG: string; // org-visible nest

const deep = (id: string) => `/mcp/nests/${id}`;

async function optedOut(nestId: string, userId: string): Promise<boolean> {
  const a = await dbGet("SELECT 1 AS x FROM nest_email_optouts WHERE nest_id = ? AND user_id = ?", [nestId, userId]).catch(() => null);
  const b = await dbGet("SELECT 1 AS x FROM email_prefs WHERE nest_id = ? AND user_id = ?", [nestId, userId]).catch(() => null);
  return !!(a || b);
}
async function askRows(userId: string, nestId: string): Promise<number> {
  return (await dbAll("SELECT 1 FROM hootie_asks WHERE user_id = ? AND nest_id = ?", [userId, nestId])).length;
}
const NOT_ACCESSIBLE = (id: string) => `Nest not found or not accessible: \\"${id}\\". Use nest_index to see what these credentials can read.`;

beforeAll(async () => {
  clearEnv();
  defaultEnv();
  installModelMock();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com", features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  dana = await registerUser(app, "dana@example.com", "Dana Diaz");
  await resetAuthRateLimit();
  stranger = await registerUser(app, "stranger@else.test", "Stranger");
  visitor = await registerUser(app, "visitor@example.com", "Vic Visitor");
  await resetAuthRateLimit();
  ops = await registerUser(app, "ops@example.com", "Ops Admin");
  await resetAuthRateLimit();

  const mk = async (name: string) => {
    const r = await jsonRequest(app, "POST", "/nests", { name }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const id = r.data.nest.id as string;
    const d = await jsonRequest(app, "POST", `/nests/${id}/nodes`, { title: "Pricing plan", content: "Three tiers: free, team and enterprise." }, priya.apiKey);
    expect(d.status, JSON.stringify(d.data)).toBeLessThan(300);
    return id;
  };
  N = await mk("Pricing research");
  const add = await jsonRequest(app, "POST", `/nests/${N}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey);
  expect(add.status, JSON.stringify(add.data)).toBe(201);
  PUB = await mk("Public pricing");
  expect((await jsonRequest(app, "PATCH", `/nests/${PUB}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey)).status).toBe(200);
  ORG = await mk("Org pricing");
  expect((await jsonRequest(app, "PATCH", `/nests/${ORG}/visibility`, { visibility: "org" }, priya.apiKey)).status).toBe(200);
});

afterAll(async () => {
  uninstallModelMock();
  clearEnv();
  await env.cleanup();
});

beforeEach(async () => {
  model.reset();
  model.text = "Three tiers. See [[Pricing plan]].";
  defaultEnv();
  await resetAuthRateLimit();
});

describe("Access gaps: a stranger on the per-nest email switch", () => {
  it("GAP R1-1 a stranger's GET /nests/:id/email/me is refused and hides the nest (404 or 403, no name, no subscribed)", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${N}/email/me`, undefined, stranger.apiKey);
    expect([403, 404]).toContain(r.status);
    expect(JSON.stringify(r.data ?? {})).not.toContain("Pricing research");
    expect(r.data?.subscribed).toBeUndefined();
  });

  it("GAP R1-2 a stranger's PUT /nests/:id/email/me { subscribed: false } is refused and writes nothing", async () => {
    const r = await jsonRequest(app, "PUT", `/nests/${N}/email/me`, { subscribed: false }, stranger.apiKey);
    expect([403, 404]).toContain(r.status);
    expect(JSON.stringify(r.data ?? {})).not.toContain("Pricing research");
    expect(await optedOut(N, stranger.userId)).toBe(false);
  });

  it("GAP R1-3 context_nest_email on a nest the caller can't read: 'Nest not found or not accessible', read and set; nothing written", async () => {
    const tok = await oauthToken(app, stranger.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const read = await callTool(app, "/mcp", "context_nest_email", { nest: N }, tok);
    expect(read.isError).toBe(true);
    expect(read.all).toContain(NOT_ACCESSIBLE(N));
    expect(read.data?.subscribed).toBeUndefined();
    const set = await callTool(app, "/mcp", "context_nest_email", { nest: N, subscribed: false }, tok);
    expect(set.isError).toBe(true);
    expect(set.all).toContain(NOT_ACCESSIBLE(N));
    expect(await optedOut(N, stranger.userId)).toBe(false);
  });
});

describe("Access gaps: public and visibility-only readers (prd.md §21 A4)", () => {
  for (const [label, nest] of [
    ["public", () => PUB],
    ["org-visible", () => ORG],
  ] as const) {
    it(`GAP R1-4 (${label}) a reader who was never added: GET and PUT /nests/:id/email/me are 403, nothing changes`, async () => {
      const id = nest();
      const get = await jsonRequest(app, "GET", `/nests/${id}/email/me`, undefined, visitor.apiKey);
      expect(get.status, JSON.stringify(get.data)).toBe(403);
      expect(get.data?.subscribed).toBeUndefined();
      const put = await jsonRequest(app, "PUT", `/nests/${id}/email/me`, { subscribed: false }, visitor.apiKey);
      expect(put.status, JSON.stringify(put.data)).toBe(403);
      expect(await optedOut(id, visitor.userId)).toBe(false);
    });

    it(`GAP R1-4 (${label}) the same reader: context_nest_email read and set are UNAUTHORIZED_ACTION, nothing changes`, async () => {
      const id = nest();
      const tok = await oauthToken(app, visitor.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
      const read = await callTool(app, "/mcp", "context_nest_email", { nest: id }, tok);
      expect(read.isError).toBe(true);
      expect(read.all).toContain("UNAUTHORIZED_ACTION");
      expect(read.data?.subscribed).toBeUndefined();
      const set = await callTool(app, "/mcp", "context_nest_email", { nest: id, subscribed: false }, tok);
      expect(set.isError).toBe(true);
      expect(set.all).toContain("UNAUTHORIZED_ACTION");
      expect(await optedOut(id, visitor.userId)).toBe(false);
    });

    it(`GAP R1-5 (${label}) the same reader: context_ask_nest is refused 'Not found' (D16) on /mcp, /nests/<id>/mcp and the deep link; no model call, no ask counted`, async () => {
      const id = nest();
      const onMcp = await callTool(
        app,
        "/mcp",
        "context_ask_nest",
        { nest: id, question: "What are the tiers?" },
        await oauthToken(app, visitor.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" }),
      );
      const onNestMcp = await callTool(app, `/nests/${id}/mcp`, "context_ask_nest", { question: "What are the tiers?" }, visitor.apiKey);
      const onDeep = await callTool(
        app,
        deep(id),
        "context_ask_nest",
        { question: "What are the tiers?" },
        await oauthToken(app, visitor.email, { resource: `${BASE}${deep(id)}`, scope: "nests:read nests:write" }),
      );
      for (const [where, r] of [
        ["/mcp", onMcp],
        ["/nests/<id>/mcp", onNestMcp],
        ["deep link", onDeep],
      ] as const) {
        expect(r.isError, `${where}: ${r.all.slice(0, 300)}`).toBe(true);
        expect(r.all, where).toMatch(/not found/i);
      }
      expect(model.calls).toHaveLength(0);
      expect(await askRows(visitor.userId, id)).toBe(0);
    });
  }
});

describe("Access gaps: a non-member server admin", () => {
  it("GAP R1-6 Ops (license admin, not added): GET and PUT /nests/:id/email/me are refused; nothing written", async () => {
    const get = await jsonRequest(app, "GET", `/nests/${N}/email/me`, undefined, ops.apiKey);
    expect([403, 404]).toContain(get.status);
    expect(get.data?.subscribed).toBeUndefined();
    const put = await jsonRequest(app, "PUT", `/nests/${N}/email/me`, { subscribed: false }, ops.apiKey);
    expect([403, 404]).toContain(put.status);
    expect(await optedOut(N, ops.userId)).toBe(false);
  });

  it("GAP R1-6 Ops: context_nest_email read and set on N are hidden (not found), and nothing is written", async () => {
    const tok = await oauthToken(app, ops.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const read = await callTool(app, "/mcp", "context_nest_email", { nest: N }, tok);
    expect(read.isError).toBe(true);
    expect(read.all).toMatch(/not found/i);
    expect(read.data?.subscribed).toBeUndefined();
    const set = await callTool(app, "/mcp", "context_nest_email", { nest: N, subscribed: false }, tok);
    expect(set.isError).toBe(true);
    expect(set.all).toMatch(/not found/i);
    expect(await optedOut(N, ops.userId)).toBe(false);
  });

  it("GAP R1-7 Ops: context_ask_nest at the deep link /mcp/nests/<N> is refused (D16); no model call, no ask counted", async () => {
    const tok = await oauthToken(app, ops.email, { resource: `${BASE}${deep(N)}`, scope: "nests:read nests:write" });
    const r = await callTool(app, deep(N), "context_ask_nest", { question: "What are the tiers?" }, tok);
    expect(r.isError, r.all.slice(0, 300)).toBe(true);
    // The deep link refuses at the gate, as for any non-member (EX-161).
    expect(r.all).toMatch(/not found|not accessible|no access|can't open this nest/i);
    expect(model.calls).toHaveLength(0);
    expect(await askRows(ops.userId, N)).toBe(0);
  });
});

describe("Access gaps: a read-only key", () => {
  it("GAP R1-8 PUT /nests/:id/email/me with Dana's read-only key is 403; her switch is unchanged", async () => {
    const ro = await mintKey(app, dana.apiKey, { capability: "read", nest_id: N });
    const put = await jsonRequest(app, "PUT", `/nests/${N}/email/me`, { subscribed: false }, ro);
    expect(put.status, JSON.stringify(put.data)).toBe(403);
    expect(await optedOut(N, dana.userId)).toBe(false);
    const me = await jsonRequest(app, "GET", `/nests/${N}/email/me`, undefined, dana.apiKey);
    expect(me.status).toBe(200);
    expect(me.data.subscribed).toBe(true);
  });
});
