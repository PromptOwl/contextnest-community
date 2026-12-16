/**
 * S2 / S6 EX-3 / S7 (po-1865, po-1869, po-1871): the owner's PromptOwl credit
 * state on a self-hosted server.
 *
 *  - The real license module reads `credits` from a valid PromptOwl answer
 *    (global.fetch mocked, as license.test.ts does), keeps it in the
 *    license cache, and drops it once the licence is not valid.
 *  - GET /admin/license (server admins and the key's owner) carries `credits`
 *    and `upgrade_url`; the public GET /license/status says only `ai_paused`.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers";

const PO = "https://po.test";
const CREDITS = {
  state: "low",
  balance: 4200,
  top_up_url: `${PO}/credits?topup=open`,
  manage_billing_url: `${PO}/api/billing/portal`,
  auto_top_up: { enabled: true, threshold: 5000, amount_usd: 50, monthly_cap_usd: 500, failed: false },
};

type LicenseModule = typeof import("../src/auth/license.js");
async function loadLicense(): Promise<LicenseModule> {
  vi.resetModules();
  return await import("../src/auth/license.js");
}
function mockFetch(response: { body?: unknown; reject?: Error }) {
  const fn = vi.fn(async () => {
    if (response.reject) throw response.reject;
    return { ok: true, status: 200, json: async () => response.body ?? {} } as Response;
  });
  // @ts-expect-error — overriding the global for the test
  global.fetch = fn;
  return fn;
}
/** getCreditState, or a clear failure while it does not exist yet. */
function creditState(lic: LicenseModule): unknown {
  const fn = (lic as any).getCreditState;
  expect(typeof fn, "license.getCreditState is exported").toBe("function");
  return fn();
}

describe("license client: credits from PromptOwl", () => {
  let env: ReturnType<typeof setupTestEnv>;
  beforeEach(() => {
    env = setupTestEnv();
  });
  afterEach(() => {
    env.cleanup();
    vi.restoreAllMocks();
  });

  it("S2 license: a valid answer with credits is parsed", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_1";
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", credits: CREDITS } });
    const lic = await loadLicense();
    await lic.validateLicense();
    expect(creditState(lic)).toEqual(CREDITS);
  });

  it("S2 license: fix_payment_url is kept when auto top-up failed", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_fail";
    const failed = {
      ...CREDITS,
      state: "out",
      balance: 0,
      auto_top_up: { ...CREDITS.auto_top_up, enabled: false, failed: true },
      fix_payment_url: `${PO}/credits?fix=1`,
    };
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", credits: failed } });
    const lic = await loadLicense();
    await lic.validateLicense();
    expect(creditState(lic)).toEqual(failed);
  });

  it("S2 license: credits survive in the license cache when PromptOwl is unreachable", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_2";
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", credits: CREDITS } });
    await (await loadLicense()).validateLicense();
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT credits_json FROM license_cache WHERE key = ?", ["pk_test_credits_2"])) as
      | { credits_json: string | null }
      | undefined;
    expect(row?.credits_json ? JSON.parse(row.credits_json) : null).toEqual(CREDITS);

    mockFetch({ reject: new Error("connection refused") });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const lic = await loadLicense();
    const r = await lic.validateLicense({ forceFresh: true });
    expect(r.valid).toBe(true);
    expect(creditState(lic)).toEqual(CREDITS);
  });

  it("S2 license: an invalid answer drops credits", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_3";
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", credits: CREDITS } });
    const lic = await loadLicense();
    await lic.validateLicense();
    expect(creditState(lic)).toEqual(CREDITS);
    // Three confirmed rejections drop a cached licence (rejection grace).
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch({ body: { valid: false, credits: CREDITS } });
    for (let i = 0; i < 3; i++) await lic.validateLicense({ forceFresh: true });
    expect((await lic.validateLicense({ forceFresh: true })).valid).toBe(false);
    expect(creditState(lic)).toBeNull();
  });

  it("S2 license: an answer with the gateway but no credits keeps the last state", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_5";
    const gateway = { baseUrl: "https://llm.po.test", key: "sk-test", defaultModel: "default-claude/claude-sonnet-5" };
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", gateway, credits: CREDITS } });
    const lic = await loadLicense();
    await lic.validateLicense();
    expect(creditState(lic)).toEqual(CREDITS);
    // PromptOwl could not read the balance this time (a LiteLLM blip).
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", gateway } });
    await lic.validateLicense({ forceFresh: true });
    expect(creditState(lic)).toEqual(CREDITS);
    // No gateway at all: no credits to show.
    mockFetch({ body: { valid: true, tier: "community", org: "Acme" } });
    await lic.validateLicense({ forceFresh: true });
    expect(creditState(lic)).toBeNull();
  });

  it("S2 license: a new key never keeps the last key's credits", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_6";
    const gateway = { baseUrl: "https://llm.po.test", key: "sk-test", defaultModel: "default-claude/claude-sonnet-5" };
    mockFetch({ body: { valid: true, tier: "community", org: "Acme", gateway, credits: { ...CREDITS, state: "out", balance: 0 } } });
    const lic = await loadLicense();
    await lic.validateLicense();
    expect((creditState(lic) as any)?.state).toBe("out");
    // The admin installs another owner's key; PromptOwl could not read its balance this time.
    process.env.PROMPTOWL_KEY = "pk_test_credits_7";
    mockFetch({ body: { valid: true, tier: "community", org: "Other", gateway } });
    await lic.validateLicense({ forceFresh: true });
    expect(creditState(lic)).toBeNull();
  });

  it("S2 license: credits on an invalid answer are never kept", async () => {
    process.env.PROMPTOWL_KEY = "pk_test_credits_4";
    mockFetch({ body: { valid: false, credits: CREDITS } });
    const lic = await loadLicense();
    expect((await lic.validateLicense()).valid).toBe(false);
    expect(creditState(lic)).toBeNull();
  });
});

describe("license routes: credits, upgrade_url, ai_paused", () => {
  const OWNER = "tst-s7-owner@promptowl.ai";
  const ADMIN = "tst-s7-admin@promptowl.ai";
  const MEMBER = "tst-s7-member@promptowl.ai";
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: { apiKey: string }, admin: { apiKey: string }, member: { apiKey: string };
  const credits: Record<string, any> = JSON.parse(JSON.stringify(CREDITS));
  const saved = { key: process.env.PROMPTOWL_KEY, api: process.env.PROMPTOWL_API_URL };

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.PROMPTOWL_API_URL = PO;
    app = await createTestApp("key", {
      ownerEmail: OWNER,
      superAdmins: [ADMIN],
      entitlement: { plan: "free", maxUsers: 10, maxAccountOwners: 1, maxSubscribers: 0 },
      credits,
    });
    owner = await registerUser(app, OWNER);
    admin = await registerUser(app, ADMIN);
    member = await registerUser(app, MEMBER);
  });
  afterAll(async () => {
    for (const [k, v] of [["PROMPTOWL_KEY", saved.key], ["PROMPTOWL_API_URL", saved.api]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await env.cleanup();
  });
  beforeEach(() => {
    // setupTestEnv clears the key; the routes build links from its last 4 characters.
    process.env.PROMPTOWL_KEY = "pk_0123456789abwxyz";
  });

  it("S2 /admin/license gives the owner the credit state", async () => {
    const r = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.credits).toEqual(CREDITS);
  });

  it("S7 Settings → License: a server admin who is not the owner sees auto top-up read-only", async () => {
    const r = await jsonRequest(app, "GET", "/admin/license", undefined, admin.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.credits?.auto_top_up).toEqual(CREDITS.auto_top_up);
    expect(r.data.credits?.balance).toBe(CREDITS.balance);
    expect(r.data.credits).not.toHaveProperty("manage_billing_url"); // the owner's own billing portal
    expect(r.data.credits).not.toHaveProperty("fix_payment_url");
    // PromptOwl opens these for whoever is signed in: the admin would buy for their own account.
    expect(r.data.credits).not.toHaveProperty("top_up_url");
    expect(r.data.upgrade_url).toBeNull();
    expect(r.data.manage_url).toBeNull();
    expect(r.data.is_owner).toBe(false);
  });

  it("S7 Settings → License: the owner gets the Manage billing link", async () => {
    const r = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(r.data.credits?.manage_billing_url).toBe(`${PO}/api/billing/portal`);
  });

  it("S6 EX-3 Settings → License on a Free server links Upgrade to Self-Hosted to the checkout for this key", async () => {
    const r = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.plan).toBe("free");
    expect(r.data.upgrade_url).toBe(`${PO}/community-license?plan=self-hosted&key=wxyz`);
    expect(r.data.upgrade_url).not.toContain("0123456789");
  });

  it("S2 /admin/license stays admin-only: a member gets 403 and no credits", async () => {
    const r = await jsonRequest(app, "GET", "/admin/license", undefined, member.apiKey);
    expect(r.status).toBe(403);
    expect(r.data).not.toHaveProperty("credits");
  });

  it("S2 /license/status says only whether AI is paused, with no numbers or links", async () => {
    credits.state = "out";
    credits.balance = 0;
    try {
      const out = await jsonRequest(app, "GET", "/license/status");
      expect(out.status).toBe(200);
      expect(out.data.ai_paused).toBe(true);
      expect(out.data).not.toHaveProperty("credits");
      expect(JSON.stringify(out.data)).not.toMatch(/balance|top_up|billing|auto_top_up/);
    } finally {
      credits.state = CREDITS.state;
      credits.balance = CREDITS.balance;
    }
    const low = await jsonRequest(app, "GET", "/license/status");
    expect(low.data.ai_paused).toBe(false);
  });
});

describe("license routes in OPEN mode", () => {
  it("S2 OPEN mode has no accounts: its one local user gets the owner's billing links", async () => {
    const env = setupTestEnv();
    const saved = { key: process.env.PROMPTOWL_KEY, api: process.env.PROMPTOWL_API_URL };
    process.env.PROMPTOWL_API_URL = PO;
    try {
      const app = await createTestApp("open", {
        ownerEmail: "tst-s7-open-owner@promptowl.ai",
        entitlement: { plan: "free", maxUsers: 10, maxAccountOwners: 1, maxSubscribers: 0 },
        credits: JSON.parse(JSON.stringify(CREDITS)),
      });
      process.env.PROMPTOWL_KEY = "pk_0123456789abwxyz";
      const r = await jsonRequest(app, "GET", "/admin/license");
      expect(r.status).toBe(200);
      expect(r.data.is_owner).toBe(true);
      expect(r.data.credits?.top_up_url).toBe(CREDITS.top_up_url);
      expect(r.data.upgrade_url).toBe(`${PO}/community-license?plan=self-hosted&key=wxyz`);
    } finally {
      for (const [k, v] of [["PROMPTOWL_KEY", saved.key], ["PROMPTOWL_API_URL", saved.api]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await env.cleanup();
    }
  });
});
