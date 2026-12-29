/**
 * PO-1868 QA findings (PR #787): chat ways into a private nest take a seat, so
 * they follow the same rule as every other grant. Under a PUBLIC parent, a
 * one-on-one's shared nest and an invite to a channel with its own nest ask
 * first (409 billing_confirm / BILLING_CONFIRMATION_REQUIRED), then hold the
 * plan (402 plan_limit). Under a private parent everyone is a seat already, so
 * nothing asks.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers";

type U = { apiKey: string; userId: string; email: string; cookie: string };
const mail = (w: string) => `tst-chatbill-${w}@promptowl.ai`;
const savedChat = process.env.TEAM_CHAT_ENABLED;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: U, writer: U, asker: U;
let pub: string, priv: string;
let n = 0;
const entitlement: Record<string, any> = { plan: "self_hosted", maxUsers: null, maxAccountOwners: null };

/** Without X-Confirm-Billing unless asked (jsonRequest always confirms). A browser session with `session`. */
async function req(method: string, path: string, body: unknown, u: U, o: { confirm?: boolean; session?: boolean } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (o.session) headers.Cookie = u.cookie;
  else headers.Authorization = `Bearer ${u.apiKey}`;
  if (o.confirm) headers["X-Confirm-Billing"] = "true";
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

async function rpc(u: U, nest: string, method: string, params: Record<string, unknown>) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return body.result;
}

const seats = async () => (await (await import("../src/auth/seats.js")).countBilled()).users;
const classOf = async (u: U) => (await (await import("../src/auth/seats.js")).billingClasses()).get(u.userId) ?? "viewer";
const nestCount = async () =>
  Number(((await (await import("../src/db/client.js")).getDb().get("SELECT COUNT(*) AS n FROM nests")) as { n: number | string }).n);

async function signUp(w: string): Promise<U> {
  await resetAuthRateLimit();
  return (await registerUser(app, mail(w))) as U;
}
async function add(nest: string, u: U, permission: string) {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: u.email, permission }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
}
async function newNest(name: string, u: U): Promise<string> {
  const r = await jsonRequest(app, "POST", "/nests", { name }, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.nest.id;
}
/** A new account that only reads `nest`. */
async function reader(nest: string): Promise<U> {
  const u = await signUp(`reader${++n}`);
  await add(nest, u, "read");
  return u;
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: mail("owner"), entitlement });
  owner = await signUp("owner");
  writer = await signUp("writer");
  asker = await signUp("asker");
  pub = await newNest("Public parent", owner);
  const v = await jsonRequest(app, "PATCH", `/nests/${pub}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
  expect(v.status, JSON.stringify(v.data)).toBe(200);
  priv = await newNest("Private parent", owner);
  // The asker reads both parents, and holds a seat through a nest of their own.
  await newNest("Asker's own", asker);
  for (const nest of [pub, priv]) {
    await add(nest, writer, "write");
    await add(nest, asker, "read");
  }
});
beforeEach(() => {
  entitlement.maxUsers = null;
});
afterAll(async () => {
  await settleSeals();
  await env.cleanup();
  if (savedChat === undefined) delete process.env.TEAM_CHAT_ENABLED;
  else process.env.TEAM_CHAT_ENABLED = savedChat;
});

describe("PO-1868 a one-on-one's shared nest under a public parent takes a seat", () => {
  const nestPath = (parent: string, dm: string) => `/nests/${parent}/conversations/${dm.split("/").pop()}/nest`;
  const act = (parent: string, dm: string, u: U, body: unknown, confirm = false) =>
    req("POST", nestPath(parent, dm), body, u, { confirm, session: true });
  const stateOf = async (parent: string, dm: string, u: U) => (await req("GET", nestPath(parent, dm), undefined, u)).data;
  async function dmWith(parent: string, b: U): Promise<string> {
    const c = await jsonRequest(app, "POST", `/nests/${parent}/conversations`, { members: [b.email] }, asker.apiKey);
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    return c.data.conversation.id;
  }

  it("EX-Q2 an unconfirmed ask is 409 billing_confirm naming the other person and asks nothing; confirmed, it is asked", async () => {
    const b = await reader(pub);
    expect(await classOf(asker)).toBe("user");
    expect(await classOf(b)).toBe("viewer");
    const dm = await dmWith(pub, b);

    const refused = await act(pub, dm, asker, { action: "ask" });

    expect(refused.status, JSON.stringify(refused.data)).toBe(409);
    expect(refused.data.code).toBe("billing_confirm");
    expect(refused.data.changes).toEqual([{ email: b.email, from: "viewer", to: "user" }]);
    expect((await stateOf(pub, dm, asker)).status).toBe("none");

    const asked = await act(pub, dm, asker, { action: "ask" }, true);
    expect(asked.status, JSON.stringify(asked.data)).toBe(200);
    expect(asked.data.status).toBe("asked");
    expect((await stateOf(pub, dm, b)).waiting_on_you).toBe(true);
  });

  it("EX-Q3 on a full plan a confirmed ask is 402 plan_limit and asks nothing", async () => {
    const b = await reader(pub);
    const dm = await dmWith(pub, b);
    entitlement.maxUsers = await seats();

    const r = await act(pub, dm, asker, { action: "ask" }, true);

    expect(r.status, JSON.stringify(r.data)).toBe(402);
    expect(r.data).toMatchObject({ code: "plan_limit", limit: "users", max: entitlement.maxUsers });
    expect((await stateOf(pub, dm, asker)).status).toBe("none");
  });

  it("EX-Q4 the plan filled up after the ask: a yes is 402 plan_limit, the ask stays open, no nest is made and no seat is taken", async () => {
    const b = await reader(pub);
    const dm = await dmWith(pub, b);
    entitlement.maxUsers = (await seats()) + 1;
    expect((await act(pub, dm, asker, { action: "ask" }, true)).status).toBe(200);
    entitlement.maxUsers = await seats();
    const before = { seats: await seats(), nests: await nestCount() };

    const r = await act(pub, dm, b, { action: "answer", yes: true });

    expect(r.status, JSON.stringify(r.data)).toBe(402);
    expect(r.data).toMatchObject({ code: "plan_limit", limit: "users" });
    const state = await stateOf(pub, dm, b);
    expect(state.status).toBe("asked");
    expect(state.nest).toBeNull();
    expect({ seats: await seats(), nests: await nestCount() }).toEqual(before);
  });

  it("EX-Q4 with a free seat the yes needs no confirm (the asker confirmed), the nest is on, and the answerer is a seat", async () => {
    const b = await reader(pub);
    const dm = await dmWith(pub, b);
    expect((await act(pub, dm, asker, { action: "ask" }, true)).status).toBe(200);
    const before = await seats();
    entitlement.maxUsers = before + 1;

    const r = await act(pub, dm, b, { action: "answer", yes: true });

    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.status).toBe("on");
    expect(await classOf(b)).toBe("user");
    expect(await seats()).toBe(before + 1);
  });

  it("EX-Q5 (guard) under a private parent the ask and the yes need no confirm and take no seat, on a full plan too", async () => {
    const b = await reader(priv);
    const dm = await dmWith(priv, b);
    const before = await seats();
    entitlement.maxUsers = before;

    const asked = await act(priv, dm, asker, { action: "ask" });
    const yes = await act(priv, dm, b, { action: "answer", yes: true });

    expect(asked.status, JSON.stringify(asked.data)).toBe(200);
    expect(yes.status, JSON.stringify(yes.data)).toBe(200);
    expect(yes.data.status).toBe("on");
    expect(await seats()).toBe(before);
  });
});

describe("PO-1868 an invite to a channel with its own nest under a public parent takes a seat", () => {
  async function channel(parent: string, own_nest: boolean): Promise<string> {
    const name = `room-${++n}`;
    const r = await jsonRequest(app, "POST", `/nests/${parent}/channels`, { name, private: true, own_nest }, writer.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(!!r.data.channel.nest).toBe(own_nest);
    return name;
  }
  const invite = (parent: string, ch: string, who: U, confirm = false) =>
    req("POST", `/nests/${parent}/channels/${ch}/members`, { member: who.email, confirm_nest: true }, writer, { confirm });
  async function members(parent: string, ch: string): Promise<string[]> {
    const r = await req("GET", `/nests/${parent}/channels/${ch}/members`, undefined, writer);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    return r.data.members.map((m: { email: string }) => m.email);
  }

  it("EX-Q6 an unconfirmed invite is 409 billing_confirm naming the reader and adds nobody; confirmed, the reader joins and is a seat", async () => {
    const r = await reader(pub);
    const ch = await channel(pub, true);
    const before = await seats();

    const refused = await invite(pub, ch, r);

    expect(refused.status, JSON.stringify(refused.data)).toBe(409);
    expect(refused.data.code).toBe("billing_confirm");
    expect(refused.data.changes).toEqual([{ email: r.email, from: "viewer", to: "user" }]);
    expect(await members(pub, ch)).not.toContain(r.email);
    expect(await classOf(r)).toBe("viewer");

    const ok = await invite(pub, ch, r, true);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(await members(pub, ch)).toContain(r.email);
    expect(await classOf(r)).toBe("user");
    expect(await seats()).toBe(before + 1);
  });

  it("EX-Q7 over MCP the invite is BILLING_CONFIRMATION_REQUIRED and adds nobody, then confirm_billing: true adds the reader", async () => {
    const r = await reader(pub);
    const ch = await channel(pub, true);
    const args = { action: "invite", channel: ch, member: r.email, confirm_nest: true };

    const refused = await rpc(writer, pub, "tools/call", { name: "context_channel_members", arguments: args });

    expect(refused.isError, JSON.stringify(refused)).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      code: "BILLING_CONFIRMATION_REQUIRED",
      changes: [{ email: r.email, from: "viewer", to: "user" }],
    });
    expect(await members(pub, ch)).not.toContain(r.email);
    expect(await classOf(r)).toBe("viewer");

    const ok = await rpc(writer, pub, "tools/call", { name: "context_channel_members", arguments: { ...args, confirm_billing: true } });
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
    expect(await members(pub, ch)).toContain(r.email);
    expect(await classOf(r)).toBe("user");
  });

  it("EX-Q7 the context_channel_members input schema lists confirm_billing", async () => {
    const { tools } = await rpc(writer, pub, "tools/list", {});
    const tool = tools.find((t: { name: string }) => t.name === "context_channel_members");
    expect(tool).toBeTruthy();
    expect(Object.keys(tool.inputSchema.properties)).toContain("confirm_billing");
  });

  /** What a create must leave behind: the writer in the channel, one new nest, no new seat. */
  async function expectMade(ch: string, before: { seats: number; nests: number }) {
    expect(await members(pub, ch)).toEqual([writer.email]);
    const read = await req("GET", `/nests/${pub}/channels/${ch}`, undefined, writer);
    expect(read.status, JSON.stringify(read.data)).toBe(200);
    expect({ seats: await seats(), nests: await nestCount() }).toEqual({ seats: before.seats, nests: before.nests + 1 });
  }

  it("EX-Q10 a writer makes a channel with its own nest with no billing question: 201, the writer is in it, one new nest, no new seat", async () => {
    expect(await classOf(writer)).toBe("user");
    const before = { seats: await seats(), nests: await nestCount() };

    const r = await req("POST", `/nests/${pub}/channels`, { name: "newc", private: true, own_nest: true }, writer);

    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.channel.nest?.id).toBeTruthy();
    await expectMade("newc", before);
  });

  it("EX-Q11 over MCP the same create succeeds without confirm_billing", async () => {
    const before = { seats: await seats(), nests: await nestCount() };

    const r = await rpc(writer, pub, "tools/call", {
      name: "context_channels",
      arguments: { action: "create", name: "newc-mcp", private: true, own_nest: true },
    });

    expect(r.isError, JSON.stringify(r)).toBeFalsy();
    await expectMade("newc-mcp", before);
  });

  it("EX-Q8 (guard) under a private parent the invite asks for no billing confirm and takes no seat", async () => {
    const r = await reader(priv);
    const ch = await channel(priv, true);
    const before = await seats();
    const ok = await invite(priv, ch, r);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(await members(priv, ch)).toContain(r.email);
    expect(await seats()).toBe(before);
  });

  it("EX-Q8 (guard) under a public parent an invite to a channel without its own nest asks for no billing confirm and takes no seat", async () => {
    const r = await reader(pub);
    const ch = await channel(pub, false);
    const ok = await invite(pub, ch, r);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(await members(pub, ch)).toContain(r.email);
    expect(await classOf(r)).toBe("viewer");
  });
});
