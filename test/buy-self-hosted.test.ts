/**
 * S6 (po-1869) — Buy Self-Hosted, Community server part, and S4 EX-7 (the
 * plan-limit 402 points admins at the purchase page).
 *
 * URL = `${PROMPTOWL_API_URL}/community-license?plan=self-hosted&key=<last 4 of PROMPTOWL_KEY>`.
 * UI labels ("Upgrade to Self-Hosted", "Manage billing", "Buy seats"): ui/src/lib/credits-messages.test.ts.
 * Contract: .claude/scratch/contract.md (S6).
 */
import { describe, it, expect, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

// A closed local port: anything that calls PromptOwl fails fast instead of waiting on DNS.
const API = "http://127.0.0.1:9";
const KEY = "pk_live_buy_abcd";
const URL_ = `${API}/community-license?plan=self-hosted&key=abcd`;

let env: ReturnType<typeof setupTestEnv> | null = null;
const saved = { key: process.env.PROMPTOWL_KEY, api: process.env.PROMPTOWL_API_URL };
afterEach(() => {
  env?.cleanup();
  env = null;
  process.env.PROMPTOWL_KEY = saved.key ?? "";
  if (saved.api === undefined) delete process.env.PROMPTOWL_API_URL;
  else process.env.PROMPTOWL_API_URL = saved.api;
});

async function boot(entitlement: Record<string, unknown>) {
  env = setupTestEnv();
  process.env.PROMPTOWL_KEY = KEY;
  process.env.PROMPTOWL_API_URL = API;
  const app = await createTestApp("key", { ownerEmail: "owner@buy.test", entitlement });
  const owner = await registerUser(app, "owner@buy.test");
  return { app, owner };
}

describe("S6: the Buy Self-Hosted URL on /admin/license", () => {
  it("S6 EX-3: on a Free server /admin/license.manage_url is the Buy Self-Hosted URL", async () => {
    const { app, owner } = await boot({ plan: "free", maxUsers: 10, maxAccountOwners: 1, maxSubscribers: 0 });
    const res = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(res.status).toBe(200);
    expect(res.data.manage_url).toBe(URL_);
  });

  it("S6 EX-3b: on a paid self_hosted server manage_url is the same URL", async () => {
    const { app, owner } = await boot({ plan: "self_hosted", maxUsers: 30, maxAccountOwners: null, maxSubscribers: null });
    const res = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(res.data.plan).toBe("self_hosted");
    expect(res.data.manage_url).toBe(URL_);
  });
});

describe("S4 EX-7: the plan-limit 402 carries upgrade_url for admins only", () => {
  it("S4 EX-7: the licence admin hitting the Free user cap gets upgrade_url = the Buy Self-Hosted URL", async () => {
    const ent = { plan: "free", maxUsers: 1, maxAccountOwners: 1, maxSubscribers: 0 };
    const { app, owner } = await boot(ent);
    const mine = await jsonRequest(app, "POST", "/nests", { name: "Mine" }, owner.apiKey); // user 1 of 1
    expect(mine.status).toBe(201);
    const nestId = mine.data.nest?.id ?? mine.data.id;
    // Making someone a nest admin needs a user seat; there is none left.
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "second@buy.test", permission: "admin" }, owner.apiKey);
    expect(res.status).toBe(402);
    expect(res.data.code).toBe("plan_limit");
    expect(res.data.upgrade_url).toBe(URL_);
  });

  it("S4 EX-7 (denied): a non-admin hitting the same cap never gets upgrade_url", async () => {
    const ent = { plan: "free", maxUsers: 1, maxAccountOwners: 1, maxSubscribers: 0 };
    const { app, owner } = await boot(ent);
    expect((await jsonRequest(app, "POST", "/nests", { name: "Mine" }, owner.apiKey)).status).toBe(201);
    await resetAuthRateLimit();
    const carol = await registerUser(app, "carol@buy.test");
    const res = await jsonRequest(app, "POST", "/nests", { name: "Carol" }, carol.apiKey);
    expect(res.status).toBe(402);
    expect(res.data.code).toBe("plan_limit");
    expect(res.data).not.toHaveProperty("upgrade_url");
    expect(JSON.stringify(res.data)).not.toContain("community-license");
  });
});
