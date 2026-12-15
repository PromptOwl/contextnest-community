/**
 * "Opens on" (PO-1627, One nest shape story 1): which of a nest's three views,
 * Chat, Documents or Stream, it opens on. Owners and admins set it; anyone
 * who can read the nest reads it; Documents is the default. REST
 * (GET/PATCH /nests/:id/settings `opens_on`, GET /nests/:id `nest.opens_on`)
 * and MCP (`context_opens_on`) answer the same.
 *
 * EX-1 / EX-2 are the server half of the epic's examples (the UI half is
 * ui/src/lib/nest-tabs.test.ts); EX-6 here is the denied write.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner
let dana: User; // editor
let vic: User; // viewer
let sal: User; // no access
let nestId: string;

async function rpc(path: string, method: string, params: Record<string, unknown>, apiKey: string) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return { status: res.status, body: await res.json() };
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, body: line ? JSON.parse(line.slice("data: ".length)) : { raw: text } };
}
async function callTool(apiKey: string, args: Record<string, unknown>) {
  const { body } = await rpc(`/nests/${nestId}/mcp`, "tools/call", { name: "context_opens_on", arguments: args }, apiKey);
  return {
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
  };
}
const settings = (u: User) => jsonRequest(app, "GET", `/nests/${nestId}/settings`, undefined, u.apiKey);
const patch = (u: User, body: unknown) => jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, body, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal@else.test", "Sal");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
});

afterAll(async () => {
  await env.cleanup();
});

describe("EX-2: a nest with no choice made opens on Documents", () => {
  it("GET /nests/:id/settings says documents for everyone who reads the nest", async () => {
    for (const u of [priya, dana, vic]) {
      const r = await settings(u);
      expect(r.status).toBe(200);
      expect(r.data.opens_on).toBe("documents");
    }
  });

  it("GET /nests/:id carries it on the nest, so a client can open the right view at once", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, vic.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.nest.opens_on).toBe("documents");
  });

  it("MCP context_opens_on reads the same", async () => {
    const r = await callTool(vic.apiKey, {});
    expect(r.isError, r.text).toBe(false);
    expect(r.data).toMatchObject({ opens_on: "documents" });
  });
});

describe("EX-1: the owner sets Opens on: Chat and every member reads it", () => {
  it("PATCH by the owner saves it", async () => {
    const r = await patch(priya, { opens_on: "chat" });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.opens_on).toBe("chat");
  });

  it("members read chat over REST and MCP", async () => {
    for (const u of [dana, vic]) {
      expect((await settings(u)).data.opens_on).toBe("chat");
      expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, u.apiKey)).data.nest.opens_on).toBe("chat");
      expect((await callTool(u.apiKey, {})).data).toMatchObject({ opens_on: "chat" });
    }
  });

  it("MCP by the owner sets stream, and REST reads it back (parity)", async () => {
    const r = await callTool(priya.apiKey, { opens_on: "stream" });
    expect(r.isError, r.text).toBe(false);
    expect(r.data).toMatchObject({ opens_on: "stream" });
    expect((await settings(vic)).data.opens_on).toBe("stream");
  });

  it("an unknown view is refused on both surfaces, and nothing changes", async () => {
    const rest = await patch(priya, { opens_on: "board" });
    expect(rest.status).toBe(400);
    const mcp = await callTool(priya.apiKey, { opens_on: "board" });
    expect(mcp.isError).toBe(true);
    expect((await settings(priya)).data.opens_on).toBe("stream");
  });

  it("documents puts it back to the default", async () => {
    expect((await patch(priya, { opens_on: "documents" })).data.opens_on).toBe("documents");
  });
});

describe("EX-6 (denied): only an owner or admin changes where the nest opens", () => {
  it("an editor and a viewer are refused over REST, and the value is unchanged", async () => {
    for (const u of [dana, vic]) {
      const r = await patch(u, { opens_on: "chat" });
      expect(r.status).toBe(403);
    }
    expect((await settings(priya)).data.opens_on).toBe("documents");
  });

  it("an editor and a viewer are refused over MCP, and the value is unchanged", async () => {
    for (const u of [dana, vic]) {
      const r = await callTool(u.apiKey, { opens_on: "chat" });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/owner or an admin/i);
    }
    expect((await settings(priya)).data.opens_on).toBe("documents");
  });

  it("someone with no access learns nothing: 404 on REST, not found on MCP", async () => {
    expect((await settings(sal)).status).toBe(404);
    expect([403, 404]).toContain((await patch(sal, { opens_on: "chat" })).status);
    const r = await callTool(sal.apiKey, {});
    expect(r.isError).toBe(true);
    expect(r.text).not.toMatch(/documents|chat|stream/);
  });
});
