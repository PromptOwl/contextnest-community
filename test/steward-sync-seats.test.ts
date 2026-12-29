/**
 * PO-1807 QA round 1: the stewards.yaml sync and the other grant paths follow
 * the seat rule. A seat is an owner, admin, reviewer or editor; viewers are
 * free. Free allows 10 seats; here they are filled with editors.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

type U = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: U, alice: U, asker: U;
let nestId: string;
const entitlement: Record<string, any> = { plan: "free", maxUsers: 10, maxAccountOwners: 1 };
const SEATS_FULL = /plan includes 10 seats .*all are in use/;
// Already a seat (an editor), so this reviewer row costs nothing.
const BASE = "editor-0@co.com";

/** jsonRequest always confirms; this sends X-Confirm-Billing only when asked. */
async function req(method: string, path: string, body: unknown, u: U, confirm = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` };
  if (confirm) headers["X-Confirm-Billing"] = "true";
  const res = await app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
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

const seats = async () => {
  const { countBilled } = await import("../src/auth/seats.js");
  return (await countBilled()).users;
};

/** Write the nest's stewards.yaml: nest-scope rows, one per [email, role]. */
function writeStewards(rows: Array<[string, string]>) {
  const dir = join(env.dataDir, "nests", nestId);
  mkdirSync(dir, { recursive: true });
  // One line per entry (the two-line form is covered by po-1888 below).
  const body = rows.map(([email, role]) => `  - email: ${email}, role: ${role}\n`).join("");
  writeFileSync(join(dir, "stewards.yaml"), `version: 1\nnest:\n${body}`);
}

const sync = (confirm: boolean) => req("POST", `/nests/${nestId}/stewards/sync`, {}, alice, confirm);

/** The active steward rows, as "email:role". */
async function stewards(): Promise<string[]> {
  const res = await req("GET", `/nests/${nestId}/stewards`, undefined, alice);
  return res.data.stewards.map((s: any) => `${s.userEmail}:${s.role}`).sort();
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "owner@co.com", entitlement });
  owner = await registerUser(app, "owner@co.com"); // seat 1: the Account Owner
  alice = await registerUser(app, "alice@co.com");
  await resetAuthRateLimit();
  asker = await registerUser(app, "asker@co.com");
  const n = await req("POST", "/nests", { name: "Alice" }, alice, true); // seat 2
  nestId = n.data.id ?? n.data.nest?.id;
  // PO-1868: on a private nest every role is a seat; viewers are free on a public one.
  expect((await req("PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, alice)).status).toBe(200);
  // Seats 3-10: eight editors on Alice's nest.
  const { getDb } = await import("../src/db/client.js");
  for (let i = 0; i < 8; i++) {
    const id = randomUUID();
    await getDb().run("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)", [
      id, `editor-${i}@co.com`, null, "x",
    ]);
    await getDb().run(
      "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES (?, ?, ?, 'write', ?)",
      [randomUUID(), nestId, id, alice.userId],
    );
  }
  // The roster the file starts from: one reviewer who already holds a seat.
  writeStewards([[BASE, "reviewer"]]);
  expect((await sync(true)).status).toBe(200);
  expect(await stewards()).toEqual([`${BASE}:reviewer`]);
});

afterAll(() => env.cleanup());

describe("PO-1807 the stewards.yaml sync takes seats like any other grant", () => {
  it("EX-11 a confirmed sync that adds a new editor to a full Free server is refused 402 plan_limit, and nothing changes", async () => {
    // Given: 10 of 10 seats; the file adds a new person as editor.
    const before = await seats();
    writeStewards([[BASE, "reviewer"], ["newbie@co.com", "editor"]]);
    // When: the nest admin syncs, confirmed.
    const res = await sync(true);
    // Then: refused; the old rows stay active and the seat count is unchanged.
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users" });
    expect(await stewards()).toEqual([`${BASE}:reviewer`]);
    expect(await seats()).toBe(before);
  });

  it("EX-12 an unconfirmed sync that adds a new editor asks first (409 billing_confirm, viewer → user), and nothing changes", async () => {
    // Given: a Free server with room; the file adds a new person as editor.
    entitlement.maxUsers = 11;
    try {
      const before = await seats();
      writeStewards([[BASE, "reviewer"], ["newbie2@co.com", "editor"]]);
      // When: the sync is called without X-Confirm-Billing.
      const res = await sync(false);
      // Then: the confirm names that address; nothing changes.
      expect(res.status).toBe(409);
      expect(res.data.code).toBe("billing_confirm");
      expect(res.data.changes).toEqual([expect.objectContaining({ email: "newbie2@co.com", from: "viewer", to: "user" })]);
      expect(await stewards()).toEqual([`${BASE}:reviewer`]);
      expect(await seats()).toBe(before);
    } finally {
      entitlement.maxUsers = 10;
    }
  });

  it("EX-13 re-running the sync with the same stewards at the same roles on a full server neither asks nor refuses", async () => {
    // Given: a full server; the file lists only current stewards at their roles.
    writeStewards([[BASE, "reviewer"]]);
    // When: the sync runs again, unconfirmed.
    const res = await sync(false);
    // Then: 200, and the same stewards are active.
    expect(res.status).toBe(200);
    expect(await stewards()).toEqual([`${BASE}:reviewer`]);
  });

  it("EX-14 a sync that adds a viewer steward on a full server is saved without a confirm and takes no seat", async () => {
    // Given: a full server; the file adds a new person as viewer.
    const before = await seats();
    writeStewards([[BASE, "reviewer"], ["watcher@co.com", "viewer"]]);
    // When: the sync runs, unconfirmed.
    const res = await sync(false);
    // Then: 200; the viewer steward is added; no seat taken.
    expect(res.status).toBe(200);
    expect(await stewards()).toEqual([`${BASE}:reviewer`, "watcher@co.com:viewer"].sort());
    expect(await seats()).toBe(before);
  });
});

describe("PO-1807 EX-15 every agent and team path refuses an 11th seat on a full Free server", () => {
  it("EX-15 context_share_nest write for an 11th person is refused with the seats message", async () => {
    const res = await mcp(alice.apiKey, "context_share_nest", { email: "s1@co.com", permission: "write", confirm_billing: true });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(SEATS_FULL);
  });

  it("EX-15 context_assign_steward as editor for an 11th person is refused with the seats message", async () => {
    const res = await mcp(alice.apiKey, "context_assign_steward", {
      scope: "nest", email: "s2@co.com", role: "editor", confirm_billing: true,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(SEATS_FULL);
    expect(await stewards()).not.toContain("s2@co.com:editor");
  });

  it("EX-15 context_nest_teams sharing a team with a write member is refused with the seats message", async () => {
    const team = await jsonRequest(app, "POST", "/teams", { name: "Writers" }, alice.apiKey);
    const teamId = team.data.team.id;
    expect((await jsonRequest(app, "POST", `/teams/${teamId}/members`, { email: "s3@co.com", role: "editor" }, alice.apiKey)).status).toBe(201);
    const res = await mcp(alice.apiKey, "context_nest_teams", { action: "share", team_id: teamId, confirm_billing: true });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(SEATS_FULL);
  });

  it("EX-15 context_resolve_access_request approving write for an 11th person is refused with the seats message", async () => {
    expect((await req("POST", `/nests/${nestId}/collaborators`, { email: asker.email, permission: "read" }, alice)).status).toBe(201);
    const filed = await req("POST", `/nests/${nestId}/access-requests`, { target_type: "nest", level: "write" }, asker);
    expect(filed.status).toBe(201);
    const res = await mcp(alice.apiKey, "context_resolve_access_request", {
      request_id: filed.data.request.id, decision: "approve", confirm_billing: true,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(SEATS_FULL);
  });

  it("EX-15 adding an editor to a team already shared on the nest is refused with the seats message", async () => {
    const team = await jsonRequest(app, "POST", "/teams", { name: "Shared" }, alice.apiKey);
    const teamId = team.data.team.id;
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/teams`, { team_id: teamId }, alice.apiKey)).status).toBeLessThan(300);
    const res = await jsonRequest(app, "POST", `/teams/${teamId}/members`, { email: "s5@co.com", role: "editor" }, alice.apiKey);
    expect(res.status).toBe(402);
    expect(res.data).toMatchObject({ code: "plan_limit", limit: "users" });
    expect(res.data.error).toMatch(SEATS_FULL);
  });
});

describe("po-1886: a steward is found whatever the case of the address", () => {
  it("a sync naming a seat holder in other case on a full server succeeds and takes no seat", async () => {
    // Given: a full server; editor-1@co.com already holds a seat (an editor).
    const before = await seats();
    writeStewards([[BASE, "reviewer"], ["Editor-1@Co.com", "reviewer"]]);
    // When: the sync runs, confirmed.
    const res = await sync(true);
    // Then: 200, and the seat count is unchanged.
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(await seats()).toBe(before);
  });

  it("the steward row carries the person's user id", async () => {
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get(
      "SELECT s.user_id, u.email FROM stewards s JOIN users u ON u.id = s.user_id WHERE s.nest_id = ? AND LOWER(s.user_email) = ? AND s.is_active = 1",
      [nestId, "editor-1@co.com"],
    )) as { user_id: string; email: string } | undefined;
    expect(row?.email).toBe("editor-1@co.com");
  });
});

describe("po-1888: the stewards.yaml parser reads the two-line form", () => {
  /** The form STEWARDSHIP.md shows: role on the line under "- email:". */
  function writeTwoLine(rows: Array<[string, string]>) {
    const body = rows.map(([email, role]) => `  - email: ${email}\n    role: ${role}\n`).join("");
    writeFileSync(join(env.dataDir, "nests", nestId, "stewards.yaml"), `version: 1\nnest:\n${body}`);
  }

  it("parses role on its own line, and the one-line form the same as before", async () => {
    const { parseStewardsYaml } = await import("../src/governance/stewards-parser.js");
    expect(parseStewardsYaml("nest:\n  - email: v@co.com\n    role: viewer\n").nest).toEqual([{ email: "v@co.com", role: "viewer" }]);
    expect(parseStewardsYaml("nest:\n  - email: v@co.com, role: viewer\n").nest).toEqual([{ email: "v@co.com", role: "viewer" }]);
    expect(parseStewardsYaml("tags:\n  gtm:\n    - email: e@co.com\n      role: editor\n").tags).toEqual({ gtm: [{ email: "e@co.com", role: "editor" }] });
  });

  it("a role: line belongs only to the entry right above it", async () => {
    const { parseStewardsYaml } = await import("../src/governance/stewards-parser.js");
    // An entry that already has a role keeps it; a second role: line is not read.
    expect(parseStewardsYaml("nest:\n  - email: a@co.com, role: viewer\n    role: reviewer\n").nest).toEqual([{ email: "a@co.com", role: "viewer" }]);
    // A role: line after a sub-target heading is not read into the entry before it.
    expect(parseStewardsYaml("tags:\n  gtm:\n    - email: e@co.com\n  ops:\n    role: viewer\n").tags?.gtm).toEqual([{ email: "e@co.com" }]);
  });

  it("a two-line viewer syncs as a viewer and takes no seat on a full server", async () => {
    const before = await seats();
    writeTwoLine([[BASE, "reviewer"], ["two-line@co.com", "viewer"]]);
    const res = await sync(false);
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(await stewards()).toContain("two-line@co.com:viewer");
    expect(await seats()).toBe(before);
  });

  it("an unknown role is refused with an error that names the entry, and nothing changes", async () => {
    const was = await stewards();
    writeTwoLine([[BASE, "reviewer"], ["odd@co.com", "nonsense"]]);
    const res = await sync(true);
    expect(res.status).toBe(400);
    expect(String(res.data.error)).toContain("odd@co.com");
    expect(String(res.data.error)).toContain("nonsense");
    expect(await stewards()).toEqual(was);
  });
});

describe("po-1885: an MCP refusal at the seat limit carries its own code", () => {
  const atLimit = (res: { structuredContent?: any; isError?: boolean; content: { text: string }[] }) => {
    expect(res.isError, res.content[0].text).toBe(true);
    expect(res.structuredContent, res.content[0].text).toMatchObject({ code: "PLAN_LIMIT", limit: "users", max: 10 });
    expect(res.content[0].text).toMatch(SEATS_FULL);
  };

  it("context_grant write for an 11th person", async () => {
    expect((await req("POST", `/nests/${nestId}/nodes`, { title: "Plan 1885", content: "# Plan" }, alice, true)).status).toBe(201);
    atLimit(await mcp(alice.apiKey, "context_grant", { target_type: "document", target: "nodes/plan-1885", email: "p1@co.com", role: "write", confirm_billing: true }));
  });

  it("context_share_nest write for an 11th person", async () => {
    atLimit(await mcp(alice.apiKey, "context_share_nest", { email: "p2@co.com", permission: "write", confirm_billing: true }));
  });

  it("context_assign_steward editor for an 11th person", async () => {
    atLimit(await mcp(alice.apiKey, "context_assign_steward", { scope: "nest", email: "p3@co.com", role: "editor", confirm_billing: true }));
  });

  it("context_nest_teams sharing a team with a write member", async () => {
    const team = await jsonRequest(app, "POST", "/teams", { name: "Writers 1885" }, alice.apiKey);
    expect((await jsonRequest(app, "POST", `/teams/${team.data.team.id}/members`, { email: "p4@co.com", role: "editor" }, alice.apiKey)).status).toBe(201);
    atLimit(await mcp(alice.apiKey, "context_nest_teams", { action: "share", team_id: team.data.team.id, confirm_billing: true }));
  });

  it("bad input keeps VALIDATION_FAILED", async () => {
    const res = await mcp(alice.apiKey, "context_share_nest", { email: "p5@co.com", permission: "nonsense", confirm_billing: true });
    expect(res.isError).toBe(true);
    expect(res.structuredContent?.code).toBe("VALIDATION_FAILED");
  });
});
