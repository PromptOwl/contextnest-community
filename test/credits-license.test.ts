/**
 * S1 (po-1864) — one credit wallet, Community half. The licence check answers
 * `credits: { balance, low, empty, top_up_url }` next to the gateway; the
 * server keeps it with the licence (license_cache.credits_json), serves it
 * while PromptOwl is unreachable, drops it with the licence, and a PromptOwl
 * that predates it leaves AI working exactly as today.
 *
 * Contract: .claude/scratch/contract.md (S1). Model-call refusals: out-of-credits.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers";

type LicenseModule = typeof import("../src/auth/license.js");

async function loadLicense(): Promise<LicenseModule> {
  vi.resetModules();
  return await import("../src/auth/license.js");
}

/** getCredits is new in S1: read it off the module without a type error while it's missing. */
function credits(mod: LicenseModule): unknown {
  const fn = (mod as any).getCredits;
  expect(typeof fn, "src/auth/license.ts exports getCredits()").toBe("function");
  return fn();
}

function mockFetch(response: { ok?: boolean; status?: number; body?: unknown; reject?: Error }) {
  const fn = vi.fn(async () => {
    if (response.reject) throw response.reject;
    return { ok: response.ok ?? true, status: response.status ?? 200, json: async () => response.body ?? {} } as Response;
  });
  // @ts-expect-error — overriding the global for the test
  global.fetch = fn;
  return fn;
}

const GW = { baseUrl: "https://llm.promptowl.ai", key: "sk-litellm-c", defaultModel: "default-claude/claude-sonnet-5" };
const WALLET = { balance: 12.5, low: false, empty: false, top_up_url: "https://app.promptowl.ai/billing/top-up?k=wxyz" };

describe("S1: the licence check carries the credit wallet", () => {
  let env: ReturnType<typeof setupTestEnv>;
  const savedApi = process.env.PROMPTOWL_API_URL;

  beforeEach(() => {
    env = setupTestEnv();
    process.env.PROMPTOWL_API_URL = "https://po.example";
  });
  afterEach(() => {
    env.cleanup();
    vi.restoreAllMocks();
    if (savedApi === undefined) delete process.env.PROMPTOWL_API_URL;
    else process.env.PROMPTOWL_API_URL = savedApi;
  });

  it("S1 EX-1/2/6: the poll stores the credits from each answer (balance, low, empty, topUpUrl)", async () => {
    process.env.PROMPTOWL_KEY = "pk_cr_store_wxyz";
    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: WALLET } });
    const license = await loadLicense();
    await license.validateLicense();
    expect(credits(license)).toEqual({ balance: 12.5, low: false, empty: false, topUpUrl: WALLET.top_up_url });

    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: { ...WALLET, balance: 1, low: true } } });
    await license.validateLicense({ forceFresh: true });
    expect(credits(license)).toMatchObject({ balance: 1, low: true, empty: false });
  });

  it("S1 no-credits-field: a PromptOwl answer without credits (or malformed) gives getCredits() null and keeps the gateway", async () => {
    process.env.PROMPTOWL_KEY = "pk_cr_legacy";
    mockFetch({ body: { valid: true, tier: "team", gateway: GW } });
    const license = await loadLicense();
    await license.validateLicense();
    expect(credits(license)).toBeNull();
    expect(license.getModelGateway()?.key).toBe(GW.key);

    for (const bad of ["lots", { balance: "x", low: false, empty: false }, { balance: 3 }, null]) {
      mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: bad } });
      await license.validateLicense({ forceFresh: true });
      expect(credits(license), JSON.stringify(bad)).toBeNull();
      expect(license.getModelGateway()?.key).toBe(GW.key);
    }
  });

  it("S1 top_up_url: a non-http(s) top-up link is replaced by PromptOwl's licence page for this key (last 4 only)", async () => {
    process.env.PROMPTOWL_KEY = "pk_cr_js_wxyz";
    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: { ...WALLET, top_up_url: "javascript:alert(1)" } } });
    const license = await loadLicense();
    await license.validateLicense();
    expect((credits(license) as any)?.topUpUrl).toBe("https://po.example/community-license?key=wxyz");
  });

  it("S1 cache: credits are kept in license_cache.credits_json and served while PromptOwl is unreachable", async () => {
    process.env.PROMPTOWL_KEY = "pk_cr_cache";
    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: { ...WALLET, empty: true, balance: 0 } } });
    const license = await loadLicense();
    await license.validateLicense();
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT credits_json FROM license_cache WHERE key = ?", ["pk_cr_cache"])) as {
      credits_json: string | null;
    };
    expect(row?.credits_json).toBeTruthy();

    // A fresh process, PromptOwl down, the cached row aged out: the cached credits are served.
    const again = await loadLicense();
    await getDb().run("UPDATE license_cache SET validated_at = datetime('now', '-2 days') WHERE key = ?", ["pk_cr_cache"]);
    const fetchMock = mockFetch({ reject: new Error("connection refused") });
    const lic = await again.validateLicense();
    expect(fetchMock).toHaveBeenCalled();
    expect(lic.valid).toBe(true);
    expect(credits(again)).toMatchObject({ balance: 0, empty: true });
  });

  it("S2 EX-4 (poll): a later answer with empty: false clears the block with no restart", async () => {
    process.env.PROMPTOWL_KEY = "pk_cr_flip";
    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: { ...WALLET, balance: 0, empty: true } } });
    const license = await loadLicense();
    await license.validateLicense();
    expect((credits(license) as any)?.empty).toBe(true);
    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: { ...WALLET, balance: 20, empty: false } } });
    await license.validateLicense({ forceFresh: true });
    expect((credits(license) as any)?.empty).toBe(false);
    expect(license.getModelGateway()?.key).toBe(GW.key); // same key, no new one
  });

  it("S1 EX-4: a suspended or expired licence hands out no model key and no credits", async () => {
    process.env.PROMPTOWL_KEY = "pk_cr_lapse";
    mockFetch({ body: { valid: true, tier: "team", gateway: GW, credits: { ...WALLET, empty: true, balance: 0 } } });
    const license = await loadLicense();
    await license.validateLicense();
    expect(credits(license)).not.toBeNull();
    mockFetch({ body: { valid: false, reason: "expired", gateway: GW, credits: { ...WALLET, empty: true } } });
    await license.validateLicense({ forceFresh: true, strict: true });
    expect(license.getCurrentLicense()?.valid).toBe(false);
    expect(license.getModelGateway()).toBeNull();
    expect(credits(license)).toBeNull();
  });
});

describe("S1: /admin/license reports the wallet", () => {
  let env: ReturnType<typeof setupTestEnv> | null = null;
  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  it("S1 /admin/license: the licence owner sees credits { balance, low, empty, top_up_url }", async () => {
    env = setupTestEnv();
    const app = await createTestApp("key", {
      ownerEmail: "owner@cr.test",
      gateway: GW,
      credits: { balance: 2, low: true, empty: false, topUpUrl: "https://po.example/top-up" },
    });
    const owner = await registerUser(app, "owner@cr.test");
    const res = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(res.status).toBe(200);
    expect(res.data.credits).toEqual({ balance: 2, low: true, empty: false, top_up_url: "https://po.example/top-up" });
  });

  it("S1 /admin/license: no wallet from PromptOwl reports credits: null", async () => {
    env = setupTestEnv();
    const app = await createTestApp("key", { ownerEmail: "owner@cr.test", gateway: GW, credits: null });
    const owner = await registerUser(app, "owner@cr.test");
    const res = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty("credits", null);
  });

  it("S1 /admin/license (denied): a member who is neither server admin nor key owner gets 403 and no wallet", async () => {
    env = setupTestEnv();
    const app = await createTestApp("key", {
      ownerEmail: "owner@cr.test",
      gateway: GW,
      credits: { balance: 2, low: true, empty: false, topUpUrl: "https://po.example/top-up" },
    });
    await registerUser(app, "owner@cr.test");
    const member = await registerUser(app, "member@cr.test");
    const res = await jsonRequest(app, "GET", "/admin/license", undefined, member.apiKey);
    expect(res.status).toBe(403);
    expect(res.data.credits).toBeUndefined();
  });
});
