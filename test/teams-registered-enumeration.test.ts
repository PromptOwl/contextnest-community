/**
 * PO-1638: adding someone to a team must not tell one organization whether
 * another organization's people have accounts here.
 *
 * Carol (Globex) adds alice@acme.test (an account) and nobody@nowhere.test (no
 * account) to her team. Both answers are the same: no `registered` flag on any
 * member, on the add and on every read of the roster. Only a server admin, who
 * administers the accounts, sees who has signed up.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
type U = { apiKey: string; userId: string; email: string };
let host: U, alice: U, carol: U;
let teamId: string;
let nestId: string;
const NOBODY = "nobody@nowhere.test";

async function raw(method: string, path: string, body: unknown, u: U) {
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}`, "X-Confirm-Billing": "true" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, text: await res.text() };
}

/** One member's entry as JSON, with the parts that differ by person (email, id) blanked. */
function memberShape(text: string, email: string): string {
  const team = JSON.parse(text).team;
  const m = team.members.find((x: any) => x.email === email);
  return JSON.stringify({ ...m, email: "<email>", userId: "<id>" });
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "host@server.test" });
  host = await registerUser(app, "host@server.test");
  alice = await registerUser(app, "alice@acme.test");
  await resetAuthRateLimit();
  carol = await registerUser(app, "carol@globex.test");
  await resetAuthRateLimit();
  const t = await jsonRequest(app, "POST", "/teams", { name: "Globex Writers" }, carol.apiKey);
  teamId = t.data.team.id;
  const n = await jsonRequest(app, "POST", "/nests", { name: "Globex" }, carol.apiKey);
  nestId = n.data.nest?.id ?? n.data.id;
});

afterAll(() => env.cleanup());

describe("PO-1638: a team roster reveals nothing about who has an account", () => {
  it("EX-1/EX-2: adding an account and an address with no account answer the same", async () => {
    const existing = await raw("POST", `/teams/${teamId}/members`, { email: alice.email, role: "viewer" }, carol);
    const missing = await raw("POST", `/teams/${teamId}/members`, { email: NOBODY, role: "viewer" }, carol);
    expect(existing.status).toBe(201);
    expect(missing.status).toBe(201);
    expect(memberShape(existing.text, alice.email)).toBe(memberShape(missing.text, NOBODY));
    expect(existing.text).not.toContain("registered");
    expect(missing.text).not.toContain("registered");
  });

  it("EX-3: no read of the roster carries it either, for the team owner", async () => {
    const one = await raw("GET", `/teams/${teamId}`, undefined, carol);
    const all = await raw("GET", "/teams", undefined, carol);
    expect(one.status).toBe(200);
    expect(one.text).not.toContain("registered");
    expect(all.text).not.toContain("registered");
    const changed = await raw("PATCH", `/teams/${teamId}/members/${alice.userId}`, { role: "viewer" }, carol);
    expect(changed.status).toBe(200);
    expect(changed.text).not.toContain("registered");
    expect((await raw("POST", `/nests/${nestId}/teams`, { team_id: teamId }, carol)).status).toBe(201);
    const shared = await raw("GET", `/nests/${nestId}/teams`, undefined, carol);
    expect(shared.status).toBe(200);
    expect(shared.text).toContain(alice.email);
    expect(shared.text).not.toContain("registered");
  });

  // Rollup 4 (PO-1779), review finding 1 on #705: a plain member, not only the owner.
  it("a team member who is not its owner gets no flag on any read either", async () => {
    const one = await raw("GET", `/teams/${teamId}`, undefined, alice);
    const all = await raw("GET", "/teams", undefined, alice);
    expect(one.status).toBe(200);
    expect(one.text).toContain(NOBODY);
    expect(one.text).not.toContain("registered");
    expect(all.text).not.toContain("registered");
  });

  it("EX-4: a server admin sees who has signed up", async () => {
    const res = await jsonRequest(app, "GET", `/teams/${teamId}`, undefined, host.apiKey);
    expect(res.status).toBe(200);
    const by = (email: string) => res.data.team.members.find((m: any) => m.email === email);
    expect(by(alice.email).registered).toBe(true);
    expect(by(NOBODY).registered).toBe(false);
  });

  it("the legitimate flow still works: the member is on the roster with their role", async () => {
    const res = await jsonRequest(app, "GET", `/teams/${teamId}`, undefined, carol.apiKey);
    const emails = res.data.team.members.map((m: any) => m.email);
    expect(emails).toEqual(expect.arrayContaining([alice.email, NOBODY]));
  });
});
