/**
 * Billing confirmation (pricing spec v21, CU-wdqcq04t06; PO-1807): a role change
 * that moves someone from viewer (free) to a seat (owner, admin, reviewer or
 * editor) is refused with 409
 * billing_confirm until the caller confirms — X-Confirm-Billing on REST,
 * confirm_billing on MCP. Demotions, viewers and your own new nest never ask.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, resetAuthRateLimit } from "./helpers";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
type U = { apiKey: string; userId: string; email: string };
let owner: U, alice: U, bob: U, carol: U, dan: U, erin: U, fay: U, hank: U, ivy: U, kai: U;
let nestId: string;
// Unlimited, so only the confirmation gate is in play (plan caps: plan-limits.test.ts).
const entitlement: Record<string, any> = {
  plan: "enterprise",
  maxUsers: null,
  maxAccountOwners: null,
};

/** jsonRequest always confirms; this sends the header only when asked. */
async function req(method: string, path: string, body: unknown, u: U, confirm = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` };
  if (confirm) headers["X-Confirm-Billing"] = "true";
  const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}

/** Refused without the header, saved with it; returns the confirmed response. */
async function confirmRequired(method: string, path: string, body: unknown, u: U, change: Record<string, unknown>) {
  const refused = await req(method, path, body, u);
  expect(refused.status).toBe(409);
  expect(refused.data.code).toBe("billing_confirm");
  expect(refused.data.changes).toEqual([expect.objectContaining(change)]);
  const saved = await req(method, path, body, u, true);
  expect(saved.status).toBeLessThan(300);
  return saved;
}

async function mcp(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return body.result as { content: { text: string }[]; structuredContent?: any; isError?: boolean };
}

const collabId = async (email: string) => {
  const people = await req("GET", `/nests/${nestId}/collaborators`, undefined, alice);
  return (people.data.collaborators ?? people.data).find((c: any) => c.email === email).id;
};

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "owner@co.com", entitlement });
  owner = await registerUser(app, "owner@co.com");
  alice = await registerUser(app, "alice@co.com");
  bob = await registerUser(app, "bob@co.com");
  await resetAuthRateLimit();
  carol = await registerUser(app, "carol@co.com");
  dan = await registerUser(app, "dan@co.com");
  erin = await registerUser(app, "erin@co.com");
  await resetAuthRateLimit();
  fay = await registerUser(app, "fay@co.com");
  hank = await registerUser(app, "hank@co.com");
  ivy = await registerUser(app, "ivy@co.com");
  await resetAuthRateLimit();
  kai = await registerUser(app, "kai@co.com");
  const n = await req("POST", "/nests", { name: "Alice" }, alice);
  expect(n.status).toBe(201);
  nestId = n.data.id ?? n.data.nest?.id;
  // PO-1868: on a private nest every role is a seat; these are the public-nest classes.
  expect((await req("PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, alice)).status).toBe(200);
});

afterAll(() => env.cleanup());

describe("billing confirmation on a raise", () => {
  it("creating your own nest never asks (plan cap only)", async () => {
    expect((await req("POST", "/nests", { name: "Bob" }, bob)).status).toBe(201);
  });

  it("adding a viewer is free, so it never asks", async () => {
    expect((await req("POST", `/nests/${nestId}/collaborators`, { email: carol.email, permission: "read" }, alice)).status).toBe(201);
  });

  it("collaborator invite: write takes a seat", async () => {
    const res = await req("POST", `/nests/${nestId}/collaborators`, { email: erin.email, permission: "write" }, alice);
    expect(res.status).toBe(409);
    // No user id: the answer is the same whether or not the address has an account (PO-1637).
    expect(res.data.changes).toEqual([{ email: erin.email, from: "viewer", to: "user" }]);
    expect((await req("POST", `/nests/${nestId}/collaborators`, { email: erin.email, permission: "write" }, alice, true)).status).toBe(201);
  });

  it("collaborator role change: viewer → editor asks (viewer → seat); editor → admin is the same seat and never asks", async () => {
    const id = await collabId(carol.email);
    await confirmRequired("PATCH", `/nests/${nestId}/collaborators/${id}`, { permission: "write" }, alice, {
      email: carol.email,
      from: "viewer",
      to: "user",
    });
    expect((await req("PATCH", `/nests/${nestId}/collaborators/${id}`, { permission: "admin" }, alice)).status).toBe(200);
  });

  it("a demotion or same-class change never asks", async () => {
    const id = await collabId(carol.email);
    expect((await req("PATCH", `/nests/${nestId}/collaborators/${id}`, { permission: "read" }, alice)).status).toBe(200);
  });

  it("steward: a reviewer bills as a user", async () => {
    await confirmRequired(
      "POST",
      `/nests/${nestId}/stewards`,
      { scope: "nest", users: [{ email: dan.email, role: "reviewer" }] },
      alice,
      { email: dan.email, from: "viewer", to: "user" },
    );
  });

  it("document grant: write takes a seat", async () => {
    await confirmRequired(
      "POST",
      `/nests/${nestId}/grants`,
      { target_type: "folder", target: "nodes/gtm", email: fay.email, role: "write" },
      alice,
      { email: fay.email, from: "viewer", to: "user" },
    );
  });

  it("team: sharing onto a nest raises every member it moves up", async () => {
    const team = await req("POST", "/teams", { name: "Writers" }, alice, true);
    const teamId = team.data.team.id;
    // Unshared, a team role reaches no nest: nothing to confirm.
    const add = await req("POST", `/teams/${teamId}/members`, { email: "gina@co.com", role: "editor" }, alice);
    expect(add.status).toBe(201);
    await confirmRequired("POST", `/nests/${nestId}/teams`, { team_id: teamId }, alice, {
      email: "gina@co.com",
      from: "viewer",
      to: "user",
    });
  });

  it("superadmin: a new Account Owner bills as a user", async () => {

    await confirmRequired("POST", "/admin/super-admins", { email: hank.email }, owner, {
      email: hank.email,
      from: "viewer",
      to: "user",
    });
  });

  const requestStatus = async (id: string) => {
    const all = await req("GET", `/nests/${nestId}/access-requests?status=all`, undefined, alice);
    return all.data.requests.find((r: any) => r.id === id).status;
  };

  it("access request: an unconfirmed approve leaves it pending; confirmed, it grants", async () => {
    expect((await req("POST", `/nests/${nestId}/collaborators`, { email: ivy.email, permission: "read" }, alice)).status).toBe(201);
    const filed = await req("POST", `/nests/${nestId}/access-requests`, { target_type: "nest", level: "write" }, ivy);
    expect(filed.status).toBe(201);
    const id = filed.data.request.id;
    expect((await req("POST", `/nests/${nestId}/access-requests/${id}/approve`, {}, alice)).status).toBe(409);
    expect(await requestStatus(id)).toBe("pending");
    await confirmRequired("POST", `/nests/${nestId}/access-requests/${id}/approve`, {}, alice, {
      email: ivy.email,
      from: "viewer",
      to: "user",
    });
    expect(await requestStatus(id)).toBe("approved");
  });

  it("access request over MCP: same, with confirm_billing", async () => {
    expect((await req("POST", `/nests/${nestId}/collaborators`, { email: kai.email, permission: "read" }, alice)).status).toBe(201);
    const filed = await req("POST", `/nests/${nestId}/access-requests`, { target_type: "nest", level: "write" }, kai);
    const id = filed.data.request.id;
    const refused = await mcp(alice.apiKey, "context_resolve_access_request", { request_id: id, decision: "approve" });
    expect(refused.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    expect(await requestStatus(id)).toBe("pending");
    const ok = await mcp(alice.apiKey, "context_resolve_access_request", {
      request_id: id,
      decision: "approve",
      confirm_billing: true,
    });
    expect(ok.isError).toBeFalsy();
    expect(await requestStatus(id)).toBe("approved");
  });

  it("MCP: confirm_billing is harmless on a tool that grants nothing", async () => {
    const res = await mcp(alice.apiKey, "context_create", {
      title: "Plain doc",
      content: "x",
      confirm_billing: true,
    });
    expect(res.isError).toBeFalsy();
  });

  it("MCP: the tool names the change, and confirm_billing saves it", async () => {
    const refused = await mcp(alice.apiKey, "context_share_nest", { email: "jo@co.com", permission: "write" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/jo@co\.com \(viewer → seat\).*confirm_billing: true/);
    expect(refused.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    const saved = await mcp(alice.apiKey, "context_share_nest", {
      email: "jo@co.com",
      permission: "write",
      confirm_billing: true,
    });
    expect(saved.isError).toBeFalsy();
    expect(saved.content[0].text).toMatch(/as editor/);
  });

  it("team share over MCP: refused, then saved with confirm_billing", async () => {
    const team = await req("POST", "/teams", { name: "Reviewers" }, alice, true);
    const teamId = team.data.team.id;
    await req("POST", `/teams/${teamId}/members`, { email: "lena@co.com", role: "editor" }, alice);
    const refused = await mcp(alice.apiKey, "context_nest_teams", { action: "share", team_id: teamId });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    const saved = await mcp(alice.apiKey, "context_nest_teams", {
      action: "share",
      team_id: teamId,
      confirm_billing: true,
    });
    expect(saved.isError).toBeFalsy();
  });

  it("steward over MCP: refused, then saved with confirm_billing", async () => {
    const args = { scope: "nest", email: "rev@co.com", role: "reviewer" };
    const refused = await mcp(alice.apiKey, "context_assign_steward", args);
    expect(refused.structuredContent).toMatchObject({ code: "BILLING_CONFIRMATION_REQUIRED" });
    const saved = await mcp(alice.apiKey, "context_assign_steward", { ...args, confirm_billing: true });
    expect(saved.isError).toBeFalsy();
    expect(saved.content[0].text).toMatch(/Assigned \*\*rev@co\.com\*\* as reviewer/);
  });

  it("a plan that has no room asks first, then refuses (402) once confirmed", async () => {
    Object.assign(entitlement, { plan: "free", maxUsers: 1, maxAccountOwners: 1 });
    // The unconfirmed answer is the same for everyone (PO-1637), so the confirm comes first.
    expect((await req("POST", `/nests/${nestId}/collaborators`, { email: "kim@co.com", permission: "write" }, alice)).status).toBe(409);
    const res = await req("POST", `/nests/${nestId}/collaborators`, { email: "kim@co.com", permission: "write" }, alice, true);
    expect(res.status).toBe(402);
    expect(res.data.code).toBe("plan_limit");
  });

  it("EX-9 context_grant write for an 11th person over MCP is refused, the same as REST", async () => {
    // Given: a Free server with every seat in use.
    const { countBilled } = await import("../src/auth/seats.js");
    Object.assign(entitlement, { plan: "free", maxUsers: (await countBilled()).users, maxAccountOwners: 1 });
    const args = { email: "eleven@co.com", target_type: "folder", target: "nodes/gtm", role: "write" };
    // When: an agent grants write to a new person, first unconfirmed, then confirmed.
    const asked = await mcp(alice.apiKey, "context_grant", args);
    const refused = await mcp(alice.apiKey, "context_grant", { ...args, confirm_billing: true });
    // Then: it asks viewer → seat, and once confirmed it is refused like REST's 402 plan_limit.
    expect(asked.structuredContent).toMatchObject({
      code: "BILLING_CONFIRMATION_REQUIRED",
      changes: [expect.objectContaining({ email: "eleven@co.com", from: "viewer", to: "user" })],
    });
    expect(asked.content[0].text).toMatch(/eleven@co\.com \(viewer → seat\)/);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/plan includes \d+ seats? .*all are in use/);
    const grants = await req("GET", `/nests/${nestId}/grants`, undefined, alice);
    expect(grants.data.grants.map((g: any) => g.email)).not.toContain("eleven@co.com");
  });
});
