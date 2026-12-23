/**
 * PO-2014 — Reviewers get approval requests as Teams messages and decide them
 * there. Parity with Slack's review-approval DMs (PO-1762, PR #782;
 * test/slack-approvals.test.ts and docs/prds/slack-approvals.md are the spec:
 * where the ticket and Slack differ, these tests follow Slack and say so).
 *
 * Fakes (fake Teams only, Misha 2026-12-22): test/teams-fake.ts (locked) wrapped
 * by test/teams-fake-dm.ts (personal-scope install state, Microsoft sign-in for
 * Connect Teams, 1:1 card clicks). A tiny Slack Web API fake serves EX-9. Email
 * is recorded by replacing sendEmailToRecipient. Every other host fails.
 *
 * The interface these tests expect (Teams twins of the Slack ones):
 *   The Teams connector implements sendApproval / updateApproval: a review
 *   request is an Adaptive Card in the bot's 1:1 chat with the person
 *   (POST v3/conversations, then activities), updated in place (PUT).
 *   A click is an `adaptiveCard/action` invoke in that 1:1 chat on
 *   POST /surfaces/teams/:installId/messages; Request changes and Reject take a
 *   required note (an Input.Text on the card, or a note card the click returns).
 *   GET/PATCH/DELETE /surfaces/teams/connection — the Account page's Teams card
 *     (status + tenant name, approvals_dm switch, Disconnect, install prompt).
 *   GET /surfaces/teams/connect/start → 302 to Microsoft sign-in (state, nonce);
 *     its redirect_uri is the callback, answered as JSON with Accept: application/json.
 *   PATCH /surfaces/settings {approvals_dm} — one admin switch for Slack and Teams (Slack's).
 * A Teams person's surface_user_id is their aadObjectId.
 *
 * Seed (ticket): tenant Acme connected; approvals on. Nest Atlas is governed.
 * Priya owns it. Alex and Rita are reviewer stewards. Dana is an editor. Vic is a
 * viewer. Alex, Priya, Dana and Vic are linked in Teams with the app installed;
 * Rita is not linked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHmac, randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";
import {
  APP_ID,
  APP_PASSWORD,
  OTHER_TENANT,
  TENANT,
  adaptiveCardOf,
  cardText,
  createTeamsFake,
  executeAction,
  installationUpdate,
  personalMessage,
  postActivity,
  walkCard,
  type PostedActivity,
  type TeamsPerson,
  type TeamsTeam,
} from "./teams-fake.js";
import { createTeamsDmFake, personalCardAction, LOGIN, type SignInAs } from "./teams-fake-dm.js";

const BASE = "https://nest.teams-approvals.test";
const SLACK_SIGNING = "slack-signing-teams-approvals";

// ─── email: recorded, never sent ─────────────────────────────────────────────
const emails: Array<{ to: string[]; status: string }> = [];
const reviewEmailTo = (email: string) => emails.some((e) => e.status === "pending_review" && e.to.includes(email.toLowerCase()));

beforeAll(() => {
  vi.doMock("../src/notify/email.js", async () => {
    const actual = await vi.importActual<typeof import("../src/notify/email.js")>("../src/notify/email.js");
    return {
      ...actual,
      sendEmailToRecipient: async (to: string | string[], details: { status?: string }) => {
        emails.push({ to: (Array.isArray(to) ? to : [to]).map((x) => x.toLowerCase()), status: String(details?.status ?? "") });
        return "off";
      },
    };
  });
});

// ─── fake Teams ──────────────────────────────────────────────────────────────
const fake = createTeamsFake();
const dm = createTeamsDmFake(fake);

// ─── fake Slack (EX-9 only) ──────────────────────────────────────────────────
const slack = {
  posted: [] as Array<Record<string, string>>,
  updates: [] as Array<Record<string, string>>,
  responses: [] as Array<{ url: string; body: any }>,
  ephemerals: [] as Array<Record<string, string>>,
  oauth: null as null | Record<string, unknown>,
};
let slackTs = 1_900_000_000;
async function slackFetch(u: string, init?: any): Promise<Response> {
  const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
  if (u.startsWith("https://hooks.slack.com/")) {
    slack.responses.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
    return json({ ok: true });
  }
  const method = u.slice("https://slack.com/api/".length).split("?")[0];
  const params: Record<string, string> = Object.fromEntries(new URLSearchParams(typeof init?.body === "string" ? init.body : ""));
  switch (method) {
    case "oauth.v2.access":
      return json(slack.oauth ?? { ok: false, error: "invalid_code" });
    case "users.info":
      return json({ ok: false, error: "user_not_found" });
    case "conversations.open":
      return json({ ok: true, channel: { id: `D_${params.users}` } });
    case "chat.postMessage":
      slack.posted.push(params);
      return json({ ok: true, channel: params.channel, ts: `${++slackTs}.000300` });
    case "chat.update":
      slack.updates.push(params);
      return json({ ok: true });
    case "chat.postEphemeral":
      slack.ephemerals.push(params);
      return json({ ok: true, message_ts: "1.1" });
    default:
      return json({ ok: false, error: "unknown_method" });
  }
}
const realFetch = globalThis.fetch;
async function allFetch(input: any, init?: any): Promise<Response> {
  const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input?.url ?? input);
  if (u.startsWith("https://slack.com/api/") || u.startsWith("https://hooks.slack.com/")) return slackFetch(u, init);
  return dm.fetch(input, init);
}

// ─── app state ───────────────────────────────────────────────────────────────
type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: User, priya: User, alex: User, rita: User, dana: User, vic: User, sal: User;
let ATLAS: string;
let SOLO: string; // governed, no reviewer steward: the owner (Priya) is messaged
let teamsInstall: string;
let slackInstall: string;
let team: TeamsTeam;
const T: Record<string, TeamsPerson> = {};
let S: {
  db: typeof import("../src/db/client.js");
  work: typeof import("../src/surfaces/services/work.js");
  identity: typeof import("../src/surfaces/services/identity-service.js");
  dms: typeof import("../src/surfaces/services/approval-dm-service.js");
  sla: typeof import("../src/governance/review-sla.js");
};
const db = () => S.db.getDb();
const all = (sql: string, p: any[] = []) => db().all(sql, p) as Promise<any[]>;
const one = (sql: string, p: any[] = []) => db().get(sql, p) as Promise<any>;
const review = (id: string) => one("SELECT * FROM review_requests WHERE id = ?", [id]);
const teamsRow = (reviewId: string, userId: string) =>
  one("SELECT * FROM surface_approval_dms WHERE review_id = ? AND community_user_id = ? AND kind = 'review' AND install_id = ?", [reviewId, userId, teamsInstall]);

function addPerson(aad: string, name: string, email: string, over: Partial<TeamsPerson> = {}): TeamsPerson {
  const p: TeamsPerson = { id: `29:${aad}`, aadObjectId: aad, name, email, userRole: "user", tenantId: TENANT, ...over };
  fake.people.set(aad, p);
  return p;
}

// ─── reading what the bot sent ───────────────────────────────────────────────
/** Everything the bot posted in its 1:1 chat with a person (never a channel). */
const teamsDms = (p: TeamsPerson) => fake.posted.filter((x) => !x.conversation.startsWith("19:") && x.conversation.includes(p.aadObjectId));
const cardOf = (activity: Record<string, any>) => adaptiveCardOf(activity);
const actionsOf = (card: any) => walkCard(card).filter((n) => typeof n.type === "string" && n.type.startsWith("Action."));
const actionTitled = (card: any, title: RegExp) => actionsOf(card).find((n) => title.test(String(n.title ?? "")));
const hasDecisionButtons = (card: any) => !!card && actionsOf(card).some((n) => /^(Approve|Request changes|Reject)/.test(String(n.title ?? "")));
/** The review request cards a person got (the ones with an Approve button). */
const reviewCards = (p: TeamsPerson) => teamsDms(p).filter((x) => !!actionTitled(cardOf(x.activity), /^Approve/));
const textOf = (activity: Record<string, any> | undefined) => {
  if (!activity) return "";
  const card = cardOf(activity);
  return [card ? cardText(card) : "", typeof activity.text === "string" ? activity.text : "", typeof activity.summary === "string" ? activity.summary : ""].join("\n");
};
const updatesOf = (posted: PostedActivity) => fake.updated.filter((u) => u.activityId === posted.activityId);
/** The message as the person sees it now: the last in-place update, else what was posted. */
const current = (posted: PostedActivity) => updatesOf(posted).at(-1)?.activity ?? posted.activity;
const shown = (body: any) => {
  const card = adaptiveCardOf(body);
  return card ? cardText(card) : typeof body?.value === "string" ? body.value : JSON.stringify(body ?? {});
};

// ─── clicking in Teams ───────────────────────────────────────────────────────
async function click(posted: PostedActivity, who: TeamsPerson, action: { verb: string; data?: Record<string, unknown> }, opts: { tenant?: string; conversation?: string; token?: string | null } = {}) {
  const res = await postActivity(app, fake, teamsInstall, personalCardAction(posted, who, action, opts), opts.token);
  const body = await res.json().catch(() => null);
  await S.work.waitForSurfacesWork();
  return { status: res.status, body };
}
function inputDefaults(card: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const n of walkCard(card)) if (typeof n.type === "string" && n.type.startsWith("Input.") && n.id) out[n.id] = n.value ?? "";
  return out;
}
const textInputs = (card: any) => walkCard(card).filter((n) => n.type === "Input.Text" && n.id).map((n) => String(n.id));
/**
 * Press a button on a review card the way a person does. A note (Request
 * changes, Reject) goes in the card's text input: one on the card itself
 * (an Action.ShowCard step), or on the note card the click returns.
 */
async function press(posted: PostedActivity, who: TeamsPerson, title: RegExp, opts: { note?: string; card?: any; tenant?: string; conversation?: string; token?: string | null } = {}) {
  const card = opts.card ?? cardOf(posted.activity);
  expect(card, "the message has no Adaptive Card").toBeTruthy();
  let target = executeAction(card, title);
  let scope = card;
  if (!target) {
    // Request changes / Reject as an Action.ShowCard with the note and a send button inside.
    const show = walkCard(card).find((n) => n.type === "Action.ShowCard" && title.test(String(n.title ?? "")));
    expect(show, `no button titled ${title} in: ${cardText(card)}`).toBeTruthy();
    scope = show.card;
    const send = walkCard(show.card).find((n) => n.type === "Action.Execute");
    expect(send, `the ${title} step has no send button`).toBeTruthy();
    target = { verb: String(send.verb ?? ""), data: { ...(send.data ?? {}) }, title: String(send.title ?? "") };
  }
  const fill = (c: any) => Object.fromEntries(textInputs(c).map((id) => [id, opts.note ?? ""]));
  let res = await click(posted, who, { verb: target!.verb, data: { ...target!.data, ...inputDefaults(scope), ...(opts.note !== undefined ? fill(scope) : {}) } }, opts);
  const form = adaptiveCardOf(res.body);
  if (opts.note !== undefined && form && textInputs(form).length) {
    const send = walkCard(form).find((n) => n.type === "Action.Execute" && !/cancel|back/i.test(String(n.title ?? "")));
    expect(send, `the note card has no send button: ${cardText(form)}`).toBeTruthy();
    res = await click(posted, who, { verb: String(send.verb ?? ""), data: { ...(send.data ?? {}), ...inputDefaults(form), ...fill(form) } }, opts);
  }
  return { ...res, text: shown(res.body) };
}
/** What the person was told after a click: the click's answer and any update to that message since. */
const toldAfter = (posted: PostedActivity, res: { text: string }, sinceUpdates: number) =>
  [res.text, ...fake.updated.slice(sinceUpdates).filter((u) => u.activityId === posted.activityId).map((u) => textOf(u.activity))].join("\n");

// ─── documents ───────────────────────────────────────────────────────────────
let docSeq = 0;
async function draft(title?: string, nest = () => ATLAS, edits = 0) {
  const t = title ?? `Pricing FAQ ${++docSeq}`;
  const r = await jsonRequest(app, "POST", `/nests/${nest()}/nodes`, { title: t, content: `The SECRET-BODY-TEXT of ${t}.`, folder: "pricing" }, dana.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const nodeId = r.data.node.id as string;
  for (let i = 0; i < edits; i++) {
    const e = await jsonRequest(app, "PATCH", `/nests/${nest()}/nodes/${nodeId}`, { content: `The SECRET-BODY-TEXT of ${t}, edit ${i + 1}.` }, dana.apiKey);
    expect(e.status).toBe(200);
  }
  return nodeId;
}
async function submit(nodeId: string, nest = () => ATLAS, key = () => dana.apiKey, note = "New tiers") {
  const r = await jsonRequest(app, "POST", `/nests/${nest()}/nodes/${nodeId}/submit-review`, { note }, key());
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  await S.work.waitForSurfacesWork();
  return r.data.review as { id: string; version: number };
}
async function submitted(title?: string, edits = 0) {
  const nodeId = await draft(title, () => ATLAS, edits);
  return { nodeId, review: await submit(nodeId) };
}
/** A submission and Alex's card for it. */
async function alexCard(title?: string) {
  const before = reviewCards(T.alex).length;
  const s = await submitted(title);
  const cards = reviewCards(T.alex);
  expect(cards.length, "Alex got no Teams review card").toBe(before + 1);
  return { ...s, card: cards.at(-1)! };
}

// ─── Slack (EX-9) ────────────────────────────────────────────────────────────
async function slackClick(user: string, actionId: string, value: Record<string, unknown>) {
  const payload = {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: user, team_id: "T1" },
    channel: { id: `D_${user}` },
    container: { type: "message", channel_id: `D_${user}`, message_ts: "1.1" },
    trigger_id: `trig-${Date.now()}`,
    response_url: `https://hooks.slack.com/actions/T1/${Date.now()}/x`,
    actions: [{ action_id: actionId, value: JSON.stringify(value), action_ts: `${Date.now() / 1000}` }],
  };
  const raw = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac("sha256", SLACK_SIGNING).update(`v0:${ts}:${raw}`).digest("hex")}`;
  const r = await app.request(`/surfaces/slack/${slackInstall}/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Slack-Request-Timestamp": ts, "X-Slack-Signature": sig },
    body: raw,
  });
  await S.work.waitForSurfacesWork();
  return r;
}

// ─── Connect Teams ───────────────────────────────────────────────────────────
async function login(email: string): Promise<string> {
  await resetAuthRateLimit();
  const r = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "testpass" }) });
  return (r.headers.get("set-cookie") || "").split(";")[0];
}
async function connectTeams(email: string, as: SignInAs, accept = "application/json") {
  const cookie = await login(email);
  const start = await app.request("/surfaces/teams/connect/start", { headers: { Cookie: cookie } });
  expect(start.status, "Connect Teams didn't send the browser to Microsoft").toBe(302);
  const to = new URL(start.headers.get("location")!);
  expect(to.href.startsWith(LOGIN)).toBe(true);
  expect(to.searchParams.get("client_id")).toBe(APP_ID);
  const state = to.searchParams.get("state")!;
  const redirect = new URL(to.searchParams.get("redirect_uri")!);
  expect(redirect.origin).toBe(BASE);
  dm.signIn = as;
  dm.nonce = to.searchParams.get("nonce");
  redirect.searchParams.set("code", `code-${Date.now()}`);
  redirect.searchParams.set("state", state);
  const res = await app.request(`${redirect.pathname}${redirect.search}`, { headers: { Cookie: cookie, Accept: accept } });
  if (!accept.includes("application/json")) return { res, body: {} as Record<string, any>, html: await res.text() };
  return { res, body: (await res.json().catch(() => ({}))) as Record<string, any>, html: "" };
}
const teamsLinks = (userId: string) => all("SELECT * FROM surface_identity_links WHERE community_user_id = ? AND install_id = ? AND status = 'active'", [userId, teamsInstall]);
/** Start a connect test from "not connected", whatever an earlier test left behind. */
async function unlinkTeams(u: User) {
  for (const l of await teamsLinks(u.userId)) await S.identity.revokeLink({ linkId: l.id, byUserId: u.userId, reason: "test reset" });
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.FEATURE_SURFACES_TEAMS = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = BASE;
  vi.stubGlobal("fetch", allFetch);
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@tapr.test"] });
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };
  root = await reg("root@tapr.test", "Root");
  priya = await reg("priya@tapr.test", "Priya");
  alex = await reg("alex@tapr.test", "Alex");
  rita = await reg("rita@tapr.test", "Rita");
  dana = await reg("dana@tapr.test", "Dana");
  vic = await reg("vic@tapr.test", "Vic");
  sal = await reg("sal@tapr.test", "Sal");
  await resetAuthRateLimit();
  S = {
    db: await import("../src/db/client.js"),
    work: await import("../src/surfaces/services/work.js"),
    identity: await import("../src/surfaces/services/identity-service.js"),
    dms: await import("../src/surfaces/services/approval-dm-service.js"),
    sla: await import("../src/governance/review-sla.js"),
  };

  ATLAS = (await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, priya.apiKey)).data.nest.id;
  SOLO = (await jsonRequest(app, "POST", "/nests", { name: "Solo" }, priya.apiKey)).data.nest.id;
  for (const u of [alex, rita, vic]) await jsonRequest(app, "POST", `/nests/${ATLAS}/collaborators`, { email: u.email, permission: "read" }, priya.apiKey);
  for (const n of [ATLAS, SOLO]) await jsonRequest(app, "POST", `/nests/${n}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
  const st = await jsonRequest(app, "POST", `/nests/${ATLAS}/stewards`, { scope: "nest", users: [alex, rita].map((u) => ({ email: u.email, role: "reviewer" })) }, priya.apiKey);
  expect(st.status).toBe(201);
  const st2 = await jsonRequest(app, "POST", `/nests/${SOLO}/stewards`, { scope: "nest", users: [{ email: dana.email, role: "editor" }] }, priya.apiKey);
  expect(st2.status).toBe(201);
  await settleSeals();

  T.root = addPerson("aad-root", "Root", root.email);
  T.priya = addPerson("aad-priya", "Priya", priya.email);
  T.alex = addPerson("aad-alex", "Alex", alex.email);
  T.rita = addPerson("aad-rita", "Rita", rita.email);
  T.dana = addPerson("aad-dana", "Dana", dana.email);
  T.vic = addPerson("aad-vic", "Vic", vic.email);
  T.sal = addPerson("aad-sal", "Sal", sal.email);
  T.guest = addPerson("aad-guest", "Gus Guest", "gus@partner.test", { userRole: "guest" });
  T.stranger = addPerson("aad-stranger", "Stranger", "s@other.test", { tenantId: OTHER_TENANT });
  team = {
    id: "19:teamA@thread.tacv2",
    aadGroupId: "g-team-a",
    name: "Operations",
    roster: ["aad-root", "aad-priya", "aad-alex", "aad-rita", "aad-dana", "aad-vic", "aad-sal"],
    channels: [{ id: "19:teamA@thread.tacv2", name: "General", membershipType: "standard" }],
  };
  fake.teams.set(team.id, team);

  // Tenant Acme connected through the real install + claim flow (PO-1050).
  const created = await jsonRequest(app, "POST", "/surfaces/teams/installs", { home_nest_id: ATLAS }, root.apiKey);
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  teamsInstall = created.data.install_id;
  expect((await jsonRequest(app, "PUT", `/surfaces/teams/installs/${teamsInstall}/credentials`, { app_id: APP_ID, app_password: APP_PASSWORD, tenant_id: TENANT }, root.apiKey)).status).toBe(200);
  const claim = await jsonRequest(app, "POST", `/surfaces/teams/installs/${teamsInstall}/claim`, {}, root.apiKey);
  expect(claim.status).toBe(201);
  expect((await postActivity(app, fake, teamsInstall, personalMessage(T.root, String(claim.data.code)))).status).toBe(200);
  await S.work.waitForSurfacesWork();
  expect((await one("SELECT status FROM surface_installs WHERE id = ?", [teamsInstall])).status).toBe("active");
  expect((await postActivity(app, fake, teamsInstall, installationUpdate(team, "add", T.priya))).status).toBe(200);
  await S.work.waitForSurfacesWork();
  for (const [p, u] of [[T.alex, alex], [T.priya, priya], [T.dana, dana], [T.vic, vic]] as const) {
    await S.identity.linkExplicit({ installId: teamsInstall, surfaceUserId: p.aadObjectId, communityUserId: u.userId });
  }

  // A Slack workspace on the same server (EX-9), through its real OAuth install.
  const sc = await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: ATLAS }, root.apiKey);
  expect(sc.status).toBe(201);
  slackInstall = sc.data.install_id;
  await jsonRequest(app, "PUT", `/surfaces/slack/installs/${slackInstall}/credentials`, { client_id: "cid", client_secret: "cs", signing_secret: SLACK_SIGNING }, root.apiKey);
  const cookie = await login(root.email);
  const start = await app.request(`/surfaces/slack/installs/${slackInstall}/oauth/start`, { headers: { Cookie: cookie } });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  slack.oauth = { ok: true, access_token: "xoxb-T1", token_type: "bot", bot_user_id: "UBOT", team: { id: "T1", name: "Acme" }, enterprise: null, is_enterprise_install: false, authed_user: { id: "U_ROOT" } };
  const cb = await app.request(`/surfaces/slack/oauth/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
  expect(cb.status).toBe(200);
  await S.work.waitForSurfacesWork();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  vi.doUnmock("../src/notify/email.js");
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "FEATURE_SURFACES_TEAMS", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL"]) delete process.env[k];
  await env?.cleanup();
});

beforeEach(async () => {
  fake.posted.length = 0;
  fake.updated.length = 0;
  fake.failNext.length = 0;
  dm.notInstalled.clear();
  emails.length = 0;
  slack.posted.length = 0;
  slack.updates.length = 0;
  slack.responses.length = 0;
  slack.ephemerals.length = 0;
  process.env.FEATURE_SURFACES_TEAMS = "true";
  // Each test starts outside any earlier burst window (C3).
  if (S) await db().run("UPDATE surface_approval_dms SET created_at = '2000-01-01T00:00:00.000Z'");
});

// ═══ who gets the message ═════════════════════════════════════════════════════

describe("EX-1, EX-2: a submission reaches each eligible linked reviewer in Teams", () => {
  it("EX-1: Alex gets one 1:1 Teams message: Atlas, title, folder, v3, Dana, the note, Approve / Request changes / Reject / Open in ContextNest, and no document text", async () => {
    const { nodeId, review: r } = await submitted("Pricing FAQ", 2);
    expect(r.version).toBe(3);
    const mine = teamsDms(T.alex);
    expect(mine).toHaveLength(1);
    const msg = mine[0];
    // A 1:1 chat with the bot, never a channel.
    expect(msg.conversation.startsWith("19:")).toBe(false);
    const card = cardOf(msg.activity);
    expect(card, "the review request is an Adaptive Card").toBeTruthy();
    const text = cardText(card);
    for (const s of ["Atlas", "Pricing FAQ", "pricing", "v3", "Dana", "New tiers"]) expect(text).toContain(s);
    expect(JSON.stringify(msg.activity)).not.toContain("SECRET-BODY-TEXT");
    expect(executeAction(card, /^Approve/), "Approve is an Action.Execute").toBeTruthy();
    expect(actionTitled(card, /^Request changes/)).toBeTruthy();
    expect(actionTitled(card, /^Reject/)).toBeTruthy();
    const open = actionTitled(card, /^Open in ContextNest/);
    expect(open?.type).toBe("Action.OpenUrl");
    expect(open.url).toBe(`${BASE}/?nest=${ATLAS}&doc=${encodeURIComponent(nodeId)}`);
    // The row and the message log, as for Slack.
    const row = await teamsRow(r.id, alex.userId);
    expect(row).toMatchObject({ state: "open", version: 3, surface_user_id: "aad-alex", conversation_id: msg.conversation, message_id: msg.activityId });
    const logged = await one("SELECT * FROM outbound_messages WHERE channel = 'msteams' AND subject = 'Review requested (Teams DM)' AND recipients_json LIKE ? ORDER BY created_at DESC LIMIT 1", [`%${alex.email}%`]);
    expect(logged?.status).toBe("sent");
  });

  it("EX-2: Rita (not connected) gets no Teams message and gets the review email; Vic (viewer) and Dana (submitter) get no Teams message", async () => {
    const { review: r } = await submitted();
    expect(reviewCards(T.alex)).toHaveLength(1);
    expect(teamsDms(T.rita)).toHaveLength(0);
    expect(reviewEmailTo(rita.email)).toBe(true);
    expect(teamsDms(T.vic)).toHaveLength(0);
    expect(teamsDms(T.dana)).toHaveLength(0);
    expect(teamsDms(T.priya)).toHaveLength(0); // a reviewer steward resolves, so the owner isn't messaged
    const rows = await all("SELECT u.email FROM surface_approval_dms d JOIN users u ON u.id = d.community_user_id WHERE d.review_id = ? AND d.kind = 'review' AND d.install_id = ?", [r.id, teamsInstall]);
    expect(rows.map((x) => x.email)).toEqual([alex.email]);
  });

  it("access table: with no reviewer steward, the nest owner (Priya) is messaged in Teams", async () => {
    const nodeId = await draft(undefined, () => SOLO);
    await submit(nodeId, () => SOLO);
    expect(reviewCards(T.priya)).toHaveLength(1);
  });

  it("access table: an agent (a service user) is never messaged, even as a linked reviewer steward", async () => {
    const botId = `svc-${Date.now()}`;
    const botEmail = "atlas-bot@agents.contextnest.invalid";
    await db().run("INSERT INTO users (id, email, name, password_hash, is_service) VALUES (?, ?, 'atlas-bot', 'x', 1)", [botId, botEmail]);
    await db().run("INSERT INTO stewards (id, nest_id, scope, user_email, user_id, role, assigned_by, is_active) VALUES (?, ?, 'nest', ?, ?, 'reviewer', ?, 1)", [`st-${botId}`, ATLAS, botEmail, botId, priya.email]);
    const bot = addPerson("aad-atlasbot", "atlas-bot", botEmail);
    team.roster.push(bot.aadObjectId);
    await S.identity.linkExplicit({ installId: teamsInstall, surfaceUserId: bot.aadObjectId, communityUserId: botId });
    try {
      await submitted();
      expect(reviewCards(T.alex)).toHaveLength(1);
      expect(teamsDms(bot)).toHaveLength(0);
    } finally {
      await db().run("UPDATE stewards SET is_active = 0 WHERE id = ?", [`st-${botId}`]);
    }
  });
});

// ═══ deciding in Teams ═════════════════════════════════════════════════════════

describe("EX-3 to EX-6: Approve, Request changes and Reject act as the linked person", () => {
  it("EX-3: Approve approves v3 as Alex; the version history records client teams; Alex's copy shows Approved by Alex with no buttons", async () => {
    const { nodeId, review: r, card } = await alexCard();
    const res = await press(card, T.alex, /^Approve/);
    expect(res.status).toBe(200);
    const after = await review(r.id);
    expect(after.status).toBe("approved");
    expect(after.resolved_by).toBe(alex.email);
    const v = await one("SELECT client_json FROM node_versions WHERE nest_id = ? AND node_id = ? AND client_json IS NOT NULL ORDER BY version DESC LIMIT 1", [ATLAS, nodeId]);
    expect(JSON.parse(v.client_json).client).toBe("teams");
    const row = await teamsRow(r.id, alex.userId);
    expect(row).toMatchObject({ state: "closed", outcome: "approved", decided_by_surface_user_id: "aad-alex", decided_action: "approve" });
    const now = current(card);
    expect(textOf(now)).toMatch(/Approved by Alex/);
    expect(hasDecisionButtons(cardOf(now))).toBe(false);
  });

  it("EX-3: every reviewer's copy shows the outcome (Rita linked too, for this case)", async () => {
    await S.identity.linkExplicit({ installId: teamsInstall, surfaceUserId: T.rita.aadObjectId, communityUserId: rita.userId });
    try {
      const { card } = await alexCard();
      const ritas = reviewCards(T.rita).at(-1);
      expect(ritas, "Rita, linked, got her own card").toBeTruthy();
      await press(card, T.alex, /^Approve/);
      for (const copy of [card, ritas!]) {
        expect(textOf(current(copy))).toMatch(/Approved by Alex/);
        expect(hasDecisionButtons(cardOf(current(copy)))).toBe(false);
      }
    } finally {
      const l = await one("SELECT id FROM surface_identity_links WHERE install_id = ? AND surface_user_id = ? AND status = 'active'", [teamsInstall, T.rita.aadObjectId]);
      if (l) await S.identity.revokeLink({ linkId: l.id, byUserId: root.userId, reason: "test cleanup" });
    }
  });

  it("EX-4: Request changes with \"Add the 2027 prices\" sends it back to Dana (kind changes), and Dana gets the decision and the note in Teams", async () => {
    const { review: r, card } = await alexCard();
    await press(card, T.alex, /^Request changes/, { note: "Add the 2027 prices" });
    const after = await review(r.id);
    expect(after).toMatchObject({ status: "rejected", resolution_kind: "changes", resolution_note: "Add the 2027 prices", resolved_by: alex.email });
    expect(textOf(current(card))).toMatch(/Sent back for changes by Alex/);
    const verdict = teamsDms(T.dana).map((p) => textOf(p.activity)).find((t) => /sent back for changes by Alex/i.test(t));
    expect(verdict, "Dana got the decision in Teams").toBeTruthy();
    expect(verdict).toContain("Add the 2027 prices");
  });

  it.each([["an empty", ""], ["a blank", "   "]])("EX-5: Reject with %s note: the card asks for a note and the review doesn't change", async (_what, note) => {
    const { review: r, card } = await alexCard();
    const res = await press(card, T.alex, /^Reject/, { note });
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/write a note/i);
    expect((await review(r.id)).status).toBe("pending");
  });

  it("Reject with a note records kind reject, and the copy says Rejected by Alex", async () => {
    const { review: r, card } = await alexCard();
    await press(card, T.alex, /^Reject/, { note: "Duplicate of the pricing page" });
    expect(await review(r.id)).toMatchObject({ status: "rejected", resolution_kind: "reject", resolution_note: "Duplicate of the pricing page" });
    expect(textOf(current(card))).toMatch(/Rejected by Alex/);
  });

  it("EX-6: Alex removed as a reviewer steward after the message: Approve is refused, the card says why, the review doesn't change", async () => {
    const { review: r, card } = await alexCard();
    await db().run("UPDATE stewards SET is_active = 0 WHERE nest_id = ? AND LOWER(user_email) = ?", [ATLAS, alex.email]);
    try {
      const since = fake.updated.length;
      const res = await press(card, T.alex, /^Approve/);
      expect((await review(r.id)).status).toBe("pending");
      expect(toldAfter(card, res, since)).toMatch(/Nothing was approved/);
    } finally {
      await db().run("UPDATE stewards SET is_active = 1 WHERE nest_id = ? AND LOWER(user_email) = ?", [ATLAS, alex.email]);
    }
  });

  it("access table: a click from someone else's chat, or by someone who isn't the recipient, decides nothing", async () => {
    const { review: r, card } = await alexCard();
    // Dana presses Alex's button (as if forwarded), in her own chat.
    const a = executeAction(cardOf(card.activity), /^Approve/)!;
    await click(card, T.dana, { verb: a.verb, data: a.data }, { conversation: "a:1on1-29:aad-dana" });
    expect((await review(r.id)).status).toBe("pending");
    // Alex's own button, sent from a channel conversation.
    await click(card, T.alex, { verb: a.verb, data: a.data }, { conversation: "19:teamA@thread.tacv2" });
    expect((await review(r.id)).status).toBe("pending");
  });

  it("access table: a click carrying another tenant is refused (403) and decides nothing (EX-20 on a review card)", async () => {
    const { review: r, card } = await alexCard();
    const a = executeAction(cardOf(card.activity), /^Approve/)!;
    const res = await click(card, T.alex, { verb: a.verb, data: a.data }, { tenant: OTHER_TENANT });
    expect(res.status).toBe(403);
    expect((await review(r.id)).status).toBe("pending");
  });

  it("a click with an invalid token is refused (401) and decides nothing (EX-19 on a review card)", async () => {
    const { review: r, card } = await alexCard();
    const a = executeAction(cardOf(card.activity), /^Approve/)!;
    const res = await click(card, T.alex, { verb: a.verb, data: a.data }, { token: fake.jwt({ aud: "another-bot" }) });
    expect(res.status).toBe(401);
    expect((await review(r.id)).status).toBe("pending");
  });
});

// ═══ the version check, decided and withdrawn ══════════════════════════════════

describe("EX-7, EX-8: buttons act only on the version shown, and only while the review is open", () => {
  it("EX-7: Dana submits a new version after the v3 message; Approve on the old card approves nothing and the card says Updated to vN. Review again", async () => {
    const { nodeId, review: r, card } = await alexCard();
    const e = await jsonRequest(app, "PATCH", `/nests/${ATLAS}/nodes/${nodeId}`, { content: "Revised: the 2027 tiers." }, dana.apiKey);
    expect(e.status).toBe(200);
    await S.work.waitForSurfacesWork();
    const now = (await review(r.id)).version;
    expect(now).toBeGreaterThan(r.version);
    // The edit itself moves the open copy (Slack B2).
    expect(textOf(current(card))).toContain(`Updated to v${now}. Review again`);
    // The click from the card as it was first posted, for the old version.
    const since = fake.updated.length;
    const res = await press(card, T.alex, /^Approve/, { card: cardOf(card.activity) });
    expect((await review(r.id)).status).toBe("pending");
    expect(toldAfter(card, res, since)).toContain(`v${now}`);
  });

  it("EX-8: Priya approved in the web app; Reject on Alex's old copy changes nothing and says Priya decided it, and when", async () => {
    const { nodeId, review: r, card } = await alexCard();
    expect((await jsonRequest(app, "POST", `/nests/${ATLAS}/nodes/${nodeId}/approve`, {}, priya.apiKey)).status).toBe(200);
    await S.work.waitForSurfacesWork();
    // Every copy already followed (C1)...
    expect(textOf(current(card))).toMatch(/Approved by Priya/);
    // ...but Alex's Teams still shows the open card (the update hadn't reached it).
    const row = await teamsRow(r.id, alex.userId);
    await db().run("UPDATE surface_approval_dms SET state = 'open', outcome = NULL WHERE id = ?", [row.id]);
    const since = fake.updated.length;
    const res = await press(card, T.alex, /^Reject/, { note: "Too late?", card: cardOf(card.activity) });
    const after = await review(r.id);
    expect(after).toMatchObject({ status: "approved", resolved_by: priya.email });
    const told = toldAfter(card, res, since);
    expect(told).toMatch(/Already approved by Priya/);
    // When: a time, written out or as an Adaptive Card date function.
    expect(told).toMatch(/\{\{(DATE|TIME)\(|\d{1,2}:\d{2}|\d{4}/);
    expect((await teamsRow(r.id, alex.userId)).state).toBe("closed");
  });

  it("a withdrawn review: the copy says Withdrawn with no buttons, and a click on the old card changes nothing", async () => {
    const { nodeId, review: r, card } = await alexCard();
    expect((await jsonRequest(app, "POST", `/nests/${ATLAS}/nodes/${nodeId}/cancel-review`, {}, dana.apiKey)).status).toBeLessThan(300);
    await S.work.waitForSurfacesWork();
    expect(textOf(current(card))).toMatch(/Withdrawn/);
    expect(hasDecisionButtons(cardOf(current(card)))).toBe(false);
    const since = fake.updated.length;
    const res = await press(card, T.alex, /^Approve/, { card: cardOf(card.activity) });
    expect((await review(r.id)).status).toBe("cancelled");
    expect(toldAfter(card, res, since)).toMatch(/withdrawn/i);
  });
});

// ═══ every copy follows, across surfaces ═══════════════════════════════════════

describe("EX-9: Alex on Teams and Slack", () => {
  it("EX-9: one message in each; Alex approves in Slack; both copies show Approved by Alex", async () => {
    await S.identity.linkExplicit({ installId: slackInstall, surfaceUserId: "U_ALEX", communityUserId: alex.userId });
    try {
      const { review: r } = await submitted();
      const inSlack = slack.posted.filter((p) => p.channel === "D_U_ALEX");
      const inTeams = reviewCards(T.alex);
      expect(inSlack).toHaveLength(1);
      expect(inTeams).toHaveLength(1);
      const slackRow = await one("SELECT * FROM surface_approval_dms WHERE review_id = ? AND community_user_id = ? AND kind = 'review' AND install_id = ?", [r.id, alex.userId, slackInstall]);
      expect(slackRow).toBeTruthy();
      await slackClick("U_ALEX", "review_approve", { d: slackRow.id });
      expect(await review(r.id)).toMatchObject({ status: "approved", resolved_by: alex.email });
      const slackNow = slack.updates.filter((u) => u.channel === "D_U_ALEX").at(-1)!;
      expect(JSON.stringify(JSON.parse(slackNow.blocks ?? "[]"))).toContain("Approved by Alex");
      expect(textOf(current(inTeams[0]))).toMatch(/Approved by Alex/);
      expect(hasDecisionButtons(cardOf(current(inTeams[0])))).toBe(false);
    } finally {
      const l = await one("SELECT id FROM surface_identity_links WHERE install_id = ? AND surface_user_id = 'U_ALEX' AND status = 'active'", [slackInstall]);
      if (l) await S.identity.revokeLink({ linkId: l.id, byUserId: root.userId, reason: "test cleanup" });
    }
  });
});

// ═══ bursts and overdue ═════════════════════════════════════════════════════════

describe("EX-10: a burst becomes one summary", () => {
  it("EX-10: more than 5 submissions in 2 minutes: Alex gets 5 requests and one summary that links to My Work", async () => {
    for (let i = 0; i < 7; i++) await submitted();
    expect(reviewCards(T.alex)).toHaveLength(5);
    const summaries = teamsDms(T.alex).filter((p) => /more review request/i.test(textOf(p.activity)));
    expect(summaries).toHaveLength(1);
    const s = summaries[0];
    const link = actionsOf(cardOf(s.activity)).find((n) => n.type === "Action.OpenUrl");
    expect(link?.url ?? textOf(s.activity)).toContain(`${BASE}/my-work`);
    // Its count is kept current in place (Slack C3).
    expect(fake.updated.some((u) => u.activityId === s.activityId && /^2 more review requests/m.test(textOf(u.activity)))).toBe(true);
  });
});

describe("EX-11: overdue", () => {
  it("EX-11: the review passes its SLA first step: Alex gets an Overdue message that points to the request", async () => {
    await db().run("UPDATE nests SET review_sla_hours = 1 WHERE id = ?", [ATLAS]);
    try {
      const { review: r, card } = await alexCard("Overdue pricing FAQ");
      await db().run("UPDATE review_requests SET escalation_level = 3 WHERE nest_id = ? AND status = 'pending' AND id <> ?", [ATLAS, r.id]);
      const ran = await S.sla.reviewSlaTick(Date.now() + 2 * 3_600_000);
      expect(ran.find((e: any) => e.reviewId === r.id)?.level).toBe(2);
      await S.work.waitForSurfacesWork();
      const overdue = teamsDms(T.alex).find((p) => p.activityId !== card.activityId && /Overdue/.test(textOf(p.activity)));
      expect(overdue, "Alex got an Overdue message").toBeTruthy();
      const pointsTo = overdue!.threadRoot === card.activityId || overdue!.activity.replyToId === card.activityId || textOf(overdue!.activity).includes("Overdue pricing FAQ");
      expect(pointsTo).toBe(true);
    } finally {
      await db().run("UPDATE nests SET review_sla_hours = NULL WHERE id = ?", [ATLAS]);
    }
  });
});

// ═══ settings ═══════════════════════════════════════════════════════════════════

describe("settings: the admin switch and each person's own", () => {
  it("the server switch \"Send approvals to people\" covers Teams: off sends nothing in Teams, on again sends (one switch for Slack and Teams, as Slack's)", async () => {
    const off = await jsonRequest(app, "PATCH", "/surfaces/settings", { approvals_dm: false }, root.apiKey);
    expect(off.status).toBe(200);
    try {
      const { review: r } = await submitted();
      expect(teamsDms(T.alex)).toHaveLength(0);
      expect(await teamsRow(r.id, alex.userId)).toBeFalsy();
    } finally {
      await jsonRequest(app, "PATCH", "/surfaces/settings", { approvals_dm: true }, root.apiKey);
    }
    await submitted();
    expect(reviewCards(T.alex)).toHaveLength(1);
  });

  it("EX-12: Alex turned Teams notifications off on the Account page: no Teams message, and the email", async () => {
    const off = await jsonRequest(app, "PATCH", "/surfaces/teams/connection", { approvals_dm: false }, alex.apiKey);
    expect(off.status).toBe(200);
    expect(off.data.approvals_dm).toBe(false);
    try {
      const con = await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, alex.apiKey);
      expect(con.status).toBe(200);
      expect(JSON.stringify(con.data)).toMatch(/"approvals_dm":false/);
      await submitted();
      expect(teamsDms(T.alex)).toHaveLength(0);
      expect(reviewEmailTo(alex.email)).toBe(true);
    } finally {
      await jsonRequest(app, "PATCH", "/surfaces/teams/connection", { approvals_dm: true }, alex.apiKey);
    }
  });

  it("EX-12: the switch refuses a non-boolean", async () => {
    const bad = await jsonRequest(app, "PATCH", "/surfaces/teams/connection", { approvals_dm: "no" }, alex.apiKey);
    expect(bad.status).toBe(422);
  });
});

// ═══ not installed, failures ════════════════════════════════════════════════════

describe("EX-13, EX-22: when Teams can't take the message", () => {
  it("EX-13: Vic, now a reviewer steward, hasn't installed the Nest app: no Teams message, the email, an install prompt on the Account page, and the reason in the message log", async () => {
    dm.notInstalled.add(T.vic.aadObjectId);
    const st = await jsonRequest(app, "POST", `/nests/${ATLAS}/stewards`, { scope: "nest", users: [{ email: vic.email, role: "reviewer" }] }, priya.apiKey);
    expect(st.status).toBe(201);
    try {
      const { review: r } = await submitted();
      expect(reviewCards(T.alex)).toHaveLength(1);
      expect(teamsDms(T.vic)).toHaveLength(0);
      expect(reviewEmailTo(vic.email)).toBe(true);
      const row = await teamsRow(r.id, vic.userId);
      expect(row?.state).toBe("failed");
      const logged = await one("SELECT * FROM outbound_messages WHERE channel = 'msteams' AND status = 'failed' AND recipients_json LIKE ? ORDER BY created_at DESC LIMIT 1", [`%${vic.email}%`]);
      expect(logged, "the failed send is in the message log").toBeTruthy();
      expect(String(logged.error ?? "")).not.toBe("");
      const con = await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, vic.apiKey);
      expect(con.status).toBe(200);
      const page = JSON.stringify(con.data);
      expect(page).toMatch(/install/i);
      expect(page).toContain(`teams.microsoft.com/l/app/${APP_ID}`);
    } finally {
      await db().run("UPDATE stewards SET is_active = 0 WHERE nest_id = ? AND LOWER(user_email) = ?", [ATLAS, vic.email]);
    }
  });

  it.each([
    ["a 503", 503],
    ["a 429", 429],
  ])("a delivery error that isn't \"bot not installed\" (%s from Bot Connector) doesn't make the Account card ask Alex to install the app", async (_what, status) => {
    for (let i = 0; i < 40; i++) fake.failNext.push({ match: /^https:\/\/smba\.trafficmanager\.net\//, status });
    try {
      const { review: r } = await submitted();
      expect((await teamsRow(r.id, alex.userId))?.state).toBe("failed");
    } finally {
      fake.failNext.length = 0;
    }
    const con = await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, alex.apiKey);
    expect(con.status).toBe(200);
    expect(con.data.state).toBe("connected");
    expect(con.data.needs_install).toBe(false);
  });

  it("only Teams' bot-not-installed error makes the Account card ask to install the app", async () => {
    dm.notInstalled.add(T.alex.aadObjectId);
    try {
      const { review: r } = await submitted();
      expect((await teamsRow(r.id, alex.userId))?.state).toBe("failed");
    } finally {
      dm.notInstalled.clear();
    }
    const con = await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, alex.apiKey);
    expect(con.data.needs_install).toBe(true);
    // Delivered again once the app is installed: the prompt goes away.
    await submitted();
    expect(reviewCards(T.alex).length).toBeGreaterThan(0);
    expect((await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, alex.apiKey)).data.needs_install).toBe(false);
  });

  it("EX-22: Microsoft returns errors for every call: the submit succeeds with no added delay, and the message log records each failure", async () => {
    for (let i = 0; i < 40; i++) fake.failNext.push({ match: /^https:\/\/smba\.trafficmanager\.net\//, status: 503 });
    const nodeId = await draft();
    const t0 = Date.now();
    const res = await jsonRequest(app, "POST", `/nests/${ATLAS}/nodes/${nodeId}/submit-review`, { note: "New tiers" }, dana.apiKey);
    const took = Date.now() - t0;
    expect(res.status).toBe(201);
    expect(took).toBeLessThan(3_000);
    await S.work.waitForSurfacesWork();
    const r = res.data.review as { id: string };
    expect((await review(r.id)).status).toBe("pending");
    const row = await teamsRow(r.id, alex.userId);
    expect(row?.state).toBe("failed");
    expect(String(row?.error ?? "")).not.toBe("");
    const logged = await one("SELECT * FROM outbound_messages WHERE channel = 'msteams' AND status = 'failed' AND recipients_json LIKE ? ORDER BY created_at DESC LIMIT 1", [`%${alex.email}%`]);
    expect(logged).toBeTruthy();
    fake.failNext.length = 0;
  });
});

// ═══ Connect Teams (EX-14 to EX-17) and Disconnect (EX-18) ═════════════════════

describe("EX-14 to EX-17: Connect Teams on the Account page", () => {
  it("EX-14: Rita connects with Microsoft in tenant Acme: the page shows her connected in Acme, and no Microsoft user token is kept", async () => {
    const secretsBefore = Number((await one("SELECT COUNT(*) AS n FROM surface_secrets")).n);
    const { res } = await connectTeams(rita.email, { person: T.rita });
    expect(res.status).toBe(200);
    const links = await teamsLinks(rita.userId);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ surface_user_id: "aad-rita", status: "active" });
    const con = await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, rita.apiKey);
    expect(con.status).toBe(200);
    const page = JSON.stringify(con.data);
    expect(page).toMatch(/connected/i);
    expect(page).toContain("Acme");
    // Nothing of Microsoft's user tokens is kept anywhere.
    expect(Number((await one("SELECT COUNT(*) AS n FROM surface_secrets")).n)).toBe(secretsBefore);
    const kept = JSON.stringify([await all("SELECT * FROM surface_identity_links"), await all("SELECT * FROM surface_oauth_states"), await all("SELECT * FROM surface_secrets")]);
    for (const t of dm.userTokens) expect(kept).not.toContain(t);
  });

  it("EX-15: an account from a tenant that isn't connected links nothing, and the page says this organization isn't connected", async () => {
    const { res, body } = await connectTeams(sal.email, { person: T.stranger, tenant: OTHER_TENANT });
    expect(res.status).toBe(403);
    expect(String(body.message ?? body.error ?? "")).toMatch(/organization (is not|isn't) connected to ContextNest/i);
    expect(await teamsLinks(sal.userId)).toHaveLength(0);
  });

  it("EX-16: a guest in tenant Acme links nothing, and the page says why", async () => {
    const { res, body } = await connectTeams(sal.email, { person: T.guest, tenant: TENANT, guest: true });
    expect(res.status).toBe(403);
    expect(String(body.message ?? body.error ?? "")).toMatch(/guest/i);
    expect(await teamsLinks(sal.userId)).toHaveLength(0);
  });

  it("EX-17: Rita signs in with Alex's Teams account (linked to Alex): nothing is linked, and she is told to ask an administrator", async () => {
    const mine = await teamsLinks(rita.userId);
    for (const l of mine) await S.identity.revokeLink({ linkId: l.id, byUserId: rita.userId, reason: "test" });
    const { res, body } = await connectTeams(rita.email, { person: T.alex });
    expect(res.status).toBe(409);
    expect(String(body.message ?? body.error ?? "")).toMatch(/ask an administrator/i);
    expect(await teamsLinks(rita.userId)).toHaveLength(0);
    expect((await teamsLinks(alex.userId))[0]?.surface_user_id).toBe("aad-alex");
  });

  // Review round (2026-12-23): Entra sends `acct` only as an optional claim, so a
  // B2B guest's ID token can lack it. The server asks Graph /me for userType.
  it("a B2B guest whose ID token has no acct claim (same tenant, own oid) is refused: Graph /me says Guest", async () => {
    await unlinkTeams(sal);
    const guest = addPerson("aad-b2b-guest", "Bea Guest", "bea@partner.test", { userRole: "user" });
    dm.meAnswers.set(guest.aadObjectId, "Guest");
    const reads = dm.meReads.length;
    const { res, body } = await connectTeams(sal.email, { person: guest, tenant: TENANT, guest: false, acct: false });
    expect(res.status).toBe(403);
    expect(String(body.message ?? body.error ?? "")).toMatch(/guest/i);
    expect(await teamsLinks(sal.userId)).toHaveLength(0);
    // It asked Microsoft Graph, with the sign-in's own user token, for the account's type.
    const read = dm.meReads.slice(reads).find((r) => /\$select=[^&]*userType/i.test(decodeURIComponent(r.url)));
    expect(read, "no GET /me?$select=userType").toBeTruthy();
    expect(dm.userTokens).toContain(read!.token);
  });

  it("no acct claim and Graph /me fails: refused, nothing linked", async () => {
    await unlinkTeams(sal);
    const who = addPerson("aad-me-fails", "Mo Unknown", "mo@tapr.test");
    dm.meAnswers.set(who.aadObjectId, 503);
    const { res } = await connectTeams(sal.email, { person: who, tenant: TENANT, acct: false });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(200);
    expect(await teamsLinks(sal.userId)).toHaveLength(0);
  });

  it("no acct claim and Graph /me says Member: linked", async () => {
    await unlinkTeams(sal);
    dm.meAnswers.set(T.sal.aadObjectId, "Member");
    const reads = dm.meReads.length;
    const { res } = await connectTeams(sal.email, { person: T.sal, tenant: TENANT, acct: false });
    expect(res.status).toBe(200);
    expect((await teamsLinks(sal.userId))[0]?.surface_user_id).toBe("aad-sal");
    expect(dm.meReads.length).toBeGreaterThan(reads);
    for (const l of await teamsLinks(sal.userId)) await S.identity.revokeLink({ linkId: l.id, byUserId: sal.userId, reason: "test cleanup" });
  });

  it("the sign-in result page, in a browser, is titled for Teams (never Slack) and shows the refusal with a link back to Account", async () => {
    await unlinkTeams(sal);
    const { res, html } = await connectTeams(sal.email, { person: T.stranger, tenant: OTHER_TENANT }, "text/html");
    expect(res.status).toBe(403);
    const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "";
    expect(title).not.toMatch(/slack/i);
    expect(title).toMatch(/teams|contextnest/i);
    expect(html).not.toMatch(/slack/i);
    expect(html).toMatch(/organization (is not|isn&#39;t|isn't) connected to ContextNest/i);
    expect(html).toContain('href="/account"');
  });
});

describe("EX-18: Disconnect", () => {
  it("EX-18: Alex disconnects: the link goes at once, the open message shows No longer connected, a click does nothing, and new submissions skip him", async () => {
    const { review: r, card } = await alexCard();
    const off = await jsonRequest(app, "DELETE", "/surfaces/teams/connection", undefined, alex.apiKey);
    expect(off.status).toBe(200);
    await S.work.waitForSurfacesWork();
    expect(await teamsLinks(alex.userId)).toHaveLength(0);
    expect(textOf(current(card))).toMatch(/No longer connected/);
    expect(hasDecisionButtons(cardOf(current(card)))).toBe(false);
    await press(card, T.alex, /^Approve/, { card: cardOf(card.activity) });
    expect((await review(r.id)).status).toBe("pending");
    fake.posted.length = 0;
    await submitted();
    expect(teamsDms(T.alex)).toHaveLength(0);
    await S.identity.linkExplicit({ installId: teamsInstall, surfaceUserId: T.alex.aadObjectId, communityUserId: alex.userId });
  });
});

// ═══ the feature flag ═══════════════════════════════════════════════════════════

describe("EX-24: FEATURE_SURFACES_TEAMS off", () => {
  it("EX-24: nothing is sent in Teams, the Account page has no Teams card, and the Teams endpoint processes nothing", async () => {
    // Baseline with the flag on: the Teams card exists and Alex gets messages.
    expect((await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, alex.apiKey)).status).toBe(200);
    const { review: open, card } = await alexCard();
    delete process.env.FEATURE_SURFACES_TEAMS;
    try {
      fake.posted.length = 0;
      await submitted();
      expect(fake.posted).toHaveLength(0);
      expect((await jsonRequest(app, "GET", "/surfaces/teams/connection", undefined, alex.apiKey)).status).toBe(404);
      expect((await jsonRequest(app, "GET", "/surfaces/status", undefined, root.apiKey)).data.teams_enabled).toBe(false);
      const a = executeAction(cardOf(card.activity), /^Approve/)!;
      const res = await click(card, T.alex, { verb: a.verb, data: a.data });
      expect(res.status).toBe(404);
      expect((await review(open.id)).status).toBe("pending");
    } finally {
      process.env.FEATURE_SURFACES_TEAMS = "true";
    }
  });
});
