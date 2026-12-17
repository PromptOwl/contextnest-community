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
const FULL = "This server's plan includes 2 users (nest owners, admins, reviewers and everyone with access to a private nest), and all are in use.";

describe("plan_limit message by audience", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: { apiKey: string }, admin: { apiKey: string }, member: { apiKey: string };

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key", {
      ownerEmail: OWNER,
      superAdmins: [ADMIN],
      entitlement: { plan: "self_hosted", maxUsers: 2, maxAccountOwners: null, maxSubscribers: null },
      credits: null,
    });
    owner = await registerUser(app, OWNER);
    admin = await registerUser(app, ADMIN);
    member = await registerUser(app, MEMBER);
  });
  afterAll(async () => env.cleanup());

  // Owner and admin are the 2 users; a new private-nest owner would be the 3rd.
  const newNest = (apiKey: string) => jsonRequest(app, "POST", "/nests", { name: "Over the cap" }, apiKey);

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
});
