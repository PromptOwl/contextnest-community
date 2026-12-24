/**
 * Email a nest, rollup 2: the deny and hidden cells of the rollup 2 access
 * table that had no test (GAP R2-1 to R2-7).
 *
 * Source: Engineering Ops nest, "Email a nest 4 (PO-1936): examples and access
 * table", "Coverage gaps" and "More gaps found on a second read". Spec:
 * prd-s4.md §11 (access), prd.md §11 and §21 A4 (public and visibility-only
 * readers on the per-nest email routes: 403 on REST, refused on MCP, nothing
 * changes).
 *
 * Principals: Ops is the license-admin (ownerEmail); Sully is a server
 * superadmin who is not the license-admin. Neither is added to any nest.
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
  clearEnv,
  clearR2Env,
  r2Env,
  dbGet,
  dbAll,
  callTool,
  oauthToken,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const SUPER = "sully.super@example.com";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Person; // owner of every nest here
let dana: Person; // editor on the nests made by nest()
let lee: Person; // admin collaborator who is later removed
let visitor: Person; // reads public and org-visible nests, never added
let ops: Person; // license-admin, not added
let sully: Person; // server superadmin, not the license-admin, not added

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  r2Env();
  installModelMock();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com", superAdmins: [SUPER], features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  dana = await registerUser(app, "dana@example.com", "Dana Diaz");
  lee = await registerUser(app, "lee@example.com", "Lee Park");
  await resetAuthRateLimit();
  visitor = await registerUser(app, "visitor@example.com", "Vic Visitor");
  ops = await registerUser(app, "ops@example.com", "Ops Admin");
  sully = await registerUser(app, SUPER, "Sully Super");
  await resetAuthRateLimit();
});

afterAll(async () => {
  uninstallModelMock();
  clearEnv();
  clearR2Env();
  await env.cleanup();
});

beforeEach(async () => {
  model.reset();
  r2Env();
  await resetAuthRateLimit();
});

const tag = () => randomUUID().slice(0, 6);
async function nest(name = `Pricing research ${tag()}`, members: Array<[Person, string]> = [[dana, "write"]]) {
  const r = await jsonRequest(app, "POST", "/nests", { name }, priya.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const id = r.data.nest.id as string;
  await jsonRequest(app, "POST", `/nests/${id}/nodes`, { title: "2027 pricing tiers", content: "TIERS_CONTENT_SENTINEL" }, priya.apiKey);
  for (const [u, permission] of members) {
    const a = await jsonRequest(app, "POST", `/nests/${id}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(a.status, JSON.stringify(a.data)).toBe(201);
  }
  return { id, name };
}
const prefRows = (userId: string, nestId: string) => dbAll("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [userId, nestId]);
const optoutRows = (userId: string, nestId: string) =>
  dbAll("SELECT 1 FROM nest_email_optouts WHERE user_id = ? AND nest_id = ?", [userId, nestId]).catch(() => [] as any[]);
const repliesOn = async (nestId: string) => Number((await dbGet("SELECT email_replies FROM nests WHERE id = ?", [nestId])).email_replies);

/** A per-nest mode change by `who` on `nestId` is refused on REST and MCP, and nothing is written. */
async function expectPerNestModeRefused(who: Person, nestId: string, restStatuses: number[]) {
  const put = await jsonRequest(app, "PUT", `/nests/${nestId}/email/me`, { mode: "off" }, who.apiKey);
  expect(restStatuses, `PUT /nests/:id/email/me → ${put.status} ${JSON.stringify(put.data)}`).toContain(put.status);
  const mcp = await callTool(app, "/mcp", "context_email_settings", { nest: nestId, nest_mode: "off" }, who.apiKey);
  expect(mcp.isError, mcp.all.slice(0, 300)).toBe(true);
  expect(await prefRows(who.userId, nestId)).toEqual([]);
  expect(await optoutRows(who.userId, nestId)).toEqual([]);
}

describe("GAP R2-1 no credential on the account email routes", () => {
  it("GAP R2-1 unauthenticated GET and PATCH /me/email-settings and POST /me/seen are 401", async () => {
    const get = await app.request("/me/email-settings");
    expect(get.status).toBe(401);
    const patch = await app.request("/me/email-settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "off" }) });
    expect(patch.status).toBe(401);
    const seen = await app.request("/me/seen", { method: "POST" });
    expect(seen.status).toBe(401);
  });
});

describe("GAP R2-2 a public or visibility-only reader who was never added (prd.md §21 A4)", () => {
  for (const visibility of ["public", "org"] as const) {
    it(`GAP R2-2 (${visibility}) PUT /nests/:id/email/me { mode } is 403 and context_email_settings { nest, nest_mode } is refused; nothing is written`, async () => {
      const n = await nest(undefined, []);
      const v = await jsonRequest(app, "PATCH", `/nests/${n.id}/visibility`, visibility === "public" ? { visibility, acknowledge_public: true } : { visibility }, priya.apiKey);
      expect(v.status, JSON.stringify(v.data)).toBe(200);
      await expectPerNestModeRefused(visitor, n.id, [403]);
    });
  }
});

describe("GAP R2-3 / R2-5 server admins who aren't members can't set a per-nest mode (prd-s4.md §11)", () => {
  it("GAP R2-3 a server superadmin (not the license-admin) is refused a per-nest mode for N on REST and MCP; nothing is written", async () => {
    const n = await nest();
    await expectPerNestModeRefused(sully, n.id, [403, 404]);
  });

  it("GAP R2-5 the license-admin, not added, is refused a per-nest mode for N on REST and MCP; nothing is written", async () => {
    const n = await nest();
    await expectPerNestModeRefused(ops, n.id, [403, 404]);
  });
});

describe("GAP R2-4 principals that never receive email can't read email settings (prd-s4.md §11 'Read own mode (MCP)': deny)", () => {
  it("GAP R2-4 (hired agent) context_email_settings {} is refused and returns no settings", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    const n = await nest();
    const hire = await jsonRequest(app, "POST", `/nests/${n.id}/hire`, { kind: "key", handle: `scout${tag()}` }, priya.apiKey);
    expect(hire.status, JSON.stringify(hire.data)).toBe(201);
    const r = await callTool(app, `/nests/${n.id}/mcp`, "context_email_settings", {}, hire.data.api_key);
    expect(r.isError, r.all.slice(0, 300)).toBe(true);
    expect(r.data?.mode).toBeUndefined();
  });

  it("GAP R2-4 (is_service user) context_email_settings {} is refused and returns no settings", async () => {
    const svc = await registerUser(app, `svc-${tag()}@example.com`, "Service Bot");
    await resetAuthRateLimit();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE users SET is_service = 1 WHERE id = ?", [svc.userId]);
    const r = await callTool(app, "/mcp", "context_email_settings", {}, svc.apiKey);
    expect(r.isError, r.all.slice(0, 300)).toBe(true);
    expect(r.data?.mode).toBeUndefined();
  });

  it("GAP R2-4 (deleted user) an OAuth token of a user who was then deleted gets no settings from context_email_settings {}", async () => {
    const gone = await registerUser(app, `gone-${tag()}@example.com`, "Gone User");
    await resetAuthRateLimit();
    const tok = await oauthToken(app, gone.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const { getDb } = await import("../src/db/client.js");
    // As mcp-oauth-flow.test.ts "refuses a token whose user was removed, even without the FK cascade".
    await getDb().run("PRAGMA foreign_keys = OFF");
    try {
      await getDb().run("DELETE FROM users WHERE id = ?", [gone.userId]);
    } finally {
      await getDb().run("PRAGMA foreign_keys = ON");
    }
    const r = await callTool(app, "/mcp", "context_email_settings", {}, tok);
    expect(r.isError || r.status === 401 || r.status === 403, `${r.status} ${r.all.slice(0, 300)}`).toBe(true);
    expect(r.data?.mode).toBeUndefined();
  });
});

describe("GAP R2-6 / R2-7 the replies switch", () => {
  it("GAP R2-6 Lee, an admin collaborator who was then removed, can't set email_replies (REST or MCP); it stays on", async () => {
    const n = await nest(undefined, [[lee, "admin"]]);
    const list = await jsonRequest(app, "GET", `/nests/${n.id}/collaborators`, undefined, priya.apiKey);
    const row = ((list.data.collaborators ?? list.data) as any[]).find((c: any) => String(c.email ?? "").toLowerCase() === lee.email);
    expect(row).toBeTruthy();
    expect((await jsonRequest(app, "DELETE", `/nests/${n.id}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBeLessThan(300);
    const rest = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, lee.apiKey);
    expect([403, 404], JSON.stringify(rest.data)).toContain(rest.status);
    const mcp = await callTool(app, "/mcp", "context_nest_email", { nest: n.id, email_replies: false }, lee.apiKey);
    expect(mcp.isError, mcp.all.slice(0, 300)).toBe(true);
    expect(await repliesOn(n.id)).toBe(1);
  });

  it("GAP R2-7 a server superadmin who is not the license-admin and not added can't set email_replies (REST or MCP); it stays on", async () => {
    const n = await nest();
    const rest = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, sully.apiKey);
    expect([403, 404], JSON.stringify(rest.data)).toContain(rest.status);
    expect(JSON.stringify(rest.data ?? {})).not.toContain("TIERS_CONTENT_SENTINEL");
    const mcp = await callTool(app, "/mcp", "context_nest_email", { nest: n.id, email_replies: false }, sully.apiKey);
    expect(mcp.isError, mcp.all.slice(0, 300)).toBe(true);
    expect(await repliesOn(n.id)).toBe(1);
  });
});
