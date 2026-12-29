/**
 * PO-1762 — Approvals in Slack (PRD §A–C, E; test plan §14). A document
 * submitted for review reaches its reviewers as a Slack DM from the Nest app,
 * with Approve, Request changes and Reject; every copy follows the review
 * until it is decided, from Slack or anywhere else.
 *
 * Fakes: a stubbed global fetch plays Slack's Web API and response_url hooks.
 * Every other host fails. Interactions are signed with the install's signing
 * secret, exactly as Slack signs them.
 *
 * People (workspace T1):
 *   alice — owns both nests (U_ALICE)
 *   bob   — writer, submits (U_BOB)
 *   dana  — reviewer, connected with Connect Slack (U_DANA, method oauth)
 *   erin  — reviewer, linked by an admin (U_ERIN, method explicit)
 *   gus   — reviewer, email-matched, not yet confirmed (U_GUS, method auto_email)
 *   frank — reviewer, not linked to Slack
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHmac, randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const BASE = "https://nest.approvals.test";
const SIGNING = "slack-signing-approvals";

// ─── fake Slack ──────────────────────────────────────────────────────────────
interface SlackUser { id: string; team_id: string; email?: string; name?: string }
const slack = {
  users: new Map<string, SlackUser>(),
  posted: [] as Array<Record<string, string>>,
  updates: [] as Array<Record<string, string>>,
  ephemerals: [] as Array<Record<string, string>>,
  views: [] as Array<Record<string, string>>,
  responses: [] as Array<{ url: string; body: any }>,
  fail: new Map<string, string>(),
  oauth: null as null | Record<string, unknown>,
  /** Runs once, inside the next chat.update, before Slack "receives" it: stages a race. */
  duringUpdate: null as null | (() => Promise<void>),
  /** Runs once, inside the next chat.postMessage, before Slack "receives" it. */
  duringPost: null as null | ((params: Record<string, string>) => Promise<void>),
};
const realFetch = globalThis.fetch;
let tsCounter = 1_900_000_000;

async function fakeFetch(url: any, init?: any): Promise<Response> {
  const u = String(url instanceof Request ? url.url : url);
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (u.startsWith("https://hooks.slack.com/")) {
    slack.responses.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
    return json({ ok: true });
  }
  if (!u.startsWith("https://slack.com/api/")) throw new Error(`network guard: ${u}`);
  const method = u.slice("https://slack.com/api/".length).split("?")[0];
  const params: Record<string, string> = Object.fromEntries(new URLSearchParams(typeof init?.body === "string" ? init.body : ""));
  const failing = slack.fail.get(method);
  // Two failures that aren't Slack's `ok:false`: a real HTTP 429, and the call's own timeout firing.
  if (failing === "http_429") return new Response("", { status: 429, headers: { "retry-after": "30" } });
  if (failing === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  if (failing) return json({ ok: false, error: failing });
  switch (method) {
    case "oauth.v2.access":
      return json(slack.oauth ?? { ok: false, error: "invalid_code" });
    case "users.info": {
      const x = slack.users.get(params.user);
      if (!x) return json({ ok: false, error: "user_not_found" });
      return json({
        ok: true,
        user: { id: x.id, team_id: x.team_id, name: x.name ?? x.id, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false, is_email_confirmed: true, profile: { email: x.email, display_name: x.name ?? x.id, real_name: x.name ?? x.id } },
      });
    }
    case "conversations.open":
      return json({ ok: true, channel: { id: `D_${params.users}` } });
    case "chat.postMessage": {
      const during = slack.duringPost;
      slack.duringPost = null;
      if (during) await during(params);
      slack.posted.push(params);
      return json({ ok: true, channel: params.channel, ts: `${++tsCounter}.000300` });
    }
    case "chat.update": {
      const during = slack.duringUpdate;
      slack.duringUpdate = null;
      if (during) await during();
      slack.updates.push(params);
      return json({ ok: true });
    }
    case "chat.postEphemeral":
      slack.ephemerals.push(params);
      return json({ ok: true, message_ts: "1.1" });
    case "views.open":
    case "views.publish":
      slack.views.push(params);
      return json({ ok: true, view: { id: `V${slack.views.length}` } });
    default:
      return json({ ok: false, error: "unknown_method" });
  }
}

// ─── app state ───────────────────────────────────────────────────────────────
type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: User, alice: User, bob: User, dana: User, erin: User, gus: User, frank: User, vic: User;
let N: string; // "Revenue": nest-scope reviewers dana, erin, gus, frank
let SOLO: string; // "Solo": governed, no reviewer steward (owner fallback)
let installId: string;
let S: {
  db: typeof import("../src/db/client.js");
  work: typeof import("../src/surfaces/services/work.js");
  identity: typeof import("../src/surfaces/services/identity-service.js");
  settings: typeof import("../src/surfaces/services/settings-service.js");
  dms: typeof import("../src/surfaces/services/approval-dm-service.js");
  sla: typeof import("../src/governance/review-sla.js");
};
const db = () => S.db.getDb();
const all = (sql: string, p: any[] = []) => db().all(sql, p) as Promise<any[]>;
const one = (sql: string, p: any[] = []) => db().get(sql, p) as Promise<any>;

function sign(raw: string, ts = Math.floor(Date.now() / 1000)) {
  return { ts: String(ts), sig: `v0=${createHmac("sha256", SIGNING).update(`v0:${ts}:${raw}`).digest("hex")}` };
}
async function interact(payload: unknown) {
  const raw = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
  const s = sign(raw);
  const r = await app.request(`/surfaces/slack/${installId}/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Slack-Request-Timestamp": s.ts, "X-Slack-Signature": s.sig },
    body: raw,
  });
  await S.work.waitForSurfacesWork();
  return r;
}
let seq = 0;
/** A button on a DM, clicked in the clicker's own DM with the bot unless `channel` says otherwise. */
function dmClick(user: string, actionId: string, value: Record<string, unknown>, o: { channel?: string; team?: string; userTeam?: string } = {}) {
  const channel = o.channel ?? `D_${user}`;
  seq++;
  return interact({
    type: "block_actions",
    team: { id: o.team ?? "T1" },
    user: { id: user, team_id: o.userTeam ?? "T1" },
    channel: { id: channel },
    container: { type: "message", channel_id: channel, message_ts: "1.1" },
    trigger_id: `trig-${seq}`,
    response_url: `https://hooks.slack.com/actions/T1/${seq}/x`,
    actions: [{ action_id: actionId, value: JSON.stringify(value), action_ts: `${Date.now() / 1000}` }],
  });
}
async function submitNote(user: string, view: Record<string, any>, note: string) {
  seq++;
  const r = await interact({
    type: "view_submission",
    team: { id: "T1" },
    user: { id: user, team_id: "T1" },
    view: { id: `VS${seq}`, callback_id: view.callback_id, private_metadata: view.private_metadata, state: { values: { note: { v: { type: "plain_text_input", value: note } } } } },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const lastView = () => JSON.parse(slack.views[slack.views.length - 1].view);
const notes = () => [...slack.responses.map((r) => String(r.body?.text ?? "")), ...slack.ephemerals.map((e) => String(e.text ?? ""))].join("\n");
const postsTo = (slackUser: string) => slack.posted.filter((p) => p.channel === `D_${slackUser}`);
const updatesTo = (slackUser: string) => slack.updates.filter((p) => p.channel === `D_${slackUser}`);
const blocks = (p: Record<string, string>) => JSON.parse(p.blocks ?? "[]");
const actionIds = (p: Record<string, string>) => blocks(p).flatMap((b: any) => (b.type === "actions" ? b.elements.map((e: any) => e.action_id) : []));
const dmRows = (reviewId: string) => all("SELECT d.*, u.email FROM surface_approval_dms d JOIN users u ON u.id = d.community_user_id WHERE d.review_id = ? AND d.kind = 'review' ORDER BY u.email", [reviewId]);
const dmFor = async (reviewId: string, userId: string) => one("SELECT * FROM surface_approval_dms WHERE review_id = ? AND community_user_id = ? AND kind = 'review'", [reviewId, userId]);
const review = (id: string) => one("SELECT * FROM review_requests WHERE id = ?", [id]);

let docSeq = 0;
async function draft(nest = N, key = () => bob.apiKey, title?: string) {
  const t = title ?? `Renewal plan ${++docSeq}`;
  const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title: t, content: `The SECRET-BODY-TEXT of ${t}.` }, key());
  expect(r.status).toBe(201);
  return r.data.node.id as string;
}
async function submit(nodeId: string, nest = N, key = () => bob.apiKey, body: Record<string, unknown> = { note: "Please check the Q3 numbers", priority: "high" }) {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes/${nodeId}/submit-review`, body, key());
  expect(r.status).toBe(201);
  await S.work.waitForSurfacesWork();
  return r.data.review as { id: string; version: number };
}
async function submitted(nest = N) {
  const nodeId = await draft(nest);
  return { nodeId, review: await submit(nodeId, nest) };
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = BASE;
  vi.stubGlobal("fetch", fakeFetch);
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@appr.test"] });
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };
  root = await reg("root@appr.test", "Root Admin");
  alice = await reg("alice@appr.test", "Alice Owner");
  bob = await reg("bob@appr.test", "Bob Writer");
  dana = await reg("dana@appr.test", "Dana Reviewer");
  erin = await reg("erin@appr.test", "Erin Reviewer");
  gus = await reg("gus@appr.test", "Gus Reviewer");
  frank = await reg("frank@appr.test", "Frank Reviewer");
  vic = await reg("vic@appr.test", "Vic Viewer");
  await resetAuthRateLimit();
  S = {
    db: await import("../src/db/client.js"),
    work: await import("../src/surfaces/services/work.js"),
    identity: await import("../src/surfaces/services/identity-service.js"),
    settings: await import("../src/surfaces/services/settings-service.js"),
    dms: await import("../src/surfaces/services/approval-dm-service.js"),
    sla: await import("../src/governance/review-sla.js"),
  };
  N = (await jsonRequest(app, "POST", "/nests", { name: "Revenue" }, alice.apiKey)).data.nest.id;
  SOLO = (await jsonRequest(app, "POST", "/nests", { name: "Solo" }, alice.apiKey)).data.nest.id;
  for (const u of [dana, erin, gus, frank, vic]) await jsonRequest(app, "POST", `/nests/${N}/collaborators`, { email: u.email, permission: "read" }, alice.apiKey);
  for (const n of [N, SOLO]) await jsonRequest(app, "POST", `/nests/${n}/collaborators`, { email: bob.email, permission: "write" }, alice.apiKey);
  const st = await jsonRequest(app, "POST", `/nests/${N}/stewards`, { scope: "nest", users: [dana, erin, gus, frank].map((u) => ({ email: u.email, role: "reviewer" })) }, alice.apiKey);
  expect(st.status).toBe(201);
  // Solo is governed, but no reviewer steward resolves: the owner is messaged (A2).
  const st2 = await jsonRequest(app, "POST", `/nests/${SOLO}/stewards`, { scope: "nest", users: [{ email: bob.email, role: "editor" }] }, alice.apiKey);
  expect(st2.status).toBe(201);

  for (const [id, u] of [["U_ROOT", root], ["U_ALICE", alice], ["U_BOB", bob], ["U_DANA", dana], ["U_ERIN", erin], ["U_GUS", gus], ["U_FRANK", frank], ["U_VIC", vic]] as const) {
    slack.users.set(id, { id, team_id: "T1", email: u.email, name: id.slice(2).toLowerCase() });
  }
  // Install T1 through the real OAuth flow.
  const created = await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: N }, root.apiKey);
  installId = created.data.install_id;
  await jsonRequest(app, "PUT", `/surfaces/slack/installs/${installId}/credentials`, { client_id: "cid", client_secret: "cs", signing_secret: SIGNING }, root.apiKey);
  await resetAuthRateLimit();
  const login = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: root.email, password: "testpass" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const start = await app.request(`/surfaces/slack/installs/${installId}/oauth/start`, { headers: { Cookie: cookie } });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  slack.oauth = { ok: true, access_token: "xoxb-T1", token_type: "bot", bot_user_id: "UBOT", team: { id: "T1", name: "Acme" }, enterprise: null, is_enterprise_install: false, authed_user: { id: "U_ROOT" } };
  const cb = await app.request(`/surfaces/slack/oauth/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
  expect(cb.status).toBe(200);

  await S.identity.linkByOAuth({ installId, surfaceUserId: "U_DANA", communityUserId: dana.userId, surfaceEmail: dana.email });
  for (const [s, u] of [["U_ALICE", alice], ["U_BOB", bob], ["U_ERIN", erin], ["U_VIC", vic]] as const) await S.identity.linkExplicit({ installId, surfaceUserId: s, communityUserId: u.userId });
  // Gus was matched by email and hasn't answered "Is this you?" yet.
  const now = new Date().toISOString();
  await db().run(
    `INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status, surface_email_at_link, created_at, updated_at)
     VALUES (?, 'default', ?, 'slack', 'U_GUS', ?, 'auto_email', 'active', ?, ?, ?)`,
    [`link-gus-${Date.now()}`, installId, gus.userId, gus.email, now, now],
  );
  await S.work.waitForSurfacesWork();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL"]) delete process.env[k];
  await env?.cleanup();
});

beforeEach(async () => {
  slack.posted.length = 0;
  slack.updates.length = 0;
  slack.ephemerals.length = 0;
  slack.views.length = 0;
  slack.responses.length = 0;
  slack.fail.clear();
  // Each test starts outside any earlier burst window (C3).
  await db().run("UPDATE surface_approval_dms SET created_at = '2000-01-01T00:00:00.000Z'");
});

// ═══ A: review requests by DM ════════════════════════════════════════════════

describe("A1–A3: a submission DMs each eligible, linked reviewer", () => {
  it("DMs dana, erin and gus — never frank (not linked), bob (the submitter) or alice (not a reviewer)", async () => {
    const { review: r } = await submitted();
    expect(postsTo("U_DANA")).toHaveLength(1);
    expect(postsTo("U_ERIN")).toHaveLength(1);
    expect(postsTo("U_GUS")).toHaveLength(1);
    expect(postsTo("U_BOB")).toHaveLength(0);
    expect(postsTo("U_ALICE")).toHaveLength(0);
    expect(postsTo("U_FRANK")).toHaveLength(0);
    expect(postsTo("U_VIC")).toHaveLength(0); // EX-2: a viewer with a Slack link
    const rows = await dmRows(r.id);
    expect(rows.map((x) => x.email)).toEqual([dana.email, erin.email, gus.email]);
    expect(rows.every((x) => x.state === "open" && x.version === r.version && x.message_id)).toBe(true);
  });

  it("A3: the DM names nest, title, version, submitter, note and priority, with the four buttons, and no document text", async () => {
    const nodeId = await draft(N, () => bob.apiKey, "Pricing page refresh");
    await submit(nodeId);
    const p = postsTo("U_DANA")[0];
    const text = JSON.stringify(blocks(p));
    expect(text).toContain("Pricing page refresh");
    expect(text).toContain("Revenue");
    expect(text).toContain("v1");
    expect(text).toContain("Bob Writer");
    expect(text).toContain("Please check the Q3 numbers");
    expect(text).toContain("High priority");
    expect(text).not.toContain("SECRET-BODY-TEXT");
    expect(p.text).not.toContain("SECRET-BODY-TEXT");
    expect(actionIds(p)).toEqual(["review_approve", "review_changes", "review_reject", "review_open"]);
    const open = blocks(p).flatMap((b: any) => b.elements ?? []).find((e: any) => e.action_id === "review_open");
    expect(open.url).toBe(`${BASE}/?nest=${N}&doc=${encodeURIComponent(nodeId)}`);
  });

  it("A2: with no reviewer steward, the nest owner is messaged", async () => {
    const { review: r } = await submitted(SOLO);
    expect(postsTo("U_ALICE")).toHaveLength(1);
    expect((await dmRows(r.id)).map((x) => x.email)).toEqual([alice.email]);
  });

  it("A2: someone who can't approve is left out (a reviewer whose steward role is inactive)", async () => {
    await db().run("UPDATE stewards SET is_active = 0 WHERE nest_id = ? AND LOWER(user_email) = ?", [N, gus.email]);
    try {
      const { review: r } = await submitted();
      expect((await dmRows(r.id)).map((x) => x.email)).toEqual([dana.email, erin.email]);
    } finally {
      await db().run("UPDATE stewards SET is_active = 1 WHERE nest_id = ? AND LOWER(user_email) = ?", [N, gus.email]);
    }
  });

  it("EX-4: the submitter and an agent are never DM'd, even as reviewer stewards with Slack links", async () => {
    const atlas = (await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, alice.apiKey)).data.nest.id;
    await jsonRequest(app, "POST", `/nests/${atlas}/collaborators`, { email: dana.email, permission: "read" }, alice.apiKey);
    await jsonRequest(app, "POST", `/nests/${atlas}/collaborators`, { email: erin.email, permission: "write" }, alice.apiKey);
    const st = await jsonRequest(app, "POST", `/nests/${atlas}/stewards`, { scope: "nest", users: [dana, erin].map((u) => ({ email: u.email, role: "reviewer" })) }, alice.apiKey);
    expect(st.status).toBe(201);
    // An agent: a service user under a .invalid address, made a reviewer steward and linked to Slack.
    const botId = `svc-${Date.now()}`;
    const botEmail = "atlas-bot@agents.contextnest.invalid";
    await db().run("INSERT INTO users (id, email, name, password_hash, is_service) VALUES (?, ?, 'atlas-bot', 'x', 1)", [botId, botEmail]);
    await db().run(
      "INSERT INTO stewards (id, nest_id, scope, user_email, user_id, role, assigned_by, is_active) VALUES (?, ?, 'nest', ?, ?, 'reviewer', ?, 1)",
      [`st-${botId}`, atlas, botEmail, botId, alice.email],
    );
    await S.identity.linkExplicit({ installId, surfaceUserId: "U_ATLASBOT", communityUserId: botId });
    // Erin, a reviewer steward herself, submits.
    const nodeId = await draft(atlas, () => erin.apiKey, "Pricing FAQ");
    const r = await submit(nodeId, atlas, () => erin.apiKey, { note: "New tiers" });
    expect((await dmRows(r.id)).map((x) => x.email)).toEqual([dana.email]);
    expect(postsTo("U_ERIN")).toHaveLength(0);
    expect(postsTo("U_ATLASBOT")).toHaveLength(0);
  });

  it("every DM goes to a DM channel with the bot, never a channel, and is in the message log", async () => {
    const before = Number((await one("SELECT COUNT(*) AS n FROM outbound_messages WHERE channel = 'slack' AND subject LIKE 'Review requested%'")).n);
    await submitted();
    expect(slack.posted.length).toBeGreaterThan(0);
    expect(slack.posted.every((p) => p.channel.startsWith("D_"))).toBe(true);
    const after = Number((await one("SELECT COUNT(*) AS n FROM outbound_messages WHERE channel = 'slack' AND subject LIKE 'Review requested%'")).n);
    expect(after - before).toBe(3);
  });
});

describe("E: settings", () => {
  it("E1: the admin switch off sends nothing; on again sends", async () => {
    const off = await jsonRequest(app, "PATCH", "/surfaces/settings", { approvals_dm: false }, root.apiKey);
    expect(off.status).toBe(200);
    expect(off.data.settings.approvals_dm).toBe(false);
    try {
      const { review: r } = await submitted();
      expect(slack.posted).toHaveLength(0);
      expect(await dmRows(r.id)).toEqual([]);
    } finally {
      await jsonRequest(app, "PATCH", "/surfaces/settings", { approvals_dm: true }, root.apiKey);
    }
    await submitted();
    expect(slack.posted.length).toBe(3);
  });

  it("E1: the setting is on by default, admin-only, and refuses a non-boolean", async () => {
    expect((await jsonRequest(app, "GET", "/surfaces/settings", undefined, root.apiKey)).data.settings.approvals_dm).toBe(true);
    expect((await jsonRequest(app, "PATCH", "/surfaces/settings", { approvals_dm: false }, dana.apiKey)).status).toBe(403);
    const bad = await jsonRequest(app, "PATCH", "/surfaces/settings", { approvals_dm: "yes" }, root.apiKey);
    expect(bad.status).toBe(422);
    expect(bad.data.error).toMatch(/approvals_dm must be true or false/);
    expect((await S.settings.getSettings()).approvals_dm).toBe(true);
  });

  it("E2: a person's own switch off on the Account page stops their DMs only", async () => {
    const off = await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { approvals_dm: false }, erin.apiKey);
    expect(off.status).toBe(200);
    try {
      await submitted();
      expect(postsTo("U_ERIN")).toHaveLength(0);
      expect(postsTo("U_DANA")).toHaveLength(1);
    } finally {
      await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { approvals_dm: true }, erin.apiKey);
    }
  });

  it.each([
    ["Slack refuses the send", "service_unavailable", "service_unavailable"],
    ["Slack answers 429", "http_429", "ratelimited"],
    ["the call times out", "timeout", "TimeoutError"],
  ])("E3: %s: the submission still succeeds, and the failure is logged", async (_what, failure, code) => {
    slack.fail.set("chat.postMessage", failure);
    const { review: r } = await submitted();
    expect((await review(r.id)).status).toBe("pending");
    const rows = await dmRows(r.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => x.state === "failed" && x.error === code)).toBe(true);
    const failed = await one("SELECT * FROM outbound_messages WHERE channel = 'slack' AND status = 'failed' ORDER BY created_at DESC LIMIT 1");
    expect(failed.error).toBe(code);
  });
});

// ═══ B: acting from Slack ════════════════════════════════════════════════════

describe("B1, B5: Approve from the DM", () => {
  it("approves as the linked person, updates every copy, tells the submitter, and records the Slack user", async () => {
    const { nodeId, review: r } = await submitted();
    const dm = await dmFor(r.id, dana.userId);
    await dmClick("U_DANA", "review_approve", { d: dm.id });
    const after = await review(r.id);
    expect(after.status).toBe("approved");
    expect(after.resolved_by).toBe(dana.email);
    // C1: every reviewer's DM lost its buttons and shows the outcome.
    for (const u of ["U_DANA", "U_ERIN", "U_GUS"]) {
      const up = updatesTo(u).at(-1)!;
      expect(actionIds(up)).not.toContain("review_approve");
      expect(JSON.stringify(blocks(up))).toContain("Approved by Dana Reviewer");
    }
    expect((await dmRows(r.id)).every((x) => x.state === "closed" && x.outcome === "approved")).toBe(true);
    // B5: the decision carries the Slack user id, and the version history the client.
    const row = await dmFor(r.id, dana.userId);
    expect(row.decided_by_surface_user_id).toBe("U_DANA");
    expect(row.decided_action).toBe("approve");
    const v = await one("SELECT client_json FROM node_versions WHERE nest_id = ? AND node_id = ? AND client_json IS NOT NULL ORDER BY version DESC LIMIT 1", [N, nodeId]);
    expect(JSON.parse(v.client_json).client).toBe("slack");
    // C2: bob, linked, hears the verdict.
    const verdict = postsTo("U_BOB").at(-1)!;
    expect(JSON.stringify(blocks(verdict))).toContain("was approved by Dana Reviewer");
  });

  it("a failure inside the DM work never fails the decision, and the verdict still goes", async () => {
    const { nodeId, review: r } = await submitted();
    // Closing the reviewers' copies fails (a database error inside the event's work).
    await db().run("CREATE TEMP TRIGGER fail_dm_close BEFORE UPDATE ON surface_approval_dms WHEN NEW.state = 'closed' BEGIN SELECT RAISE(ABORT, 'dm store down'); END");
    try {
      expect((await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey)).status).toBe(200);
      await S.work.waitForSurfacesWork();
      expect((await review(r.id)).status).toBe("approved");
      expect((await dmRows(r.id)).some((x) => x.state === "closed")).toBe(false);
      expect(postsTo("U_BOB").some((x) => /was approved by Erin Reviewer/.test(JSON.stringify(blocks(x))))).toBe(true);
    } finally {
      await db().run("DROP TRIGGER IF EXISTS fail_dm_close");
    }
  });

  it("a review decided while its DM is being sent: the new DM shows the outcome at once", async () => {
    const nodeId = await draft();
    let first = "";
    // The first review DM is on its way when Erin approves in the web app.
    slack.duringPost = async (params) => {
      first = params.channel;
      expect((await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey)).status).toBe(200);
      // The approval's event closes every copy, this one still "sending", before Slack answers.
      const rv = await one("SELECT id FROM review_requests WHERE nest_id = ? AND node_id = ?", [N, nodeId]);
      await S.dms.closeReviewDms(rv.id);
    };
    const r = await submit(nodeId);
    await S.work.waitForSurfacesWork();
    expect((await review(r.id)).status).toBe("approved");
    const who = first.replace(/^D_/, "");
    expect(who).not.toBe("");
    const last = updatesTo(who).at(-1)!;
    expect(JSON.stringify(blocks(last))).toContain("Approved by Erin Reviewer");
    expect(actionIds(last)).not.toContain("review_approve");
  });

  it("C2: a repeated \"resolved\" event sends the submitter one verdict, not two", async () => {
    const { nodeId, review: r } = await submitted();
    expect((await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey)).status).toBe(200);
    await S.work.waitForSurfacesWork();
    const verdicts = () => postsTo("U_BOB").filter((x) => /was approved by/.test(JSON.stringify(blocks(x))));
    expect(verdicts()).toHaveLength(1);
    // The event again (a retry, or a second server instance).
    await Promise.all([S.dms.sendVerdict(r.id), S.dms.sendVerdict(r.id)]);
    expect(verdicts()).toHaveLength(1);
    expect(await all("SELECT id FROM surface_approval_dms WHERE review_id = ? AND kind = 'verdict'", [r.id])).toHaveLength(1);
  });

  it("B3 (EX-10): a click on a review already decided in the web app changes nothing and says who decided it, and when", async () => {
    const { nodeId, review: r } = await submitted();
    const dm = await dmFor(r.id, dana.userId);
    expect((await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey)).status).toBe(200);
    // Dana's copy as it was before the update reached it: still open.
    await db().run("UPDATE surface_approval_dms SET state = 'open', outcome = NULL WHERE id = ?", [dm.id]);
    slack.responses.length = 0;
    await dmClick("U_DANA", "review_reject", { d: dm.id });
    expect(slack.views).toHaveLength(0); // no note dialog for a decided review
    const after = await review(r.id);
    expect(after.status).toBe("approved");
    expect(after.resolved_by).toBe(erin.email);
    expect(notes()).toMatch(/Already approved by Erin Reviewer \(<!date\^\d+\^/);
    expect((await S.dms.getApprovalDm(dm.id))!.state).toBe("closed");
  });

  it("B1: a reviewer who may no longer approve is refused at click time, and nothing changes", async () => {
    const { review: r } = await submitted();
    await db().run("UPDATE stewards SET is_active = 0 WHERE nest_id = ? AND LOWER(user_email) = ?", [N, erin.email]);
    try {
      await dmClick("U_ERIN", "review_approve", { d: (await dmFor(r.id, erin.userId)).id });
      expect((await review(r.id)).status).toBe("pending");
      expect(notes()).toMatch(/Nothing was approved/);
    } finally {
      await db().run("UPDATE stewards SET is_active = 1 WHERE nest_id = ? AND LOWER(user_email) = ?", [N, erin.email]);
    }
  });
});

describe("A4: Request changes and Reject take a required note", () => {
  it("Request changes opens the dialog, then sends it back with the note (kind changes)", async () => {
    const { review: r } = await submitted();
    await dmClick("U_DANA", "review_changes", { d: (await dmFor(r.id, dana.userId)).id });
    const view = lastView();
    expect(view.callback_id).toBe("review_note_modal");
    // Optional to Slack so an empty note reaches us and gets our message, not Slack's.
    expect(view.blocks.find((b: any) => b.type === "input").optional).toBe(true);
    expect((await review(r.id)).status).toBe("pending"); // nothing until the note is sent
    const res = await submitNote("U_DANA", view, "Use the audited Q3 figure");
    expect(res.body).toEqual({ response_action: "clear" });
    await S.work.waitForSurfacesWork();
    const after = await review(r.id);
    expect(after.status).toBe("rejected");
    expect(after.resolution_kind).toBe("changes");
    expect(after.resolution_note).toBe("Use the audited Q3 figure");
    expect(JSON.stringify(blocks(updatesTo("U_ERIN").at(-1)!))).toContain("Sent back for changes by Dana Reviewer");
    const verdict = JSON.stringify(blocks(postsTo("U_BOB").at(-1)!));
    expect(verdict).toContain("sent back for changes by Dana Reviewer");
    expect(verdict).toContain("Use the audited Q3 figure");
  });

  it("Reject records kind reject", async () => {
    const { review: r } = await submitted();
    await dmClick("U_ERIN", "review_reject", { d: (await dmFor(r.id, erin.userId)).id });
    await submitNote("U_ERIN", lastView(), "Duplicate of the pricing doc");
    await S.work.waitForSurfacesWork();
    const after = await review(r.id);
    expect(after.status).toBe("rejected");
    expect(after.resolution_kind).toBe("reject");
    expect(JSON.stringify(blocks(updatesTo("U_DANA").at(-1)!))).toContain("Rejected by Erin Reviewer");
  });

  it.each([["an empty", ""], ["a blank", "   "]])("%s note is refused in the dialog with our message, and nothing changes", async (_, note) => {
    const { review: r } = await submitted();
    await dmClick("U_DANA", "review_changes", { d: (await dmFor(r.id, dana.userId)).id });
    const res = await submitNote("U_DANA", lastView(), note);
    expect(res.body).toEqual({ response_action: "errors", errors: { note: "Write a note for the author." } });
    expect((await review(r.id)).status).toBe("pending");
  });

  it("a dialog submitted by someone else is refused", async () => {
    const { review: r } = await submitted();
    await dmClick("U_DANA", "review_reject", { d: (await dmFor(r.id, dana.userId)).id });
    const res = await submitNote("U_ERIN", lastView(), "not my dialog");
    expect(res.status).toBe(403);
    expect((await review(r.id)).status).toBe("pending");
  });
});

describe("B2: buttons act only on the version they were sent for", () => {
  it("an author edit moves every open DM to the new version: \"Updated to v2. Review again.\"", async () => {
    const { nodeId, review: r } = await submitted();
    const edit = await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Revised after a second look." }, bob.apiKey);
    expect(edit.status).toBe(200);
    await S.work.waitForSurfacesWork();
    const now = await review(r.id);
    expect(now.version).toBeGreaterThan(r.version);
    expect((await dmRows(r.id)).every((x) => x.version === now.version)).toBe(true);
    const up = updatesTo("U_DANA").at(-1)!;
    expect(JSON.stringify(blocks(up))).toContain(`Updated to v${now.version}. Review again.`);
    expect(actionIds(up)).toContain("review_approve");
    // Every button names the version it was shown for.
    const approveBtn = blocks(up).flatMap((b: any) => b.elements ?? []).find((e: any) => e.action_id === "review_approve");
    expect(JSON.parse(approveBtn.value)).toMatchObject({ rv: now.version });
  });

  it("an Approve button shown for v1 doesn't approve v2, even when the row already moved", async () => {
    const { nodeId, review: r } = await submitted();
    const dm = await dmFor(r.id, dana.userId);
    // The edit lands, but Dana's Slack still shows the v1 message (its update failed or hasn't arrived).
    await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Revised while Dana was reading." }, bob.apiKey);
    await S.work.waitForSurfacesWork();
    const current = (await review(r.id)).version;
    expect((await dmFor(r.id, dana.userId)).version).toBe(current);
    slack.responses.length = 0;
    await dmClick("U_DANA", "review_approve", { d: dm.id, rv: r.version });
    expect((await review(r.id)).status).toBe("pending");
    expect(notes()).toMatch(new RegExp(`updated this to v${current}`));
  });

  it("a note dialog opened for v1 is refused if the author edits before it is submitted", async () => {
    const { nodeId, review: r } = await submitted();
    const dm = await dmFor(r.id, dana.userId);
    await dmClick("U_DANA", "review_changes", { d: dm.id, rv: r.version });
    const view = lastView();
    // The author edits while Dana types her note.
    await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Revised while Dana was typing." }, bob.apiKey);
    await S.work.waitForSurfacesWork();
    const current = (await review(r.id)).version;
    expect(current).toBeGreaterThan(r.version);
    slack.responses.length = 0;
    slack.ephemerals.length = 0;
    const res = await submitNote("U_DANA", view, "The v1 figures are wrong");
    expect(res.body.response_action).toBe("clear");
    await S.work.waitForSurfacesWork();
    const after = await review(r.id);
    expect(after.status).toBe("pending");
    expect(after.version).toBe(current);
    expect(notes()).toMatch(new RegExp(`Nothing was sent back: the author updated this to v${current}`));
  });

  it("a \"Review again\" edit still on its way when the review is approved doesn't land last", async () => {
    const { nodeId, review: r } = await submitted();
    const dm = await dmFor(r.id, dana.userId);
    // While the "Updated to vN" edit is in flight, Erin approves in the web app
    // and her "Approved" edit reaches Slack first.
    slack.duringUpdate = async () => {
      expect((await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey)).status).toBe(200);
      await S.work.waitForSurfacesWork();
    };
    slack.updates.length = 0;
    await S.dms.refreshDm(dm.id, { updatedTo: true });
    await S.work.waitForSurfacesWork();
    const mine = updatesTo("U_DANA");
    expect(mine.length).toBeGreaterThanOrEqual(3); // Approved, the stale open copy, Approved again
    const last = mine.at(-1)!;
    expect(JSON.stringify(blocks(last))).toContain("Approved by Erin Reviewer");
    expect(actionIds(last)).not.toContain("review_approve");
  });

  it("a review row that lags the document can still be decided once the DM shows the current version", async () => {
    const { nodeId, review: r } = await submitted();
    await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Revised before the review caught up." }, bob.apiKey);
    await S.work.waitForSurfacesWork();
    const current = (await review(r.id)).version;
    // The review row and Dana's DM still say v1 (a repoint that never happened).
    const dm = await dmFor(r.id, dana.userId);
    await db().run("UPDATE review_requests SET version = ? WHERE id = ?", [r.version, r.id]);
    await db().run("UPDATE surface_approval_dms SET version = ? WHERE id = ?", [r.version, dm.id]);
    slack.responses.length = 0;
    await dmClick("U_DANA", "review_approve", { d: dm.id, rv: r.version });
    expect((await review(r.id)).status).toBe("pending");
    expect(notes()).toMatch(new RegExp(`updated this to v${current}`));
    expect((await dmFor(r.id, dana.userId)).version).toBe(current);
    // Dana now sees the current version, and her click goes through: no back and forth.
    await dmClick("U_DANA", "review_approve", { d: dm.id, rv: current });
    expect((await review(r.id)).status).toBe("approved");
  });

  it("a click that fails before anything is decided still gets a private reply", async () => {
    const { nodeId, review: r } = await submitted();
    await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Revised before Dana clicked." }, bob.apiKey);
    await S.work.waitForSurfacesWork();
    const dm = await dmFor(r.id, dana.userId);
    // Moving Dana's DM to the current version hits a database error (Slack already has its 200).
    await db().run("CREATE TEMP TRIGGER fail_dm_move BEFORE UPDATE ON surface_approval_dms BEGIN SELECT RAISE(ABORT, 'dm store down'); END");
    try {
      slack.responses.length = 0;
      slack.ephemerals.length = 0;
      await dmClick("U_DANA", "review_approve", { d: dm.id, rv: r.version });
      expect((await review(r.id)).status).toBe("pending");
      expect(notes()).toMatch(/Something went wrong on our side\. Nothing changed\./);
    } finally {
      await db().run("DROP TRIGGER IF EXISTS fail_dm_move");
    }
  });

  it("a click sent for an older version is refused, and the DM moves to the current one", async () => {
    const { nodeId, review: r } = await submitted();
    await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Revised again." }, bob.apiKey);
    await S.work.waitForSurfacesWork();
    const current = (await review(r.id)).version;
    // The click raced the update: its DM still points at v1.
    const dm = await dmFor(r.id, dana.userId);
    await db().run("UPDATE surface_approval_dms SET version = ? WHERE id = ?", [r.version, dm.id]);
    slack.updates.length = 0;
    await dmClick("U_DANA", "review_approve", { d: dm.id });
    expect((await review(r.id)).status).toBe("pending");
    expect(notes()).toMatch(new RegExp(`updated this to v${current}`));
    expect((await dmFor(r.id, dana.userId)).version).toBe(current);
    expect(JSON.stringify(blocks(updatesTo("U_DANA").at(-1)!))).toContain(`Updated to v${current}`);
  });
});

describe("B4: only the recipient, in their own DM, in this workspace", () => {
  it("a click from another conversation is refused", async () => {
    const { review: r } = await submitted();
    await dmClick("U_DANA", "review_approve", { d: (await dmFor(r.id, dana.userId)).id }, { channel: "C_PUBLIC" });
    expect((await review(r.id)).status).toBe("pending");
    expect(notes()).toMatch(/members can act on this/);
  });

  it("someone else's DM button is refused", async () => {
    const { review: r } = await submitted();
    await dmClick("U_ERIN", "review_approve", { d: (await dmFor(r.id, dana.userId)).id });
    expect((await review(r.id)).status).toBe("pending");
    expect(notes()).toMatch(/members can act on this/);
  });

  it("a service user is refused at click time, even with a DM and a link", async () => {
    const { review: r } = await submitted();
    const dm = await dmFor(r.id, erin.userId);
    // Erin's account became a service account after the DM went out.
    await db().run("UPDATE users SET is_service = 1 WHERE id = ?", [erin.userId]);
    try {
      slack.responses.length = 0;
      await dmClick("U_ERIN", "review_approve", { d: dm.id, rv: r.version });
      expect((await review(r.id)).status).toBe("pending");
      expect(notes()).toMatch(/Only a person can decide a review/);
    } finally {
      await db().run("UPDATE users SET is_service = 0 WHERE id = ?", [erin.userId]);
    }
  });

  it("a click from another workspace is refused", async () => {
    const { review: r } = await submitted();
    await dmClick("U_DANA", "review_approve", { d: (await dmFor(r.id, dana.userId)).id }, { team: "T9", userTeam: "T9" });
    expect((await review(r.id)).status).toBe("pending");
  });

  it("an email-matched link answers \"Is this you?\" first; a Connect Slack link doesn't", async () => {
    const { review: r } = await submitted();
    const dm = await dmFor(r.id, gus.userId);
    await dmClick("U_GUS", "review_approve", { d: dm.id });
    expect((await review(r.id)).status).toBe("pending");
    const ask = slack.responses.at(-1)!.body;
    const yes = ask.blocks.find((b: any) => b.type === "actions").elements[0];
    expect(yes.action_id).toBe("nest_confirm_yes");
    expect(JSON.parse(yes.value).d).toBe(dm.id);
    await dmClick("U_GUS", yes.action_id, JSON.parse(yes.value));
    expect((await review(r.id)).status).toBe("approved");
    expect((await review(r.id)).resolved_by).toBe(gus.email);
    // Dana (method oauth) was never asked: her approval in B1 went straight through.
  });
});

// ═══ C: keeping messages current ═════════════════════════════════════════════

describe("C1: decisions made anywhere update every DM", () => {
  it("an approval in the web app", async () => {
    const { nodeId, review: r } = await submitted();
    const res = await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey);
    expect(res.status).toBe(200);
    await S.work.waitForSurfacesWork();
    for (const u of ["U_DANA", "U_ERIN", "U_GUS"]) expect(JSON.stringify(blocks(updatesTo(u).at(-1)!))).toContain("Approved by Erin Reviewer");
  });

  it("a withdrawal by the submitter", async () => {
    const { nodeId, review: r } = await submitted();
    const res = await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/cancel-review`, {}, bob.apiKey);
    expect(res.status).toBe(200);
    await S.work.waitForSurfacesWork();
    expect((await dmRows(r.id)).every((x) => x.state === "closed" && x.outcome === "withdrawn")).toBe(true);
    const up = updatesTo("U_DANA").at(-1)!;
    expect(JSON.stringify(blocks(up))).toContain("Withdrawn");
    expect(actionIds(up)).not.toContain("review_approve");
    // No verdict DM for a withdrawal.
    expect(postsTo("U_BOB")).toHaveLength(0);
  });

  it("C2: a submitter who decides their own review gets no DM and no verdict DM", async () => {
    await jsonRequest(app, "PATCH", `/nests/${SOLO}/settings`, { allow_self_approve: true }, alice.apiKey);
    try {
      const nodeId = await draft(SOLO, () => alice.apiKey);
      const r = await submit(nodeId, SOLO, () => alice.apiKey);
      // Alice submitted: the only person to ask is herself, so nobody is DM'd.
      expect(await dmRows(r.id)).toEqual([]);
      const res = await jsonRequest(app, "POST", `/nests/${SOLO}/nodes/${nodeId}/approve`, {}, alice.apiKey);
      expect(res.status).toBe(200);
      await S.work.waitForSurfacesWork();
      expect((await review(r.id)).status).toBe("approved");
      expect(postsTo("U_ALICE")).toHaveLength(0);
      const verdicts = await all("SELECT * FROM surface_approval_dms WHERE review_id = ? AND kind = 'verdict'", [r.id]);
      expect(verdicts).toEqual([]);
    } finally {
      await jsonRequest(app, "PATCH", `/nests/${SOLO}/settings`, { allow_self_approve: false }, alice.apiKey);
    }
  });
});

describe("C3: bursts become one summary", () => {
  it("past 5 requests in 2 minutes, one summary DM, its count kept current", async () => {
    for (let i = 0; i < 7; i++) await submitted();
    const mine = postsTo("U_DANA");
    const reviews = mine.filter((p) => actionIds(p).includes("review_approve"));
    const summaries = mine.filter((p) => /came in at once/.test(p.text));
    expect(reviews).toHaveLength(5);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].text).toMatch(/^1 more review request/);
    expect(updatesTo("U_DANA").some((u) => /^2 more review requests/.test(u.text))).toBe(true);
    const batched = await all("SELECT * FROM surface_approval_dms WHERE community_user_id = ? AND kind = 'review' AND state = 'batched'", [dana.userId]);
    expect(batched).toHaveLength(2);
  });

  it("a batched request that is decided is closed quietly", async () => {
    const batched = await one("SELECT * FROM surface_approval_dms WHERE community_user_id = ? AND kind = 'review' AND state = 'batched' LIMIT 1", [dana.userId]);
    const r = await review(batched.review_id);
    await jsonRequest(app, "POST", `/nests/${N}/nodes/${r.node_id}/approve`, {}, erin.apiKey);
    await S.work.waitForSurfacesWork();
    expect((await S.dms.getApprovalDm(batched.id))!.state).toBe("closed");
  });

  it("requests batched at the same moment post one summary, and its count catches up", async () => {
    for (let i = 0; i < 5; i++) await submitted();
    const [a, b] = await Promise.all([draft(), draft()]);
    await Promise.all([submit(a), submit(b)]);
    const summaries = postsTo("U_DANA").filter((p) => /came in at once/.test(p.text));
    expect(summaries).toHaveLength(1);
    const latest = [...summaries, ...updatesTo("U_DANA").filter((u) => /came in at once/.test(u.text))].at(-1)!;
    expect(latest.text).toMatch(/^2 more review requests/);
    expect(await all("SELECT id FROM surface_approval_dms WHERE community_user_id = ? AND kind = 'summary' AND state IN ('sending', 'open')", [dana.userId])).toHaveLength(1);
  });

  it("a summary that fails to send doesn't hold back the next one", async () => {
    for (let i = 0; i < 5; i++) await submitted();
    slack.fail.set("chat.postMessage", "service_unavailable");
    await submitted(); // the 6th: batched, and its summary fails
    slack.fail.clear();
    const failed = await all("SELECT * FROM surface_approval_dms WHERE community_user_id = ? AND kind = 'summary' AND state = 'failed'", [dana.userId]);
    expect(failed).toHaveLength(1);
    await submitted(); // the 7th: a new summary goes out, counting both
    const summaries = postsTo("U_DANA").filter((p) => /came in at once/.test(p.text));
    expect(summaries).toHaveLength(1);
    expect(summaries[0].text).toMatch(/^2 more review requests/);
  });

  it("requests whose DM failed still count: Slack coming back mid-burst sends a summary, not a flood", async () => {
    slack.fail.set("chat.postMessage", "service_unavailable");
    const failed: string[] = [];
    for (let i = 0; i < 5; i++) failed.push((await submitted()).review.id);
    for (const id of failed) expect((await dmFor(id, dana.userId)).state).toBe("failed");
    slack.fail.clear();
    await submitted(); // the 6th request in 2 minutes, the first Slack accepts
    const mine = postsTo("U_DANA");
    expect(mine.filter((p) => actionIds(p).includes("review_approve"))).toHaveLength(0);
    expect(mine.filter((p) => /came in at once/.test(p.text))).toHaveLength(1);
  });
});

// ═══ A6: overdue ═════════════════════════════════════════════════════════════

describe("A6: SLA escalation", () => {
  it("people already DM'd get an Overdue reply in the thread; the owner, reached for the first time, gets a new DM", async () => {
    await db().run("UPDATE nests SET review_sla_hours = 1 WHERE id = ?", [N]);
    try {
      const { review: r } = await submitted();
      // Nothing else pending may escalate alongside it.
      await db().run("UPDATE review_requests SET escalation_level = 3 WHERE nest_id = ? AND status = 'pending' AND id <> ?", [N, r.id]);
      const dm = await dmFor(r.id, dana.userId);
      // Rung 2 (nest reviewers): dana, erin and gus were DM'd at submit.
      const first = await S.sla.reviewSlaTick(Date.now() + 2 * 3_600_000);
      expect(first.find((e) => e.reviewId === r.id)?.level).toBe(2);
      await S.work.waitForSurfacesWork();
      const reply = postsTo("U_DANA").find((p) => p.thread_ts === dm.message_id)!;
      expect(reply.text).toMatch(/Overdue/);
      // Rung 3: the owner, never DM'd before, gets the request itself.
      const second = await S.sla.reviewSlaTick(Date.now() + 4 * 3_600_000);
      expect(second.find((e) => e.reviewId === r.id)?.level).toBe(3);
      await S.work.waitForSurfacesWork();
      const owner = postsTo("U_ALICE").find((p) => actionIds(p).includes("review_approve"))!;
      expect(JSON.stringify(blocks(owner))).toContain("Overdue");
    } finally {
      await db().run("UPDATE nests SET review_sla_hours = NULL WHERE id = ?", [N]);
    }
  });

  it("a request that reached the person only in a burst summary gets its own Overdue DM when it escalates", async () => {
    await db().run("UPDATE nests SET review_sla_hours = 1 WHERE id = ?", [N]);
    try {
      for (let i = 0; i < 5; i++) await submitted();
      const { review: r } = await submitted(); // the 6th in 2 minutes: batched into the summary
      expect((await dmFor(r.id, dana.userId)).state).toBe("batched");
      // Hours later the burst is long over, and only this review is due.
      await db().run("UPDATE surface_approval_dms SET created_at = '2000-01-01T00:00:00.000Z'");
      await db().run("UPDATE review_requests SET escalation_level = 3 WHERE nest_id = ? AND status = 'pending' AND id <> ?", [N, r.id]);
      slack.posted.length = 0;
      const ran = await S.sla.reviewSlaTick(Date.now() + 2 * 3_600_000);
      expect(ran.find((e) => e.reviewId === r.id)?.level).toBe(2);
      await S.work.waitForSurfacesWork();
      const dm = postsTo("U_DANA").find((x) => actionIds(x).includes("review_approve"));
      expect(dm).toBeTruthy();
      expect(JSON.stringify(blocks(dm!))).toContain("Overdue");
      expect((await dmFor(r.id, dana.userId)).state).toBe("open");
    } finally {
      await db().run("UPDATE nests SET review_sla_hours = NULL WHERE id = ?", [N]);
    }
  });

  it("a reviewer whose first DM failed gets one when the review escalates", async () => {
    await db().run("UPDATE nests SET review_sla_hours = 1 WHERE id = ?", [N]);
    try {
      slack.fail.set("chat.postMessage", "service_unavailable");
      const { review: r } = await submitted();
      slack.fail.clear();
      expect((await dmFor(r.id, dana.userId)).state).toBe("failed");
      await db().run("UPDATE review_requests SET escalation_level = 3 WHERE nest_id = ? AND status = 'pending' AND id <> ?", [N, r.id]);
      slack.posted.length = 0;
      const ran = await S.sla.reviewSlaTick(Date.now() + 2 * 3_600_000);
      expect(ran.find((e) => e.reviewId === r.id)?.level).toBe(2);
      await S.work.waitForSurfacesWork();
      const dm = postsTo("U_DANA").find((x) => actionIds(x).includes("review_approve"));
      expect(dm).toBeTruthy();
      expect(JSON.stringify(blocks(dm!))).toContain("Overdue");
      expect((await dmFor(r.id, dana.userId)).state).toBe("open");
    } finally {
      await db().run("UPDATE nests SET review_sla_hours = NULL WHERE id = ?", [N]);
    }
  });

  it("the Overdue DMs still go when the inbox step of the escalation fails", async () => {
    await db().run("UPDATE nests SET review_sla_hours = 1 WHERE id = ?", [N]);
    await db().run("CREATE TEMP TRIGGER fail_escalation_inbox BEFORE INSERT ON notifications WHEN NEW.kind = 'review_escalated' BEGIN SELECT RAISE(ABORT, 'inbox down'); END");
    try {
      const { review: r } = await submitted();
      await db().run("UPDATE review_requests SET escalation_level = 3 WHERE nest_id = ? AND status = 'pending' AND id <> ?", [N, r.id]);
      const dm = await dmFor(r.id, dana.userId);
      const ran = await S.sla.reviewSlaTick(Date.now() + 2 * 3_600_000);
      expect(ran.find((e) => e.reviewId === r.id)?.level).toBe(2);
      expect(await all("SELECT id FROM notifications WHERE subject_id = ? AND kind = 'review_escalated'", [r.id])).toHaveLength(0);
      await S.work.waitForSurfacesWork();
      expect(postsTo("U_DANA").find((p) => p.thread_ts === dm.message_id)?.text).toMatch(/Overdue/);
    } finally {
      await db().run("DROP TRIGGER IF EXISTS fail_escalation_inbox");
      await db().run("UPDATE nests SET review_sla_hours = NULL WHERE id = ?", [N]);
    }
  });
});

// ═══ D8: disconnecting ═══════════════════════════════════════════════════════

describe("D8: Disconnect stops DMs at once", () => {
  it("open DMs say \"No longer connected\", a click does nothing, and new submissions skip the person", async () => {
    const { review: r } = await submitted();
    const dm = await dmFor(r.id, dana.userId);
    const off = await jsonRequest(app, "DELETE", "/surfaces/slack/connection", undefined, dana.apiKey);
    expect(off.status).toBe(200);
    await S.work.waitForSurfacesWork();
    expect((await S.dms.getApprovalDm(dm.id))!.outcome).toBe("disconnected");
    const up = updatesTo("U_DANA").at(-1)!;
    expect(JSON.stringify(blocks(up))).toContain("No longer connected");
    expect(actionIds(up)).not.toContain("review_approve");
    await dmClick("U_DANA", "review_approve", { d: dm.id });
    expect((await review(r.id)).status).toBe("pending");
    slack.posted.length = 0;
    await submitted();
    expect(postsTo("U_DANA")).toHaveLength(0);
    expect(postsTo("U_ERIN")).toHaveLength(1);
    // Reconnected, the old DM still can't be used, and it isn't called "already decided".
    await S.identity.linkByOAuth({ installId, surfaceUserId: "U_DANA", communityUserId: dana.userId, surfaceEmail: dana.email });
    slack.responses.length = 0;
    await dmClick("U_DANA", "review_approve", { d: dm.id });
    expect((await review(r.id)).status).toBe("pending");
    expect(notes()).toMatch(/from before Slack was disconnected/);
    expect(notes()).not.toMatch(/already decided/i);
  });

  it("a channel card never commits Request changes, a review DM's verb", async () => {
    const commit = await import("../src/surfaces/services/commit-service.js");
    const told: string[] = [];
    const res = await commit.commit({
      installId,
      surfaceUserId: "U_ERIN",
      proposalId: "no-such-proposal",
      verb: "request_changes" as any,
      interactionId: "forged-1",
      origin: { source: "card", team_id: "T1", enterprise_id: null, channel_id: "C_ANY", clicker_home_team: "T1" },
      responder: { note: async (t: string) => void told.push(t) },
    });
    expect(res.status).toBe("stopped");
    expect(told[0]).toMatch(/isn't available on this card/);
    // A forged card confirm carrying it is dropped before anything runs.
    const link = await one("SELECT id FROM surface_identity_links WHERE install_id = ? AND surface_user_id = 'U_ERIN' AND status = 'active'", [installId]);
    slack.responses.length = 0;
    await dmClick("U_ERIN", "nest_confirm_yes", { v: "request_changes", p: "no-such-proposal", l: link.id }, { channel: "C_ANY" });
    expect(slack.responses).toHaveLength(0);
    expect(slack.ephemerals).toHaveLength(0);
  });
});

// ═══ the seam: a second surface ══════════════════════════════════════════════

describe("another surface plugs in through its connector (Teams, faked)", () => {
  it("gets its own review DM, in-place updates and decisions, with no Slack code involved", async () => {
    const registry = await import("../src/surfaces/registry.js");
    const commit = await import("../src/surfaces/services/commit-service.js");
    const sent: Array<{ install: string; user: string; message: any; replyTo: any }> = [];
    const updated: Array<{ ref: { conversation_id: string; message_id: string }; message: any }> = [];
    let n = 0;
    // Only the approval methods: a surface needs nothing else to take review DMs.
    registry.registerConnector({
      surface: "teams",
      async sendApproval(install: { id: string }, user: string, message: unknown, replyTo: unknown) {
        sent.push({ install: install.id, user, message, replyTo });
        return { conversation_id: `a:${user}`, message_id: `activity-${++n}` };
      },
      async updateApproval(_install: unknown, ref: { conversation_id: string; message_id: string }, message: unknown) {
        updated.push({ ref, message });
      },
    } as any);
    const org = (await one("SELECT org_id FROM surface_installs WHERE id = ?", [installId])).org_id;
    const teams = `install-teams-${Date.now()}`;
    const now = new Date().toISOString();
    await db().run(
      `INSERT INTO surface_installs (id, org_id, surface, mode, tenant_key, team_id, status, created_at, updated_at)
       VALUES (?, ?, 'teams', 'selfhosted', 'tenant-acme', NULL, 'active', ?, ?)`,
      [teams, org, now, now],
    );
    // Frank isn't on Slack, but he is on Teams.
    await db().run(
      `INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status, created_at, updated_at)
       VALUES (?, ?, ?, 'teams', '29:frank', ?, 'explicit', 'active', ?, ?)`,
      [`link-teams-frank-${Date.now()}`, org, teams, frank.userId, now, now],
    );
    try {
      const { review: r } = await submitted();
      // Slack reviewers still get Slack DMs; Frank gets his through the Teams connector.
      expect(postsTo("U_ERIN")).toHaveLength(1);
      const mine = sent.filter((x) => x.user === "29:frank");
      expect(mine).toHaveLength(1);
      expect(mine[0].install).toBe(teams);
      expect(mine[0].message.kind).toBe("review");
      expect(mine[0].message.model).toMatchObject({ nest: "Revenue", submitter: "Bob Writer", priority: "high", state: { kind: "open" } });
      expect(JSON.stringify(mine[0].message)).not.toContain("SECRET-BODY-TEXT");
      const row = await dmFor(r.id, frank.userId);
      expect(row).toMatchObject({ install_id: teams, conversation_id: "a:29:frank", message_id: "activity-1", state: "open" });
      const logged = await one("SELECT * FROM outbound_messages WHERE channel = 'msteams' ORDER BY created_at DESC LIMIT 1");
      expect(logged.subject).toBe("Review requested (Teams DM)");

      // What a Teams click handler would pass: the shared checks and decision do the rest.
      const told: string[] = [];
      const done = await commit.decideFromDm({
        installId: teams,
        surfaceUserId: "29:frank",
        dmId: row.id,
        action: "changes",
        note: "Fix the Q3 totals",
        origin: { source: "card", team_id: null, enterprise_id: null, channel_id: "a:29:frank", clicker_home_team: "tenant-acme" },
        responder: { note: async (t: string) => void told.push(t) },
        interactionId: "teams-invoke-1",
      });
      await S.work.waitForSurfacesWork();
      expect(told).toEqual([]);
      expect(done.status).toBe("done");
      const after = await review(r.id);
      expect(after).toMatchObject({ status: "rejected", resolution_kind: "changes", resolved_by: frank.email, resolution_note: "Fix the Q3 totals" });
      expect((await dmFor(r.id, frank.userId)).decided_by_surface_user_id).toBe("29:frank");
      // Every copy follows: Frank's through the Teams connector, Erin's through Slack's.
      const closed = updated.find((u) => u.ref.message_id === row.message_id)!;
      expect(closed.message.model.state).toMatchObject({ kind: "closed", outcome: "changes", by: "Frank Reviewer" });
      expect(JSON.stringify(blocks(updatesTo("U_ERIN").at(-1)!))).toContain("Sent back for changes by Frank Reviewer");

      // B4 holds on any surface: another conversation is refused.
      const { review: r2 } = await submitted();
      const row2 = await dmFor(r2.id, frank.userId);
      await commit.decideFromDm({
        installId: teams,
        surfaceUserId: "29:frank",
        dmId: row2.id,
        action: "approve",
        origin: { source: "card", team_id: null, enterprise_id: null, channel_id: "19:general@thread", clicker_home_team: "tenant-acme" },
        responder: { note: async (t: string) => void told.push(t) },
        interactionId: "teams-invoke-2",
      });
      expect((await review(r2.id)).status).toBe("pending");
      expect(told.at(-1)).toMatch(/members can act on this/);
    } finally {
      await db().run("UPDATE surface_identity_links SET status = 'revoked' WHERE install_id = ?", [teams]);
      await db().run("UPDATE surface_installs SET status = 'revoked' WHERE id = ?", [teams]);
    }
  });
});

// ═══ pure parts ══════════════════════════════════════════════════════════════

describe("approval blocks", () => {
  it("escape titles and notes, and stay inside Slack's limits", async () => {
    const bk = await import("../src/surfaces/adapters/slack/approval-blocks.js");
    const m = {
      dmId: "d1",
      nest: "<!channel> Nest",
      title: "<@U123> & friends",
      folder: "ops",
      version: 3,
      submitter: "Bob",
      note: "x".repeat(5000),
      priority: "urgent",
      prime: true,
      link: "javascript:alert(1)",
      state: { kind: "open" as const },
    };
    const out = bk.renderReviewDm(m);
    const s = JSON.stringify(out);
    expect(s).not.toContain("<!channel>");
    expect(s).not.toContain("<@U123>");
    expect(s).toContain("&lt;@U123&gt; &amp; friends");
    expect(s).toContain("Prime");
    expect(s).not.toContain("javascript:");
    expect(bk.approvalBlocksValid(out)).toBe(true);
  });

  it("a burst summary without PUBLIC_BASE_URL is its text alone, with no button", async () => {
    const bk = await import("../src/surfaces/adapters/slack/approval-blocks.js");
    const out = bk.renderSummaryDm(3, null);
    expect(out.text).toBe("3 more review requests came in at once. They're waiting in My Work.");
    expect(out.blocks).toHaveLength(1);
    expect(out.blocks.some((b: any) => b.type === "actions")).toBe(false);
    expect(bk.approvalBlocksValid(out.blocks)).toBe(true);
  });
});

// ═══ Review follow-ups: the first-use confirm from a DM, the lock-time check, failing DM work ═══

describe("B4 from a review DM: the first-use confirm", () => {
  // Gus's link was matched by email. Each test starts with it unconfirmed.
  const gusLink = () => one("SELECT * FROM surface_identity_links WHERE install_id = ? AND surface_user_id = 'U_GUS' AND status = 'active'", [installId]);
  const confirmButtons = () => {
    const ask = slack.responses.at(-1)!.body;
    const els = ask.blocks.find((b: any) => b.type === "actions").elements;
    return { yes: els.find((e: any) => e.action_id === "nest_confirm_yes"), no: els.find((e: any) => e.action_id === "nest_confirm_no") };
  };
  beforeEach(async () => {
    await db().run("UPDATE surface_identity_links SET first_use_confirmed_at = NULL WHERE install_id = ? AND surface_user_id = 'U_GUS' AND status = 'active'", [installId]);
  });

  it("\"Is this you?\" before Request changes opens the dialog already confirmed, and the note decides as the person", async () => {
    const { review: r } = await submitted();
    const dm = await dmFor(r.id, gus.userId);
    slack.views.length = 0;
    await dmClick("U_GUS", "review_changes", { d: dm.id, rv: r.version });
    expect(slack.views).toHaveLength(0); // asked first: no dialog yet
    const { yes } = confirmButtons();
    expect(JSON.parse(yes.value)).toMatchObject({ d: dm.id, rv: r.version });
    await dmClick("U_GUS", yes.action_id, JSON.parse(yes.value));
    const view = lastView();
    expect(view.callback_id).toBe("review_note_modal");
    expect((await review(r.id)).status).toBe("pending");
    await submitNote("U_GUS", view, "Cite the source for the Q3 figure");
    await S.work.waitForSurfacesWork();
    const after = await review(r.id);
    expect(after.status).toBe("rejected");
    expect(after.resolution_kind).toBe("changes");
    expect(after.resolved_by).toBe(gus.email);
  });

  it("a note dialog sent after the person's link changed asks \"Is this you?\" again and decides nothing", async () => {
    const old = await gusLink();
    await db().run("UPDATE surface_identity_links SET first_use_confirmed_at = ? WHERE id = ?", [new Date().toISOString(), old.id]);
    const { review: r } = await submitted();
    await dmClick("U_GUS", "review_reject", { d: (await dmFor(r.id, gus.userId)).id, rv: r.version });
    const view = lastView(); // confirmed link: the dialog opens at once
    // Before Gus sends it, his link is replaced: matched by email again, not yet confirmed.
    const fresh = `link-gus-new-${Date.now()}`;
    const now = new Date().toISOString();
    await db().run("UPDATE surface_identity_links SET status = 'revoked' WHERE id = ?", [old.id]);
    await db().run(
      `INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status, surface_email_at_link, created_at, updated_at)
       VALUES (?, 'default', ?, 'slack', 'U_GUS', ?, 'auto_email', 'active', ?, ?, ?)`,
      [fresh, installId, gus.userId, gus.email, now, now],
    );
    try {
      slack.responses.length = 0;
      slack.ephemerals.length = 0;
      const res = await submitNote("U_GUS", view, "Duplicate of the pricing doc");
      expect(res.body.response_action).toBe("clear");
      await S.work.waitForSurfacesWork();
      expect((await review(r.id)).status).toBe("pending");
      expect(notes()).toMatch(/Is that you\?/);
    } finally {
      await db().run("DELETE FROM surface_identity_links WHERE id = ?", [fresh]);
      await db().run("UPDATE surface_identity_links SET status = 'active' WHERE id = ?", [old.id]);
    }
  });

  it("\"Not me\" from a review DM removes the link and decides nothing", async () => {
    const link = await gusLink();
    const { review: r } = await submitted();
    await dmClick("U_GUS", "review_approve", { d: (await dmFor(r.id, gus.userId)).id, rv: r.version });
    const { no } = confirmButtons();
    expect(no.action_id).toBe("nest_confirm_no");
    try {
      slack.responses.length = 0;
      await dmClick("U_GUS", no.action_id, JSON.parse(no.value));
      expect((await review(r.id)).status).toBe("pending");
      expect((await one("SELECT status FROM surface_identity_links WHERE id = ?", [link.id])).status).toBe("revoked");
      expect(notes()).toMatch(/That link was removed and nothing was done/);
    } finally {
      await db().run("UPDATE surface_identity_links SET status = 'active' WHERE id = ?", [link.id]);
    }
  });
});

describe("B2, B3 under the node lock: approve and reject with the review they expect", () => {
  // The click-time checks ran and passed; then the document moved before the lock was taken.
  it("an author edit that lands first is refused as moved, with the new version", async () => {
    const RS = await import("../src/governance/review-service.js");
    const { ReviewMoved } = await import("../src/shared/errors.js");
    const { nodeId, review: r } = await submitted();
    await jsonRequest(app, "PATCH", `/nests/${N}/nodes/${nodeId}`, { content: "Edited after the click was checked." }, bob.apiKey);
    await S.work.waitForSurfacesWork();
    const now = (await review(r.id)).version;
    expect(now).toBeGreaterThan(r.version);
    const expectShown = { reviewId: r.id, version: r.version };
    for (const call of [
      () => RS.approve({ nestId: N, nodeId, approvedBy: dana.email, expect: expectShown }),
      () => RS.reject({ nestId: N, nodeId, rejectedBy: dana.email, note: "Not yet", expect: expectShown }),
    ]) {
      const err = await call().then(() => null, (e) => e);
      expect(err).toBeInstanceOf(ReviewMoved);
      expect(err.reason).toBe("version");
      expect(err.version).toBe(now);
    }
    expect((await review(r.id)).status).toBe("pending");
  });

  it("a decision that lands first is refused as decided", async () => {
    const RS = await import("../src/governance/review-service.js");
    const { ReviewMoved } = await import("../src/shared/errors.js");
    const { nodeId, review: r } = await submitted();
    expect((await jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/approve`, {}, erin.apiKey)).status).toBe(200);
    const expectShown = { reviewId: r.id, version: r.version };
    for (const call of [
      () => RS.approve({ nestId: N, nodeId, approvedBy: dana.email, expect: expectShown }),
      () => RS.reject({ nestId: N, nodeId, rejectedBy: dana.email, note: "Not yet", expect: expectShown }),
    ]) {
      const err = await call().then(() => null, (e) => e);
      expect(err).toBeInstanceOf(ReviewMoved);
      expect(err.reason).toBe("decided");
    }
    expect((await review(r.id)).resolved_by).toBe(erin.email);
  });
});

describe("E3: a failure inside the DM work never fails the governance action", () => {
  const failDmWrites = () => db().run("CREATE TEMP TRIGGER fail_dm_writes BEFORE UPDATE ON surface_approval_dms BEGIN SELECT RAISE(ABORT, 'dm store down'); END");
  const restore = () => db().run("DROP TRIGGER IF EXISTS fail_dm_writes");

  it.each([
    ["a reject in the web app", (nodeId: string) => jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/reject`, { note: "Not this quarter" }, erin.apiKey), "rejected"],
    ["a withdrawal by the submitter", (nodeId: string) => jsonRequest(app, "POST", `/nests/${N}/nodes/${nodeId}/cancel-review`, {}, bob.apiKey), "cancelled"],
  ])("%s still succeeds", async (_what, act, status) => {
    const { nodeId, review: r } = await submitted();
    await failDmWrites();
    try {
      expect((await act(nodeId)).status).toBe(200);
      await S.work.waitForSurfacesWork();
      expect((await review(r.id)).status).toBe(status);
      expect((await dmRows(r.id)).some((x) => x.state === "closed")).toBe(false);
    } finally {
      await restore();
    }
  });

  it("the SLA tick still escalates", async () => {
    await db().run("UPDATE nests SET review_sla_hours = 1 WHERE id = ?", [N]);
    try {
      const { review: r } = await submitted();
      await db().run("UPDATE review_requests SET escalation_level = 3 WHERE nest_id = ? AND status = 'pending' AND id <> ?", [N, r.id]);
      await failDmWrites();
      const ran = await S.sla.reviewSlaTick(Date.now() + 2 * 3_600_000);
      expect(ran.find((e) => e.reviewId === r.id)?.level).toBe(2);
      await S.work.waitForSurfacesWork();
      expect((await review(r.id)).escalation_level).toBe(2);
      expect((await dmRows(r.id)).some((x) => x.escalated_at)).toBe(false);
    } finally {
      await restore();
      await db().run("UPDATE nests SET review_sla_hours = NULL WHERE id = ?", [N]);
    }
  });
});
