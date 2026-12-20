/**
 * PO-1983 D1, MCP parity: the server-level MCP `nest_index` carries the same
 * `me` as GET /index?format=json — exactly { id, email, name } — in its
 * structured result. An MCP OAuth token and a cnst_ key both get it; open
 * mode's shared anonymous user gets none.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, resetAuthRateLimit } from "./helpers.js";

const BASE = "https://nest.example.com";

let env: ReturnType<typeof setupTestEnv>;
let app: any;

async function nestIndex(headers: Record<string, string> = {}) {
  const res: Response = await app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nest_index", arguments: {} } }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  const text = await res.text();
  const body = ct.includes("application/json")
    ? JSON.parse(text)
    : JSON.parse(text.split("\n").find((l) => l.startsWith("data: "))!.slice("data: ".length));
  expect(body.error).toBeUndefined();
  return { raw: text, result: body.result };
}

beforeAll(() => {
  env = setupTestEnv();
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = BASE;
});

afterAll(() => {
  delete process.env.MCP_OAUTH_ENABLED;
  delete process.env.PUBLIC_BASE_URL;
  env.cleanup();
});

describe("PO-1983 D1: MCP nest_index tells a signed-in caller who they are", () => {
  let misha: { apiKey: string; userId: string; email: string };

  beforeAll(async () => {
    app = await createTestApp("key");
    misha = await registerUser(app, "misha@po1983mcp.test", "Misha");
    await resetAuthRateLimit();
  }, 120_000);

  it("an MCP OAuth token gets `me` = the person, exactly id, email, name", async () => {
    const store = await import("../src/auth/oauth-store.js");
    const { accessToken } = await store.issueTokens({
      userId: misha.userId,
      clientId: "po-1983-mcp",
      clientName: "Product canvas",
      scope: "nests:read nests:write",
      resource: `${BASE}/mcp`,
      withRefresh: false,
    });
    const { result, raw } = await nestIndex({ Authorization: `Bearer ${accessToken}` });
    expect(result.structuredContent.me).toEqual({ id: misha.userId, email: misha.email, name: "Misha" });
    expect(raw).not.toContain(accessToken);
    // Clients that forward only the text still learn who they are.
    expect(result.content[0].text).toContain(`Signed in as Misha <${misha.email}>`);
  });

  it("a cnst_ key gets `me` = the key's owner, exactly id, email, name", async () => {
    expect(misha.apiKey.startsWith("cnst_")).toBe(true);
    const { result, raw } = await nestIndex({ Authorization: `Bearer ${misha.apiKey}` });
    expect(result.structuredContent.me).toEqual({ id: misha.userId, email: misha.email, name: "Misha" });
    expect(Array.isArray(result.structuredContent.nests)).toBe(true);
    expect(result.content[0].text).toContain(`Signed in as Misha <${misha.email}>`);
    expect(raw).not.toContain(misha.apiKey);
  });
});

describe("PO-1983 D1: open mode's anonymous user gets no `me` from nest_index", () => {
  beforeAll(async () => {
    app = await createTestApp("open");
  }, 120_000);

  it("the tool description says nest_index answers who you are", async () => {
    const { SERVER_TOOL_DEFINITIONS } = await import("../src/mcp/server-routes.js");
    const def = SERVER_TOOL_DEFINITIONS.find((t) => t.name === "nest_index")!;
    expect(def.description).toMatch(/who you are signed in as/);
  });

  it("no credential in open mode: nest_index answers, without `me`", async () => {
    const { result } = await nestIndex();
    expect(result.structuredContent).toBeDefined();
    expect(result.structuredContent.me).toBeUndefined();
    expect(result.content[0].text).not.toContain("Signed in as");
  });
});
