/**
 * PR #818 review: an app signed in with OAuth reaches a nest on MCP as the
 * person is in it, never through the server-admin override — the same rule
 * REST follows (PO-1969 SF-10). Keys keep the override.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { BASE, defaultEnv, clearEnv, callTool, initialize, oauthToken } from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

const NO_ACCESS = "You can't open this nest, or it doesn't exist. Ask the person who shared it to add you, then reconnect.";
const deep = (id: string) => `/mcp/nests/${id}`;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let root: User; // server superadmin, member of nothing
let N = "";

beforeAll(async () => {
  clearEnv();
  defaultEnv();
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@asmember.test"] });
  owner = await registerUser(app, "owner@asmember.test", "Owner");
  root = await registerUser(app, "root@asmember.test", "Root");
  await resetAuthRateLimit();
  N = (await jsonRequest(app, "POST", "/nests", { name: "Private plans" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${N}/nodes`, { title: "Secret plan", content: "ASMEMBER_SENTINEL body." }, owner.apiKey);
}, 240_000);

afterAll(async () => {
  clearEnv();
  await env.cleanup();
});

describe("MCP: an OAuth app resolves as the person, not the admin override", () => {
  it("a non-member server admin's OAuth app at /mcp/nests/<N> gets the no-access sentence", async () => {
    const tok = await oauthToken(app, root.email, { resource: `${BASE}${deep(N)}`, scope: "nests:read nests:write" });
    const init = await initialize(app, deep(N), tok);
    expect(init.status).toBe(200);
    expect(init.body?.result?.instructions).toBe(NO_ACCESS);
  });

  it("a non-member server admin's OAuth app on /mcp cannot read the nest's documents", async () => {
    const tok = await oauthToken(app, root.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const r = await callTool(app, "/mcp", "context_search", { nest: N, query: "plan" }, tok);
    expect(r.all).not.toContain("ASMEMBER_SENTINEL");
    expect(r.all).not.toContain("Secret plan");
  });

  it("guard: the same admin's cnst_ key keeps the admin override at /mcp/nests/<N>", async () => {
    const init = await initialize(app, deep(N), root.apiKey);
    expect(init.status).toBe(200);
    expect(init.body?.result?.instructions).not.toBe(NO_ACCESS);
  });
});
