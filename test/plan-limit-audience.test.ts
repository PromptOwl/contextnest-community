/**
 * PO-1864: a refused grant (402 plan_limit) names who can buy seats. Only the
 * license owner can upgrade; a server admin who is not the owner is told who
 * the owner is; anyone else asks a server admin.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers";

const OWNER = "tst-pl-owner@promptowl.ai";
const ADMIN = "tst-pl-admin@promptowl.ai";
const MEMBER = "tst-pl-member@promptowl.ai";
const FULL = "This server's plan includes 2 seats (people who author or approve, and everyone with access to a private nest), and all are in use.";

describe("plan_limit message by audience", () => {
  const entitlement: Record<string, any> = { plan: "self_hosted", maxUsers: 2, maxAccountOwners: null };
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: { apiKey: string }, admin: { apiKey: string }, member: { apiKey: string };

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", {
      ownerEmail: OWNER,
      superAdmins: [ADMIN],
      entitlement,
      credits: null,
    });
    owner = await registerUser(app, OWNER);
    admin = await registerUser(app, ADMIN);
    member = await registerUser(app, MEMBER);
  });
  afterAll(async () => env.cleanup());

  // Owner and admin are the 2 users; a new private-nest owner would be the 3rd.
  const newNest = (apiKey: string) => jsonRequest(app, "POST", "/nests", { name: "Over the cap" }, apiKey);

  async function mcp(apiKey: string, nest: string, name: string, args: Record<string, unknown>) {
    const res = await app.request(`/nests/${nest}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json")
      ? await res.json()
      : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
    return body.result as { content: { text: string }[]; structuredContent?: any; isError?: boolean };
  }

  it("the license owner is sent to Settings → License", async () => {
    const r = await jsonRequest(app, "POST", "/admin/super-admins", { email: MEMBER }, owner.apiKey);
    expect(r.status).toBe(402);
    expect(r.data.error).toBe(`${FULL} Upgrade the plan from Settings → License to add more.`);
  });

  it("a server admin who is not the owner is told who can buy seats", async () => {
    const r = await jsonRequest(app, "POST", "/admin/super-admins", { email: MEMBER }, admin.apiKey);
    expect(r.status).toBe(402);
    expect(r.data.error).toBe(`${FULL} Only the license owner, ${OWNER}, can buy seats.`);
  });

  it("anyone else asks a server admin", async () => {
    const r = await newNest(member.apiKey);
    expect(r.status).toBe(402);
    expect(r.data.error).toBe(`${FULL} Ask your server admin to add seats.`);
  });

  it("PO-1868 EX-Q9 a confirmed MCP grant past the plan is PLAN_LIMIT with the same words as REST, by caller", async () => {
    // Given: each caller owns a private nest (the member is a seat too), and every seat is in use.
    entitlement.maxUsers = null;
    const nests: Record<string, string> = {};
    for (const [who, u] of Object.entries({ owner, admin, member })) {
      const n = await newNest(u.apiKey);
      expect(n.status, JSON.stringify(n.data)).toBe(201);
      nests[who] = n.data.nest.id;
    }
    entitlement.maxUsers = (await (await import("../src/auth/seats.js")).countBilled()).users;
    const full = FULL.replace("2 seats", `${entitlement.maxUsers} seats`);
    const says = {
      owner: `${full} Upgrade the plan from Settings → License to add more.`,
      admin: `${full} Only the license owner, ${OWNER}, can buy seats.`,
      member: `${full} Ask your server admin to add seats.`,
    };
    const answers: Record<string, any> = {};
    try {
      for (const [who, u] of Object.entries({ owner, admin, member })) {
        const body = { email: `tst-pl-new-${who}@promptowl.ai`, permission: "read" };
        const rest = await jsonRequest(app, "POST", `/nests/${nests[who]}/collaborators`, body, u.apiKey);
        expect(rest.status).toBe(402);
        expect(rest.data.error, `REST, ${who}`).toBe(says[who as keyof typeof says]);
        // When: the same grant over MCP, confirmed.
        answers[who] = await mcp(u.apiKey, nests[who], "context_share_nest", { ...body, confirm_billing: true });
        const people = await jsonRequest(app, "GET", `/nests/${nests[who]}/collaborators`, undefined, u.apiKey);
        expect(JSON.stringify(people.data)).not.toContain(body.email);
      }
    } finally {
      entitlement.maxUsers = 2;
    }
    // Then: PLAN_LIMIT, in the words REST uses for that caller.
    for (const [who, text] of Object.entries(says)) {
      expect(answers[who].isError, who).toBe(true);
      expect(answers[who].structuredContent, who).toMatchObject({ code: "PLAN_LIMIT", limit: "users" });
      expect.soft(answers[who].content[0].text, who).toContain(text);
    }
    expect(JSON.stringify(answers.member)).not.toContain(OWNER);
  });
});
