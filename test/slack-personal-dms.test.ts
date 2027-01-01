/**
 * PO-2195: Slack DMs for assignments, comments, mentions and every review a
 * person can approve. Each test names its example row (EX-n).
 *
 * The shared service decides who, when and what from the inbox rows; the Slack
 * connector only renders and delivers. A stubbed global fetch plays Slack's Web
 * API. Every other host fails.
 *
 * People (workspace T1, nest Atlas):
 *   priya: owns Atlas            alex: nest admin, no steward role
 *   dana:  editor                vic:  viewer
 *   una:   editor, not linked to Slack
 *   rita:  viewer, made a reviewer steward in EX-2
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const BASE = "https://nest.personal.test";
const slack = { posted: [] as Array<Record<string, string>>, fail: null as string | null };
const realFetch = globalThis.fetch;
let ts = 1_900_000_000;

async function fakeFetch(url: any, init?: any): Promise<Response> {
  const u = String(url instanceof Request ? url.url : url);
  const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
  if (!u.startsWith("https://slack.com/api/")) throw new Error(`network guard: ${u}`);
  const method = u.slice("https://slack.com/api/".length).split("?")[0];
  const p: Record<string, string> = Object.fromEntries(new URLSearchParams(typeof init?.body === "string" ? init.body : ""));
  if (method === "oauth.v2.access") {
    return json({ ok: true, access_token: "xoxb-T1", token_type: "bot", bot_user_id: "UBOT", team: { id: "T1", name: "Acme" }, enterprise: null, is_enterprise_install: false, authed_user: { id: "U_ROOT" } });
  }
  if (method === "users.info") {
    return json({ ok: true, user: { id: p.user, team_id: "T1", name: p.user, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false, is_email_confirmed: true, profile: { display_name: p.user, real_name: p.user } } });
  }
  if (slack.fail) return json({ ok: false, error: slack.fail });
  if (method === "conversations.open") return json({ ok: true, channel: { id: `D_${p.users}` } });
  if (method === "chat.postMessage") slack.posted.push(p);
  return json({ ok: true, channel: p.channel, ts: `${++ts}.000300` });
}

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: User, priya: User, alex: User, dana: User, vic: User, una: User, rita: User;
let N: string;
let installId: string;
let S: {
  db: typeof import("../src/db/client.js");
  work: typeof import("../src/surfaces/services/work.js");
  identity: typeof import("../src/surfaces/services/identity-service.js");
};
const all = (sql: string, p: any[] = []) => S.db.getDb().all(sql, p) as Promise<any[]>;
const run = (sql: string, p: any[] = []) => S.db.getDb().run(sql, p);
const dmsTo = (slackUser: string) => slack.posted.filter((p) => p.channel === `D_${slackUser}`);
const inbox = (u: User, kind: string) => all("SELECT * FROM notifications WHERE user_email = ? AND kind = ?", [u.email, kind]);

const call = async (method: string, path: string, body: unknown, u: User, ok = [200, 201]) => {
  const r = await jsonRequest(app, method, path, body as any, u.apiKey);
  expect(ok, `${method} ${path}: ${JSON.stringify(r.data)}`).toContain(r.status);
  await S.work.waitForSurfacesWork();
  return r.data;
};
let seq = 0;
const node = async (u: User, extra: Record<string, unknown> = {}) =>
  (await call("POST", `/nests/${N}/nodes`, { title: `Doc ${++seq}`, content: "The SECRET-BODY-TEXT.", ...extra }, u)).node.id as string;
const task = (u: User, title: string, assignee: User) => node(u, { title, type: "task", assignee: assignee.email });
const comment = (u: User, id: string, body: string) => call("POST", `/nests/${N}/nodes/${id}/annotations`, { body }, u);
const submit = (u: User, id: string) => call("POST", `/nests/${N}/nodes/${id}/submit-review`, {}, u);
const prefs = (u: User, body: Record<string, unknown>) => call("PATCH", "/surfaces/slack/connection", body, u);
const settings = (body: Record<string, unknown>) => call("PATCH", "/surfaces/settings", body, root);

beforeAll(async () => {
  Object.assign(process.env, {
    FEATURE_WORKFLOW_PLANE: "true",
    FEATURE_METACOGNITION: "true",
    FEATURE_SURFACES: "true",
    SURFACES_BUFFER_KEY: randomBytes(32).toString("base64"),
    PUBLIC_BASE_URL: BASE,
  });
  vi.stubGlobal("fetch", fakeFetch);
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@pers.test"] });
  const reg = async (name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, `${name.toLowerCase()}@pers.test`, `${name} Person`);
  };
  root = await reg("Root");
  priya = await reg("Priya");
  alex = await reg("Alex");
  dana = await reg("Dana");
  vic = await reg("Vic");
  una = await reg("Una");
  rita = await reg("Rita");
  S = {
    db: await import("../src/db/client.js"),
    work: await import("../src/surfaces/services/work.js"),
    identity: await import("../src/surfaces/services/identity-service.js"),
  };
  N = (await call("POST", "/nests", { name: "Atlas" }, priya)).nest.id;
  for (const [u, permission] of [[alex, "admin"], [dana, "write"], [una, "write"], [vic, "read"], [rita, "read"]] as const) {
    await call("POST", `/nests/${N}/collaborators`, { email: u.email, permission }, priya);
  }
  // Governed, with no reviewer steward.
  await call("POST", `/nests/${N}/stewards`, { scope: "nest", users: [{ email: dana.email, role: "editor" }] }, priya);

  installId = (await call("POST", "/surfaces/slack/installs", { home_nest_id: N }, root)).install_id;
  await call("PUT", `/surfaces/slack/installs/${installId}/credentials`, { client_id: "cid", client_secret: "cs", signing_secret: "sig" }, root);
  await resetAuthRateLimit();
  const login = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: root.email, password: "testpass" }) });
  const Cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const start = await app.request(`/surfaces/slack/installs/${installId}/oauth/start`, { headers: { Cookie } });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  expect((await app.request(`/surfaces/slack/oauth/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { Cookie, Accept: "application/json" } })).status).toBe(200);
  for (const [s, u] of [["U_PRIYA", priya], ["U_ALEX", alex], ["U_DANA", dana], ["U_VIC", vic], ["U_RITA", rita]] as const) {
    await S.identity.linkExplicit({ installId, surfaceUserId: s, communityUserId: u.userId });
  }
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL"]) delete process.env[k];
  await env?.cleanup();
});

beforeEach(async () => {
  await settings({ personal_dm: true });
  await run("DELETE FROM notifications");
  await run("DELETE FROM surface_personal_dms");
  await run("DELETE FROM surface_approval_dms");
  slack.posted.length = 0;
  slack.fail = null;
});

describe("reviews: everyone who can approve, when they ask for it", () => {
  it("EX-1: the owner gets the DM; a nest admin gets it once 'every review I can approve' is on", async () => {
    await submit(dana, await node(dana));
    expect(dmsTo("U_PRIYA")).toHaveLength(1);
    expect(dmsTo("U_ALEX")).toHaveLength(0);

    await prefs(alex, { dm_all_reviews: true });
    slack.posted.length = 0;
    await submit(dana, await node(dana));
    expect(dmsTo("U_PRIYA")).toHaveLength(1);
    expect(dmsTo("U_ALEX")).toHaveLength(1);
  });

  it("EX-11: an editor or viewer who turns it on still gets no review DM, nor does the submitter", async () => {
    await prefs(vic, { dm_all_reviews: true });
    await prefs(dana, { dm_all_reviews: true });
    await submit(dana, await node(dana));
    expect(dmsTo("U_VIC")).toHaveLength(0);
    expect(dmsTo("U_DANA")).toHaveLength(0);
  });

  it("EX-2: a reviewer steward does not take the DM away from an owner or admin who asked for every review", async () => {
    const { stewards } = await call("POST", `/nests/${N}/stewards`, { scope: "nest", users: [{ email: rita.email, role: "reviewer" }] }, priya);
    await prefs(priya, { dm_all_reviews: true });
    await prefs(alex, { dm_all_reviews: true });
    await submit(dana, await node(dana));
    for (const u of ["U_RITA", "U_PRIYA", "U_ALEX"]) expect(dmsTo(u), u).toHaveLength(1);
    await call("DELETE", `/nests/${N}/stewards/${stewards[0].id}`, undefined, priya, [200, 204]);
  });
});

describe("assignments", () => {
  it("EX-3: the assignee gets one DM with the title, the nest, who assigned it and a link, and no document text", async () => {
    const id = await task(priya, "Fix login", dana);
    const [dm, ...rest] = dmsTo("U_DANA");
    expect(rest).toHaveLength(0);
    const sent = dm.text + dm.blocks;
    for (const s of ["Fix login", "Atlas", "Priya Person", `${BASE}/?nest=${N}`, encodeURIComponent(id)]) expect(sent).toContain(s);
    expect(sent).not.toContain("SECRET-BODY-TEXT");
  });

  it("EX-4: assigning yourself sends nothing", async () => {
    await task(dana, "My own task", dana);
    expect(dmsTo("U_DANA")).toHaveLength(0);
  });

  it("EX-12: with no Slack link the inbox row is written and no DM is sent", async () => {
    await task(priya, "For Una", una);
    expect(await inbox(una, "assigned")).toHaveLength(1);
    expect(slack.posted).toHaveLength(0);
  });
});

describe("comments, replies and mentions", () => {
  it("EX-5: a plain comment reaches the task's assignee, in the inbox and in Slack", async () => {
    const id = await task(priya, "Fix signup", dana);
    slack.posted.length = 0;
    await comment(alex, id, "Is this still blocked?");
    expect(await inbox(dana, "comment")).toHaveLength(1);
    expect(dmsTo("U_DANA")).toHaveLength(1);
    expect(dmsTo("U_DANA")[0].text + dmsTo("U_DANA")[0].blocks).not.toContain("still blocked");
    expect(dmsTo("U_DANA")[0].text).toContain("Alex Person commented on");
    expect((await inbox(dana, "comment"))[0].message).toContain("Alex Person commented on");
  });

  it("EX-6: a mention of the assignee sends one DM, not two", async () => {
    const id = await task(priya, "Fix logout", dana);
    slack.posted.length = 0;
    await comment(alex, id, `@${dana.email} can you look?`);
    expect(await inbox(dana, "mention")).toHaveLength(1);
    expect(dmsTo("U_DANA")).toHaveLength(1);
  });

  it("EX-7: a reply reaches the person who started the thread", async () => {
    const id = await node(priya);
    const thread = await comment(dana, id, "First thought");
    slack.posted.length = 0;
    await call("POST", `/nests/${N}/nodes/${id}/annotations/${(thread.annotation ?? thread.thread ?? thread).id}/comments`, { body: "Second thought" }, alex);
    expect(dmsTo("U_DANA")).toHaveLength(1);
  });

  it("EX-8: with Comments off, the inbox row is written and no DM is sent; other types still arrive", async () => {
    await prefs(dana, { dm_comments: false });
    const id = await task(priya, "Quiet task", dana);
    expect(dmsTo("U_DANA")).toHaveLength(1);
    slack.posted.length = 0;
    await comment(alex, id, "Hello");
    expect(await inbox(dana, "comment")).toHaveLength(1);
    expect(dmsTo("U_DANA")).toHaveLength(0);
    await prefs(dana, { dm_comments: true });
  });

  it("EX-10: someone who lost access hears nothing", async () => {
    const id = await task(priya, "Vic's task", vic);
    await run("DELETE FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [N, vic.userId]);
    await run("DELETE FROM notifications");
    slack.posted.length = 0;
    await comment(alex, id, "Anyone there?");
    expect(await inbox(vic, "comment")).toHaveLength(0);
    expect(dmsTo("U_VIC")).toHaveLength(0);
    await call("POST", `/nests/${N}/collaborators`, { email: vic.email, permission: "read" }, priya);
  });
});

describe("delivery", () => {
  it("EX-9: a burst of 8 becomes 5 DMs and one summary with a link to My Work", async () => {
    for (let i = 0; i < 8; i++) await task(priya, `Burst ${i}`, dana);
    const dms = dmsTo("U_DANA");
    expect(dms).toHaveLength(6);
    expect(dms[5].text + dms[5].blocks).toContain(`${BASE}/my-work`);
  });

  it("EX-13: a Slack error never fails the action, and the message log records it", async () => {
    slack.fail = "internal_error";
    await task(priya, "Slack is down", dana);
    expect(await inbox(dana, "assigned")).toHaveLength(1);
    const log = await all("SELECT * FROM outbound_messages WHERE channel = 'slack' ORDER BY created_at DESC LIMIT 1");
    expect(log[0]).toMatchObject({ status: "failed", error: "internal_error" });
  });

  it("the server switch is off by default, and off sends no personal DM", async () => {
    const { DEFAULT_SETTINGS } = await import("../src/surfaces/core/settings.js");
    expect((DEFAULT_SETTINGS as any).personal_dm).toBe(false);
    await settings({ personal_dm: false });
    await task(priya, "Switch is off", dana);
    expect(await inbox(dana, "assigned")).toHaveLength(1);
    expect(dmsTo("U_DANA")).toHaveLength(0);
  });

  it("a surface whose connector has no sendPersonal is skipped", async () => {
    const { getConnector } = await import("../src/surfaces/registry.js");
    const c = getConnector("slack") as any;
    const own = c.sendPersonal;
    expect(typeof own).toBe("function");
    c.sendPersonal = undefined;
    try {
      await task(priya, "No personal DMs here", dana);
      expect(dmsTo("U_DANA")).toHaveLength(0);
    } finally {
      c.sendPersonal = own;
    }
  });
});

describe("the person's switches", () => {
  it("GET returns every switch; PATCH changes only what it names", async () => {
    const conn = async () => (await call("GET", "/surfaces/slack/connection", undefined, rita)).workspaces[0].connection;
    expect(await conn()).toMatchObject({ approvals_dm: true, dm_assigned: true, dm_comments: true, dm_mentions: true, dm_all_reviews: false });
    await prefs(rita, { dm_mentions: false });
    expect(await conn()).toMatchObject({ approvals_dm: true, dm_assigned: true, dm_comments: true, dm_mentions: false, dm_all_reviews: false });
  });

  it("a non-boolean, or no known switch, is 422", async () => {
    await call("PATCH", "/surfaces/slack/connection", { dm_mentions: "no" }, rita, [422]);
    await call("PATCH", "/surfaces/slack/connection", {}, rita, [422]);
  });
});
