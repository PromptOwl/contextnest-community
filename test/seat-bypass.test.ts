/**
 * PO-1864 review: paths that gave access to a private nest past the plan.
 *  - A stewards.yaml sync added stewards with no plan check.
 *  - Parallel grants at the last seat all passed the check.
 *  - A channel's own nest under a public parent was a free private nest.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, seedPeople } from "./helpers";

type U = { apiKey: string; userId: string; email: string };
const OWNER = "tst-seatbp-owner@promptowl.ai";
const mail = (w: string) => `tst-seatbp-${w}@promptowl.ai`;
const PLAN = { plan: "self_hosted", maxUsers: 30, maxAccountOwners: null, maxSubscribers: null };

let env: ReturnType<typeof setupTestEnv> | null = null;
let app: any;
let owner: U;
let nestId: string;
const savedChat = process.env.TEAM_CHAT_ENABLED;

async function boot() {
  if (env) await env.cleanup();
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: OWNER, entitlement: { ...PLAN } });
  await resetAuthRateLimit();
  owner = await registerUser(app, OWNER);
  const n = await jsonRequest(app, "POST", "/nests", { name: "Private" }, owner.apiKey);
  expect(n.status, JSON.stringify(n.data)).toBe(201);
  nestId = n.data.id ?? n.data.nest?.id;
}
afterAll(async () => {
  if (env) await env.cleanup();
  if (savedChat === undefined) delete process.env.TEAM_CHAT_ENABLED;
  else process.env.TEAM_CHAT_ENABLED = savedChat;
});
async function used(): Promise<number> {
  const r = await jsonRequest(app, "GET", "/admin/license", undefined, owner.apiKey);
  expect(r.status).toBe(200);
  return r.data.seats.used;
}
async function fillTo(n: number) {
  const now = await used();
  if (n > now) await seedPeople(n - now, `fill${n}`);
  expect(await used()).toBe(n);
}
async function signUp(w: string): Promise<U> {
  await resetAuthRateLimit();
  return registerUser(app, mail(w));
}

describe("stewards.yaml sync at a full plan", () => {
  beforeAll(async () => {
    await boot();
  });

  it("refuses new stewards past the plan and changes nothing", async () => {
    const people = [await signUp("s1"), await signUp("s2")];
    await fillTo(30);
    const yaml = "nest:\n" + people.map((p) => `  - email: ${p.email}\n    role: viewer\n`).join("");
    const imp = await jsonRequest(
      app,
      "POST",
      "/nests/import",
      { name: "Imported", files: [{ path: "a.md", content: "# A\n\nimported" }, { path: "stewards.yaml", content: yaml }] },
      owner.apiKey,
    );
    expect(imp.status, JSON.stringify(imp.data)).toBe(201);
    const impId = imp.data.nest?.id ?? imp.data.id;
    const sync = await jsonRequest(app, "POST", `/nests/${impId}/stewards/sync`, {}, owner.apiKey);
    expect(sync.status, JSON.stringify(sync.data)).toBe(402);
    expect(sync.data.code).toBe("plan_limit");
    expect(await used()).toBe(30);
    const read = await jsonRequest(app, "GET", `/nests/${impId}/nodes`, undefined, people[0].apiKey);
    expect(read.status).not.toBe(200);
  });
});

describe("parallel grants at the last seat", () => {
  beforeAll(async () => {
    await boot();
    await fillTo(29);
  });

  it("lets exactly one of ten through", async () => {
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: mail(`race${i}`), permission: "read" }, owner.apiKey),
      ),
    );
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 402)).toHaveLength(9);
    expect(await used()).toBe(30);
  });

  it("work that outlives its request (a Slack event after the ack) does not hold the lock", async () => {
    const { withSeatLock, assertCanGrant, permissionClass } = await import("../src/auth/seats.js");
    let late!: Promise<unknown>;
    await withSeatLock(async () => {
      late = new Promise((r) => setTimeout(r, 0)).then(() =>
        assertCanGrant([{ userId: null, next: permissionClass("read"), email: mail("late"), nestId }]).catch(() => {}),
      );
    });
    await late;
    const t = Date.now();
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: mail("after-late"), permission: "read" }, owner.apiKey);
    expect(r.status).toBe(402);
    expect(Date.now() - t).toBeLessThan(5_000);
  });
});

describe("a channel's own nest under a public parent", () => {
  beforeAll(async () => {
    await boot();
  });

  it("bills its members, so a free reader of the parent cannot join it past the plan", async () => {
    const pub = await jsonRequest(app, "POST", "/nests", { name: "Pub" }, owner.apiKey);
    const pubId = pub.data.id ?? pub.data.nest?.id;
    const v = await jsonRequest(app, "PATCH", `/nests/${pubId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
    expect(v.status, JSON.stringify(v.data)).toBe(200);
    const viewer = await signUp("viewer");
    const c = await jsonRequest(app, "POST", `/nests/${pubId}/collaborators`, { email: viewer.email, permission: "read" }, owner.apiKey);
    expect(c.status, JSON.stringify(c.data)).toBe(201);
    const ch = await jsonRequest(app, "POST", `/nests/${pubId}/channels`, { name: "secret", private: true, own_nest: true }, owner.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBe(201);
    const chNest = ch.data.channel?.nest?.id;
    expect(chNest).toBeTruthy();
    await fillTo(30);

    const inv = await jsonRequest(app, "POST", `/nests/${pubId}/channels/secret/members`, { member: viewer.email, confirm_nest: true }, owner.apiKey);
    expect(inv.status, JSON.stringify(inv.data)).toBe(402);
    expect(await used()).toBe(30);
    const read = await jsonRequest(app, "GET", `/nests/${chNest}/nodes`, undefined, viewer.apiKey);
    expect(read.status).not.toBe(200);
  });
});

describe("parallel MCP shares at the last seat", () => {
  beforeAll(async () => {
    await boot();
    await fillTo(29);
  });

  async function mcp(name: string, args: Record<string, unknown>) {
    const res = await app.request(`/nests/${nestId}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${owner.apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json")
      ? await res.json()
      : JSON.parse(((await res.text()).split("\n").find((l: string) => l.startsWith("data: ")) ?? "data: {}").slice(6));
    return body.result ?? body;
  }

  it("lets exactly one of ten through", async () => {
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) => mcp("context_share_nest", { email: mail(`mcprace${i}`), permission: "read", confirm_billing: true })),
    );
    expect(rs.filter((r) => !r.isError), JSON.stringify(rs[0]).slice(0, 300)).toHaveLength(1);
    expect(await used()).toBe(30);
  });
});
