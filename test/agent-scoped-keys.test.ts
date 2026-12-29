/**
 * PO-1692: an API key scoped to an agent, not a user. A hired key agent
 * (agents/principals.ts) is that: its own identity, its own nest-scoped key,
 * owned by the person who hired it. These tests pin the ticket's acceptance
 * criteria that the hire already meets. Not covered here, filed as follow-ups:
 * one agent on several nests at different levels, and revoking a person's
 * agents when the person is removed from the server (PO-1580 keeps them).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
type U = { apiKey: string; email: string; userId: string };
let owner: U, editor: U, reader: U;
let nestA: string, nestC: string;
let scoutKey: string;
let scoutEmail: string;

const hire = (u: U, body: Record<string, unknown>, nest = nestA) => jsonRequest(app, "POST", `/nests/${nest}/hire`, body, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "owner@sk.test" });
  owner = await registerUser(app, "owner@sk.test");
  editor = await registerUser(app, "editor@sk.test");
  await resetAuthRateLimit();
  reader = await registerUser(app, "reader@sk.test");
  nestA = (await jsonRequest(app, "POST", "/nests", { name: "A" }, owner.apiKey)).data.nest.id;
  nestC = (await jsonRequest(app, "POST", "/nests", { name: "C" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestA}/collaborators`, { email: editor.email, permission: "write" }, owner.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestA}/collaborators`, { email: reader.email, permission: "read" }, owner.apiKey);
  const r = await hire(editor, { kind: "key", handle: "scout", config: { name: "Scout" } });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  scoutKey = r.data.api_key;
  scoutEmail = r.data.hired.principal.email;
});

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("PO-1692: a hired agent's key is scoped to the agent", () => {
  it("AC-1: the key writes in its nest and can't reach another nest", async () => {
    const w = await jsonRequest(app, "POST", `/nests/${nestA}/nodes`, { title: "Scout note", content: "found it" }, scoutKey);
    expect(w.status, JSON.stringify(w.data)).toBeLessThan(300);
    expect((await jsonRequest(app, "GET", `/nests/${nestC}`, undefined, scoutKey)).status).toBe(403);
  });

  it("AC-2: a read-only member can't hire an agent that writes for them", async () => {
    const r = await hire(reader, { kind: "key", handle: "sneaky" });
    expect(r.status).toBe(403);
  });

  it("AC-3: version history names the agent, and its identity names the person who hired it", async () => {
    const v = await jsonRequest(app, "GET", `/nests/${nestA}/nodes/nodes/scout-note/versions`, undefined, owner.apiKey);
    const authors = JSON.stringify(v.data);
    expect(authors).toContain(scoutEmail);
    expect(authors).not.toContain(editor.email);
    const me = await jsonRequest(app, "GET", `/nests/${nestA}/hire/me`, undefined, scoutKey);
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.data)).toContain(editor.email);
  });

  it("AC-6: the key can't reach sign-in, key minting, admin, nest settings or people", async () => {
    for (const [method, path, body] of [
      ["GET", "/auth/keys", undefined],
      ["POST", "/auth/keys", { label: "more" }],
      ["GET", "/admin/users", undefined],
      ["PATCH", `/nests/${nestA}/settings`, { task_rules: { ticket_numbering: false } }],
      ["POST", `/nests/${nestA}/collaborators`, { email: "x@sk.test", permission: "write" }],
    ] as const) {
      const r = await jsonRequest(app, method, path, body as any, scoutKey);
      expect([401, 403, 404], `${method} ${path} → ${r.status}`).toContain(r.status);
    }
  });

  it("AC-6 over MCP: the agent can't share the nest or grant access either", async () => {
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await app.request(`/nests/${nestA}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${scoutKey}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const text = await res.text();
      const line = text.split("\n").find((l) => l.startsWith("data: "));
      return JSON.parse(line ? line.slice(6) : text);
    };
    // Each refusal is the fence's own message, not a bad-argument error.
    for (const [name, args, refusal] of [
      ["context_share_nest", { email: "y@sk.test", permission: "write", confirm_billing: true }, "An agent can't add people to a nest."],
      ["context_grant", { target_type: "document", target: "nodes/scout-note", email: "y@sk.test", role: "write", confirm_billing: true }, "You don't have permission to share documents in this nest"],
      ["context_assign_steward", { scope: "nest", email: "y@sk.test", role: "editor", confirm_billing: true }, "You don't have permission to manage stewards."],
    ] as const) {
      const out = await call(name, args as any);
      expect(out.result?.isError, `${name}: ${JSON.stringify(out).slice(0, 200)}`).toBe(true);
      expect(out.result.content[0].text).toContain(refusal);
    }
    // Visibility is not even offered to the agent over MCP.
    expect(JSON.stringify(await call("context_set_visibility", { visibility: "public" }))).toContain("not found");
    const people = await jsonRequest(app, "GET", `/nests/${nestA}/collaborators`, undefined, owner.apiKey);
    expect(JSON.stringify(people.data)).not.toContain("y@sk.test");
  });

  it("AC-6: the key can't add stewards or teams over REST", async () => {
    const tries: Array<[string, string, unknown]> = [
      ["POST", `/nests/${nestA}/stewards`, { scope_type: "nest", email: "y@sk.test", role: "editor" }],
      ["POST", `/nests/${nestA}/teams`, { team_id: "any" }],
      ["POST", "/teams", { name: "Scout team" }],
      ["PATCH", `/nests/${nestA}/visibility`, { visibility: "public" }],
    ];
    for (const [method, path, body] of tries) {
      const r = await jsonRequest(app, method, path, body, scoutKey);
      expect([401, 403, 404], `${method} ${path} -> ${r.status} ${JSON.stringify(r.data).slice(0, 150)}`).toContain(r.status);
    }
    const stewards = await jsonRequest(app, "GET", `/nests/${nestA}/stewards`, undefined, owner.apiKey);
    expect(JSON.stringify(stewards.data)).not.toContain("y@sk.test");
  });

  it("AC-6: the key can't approve an access request, which would raise a person's access", async () => {
    const ask = await jsonRequest(app, "POST", `/nests/${nestA}/access-requests`, { target_type: "nest", target_id: nestA, level: "write" }, reader.apiKey);
    expect(ask.status, JSON.stringify(ask.data)).toBeLessThan(300);
    const r = await jsonRequest(app, "POST", `/nests/${nestA}/access-requests/${ask.data.request.id}/approve`, {}, scoutKey);
    expect(r.status, JSON.stringify(r.data)).toBe(403);
    const people = await jsonRequest(app, "GET", `/nests/${nestA}/collaborators`, undefined, owner.apiKey);
    const row = (people.data.collaborators ?? people.data).find((p: any) => p.email === reader.email);
    expect(row.permission).toBe("read");
  });

  it("the agent can still read the people list, which its tools use to name people", async () => {
    expect((await jsonRequest(app, "GET", `/nests/${nestA}/collaborators`, undefined, scoutKey)).status).toBe(200);
  });

  it("AC-5: letting it go stops the key at once", async () => {
    const gone = await jsonRequest(app, "DELETE", `/nests/${nestA}/hire/key/scout`, undefined, editor.apiKey);
    expect(gone.status, JSON.stringify(gone.data)).toBeLessThan(300);
    expect([401, 403]).toContain((await jsonRequest(app, "GET", `/nests/${nestA}`, undefined, scoutKey)).status);
  });
});
