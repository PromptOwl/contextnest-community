/**
 * Email a nest, rollup 2 — the access tables: who may turn a nest's email off
 * (prd.md §5.5.1, §11; EX-72, EX-73, EX-184, EX-185) and who may read or set
 * email settings and mark themselves active (prd-s4.md §5, §11, §12;
 * EX-246–EX-248, EX-250, EX-275, EX-304).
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
  mintKey,
  oauthToken,
  signIn,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Person;
let dana: Person;
let lee: Person;
let ops: Person;

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  r2Env();
  installModelMock();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com", features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  dana = await registerUser(app, "dana@example.com", "Dana Diaz");
  lee = await registerUser(app, "lee@example.com", "Lee Park");
  await resetAuthRateLimit();
  ops = await registerUser(app, "ops@example.com", "Ops Admin");
  await resetAuthRateLimit();
});

afterAll(async () => {
  uninstallModelMock();
  clearEnv();
  clearR2Env();
  await env.cleanup();
});

beforeEach(() => {
  model.reset();
  r2Env();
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
const NOT_ADMIN = "Only a nest admin, the nest owner, or the server license-admin can update nest settings.";

describe("S2 who can turn email to a nest off (prd.md §11 'Turn email off')", () => {
  it("EX-72 Dana (editor) PATCHes { email_replies: false }: 403 with the fixed message, and the setting stays on", async () => {
    const n = await nest();
    const r = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, dana.apiKey);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.data)).toContain(NOT_ADMIN);
    const row = await dbGet("SELECT email_replies FROM nests WHERE id = ?", [n.id]);
    expect(Number(row.email_replies)).toBe(1);
  });

  it("EX-184 Lee holds the admin role in team Growth, which is shared with N: the same PATCH is 200", async () => {
    const n = await nest(undefined, []);
    const t = await jsonRequest(app, "POST", "/teams", { name: `Growth ${tag()}` }, priya.apiKey);
    expect(t.status, JSON.stringify(t.data)).toBe(201);
    const m = await jsonRequest(app, "POST", `/teams/${t.data.team.id}/members`, { email: lee.email, role: "admin" }, priya.apiKey);
    expect(m.status, JSON.stringify(m.data)).toBe(201);
    const s = await jsonRequest(app, "POST", `/nests/${n.id}/teams`, { team_id: t.data.team.id }, priya.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBe(201);
    const r = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, lee.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(Number((await dbGet("SELECT email_replies FROM nests WHERE id = ?", [n.id])).email_replies)).toBe(0);
  });

  it("EX-185 the license-admin, not added to N: the same PATCH is 200, with settings only in the response", async () => {
    const n = await nest();
    const r = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, ops.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const body = JSON.stringify(r.data);
    expect(body).toContain('"email_replies":false');
    expect(body).not.toContain("TIERS_CONTENT_SENTINEL");
    expect(body).not.toContain("2027 pricing tiers");
  });

  it("EX-73 Dana's agent, signed in with OAuth: context_nest_email { email_replies: false } is refused (only the owner or an admin)", async () => {
    const n = await nest();
    await resetAuthRateLimit();
    const token = await oauthToken(app, dana.email, { resource: `${BASE}/mcp/nests/${n.id}` });
    const r = await callTool(app, `/mcp/nests/${n.id}`, "context_nest_email", { email_replies: false }, token);
    expect(r.isError).toBe(true);
    expect(r.all).toMatch(/only the owner or an admin/i);
    expect(Number((await dbGet("SELECT email_replies FROM nests WHERE id = ?", [n.id])).email_replies)).toBe(1);
  });

  it("EX-73 (read tier) Priya's read-only key can't set email_replies either", async () => {
    const n = await nest();
    const ro = await mintKey(app, priya.apiKey, { capability: "read", nest_id: n.id });
    const r = await callTool(app, `/nests/${n.id}/mcp`, "context_nest_email", { email_replies: false }, ro);
    expect(r.isError).toBe(true);
    expect(Number((await dbGet("SELECT email_replies FROM nests WHERE id = ?", [n.id])).email_replies)).toBe(1);
  });
});

describe("S4 who can read and set email settings (prd-s4.md §11)", () => {
  it("EX-246 Priya (the owner) tries to change Dana's settings: no route takes another user (404 or 403), and Dana's mode is unchanged", async () => {
    await jsonRequest(app, "PATCH", "/me/email-settings", { mode: "digest" }, dana.apiKey);
    for (const path of [`/users/${dana.userId}/email-settings`, `/me/email-settings/${dana.userId}`]) {
      const r = await jsonRequest(app, "PATCH", path, { mode: "off" }, priya.apiKey);
      expect([403, 404], path).toContain(r.status);
    }
    const sneaky = await jsonRequest(app, "PATCH", "/me/email-settings", { mode: "off", user_id: dana.userId, email: dana.email }, priya.apiKey);
    expect(sneaky.status).toBeLessThan(500);
    const g = await jsonRequest(app, "GET", "/me/email-settings", undefined, dana.apiKey);
    expect(g.status).toBe(200);
    expect(g.data.mode).toBe("digest");
    const n = await nest();
    const put = await jsonRequest(app, "PUT", `/nests/${n.id}/email/me`, { mode: "off", user_id: dana.userId }, priya.apiKey);
    expect(put.status).toBeLessThan(500);
    expect(await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, n.id])).toBeFalsy();
  });

  it("EX-247 Dana was removed from M: { nest: M, nest_mode: 'now' } → 'Nest not found or not accessible: \"M\". …'", async () => {
    const m = await nest();
    const list = await jsonRequest(app, "GET", `/nests/${m.id}/collaborators`, undefined, priya.apiKey);
    const row = ((list.data.collaborators ?? list.data) as any[]).find((c: any) => String(c.email ?? "").toLowerCase() === dana.email);
    expect(row).toBeTruthy();
    expect((await jsonRequest(app, "DELETE", `/nests/${m.id}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBeLessThan(300);
    const r = await callTool(app, "/mcp", "context_email_settings", { nest: m.id, nest_mode: "now" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(`Nest not found or not accessible: \\"${m.id}\\".`);
    expect(await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, m.id])).toBeFalsy();
    const rest = await jsonRequest(app, "PUT", `/nests/${m.id}/email/me`, { mode: "now" }, dana.apiKey);
    expect([403, 404]).toContain(rest.status);
  });

  it("EX-248 a hired-agent principal: { mode: 'now' } → \"Agents don't receive email.\"", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    const n = await nest();
    const hire = await jsonRequest(app, "POST", `/nests/${n.id}/hire`, { kind: "key", handle: `scout${tag()}` }, priya.apiKey);
    expect(hire.status, JSON.stringify(hire.data)).toBe(201);
    const r = await callTool(app, `/nests/${n.id}/mcp`, "context_email_settings", { mode: "now" }, hire.data.api_key);
    expect(r.isError).toBe(true);
    expect(r.all).toContain("Agents don't receive email.");
  });

  it("EX-250 Dana's read-only key: { mode: 'off' } is refused at write tier, and nothing changes", async () => {
    await jsonRequest(app, "PATCH", "/me/email-settings", { mode: "digest" }, dana.apiKey);
    // Read-only keys are always nest-scoped on this server.
    const ro = await mintKey(app, dana.apiKey, { capability: "read", nest_id: (await nest()).id });
    const r = await callTool(app, "/mcp", "context_email_settings", { mode: "off" }, ro);
    expect(r.isError).toBe(true);
    expect((await jsonRequest(app, "GET", "/me/email-settings", undefined, dana.apiKey)).data.mode).toBe("digest");
    const ok = await callTool(app, "/mcp", "context_email_settings", {}, ro);
    expect(ok.isError, ok.all).toBe(false);
  });

  it("EX-304 Dana's key is scoped to Pricing research: context_email_settings {} shows only Pricing research; Q1 launch's name never appears", async () => {
    const pr = await nest(`Pricing research ${tag()}`);
    const q1 = await nest(`Q1 launch ${tag()}`);
    expect((await jsonRequest(app, "PUT", `/nests/${q1.id}/email/me`, { mode: "off" }, dana.apiKey)).status).toBe(200);
    expect((await jsonRequest(app, "PUT", `/nests/${pr.id}/email/me`, { mode: "now" }, dana.apiKey)).status).toBe(200);
    const scoped = await mintKey(app, dana.apiKey, { nest_id: pr.id });
    const r = await callTool(app, "/mcp", "context_email_settings", {}, scoped);
    expect(r.isError, r.all).toBe(false);
    expect(r.all).toContain(pr.name);
    expect(r.all).not.toContain(q1.name);
    expect(r.all).not.toContain(q1.id);
    expect(r.data.nests).toHaveLength(1);
    const other = await callTool(app, "/mcp", "context_email_settings", { nest: q1.id, nest_mode: "now" }, scoped);
    expect(other.isError).toBe(true);
    expect((await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, q1.id])).mode).toBe("off");
  });
});

describe("S4 POST /me/seen is for a focused tab only (prd-s4.md §5)", () => {
  it("EX-275 a key or an OAuth token calls POST /me/seen: 403, nothing changes; a cookie session sets last_active_at (ISO)", async () => {
    const before = await dbAll("SELECT id, last_active_at FROM sessions WHERE user_id = ?", [dana.userId]);
    const k = await app.request("/me/seen", { method: "POST", headers: { Authorization: `Bearer ${dana.apiKey}` } });
    expect(k.status).toBe(403);
    await resetAuthRateLimit();
    const token = await oauthToken(app, dana.email, { resource: `${BASE}/mcp` });
    const o = await app.request("/me/seen", { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    expect(o.status).toBe(403);
    const mid = await dbAll("SELECT id, last_active_at FROM sessions WHERE user_id = ?", [dana.userId]);
    for (const s of mid) expect(before.find((b: any) => b.id === s.id)?.last_active_at ?? null).toBe(s.last_active_at ?? null);

    await resetAuthRateLimit();
    const cookie = await signIn(app, dana.email);
    const c = await app.request("/me/seen", { method: "POST", headers: { Cookie: cookie } });
    expect(c.status).toBeLessThan(300);
    const rows = await dbAll("SELECT last_active_at FROM sessions WHERE user_id = ? AND last_active_at IS NOT NULL", [dana.userId]);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.some((r: any) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(String(r.last_active_at)))).toBe(true);
  });
});
