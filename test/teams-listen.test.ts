/**
 * PO-1050 — Teams adapter on the Surfaces contract: Nest reads connected
 * Microsoft Teams channels, suggests what is worth keeping, and people
 * approve / edit / reject on an Adaptive Card in the channel. Slack's
 * behaviour is the spec (Misha, 2026-12-22); new messages only, no history.
 *
 * Fakes: Teams is test/teams-fake.ts as the global fetch (Bot Framework JWKS,
 * token endpoint, Bot Connector, Graph; any other host is a network-guard
 * failure). The model is `createTurn` replaced by a script (the metacognition
 * fake-model pattern, as in the Slack suites).
 *
 * The HTTP interface these tests expect (Teams twin of the Slack manifest install):
 *   POST /surfaces/teams/installs {home_nest_id}                         → 201 {install_id}   (server admin)
 *   PUT  /surfaces/teams/installs/:id/credentials {app_id, app_password, tenant_id} → 200    (write-only)
 *   POST /surfaces/teams/installs/:id/claim                              → 201 {code}         (15 min)
 *   GET  /surfaces/teams/installs/:id/manifest                           → 200 Teams app manifest JSON
 *   POST /surfaces/teams/:installId/messages   Bot Framework activities (Authorization: Bearer <JWT>);
 *        `invoke` adaptiveCard/action → 200 {statusCode, type, value} (the refreshed card or a message)
 *   GET  /surfaces/status → `teams_enabled` (what Control room reads to show the Teams card)
 *   FEATURE_SURFACES_TEAMS gates every Teams entry point (404 when off).
 * Channels are bound with the existing surface-neutral POST /surfaces/bindings.
 * A Teams person's surface_user_id is their aadObjectId.
 *
 * Seed (ticket): tenant Acme connected; team Operations has the app; its standard
 * channel "Pricing" is bound to nest Atlas. Priya owns Atlas, Alex is a reviewer
 * steward, Bob reads Atlas. All three are in the channel and linked.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";
import {
  ADAPTIVE,
  APP_ID,
  APP_PASSWORD,
  BOT_ID,
  OTHER_TENANT,
  TENANT,
  adaptiveCardOf,
  cardAction,
  cardText,
  channelMessage,
  createTeamsFake,
  executeAction,
  installationUpdate,
  messagesPath,
  nextActivityId,
  personalMessage,
  postActivity,
  teamMemberUpdate,
  walkCard,
  type ChannelRef,
  type PostedActivity,
  type TeamsPerson,
  type TeamsTeam,
} from "./teams-fake.js";

// ─── fake model ──────────────────────────────────────────────────────────────
type Turn = { content: any[]; stop_reason: string; usage?: Record<string, number> };
let modelImpl: (req: any) => Turn | Promise<Turn> = () => submit(noop());
const modelCalls: any[] = [];
function submit(input: any): Turn {
  return {
    content: [{ type: "tool_use", id: `tu_${Math.random().toString(36).slice(2, 8)}`, name: "submit_window_verdict", input }],
    stop_reason: "tool_use",
    usage: { input_tokens: 3000, output_tokens: 400 },
  };
}
const noop = (reason = "chatter") => ({ verdict: "no_op", reason_code: reason, items: [], ask_signature: null });
const firstText = (req: any): string => {
  const c = req.messages?.[0]?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b.text ?? "").join("") : "";
};
const idsIn = (req: any) => [...firstText(req).matchAll(/<message(?:_[0-9a-f]+)? id="(m\d+)"/g)].map((m) => m[1]);
const rnd = () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 7).padEnd(7, "q");
function propose(over: Record<string, unknown> = {}) {
  return (req: any) => {
    const ids = idsIn(req);
    return submit({
      verdict: "propose",
      reason_code: "proposed",
      ask_signature: null,
      items: [
        {
          kind: "decision",
          op: "new",
          target_folder: "inbox/",
          target_node_id: null,
          title: `Annual billing ${rnd()} ${rnd()} from 1 March`,
          summary: `The team moves to annual billing on 1 March ${rnd()}.`,
          body: `Decision ${rnd()}: we move ${rnd()} to annual billing ${rnd()} on 1 March for every ${rnd()} plan.`,
          owner: null,
          due_date: null,
          evidence_message_ids: [ids[ids.length - 1] ?? "m1"],
          why: "An agreed decision",
          confidence: 0.9,
          sensitive: false,
          conflict: null,
          ...over,
        },
      ],
    });
  };
}

beforeAll(() => {
  vi.doMock("../src/metacognition/model.js", async () => {
    const actual = await vi.importActual<typeof import("../src/metacognition/model.js")>("../src/metacognition/model.js");
    return {
      ...actual,
      createTurn: async (params: any) => {
        modelCalls.push(params.request);
        return await modelImpl(params.request);
      },
    };
  });
});

// ─── fake Teams ──────────────────────────────────────────────────────────────
const fake = createTeamsFake();
const realFetch = globalThis.fetch;

function addPerson(aad: string, name: string, email: string, over: Partial<TeamsPerson> = {}): TeamsPerson {
  const p: TeamsPerson = { id: `29:${aad}`, aadObjectId: aad, name, email, userRole: "user", tenantId: TENANT, ...over };
  fake.people.set(aad, p);
  return p;
}
let teamSeq = 0;
/** A team with a General channel, a standard channel and a private channel. */
function makeTeam(name: string, roster: string[]): { team: TeamsTeam; standard: ChannelRef; priv: ChannelRef } {
  const n = ++teamSeq;
  const team: TeamsTeam = {
    id: `19:team${n}@thread.tacv2`,
    aadGroupId: `g-team-${n}`,
    name,
    roster: [...roster],
    channels: [
      { id: `19:team${n}@thread.tacv2`, name: "General", membershipType: "standard" },
      { id: `19:std${n}@thread.tacv2`, name: `${name} channel`, membershipType: "standard" },
      { id: `19:priv${n}@thread.tacv2`, name: `${name} private`, membershipType: "private", members: roster.slice(0, 2) },
    ],
  };
  fake.teams.set(team.id, team);
  return { team, standard: { team, channelId: team.channels[1].id }, priv: { team, channelId: team.channels[2].id } };
}

// ─── app state ───────────────────────────────────────────────────────────────
type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: User; // server admin
let priya: User; // owns Atlas
let alex: User; // reviewer steward of Atlas (with write, so Edit shows)
let bob: User; // reads Atlas only
let carol: User; // a reader added later (EX-7 pause)
let ATLAS: string;
let installId: string;
let ops: ReturnType<typeof makeTeam>; // Operations, with "Pricing"
let PRICING: ChannelRef;
let bindingPricing: string;
let T: Record<string, TeamsPerson> = {};
let S: {
  db: typeof import("../src/db/client.js");
  work: typeof import("../src/surfaces/services/work.js");
  windows: typeof import("../src/surfaces/services/window-service.js");
  identity: typeof import("../src/surfaces/services/identity-service.js");
  runner: typeof import("../src/surfaces/services/guard-runner.js");
  listener: typeof import("../src/surfaces/services/listener-service.js");
  crypto: typeof import("../src/surfaces/services/buffer-crypto.js");
};
const BASE = "https://nest.surf.test";
const APP_OPTS = {
  superAdmins: ["root@surf.test"],
  gateway: { baseUrl: "https://gateway.promptowl.test", key: "po-key", defaultModel: "default-claude/claude-sonnet-5" },
};
/** The service modules of the app's current module graph (re-read after a simulated restart). */
async function loadServices(): Promise<typeof S> {
  return {
    db: await import("../src/db/client.js"),
    work: await import("../src/surfaces/services/work.js"),
    windows: await import("../src/surfaces/services/window-service.js"),
    identity: await import("../src/surfaces/services/identity-service.js"),
    runner: await import("../src/surfaces/services/guard-runner.js"),
    listener: await import("../src/surfaces/services/listener-service.js"),
    crypto: await import("../src/surfaces/services/buffer-crypto.js"),
  };
}

const db = () => S.db.getDb();
const all = (sql: string, p: any[] = []) => db().all(sql, p) as Promise<any[]>;
const one = (sql: string, p: any[] = []) => db().get(sql, p) as Promise<any>;
const bufferRows = (bindingId: string) => all("SELECT * FROM surface_buffer WHERE binding_id = ? ORDER BY ts", [bindingId]);
const counter = async (metric: string, bindingId?: string) =>
  Number(
    (
      await one(
        `SELECT COALESCE(SUM(value), 0) AS n FROM surface_counters WHERE metric = ?${bindingId ? " AND binding_id = ?" : ""}`,
        bindingId ? [metric, bindingId] : [metric],
      )
    ).n,
  );

async function ensureFolders() {
  for (const b of await all("SELECT id FROM surface_bindings WHERE status <> 'removed' AND listener_agent_node_id IS NOT NULL")) {
    const l = await S.listener.listenerFor(b.id);
    if (!l || ((l.config as any).surfaces_listener?.folders ?? []).length) continue;
    await S.listener.setListenerFolders(b.id, ["/", "inbox/"]);
  }
}
/** Deliver an activity with a valid token and wait for the background work. */
async function deliver(activity: Record<string, any>, token?: string | null) {
  const res = await postActivity(app, fake, installId, activity, token);
  await S.work.waitForSurfacesWork();
  return res;
}
/** A person posts in a channel (a new post unless `root` is given). Returns the message id. */
async function say(ref: ChannelRef, who: TeamsPerson, text: string, opts: { root?: string; mentionBot?: boolean } = {}) {
  await ensureFolders();
  const id = nextActivityId();
  const res = await deliver(channelMessage(ref, who, text, { id, root: opts.root ?? null, mentionBot: opts.mentionBot }));
  expect(res.status).toBe(200);
  return id;
}
async function tick(min = 21) {
  const r = await S.windows.windowTick(Date.now() + min * 60_000);
  await S.work.waitForSurfacesWork();
  return r;
}
async function bind(ref: ChannelRef, nestId: string, key: string) {
  const r = await jsonRequest(app, "POST", "/surfaces/bindings", { install_id: installId, conversation_id: ref.channelId, nest_id: nestId }, key);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  await S.listener.setListenerFolders(r.data.binding.id, ["/", "inbox/"]);
  await S.runner.runGuardSweep(Date.now());
  return r.data.binding.id as string;
}
const cardsIn = (channelId: string, since = 0) =>
  fake.posted.slice(since).filter((p) => p.conversation.split(";")[0] === channelId && adaptiveCardOf(p.activity));
const noticesIn = (channelId: string, since = 0) =>
  fake.posted
    .slice(since)
    .filter((p) => p.conversation.split(";")[0] === channelId && !adaptiveCardOf(p.activity))
    .map((p) => String(p.activity.text ?? ""));

/** Drive one window through the judge; returns the proposal row and the one card it posted. */
async function makeProposal(ref: ChannelRef, bindingId: string, who: TeamsPerson = T.priya, text = "We move to annual billing on 1 March, agreed by everyone here") {
  const since = fake.posted.length;
  modelImpl = propose();
  const msgId = await say(ref, who, `${text} ${rnd()}`);
  await tick();
  modelImpl = () => submit(noop());
  const p = await one("SELECT * FROM surface_proposals WHERE binding_id = ? ORDER BY created_at DESC LIMIT 1", [bindingId]);
  const cards = cardsIn(ref.channelId, since);
  return { p, card: cards[cards.length - 1] as PostedActivity | undefined, cards, msgId };
}

/** Post an Action.Execute invoke; returns the HTTP status and the invoke response body. */
async function invoke(card: PostedActivity, who: TeamsPerson, action: { verb: string; data?: Record<string, unknown> }, ref: ChannelRef = PRICING) {
  const res = await postActivity(app, fake, installId, cardAction(card, who, action, ref));
  const body = await res.json().catch(() => null);
  await S.work.waitForSurfacesWork();
  return { status: res.status, body };
}
/** What the person sees after an invoke: the card's text, or the message text. */
const shown = (body: any) => {
  const card = adaptiveCardOf(body);
  return card ? cardText(card) : typeof body?.value === "string" ? body.value : JSON.stringify(body ?? {});
};
/**
 * The card as a reviewer sees it. Teams shows `refresh.userIds` a user-specific
 * card through a refresh invoke; if the posted card already carries the
 * actions, that card is it.
 */
async function reviewerCard(card: PostedActivity, who: TeamsPerson, ref: ChannelRef = PRICING) {
  const base = adaptiveCardOf(card.activity);
  if (executeAction(base, /^Approve/)) return base;
  const refresh = base?.refresh?.action;
  expect(refresh, "the card has neither actions nor a refresh action").toBeTruthy();
  const r = await invoke(card, who, { verb: String(refresh.verb ?? "refresh"), data: refresh.data ?? {} }, ref);
  expect(r.status).toBe(200);
  return adaptiveCardOf(r.body);
}
/** Submit an Action.Execute from a card, Teams-style: action.data merged with the card's inputs. */
async function submitFrom(card: PostedActivity, cardJson: any, who: TeamsPerson, title: RegExp, inputs: Record<string, unknown> = {}, ref: ChannelRef = PRICING) {
  const a = executeAction(cardJson, title);
  expect(a, `no Action.Execute titled ${title} in: ${cardText(cardJson)}`).toBeTruthy();
  const defaults: Record<string, unknown> = {};
  for (const n of walkCard(cardJson)) {
    if (typeof n.type === "string" && n.type.startsWith("Input.") && n.id) {
      defaults[n.id] = n.value ?? (Array.isArray(n.choices) && n.choices.length ? n.choices[0].value : "");
    }
  }
  return invoke(card, who, { verb: a!.verb, data: { ...a!.data, ...defaults, ...inputs } }, ref);
}
const updatesOf = (card: PostedActivity) => fake.updated.filter((u) => u.activityId === card.activityId);

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.FEATURE_SURFACES_TEAMS = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = BASE;
  process.env.METACOGNITION_STARTS_PER_HOUR = "10000";
  vi.stubGlobal("fetch", fake.fetch);
  env = setupTestEnv();
  app = await createTestApp("key", APP_OPTS);
  root = await registerUser(app, "root@surf.test", "Root Admin");
  await resetAuthRateLimit();
  priya = await registerUser(app, "priya@surf.test", "Priya");
  await resetAuthRateLimit();
  alex = await registerUser(app, "alex@surf.test", "Alex");
  await resetAuthRateLimit();
  bob = await registerUser(app, "bob@surf.test", "Bob");
  await resetAuthRateLimit();
  carol = await registerUser(app, "carol@surf.test", "Carol");
  await resetAuthRateLimit();

  S = await loadServices();

  ATLAS = (await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, priya.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${ATLAS}/collaborators`, { email: alex.email, permission: "write" }, priya.apiKey);
  await jsonRequest(app, "POST", `/nests/${ATLAS}/collaborators`, { email: bob.email, permission: "read" }, priya.apiKey);
  const st = await jsonRequest(app, "POST", `/nests/${ATLAS}/stewards`, { scope: "nest", users: [{ email: alex.email, role: "reviewer" }] }, priya.apiKey);
  expect(st.status).toBe(201);
  await settleSeals();

  T = {
    root: addPerson("aad-root", "Root", root.email),
    priya: addPerson("aad-priya", "Priya", priya.email),
    alex: addPerson("aad-alex", "Alex", alex.email),
    bob: addPerson("aad-bob", "Bob", bob.email),
    dan: addPerson("aad-dan", "Dan", "dan@elsewhere.test"),
    guest: addPerson("aad-guest", "Gus Guest", "gus@partner.test", { userRole: "guest" }),
    stranger: addPerson("aad-stranger", "Stranger", "s@other.test", { tenantId: OTHER_TENANT }),
  };
  ops = makeTeam("Operations", ["aad-priya", "aad-alex", "aad-bob"]);
  PRICING = ops.standard;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  vi.doUnmock("../src/metacognition/model.js");
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "FEATURE_SURFACES_TEAMS", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL", "METACOGNITION_STARTS_PER_HOUR"])
    delete process.env[k];
  await env?.cleanup();
});

beforeEach(async () => {
  if (!S || !installId) return;
  // Card budgets are per day; every test starts with a fresh day's budget.
  await db().run("DELETE FROM surface_reviewer_usage");
  await db().run("DELETE FROM surface_conversation_usage");
  await db().run("DELETE FROM surface_ask_counts");
});

// ═══ Connect: install, claim, request checks ══════════════════════════════════

describe("connect", () => {
  it("AC-TMS-03: an admin's claim code sent to the bot in 1:1 binds the tenant and links the admin's aadObjectId explicitly", async () => {
    const created = await jsonRequest(app, "POST", "/surfaces/teams/installs", { home_nest_id: ATLAS }, root.apiKey);
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    installId = created.data.install_id;
    expect(created.data.messaging_endpoint ?? `${BASE}${messagesPath(installId)}`).toBe(`${BASE}${messagesPath(installId)}`);
    const cred = await jsonRequest(app, "PUT", `/surfaces/teams/installs/${installId}/credentials`, { app_id: APP_ID, app_password: APP_PASSWORD, tenant_id: TENANT }, root.apiKey);
    expect(cred.status).toBe(200);
    expect(JSON.stringify(cred.data)).not.toContain(APP_PASSWORD);
    // Server admins only.
    expect((await jsonRequest(app, "POST", "/surfaces/teams/installs", { home_nest_id: ATLAS }, priya.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "POST", `/surfaces/teams/installs/${installId}/claim`, {}, priya.apiKey)).status).toBe(403);

    const claim = await jsonRequest(app, "POST", `/surfaces/teams/installs/${installId}/claim`, {}, root.apiKey);
    expect(claim.status).toBe(201);
    const code = String(claim.data.code);
    expect(code.length).toBeGreaterThanOrEqual(6);
    expect(Date.parse(claim.data.expires_at) - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 5_000);

    expect((await deliver(personalMessage(T.root, code))).status).toBe(200);
    const inst = await one("SELECT * FROM surface_installs WHERE id = ?", [installId]);
    expect(inst).toMatchObject({ surface: "teams", status: "active", tenant_key: TENANT });
    const link = await one("SELECT * FROM surface_identity_links WHERE install_id = ? AND surface_user_id = 'aad-root' AND status = 'active'", [installId]);
    expect(link).toMatchObject({ community_user_id: root.userId, method: "explicit" });
    // The bot replied in the 1:1, and the secret never left the server except to the token endpoint.
    expect(fake.posted.some((p) => p.conversation.startsWith("a:1on1-") || p.conversation.includes("aad-root"))).toBe(true);
    expect(JSON.stringify(fake.posted)).not.toContain(APP_PASSWORD);

    // The team adds the app; the people in the seed are linked.
    expect((await deliver(installationUpdate(ops.team, "add", T.priya))).status).toBe(200);
    for (const [aad, u] of [["aad-priya", priya], ["aad-alex", alex], ["aad-bob", bob], ["aad-carol", carol]] as const) {
      await S.identity.linkExplicit({ installId, surfaceUserId: aad, communityUserId: u.userId });
    }
  });

  it("AC-TMS-03: a tenant already bound to another install is refused; a wrong code binds nothing", async () => {
    const other = await jsonRequest(app, "POST", "/surfaces/teams/installs", { home_nest_id: ATLAS }, root.apiKey);
    expect(other.status).toBe(201);
    const id2 = other.data.install_id as string;
    await jsonRequest(app, "PUT", `/surfaces/teams/installs/${id2}/credentials`, { app_id: APP_ID, app_password: APP_PASSWORD, tenant_id: TENANT }, root.apiKey);
    const claim = await jsonRequest(app, "POST", `/surfaces/teams/installs/${id2}/claim`, {}, root.apiKey);
    expect(claim.status).toBe(201);
    const wrong = await postActivity(app, fake, id2, personalMessage(T.root, "000000-not-the-code"));
    expect(wrong.status).toBe(200);
    expect((await one("SELECT status FROM surface_installs WHERE id = ?", [id2])).status).not.toBe("active");
    const r = await postActivity(app, fake, id2, personalMessage(T.root, String(claim.data.code)));
    await S.work.waitForSurfacesWork();
    expect(r.status).toBeLessThan(500);
    expect((await one("SELECT status FROM surface_installs WHERE id = ?", [id2])).status).not.toBe("active");
    expect((await one("SELECT status FROM surface_installs WHERE id = ?", [installId])).status).toBe("active");
  });

  it("AC-TMS-01: a bad Bot Framework token → 401 and nothing processed (issuer, audience, signature, unendorsed key, serviceUrl mismatch or not allowlisted, expired, missing)", async () => {
    // Bind Pricing first so a processed message would show up in the buffer.
    bindingPricing = await bind(PRICING, ATLAS, priya.apiKey);
    const msg = () => channelMessage(PRICING, T.priya, "a message that must never be processed by Nest");
    const seenBefore = (await all("SELECT * FROM surface_events_seen")).length;
    const rowsBefore = (await bufferRows(bindingPricing)).length;
    const bad: Array<[string, string | null, Record<string, any>?]> = [
      ["wrong issuer", fake.jwt({ iss: "https://sts.windows.net/evil/" })],
      ["wrong audience", fake.jwt({ aud: "another-bot" })],
      ["unknown signing key", fake.jwt({}, { key: "unknown" })],
      ["key not endorsed for msteams", fake.jwt({}, { key: "unendorsed" })],
      ["expired", fake.jwt({ exp: Math.floor(Date.now() / 1000) - 600, nbf: Math.floor(Date.now() / 1000) - 7200 })],
      ["serviceUrl claim mismatch", fake.jwt({ serviceurl: "https://smba.trafficmanager.net/emea/" })],
      ["no token", null],
      ["alg none", fake.jwt({}, { header: { alg: "none" } })],
    ];
    for (const [why, token] of bad) {
      const r = await postActivity(app, fake, installId, msg(), token);
      expect(r.status, why).toBe(401);
    }
    // serviceUrl not on the allowlist, even when the claim matches it.
    const evil = channelMessage(PRICING, T.priya, "a message from a forged service url", { serviceUrl: "https://evil.example/" });
    expect((await postActivity(app, fake, installId, evil, fake.jwt({ serviceurl: "https://evil.example/" }))).status).toBe(401);
    await S.work.waitForSurfacesWork();
    expect((await all("SELECT * FROM surface_events_seen")).length).toBe(seenBefore);
    expect((await bufferRows(bindingPricing)).length).toBe(rowsBefore);
    expect(fake.calls.some((c) => c.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("AC-TMS-02: a valid token whose channelData.tenant.id is not the bound tenant → 403 and nothing processed", async () => {
    const rowsBefore = (await bufferRows(bindingPricing)).length;
    const r = await postActivity(app, fake, installId, channelMessage(PRICING, T.priya, "a message claiming to come from another tenant", { tenant: OTHER_TENANT }));
    expect(r.status).toBe(403);
    await S.work.waitForSurfacesWork();
    expect((await bufferRows(bindingPricing)).length).toBe(rowsBefore);
  });

  it("AC-TMS-06: binding a private channel is refused with members_known = false", async () => {
    const r = await jsonRequest(app, "POST", "/surfaces/bindings", { install_id: installId, conversation_id: ops.priv.channelId, nest_id: ATLAS }, priya.apiKey);
    expect(r.status).toBe(409);
    expect(r.data.guard?.members_known).toBe(false);
    expect(await one("SELECT 1 AS x FROM surface_bindings WHERE conversation_id = ? AND status <> 'removed'", [ops.priv.channelId])).toBeFalsy();
  });

  it("AC-TMS-16: the app manifest declares the bot, RSC ChannelMessage.Read.Group, the personal tab under PUBLIC_BASE_URL and SSO webApplicationInfo", async () => {
    const r = await jsonRequest(app, "GET", `/surfaces/teams/installs/${installId}/manifest`, undefined, root.apiKey);
    expect(r.status).toBe(200);
    const m = r.data.manifest ?? r.data;
    expect(m.bots?.[0]?.botId).toBe(APP_ID);
    const rsc = (m.authorization?.permissions?.resourceSpecific ?? []).map((p: any) => p.name);
    expect(rsc).toContain("ChannelMessage.Read.Group");
    const tab = (m.staticTabs ?? []).find((t: any) => (t.scopes ?? []).includes("personal"));
    expect(String(tab?.contentUrl ?? "")).toMatch(new RegExp(`^${BASE.replace(/\./g, "\\.")}/`));
    expect(m.webApplicationInfo?.id).toBe(APP_ID);
    expect(JSON.stringify(r.data)).not.toContain(APP_PASSWORD);
    expect((await jsonRequest(app, "GET", `/surfaces/teams/installs/${installId}/manifest`, undefined, bob.apiKey)).status).toBe(403);
  });
});

// ═══ Listening ════════════════════════════════════════════════════════════════

describe("listening (the seed: Pricing → Atlas)", () => {
  it("EX-12: new messages only — connecting the channel reads no past messages", async () => {
    // Decision 2026-12-22: no history fetch on connect (same as Slack).
    const history = fake.graphMessageReads.filter((u) => /\/messages(\?|$)/.test(u));
    expect(history).toEqual([]);
    expect(fake.calls.filter((c) => /\/messages(\?|$|\/)/.test(c.url) && c.url.startsWith("https://graph.microsoft.com"))).toEqual([]);
    expect((await one("SELECT status, capture_ok FROM surface_bindings WHERE id = ?", [bindingPricing]))).toMatchObject({ status: "active", capture_ok: 1 });
  });

  it("EX-1: messages in Pricing reach Nest with no @mention", async () => {
    const before = (await bufferRows(bindingPricing)).length;
    await say(PRICING, T.priya, "I think we should look again at how we bill the larger accounts");
    await say(PRICING, T.alex, "Agreed, monthly invoices are creating a lot of work for finance");
    const rows = await bufferRows(bindingPricing);
    expect(rows.length).toBe(before + 2);
    expect(rows.map((r) => r.author_surface_user_id)).toEqual(expect.arrayContaining(["aad-priya", "aad-alex"]));
    // Stored encrypted, never as plain text.
    expect(JSON.stringify(rows)).not.toMatch(/monthly invoices/);
  });

  it("EX-2: greetings and small talk post no card; the ledger records why", async () => {
    await tick(21); // close what EX-1 left open
    modelImpl = () => submit(noop("chatter"));
    const since = fake.posted.length;
    const shortBefore = await counter("drop_too_short", bindingPricing);
    await say(PRICING, T.bob, "hi");
    await say(PRICING, T.priya, "morning all! how was everyone's weekend, any fun plans for the holidays coming up?");
    expect(await counter("drop_too_short", bindingPricing)).toBe(shortBefore + 1);
    const judged = await tick(21);
    expect(judged.length).toBeGreaterThanOrEqual(1);
    const w = await one("SELECT * FROM surface_windows WHERE id = ?", [judged[judged.length - 1]]);
    expect(w).toMatchObject({ verdict: "no_op", reason_code: "chatter" });
    expect(cardsIn(PRICING.channelId, since)).toHaveLength(0);
    expect(fake.posted.slice(since).filter((p) => p.conversation.split(";")[0] === PRICING.channelId)).toHaveLength(0);
  });

  let ex3: Awaited<ReturnType<typeof makeProposal>>;
  it("EX-3: an agreed decision → one card in that thread, with the suggested title, summary and folder", async () => {
    ex3 = await makeProposal(PRICING, bindingPricing);
    expect(ex3.p?.state).toBe("posted");
    expect(ex3.cards).toHaveLength(1);
    const card = ex3.card!;
    expect(card.threadRoot).toBe(ex3.msgId);
    const att = (card.activity.attachments ?? []).find((a: any) => a.contentType === ADAPTIVE);
    expect(att).toBeTruthy();
    const [item] = await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [ex3.p.id]);
    const text = cardText(att.content);
    expect(text).toContain(item.title);
    expect(text).toMatch(/inbox\//);
    expect(text).toMatch(/Atlas/);
    expect(text).toMatch(/The team moves to annual billing on 1 March/);
    expect(JSON.parse(ex3.p.card_ref)).toMatchObject({ surface: "teams" });
  });

  it("AC-TMS-07: the card uses Action.Execute Approve / Edit / Reject for in-channel reviewers (refresh.userIds ≤ 60); others read who can approve", async () => {
    expect(ex3?.card, "EX-3 posted no card").toBeTruthy();
    const base = adaptiveCardOf(ex3.card!.activity);
    const ids: string[] = base.refresh?.userIds ?? [];
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(60);
    expect(ids).toContain(T.alex.id);
    expect(ids).not.toContain(T.bob.id);
    expect(cardText(base)).toMatch(/Alex.*can approve this/);
    const mine = await reviewerCard(ex3.card!, T.alex);
    for (const t of [/^Approve/, /^Edit/, /^Reject/]) expect(executeAction(mine, t), String(t)).toBeTruthy();
  });

  it("EX-5 (denied): a member who is not a reviewer clicks Approve → nothing is published; they see who can approve", async () => {
    expect(ex3?.card, "EX-3 posted no card").toBeTruthy();
    const mine = await reviewerCard(ex3.card!, T.alex);
    const approve = executeAction(mine, /^Approve/)!;
    const [it0] = await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [ex3.p.id]);
    const r = await invoke(ex3.card!, T.bob, { verb: approve.verb, data: approve.data });
    expect(r.status).toBe(200);
    expect(shown(r.body)).toMatch(/Alex/);
    expect(shown(r.body)).toMatch(/review|approve/i);
    expect((await one("SELECT state FROM surface_proposal_items WHERE id = ?", [it0.id])).state).toBe("pending");
    expect((await one("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ? ORDER BY requested_at DESC LIMIT 1", [ATLAS, it0.node_id])).status).toBe("pending");
    expect(await all("SELECT * FROM surface_commits WHERE proposal_item_id = ?", [it0.id])).toHaveLength(0);
    expect(updatesOf(ex3.card!).filter((u) => /Approved by/.test(cardText(adaptiveCardOf(u.activity))))).toHaveLength(0);
  });

  it("EX-4 / AC-TMS-10: Alex clicks Approve → published as Alex; the invoke is answered at once; the card shows 'Approved by Alex' and the version", async () => {
    expect(ex3?.card, "EX-3 posted no card").toBeTruthy();
    const mine = await reviewerCard(ex3.card!, T.alex);
    const approve = executeAction(mine, /^Approve/)!;
    const [it0] = await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [ex3.p.id]);
    const t0 = Date.now();
    const r = await invoke(ex3.card!, T.alex, { verb: approve.verb, data: approve.data });
    expect(r.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(r.body?.statusCode).toBe(200);
    expect(r.body?.type).toBe(ADAPTIVE);
    const rr = await one("SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? ORDER BY requested_at DESC LIMIT 1", [ATLAS, it0.node_id]);
    expect(rr.status).toBe("approved");
    expect(rr.resolved_by).toBe(alex.email);
    const c = await one("SELECT * FROM surface_commits WHERE proposal_item_id = ?", [it0.id]);
    expect(c).toMatchObject({ surface: "teams", install_id: installId, surface_user_id: "aad-alex", conversation_id: PRICING.channelId, approved_by_user_id: alex.userId });
    const upd = updatesOf(ex3.card!);
    expect(upd.length).toBeGreaterThanOrEqual(1);
    expect(cardText(adaptiveCardOf(upd[upd.length - 1].activity))).toMatch(/Approved by Alex.*v\d+/s);
    // Updated in place: no new card for the same proposal.
    expect(cardsIn(PRICING.channelId).filter((p) => p.activityId === ex3.card!.activityId)).toHaveLength(1);
  });

  it("EX-4 (edit): Alex edits on the card → approved as Alex with the edited title, marked edited", async () => {
    const { p, card } = await makeProposal(PRICING, bindingPricing);
    const mine = await reviewerCard(card!, T.alex);
    const opened = await submitFrom(card!, mine, T.alex, /^Edit/);
    expect(opened.status).toBe(200);
    const form = adaptiveCardOf(opened.body);
    expect(form, shown(opened.body)).toBeTruthy();
    const titleInput = walkCard(form).find((n) => n.type === "Input.Text" && /title/i.test(`${n.id} ${n.label ?? ""}`));
    expect(titleInput).toBeTruthy();
    const edited = `Annual billing for all plans from 1 March ${rnd()}`;
    const saved = await submitFrom(card!, form, T.alex, /save|approve/i, { [titleInput.id]: edited });
    expect(saved.status).toBe(200);
    const [it0] = await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [p.id]);
    expect(it0.state).toBe("approved");
    const rr = await one("SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? ORDER BY requested_at DESC LIMIT 1", [ATLAS, it0.node_id]);
    expect(rr).toMatchObject({ status: "approved", resolved_by: alex.email });
    const node = await jsonRequest(app, "GET", `/nests/${ATLAS}/nodes/${it0.node_id}`, undefined, priya.apiKey);
    expect(JSON.stringify(node.data)).toContain(edited);
    const upd = updatesOf(card!);
    expect(cardText(adaptiveCardOf(upd[upd.length - 1].activity))).toMatch(/edited by Alex/i);
  });

  it("EX-4 (reject): Alex rejects with a reason → nothing published, the card shows the rejection", async () => {
    const { p, card } = await makeProposal(PRICING, bindingPricing);
    const mine = await reviewerCard(card!, T.alex);
    const step = await submitFrom(card!, mine, T.alex, /^Reject/);
    expect(step.status).toBe(200);
    const reasons = adaptiveCardOf(step.body);
    expect(reasons, shown(step.body)).toBeTruthy();
    expect(cardText(reasons)).toMatch(/wrong|not needed|duplicate|reason/i);
    const done = await submitFrom(card!, reasons, T.alex, /reject|confirm|submit/i);
    expect(done.status).toBe(200);
    const [it0] = await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [p.id]);
    // Slack parity (test/surfaces-s2b.test.ts AC-CMT-09): rejected as Alex with the chosen reason,
    // title and summary purged.
    expect(it0).toMatchObject({ state: "rejected", title: null, summary: null });
    expect(it0.decided_by_user_id).toBe(alex.userId);
    expect(typeof it0.reason).toBe("string");
    expect(it0.reason.length).toBeGreaterThan(0);
    // A card reject deletes the draft, which purges its review rows; when a row is still
    // there it must say rejected by Alex.
    const rr = await one("SELECT status, resolved_by FROM review_requests WHERE id = ?", [it0.review_id]);
    if (rr) expect(rr).toMatchObject({ status: "rejected", resolved_by: alex.email });
    // The draft is gone.
    expect((await jsonRequest(app, "GET", `/nests/${ATLAS}/nodes/${it0.node_id}`, undefined, priya.apiKey)).status).toBeGreaterThanOrEqual(400);
    const upd = updatesOf(card!);
    expect(cardText(adaptiveCardOf(upd[upd.length - 1].activity))).toMatch(/Rejected by Alex|Not saved/);
  });

  it("EX-6: someone mentions Nest in a thread and asks it to save the thread → Nest reads that thread and posts one card there", async () => {
    await tick(21);
    modelImpl = () => submit(noop());
    const root = await say(PRICING, T.priya, "Thread: which payment processor do we use for the annual plans?");
    await say(PRICING, T.alex, "Finance prefers the processor we already use for invoices", { root });
    await say(PRICING, T.bob, "Fine by me, as long as refunds work the same way", { root });
    const since = fake.posted.length;
    modelImpl = propose({ title: `Processor for annual plans ${rnd()} kept` });
    await say(PRICING, T.priya, "remember this", { root, mentionBot: true });
    await tick(0);
    modelImpl = () => submit(noop());
    const fw = await one("SELECT * FROM surface_windows WHERE binding_id = ? AND forced = 1 ORDER BY created_at DESC LIMIT 1", [bindingPricing]);
    expect(fw).toBeTruthy();
    expect(fw.message_count).toBeGreaterThanOrEqual(3);
    const cards = cardsIn(PRICING.channelId, since);
    expect(cards).toHaveLength(1);
    expect(cards[0].threadRoot).toBe(root);
  });

  it("EX-9: a member sends Nest the opt-out command → their messages are dropped from then on", async () => {
    await say(PRICING, T.bob, "Bob says something that would be worth noting here");
    expect((await bufferRows(bindingPricing)).some((r) => r.author_surface_user_id === "aad-bob")).toBe(true);
    await say(PRICING, T.bob, "skip me", { mentionBot: true });
    expect(await one("SELECT * FROM surface_optouts WHERE install_id = ? AND surface_user_id = 'aad-bob'", [installId])).toBeTruthy();
    expect((await bufferRows(bindingPricing)).some((r) => r.author_surface_user_id === "aad-bob")).toBe(false);
    const before = await counter("drop_opted_out", bindingPricing);
    await say(PRICING, T.bob, "Bob says another thing that should now be ignored");
    expect((await bufferRows(bindingPricing)).some((r) => r.author_surface_user_id === "aad-bob")).toBe(false);
    expect(await counter("drop_opted_out", bindingPricing)).toBeGreaterThan(before);
  });

  /** Teams `messageUpdate` (editMessage) / `messageDelete` (softDeleteMessage) for a channel message. */
  const changed = (ref: ChannelRef, who: TeamsPerson, id: string, kind: "edit" | "delete", text = "") => {
    const base = channelMessage(ref, who, text, { id, type: kind === "edit" ? "messageUpdate" : "messageDelete" });
    return { ...base, channelData: { ...base.channelData, eventType: kind === "edit" ? "editMessage" : "softDeleteMessage" } };
  };
  const plainRows = async (bindingId: string) =>
    (await bufferRows(bindingId)).map((r) => ({ id: r.surface_message_id as string, text: S.crypto.decryptText(r.text_enc, r.nonce) }));

  it("edits (Slack parity, AC-GAT-08): a message edited twice → the buffer holds the latest text; text an edit removed is gone; an edit that fails the gate deletes the row", async () => {
    await tick(21);
    const id = await say(PRICING, T.alex, "Original: the discount for annual plans is twenty percent, secret-term-alpha");
    const before = (await plainRows(bindingPricing)).length;
    expect((await plainRows(bindingPricing)).filter((r) => /secret-term-alpha/.test(r.text))).toHaveLength(1);
    expect((await deliver(changed(PRICING, T.alex, id, "edit", "First edit: the discount for annual plans is fifteen percent, term-beta"))).status).toBe(200);
    expect((await deliver(changed(PRICING, T.alex, id, "edit", "Second edit: the discount for annual plans is ten percent"))).status).toBe(200);
    const rows = await plainRows(bindingPricing);
    // Replaced in place: still one row for the message, holding the latest text.
    expect(rows.length).toBe(before);
    expect(rows.filter((r) => /Second edit: the discount for annual plans is ten percent/.test(r.text))).toHaveLength(1);
    // Privacy: what the edits removed is in no buffer row.
    for (const r of rows) expect(r.text).not.toMatch(/secret-term-alpha|term-beta/);
    // An edit down to something the gate drops removes the row.
    await deliver(changed(PRICING, T.alex, id, "edit", "ok"));
    const after = await plainRows(bindingPricing);
    expect(after.length).toBe(before - 1);
    expect(after.some((r) => /discount for annual plans/.test(r.text))).toBe(false);
  });

  it("deletes (Slack parity, AC-GAT-07): a deleted message is removed from the buffer and never judged", async () => {
    await tick(21);
    const marker = `deleted-marker-${rnd()}`;
    const id = await say(PRICING, T.priya, `We agreed to drop the legacy plan next month ${marker}`);
    expect((await plainRows(bindingPricing)).some((r) => r.text.includes(marker))).toBe(true);
    expect((await deliver(changed(PRICING, T.priya, id, "delete"))).status).toBe(200);
    expect((await plainRows(bindingPricing)).some((r) => r.text.includes(marker))).toBe(false);
    const from = modelCalls.length;
    modelImpl = propose();
    await tick(21);
    modelImpl = () => submit(noop());
    expect(modelCalls.slice(from).some((req) => JSON.stringify(req).includes(marker))).toBe(false);
  });

  it("EX-10 (error): the server restarts while a conversation is open → it is judged, or closed in the ledger with the reason", async () => {
    await tick(21);
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const root = await say(PRICING, T.priya, "We agreed the renewal reminder goes out 30 days before the term ends");
    const w = await one("SELECT id FROM surface_windows WHERE binding_id = ? AND thread_key = ?", [bindingPricing, root]);
    const id = (w ?? (await one("SELECT id FROM surface_windows WHERE binding_id = ? ORDER BY created_at DESC LIMIT 1", [bindingPricing]))).id as string;
    // As a restart leaves it: claimed, and nobody working on it.
    await db().run("UPDATE surface_windows SET status = 'judging', verdict = NULL, reason_code = NULL, claim_token = 'tok', updated_at = ? WHERE id = ?", [ago(16), id]);
    modelImpl = propose({ title: `Renewal reminder ${rnd()} 30 days ahead` });
    await tick(0);
    await tick(0);
    modelImpl = () => submit(noop());
    const after = await one("SELECT * FROM surface_windows WHERE id = ?", [id]);
    expect(after.status).toBe("judged");
    expect(after.verdict).toBeTruthy();
    expect(after.reason_code).toBeTruthy();
  });
});

// ═══ Guard refusals: who may see what ════════════════════════════════════════

describe("guard", () => {
  it("EX-8 (denied) / AC-TMS-05: a guest's message is dropped as external_or_guest, the channel's surface_ok is false, and no nest text is posted", async () => {
    const field = makeTeam("Field", ["aad-priya", "aad-alex", "aad-bob", "aad-guest"]);
    await deliver(installationUpdate(field.team, "add", T.priya));
    const b = await bind(field.standard, ATLAS, priya.apiKey);
    expect((await one("SELECT surface_ok FROM surface_bindings WHERE id = ?", [b])).surface_ok).toBe(0);
    const since = fake.posted.length;
    const before = await counter("drop_external_or_guest", b);
    await say(field.standard, T.guest, "As a guest I think annual billing is a great idea for us");
    expect(await counter("drop_external_or_guest", b)).toBe(before + 1);
    expect((await bufferRows(b)).some((r) => r.author_surface_user_id === "aad-guest")).toBe(false);
    // A person from another tenant is dropped the same way.
    await say(field.standard, T.stranger, "I am from another tenant and should not be read at all");
    expect(await counter("drop_external_or_guest", b)).toBe(before + 2);
    // Nothing from the nest went into the channel.
    const out = JSON.stringify(fake.posted.slice(since).filter((p) => p.conversation.split(";")[0] === field.standard.channelId));
    expect(out).not.toMatch(/Atlas|annual billing/i);
  });

  it("EX-7 (denied): a person who can't read Atlas joins the team → the channel is told there; cards hide nest text (Slack parity)", async () => {
    const north = makeTeam("North", ["aad-priya", "aad-alex", "aad-bob"]);
    await deliver(installationUpdate(north.team, "add", T.priya));
    const b = await bind(north.standard, ATLAS, priya.apiKey);
    const since = fake.posted.length;
    north.team.roster.push("aad-dan");
    expect((await deliver(teamMemberUpdate(north.team, "added", [{ id: T.dan.id, aadObjectId: T.dan.aadObjectId }]))).status).toBe(200);
    await S.runner.runGuardSweep(Date.now());
    const row = await one("SELECT status, surface_ok FROM surface_bindings WHERE id = ?", [b]);
    expect(row.surface_ok).toBe(0);
    const told = noticesIn(north.standard.channelId, since);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/can't read the nest/);
    expect(told[0]).not.toMatch(/Dan/);
  });

  it("EX-7 (denied): a nest reader who isn't in the channel → Nest pauses the channel, says so there, and the next message is not judged", async () => {
    const harbor = (await jsonRequest(app, "POST", "/nests", { name: "Harbor" }, priya.apiKey)).data.nest.id as string;
    const south = makeTeam("South", ["aad-priya", "aad-alex"]);
    await deliver(installationUpdate(south.team, "add", T.priya));
    const b = await bind(south.standard, harbor, priya.apiKey);
    const since = fake.posted.length;
    await jsonRequest(app, "POST", `/nests/${harbor}/collaborators`, { email: carol.email, permission: "read" }, priya.apiKey);
    await S.runner.runGuardSweep(Date.now());
    expect((await one("SELECT status FROM surface_bindings WHERE id = ?", [b])).status).toBe("paused_guard");
    const told = noticesIn(south.standard.channelId, since);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/Nest paused saving notes from this channel/);
    expect(told[0]).not.toMatch(/carol/i);
    const calls = modelCalls.length;
    await say(south.standard, T.priya, "We agreed the harbor fees change next quarter for everyone");
    expect(await bufferRows(b)).toHaveLength(0);
    await tick(21);
    expect(modelCalls.length).toBe(calls);
  });
});

// ═══ Removal and the feature flag ═════════════════════════════════════════════

describe("removal and flag", () => {
  it("EX-11 / AC-TMS-15: an owner removes the Nest app from the team → listening stops, stored messages are purged, open cards are withdrawn", async () => {
    const west = makeTeam("West", ["aad-priya", "aad-alex", "aad-bob"]);
    await deliver(installationUpdate(west.team, "add", T.priya));
    const b = await bind(west.standard, ATLAS, priya.apiKey);
    const { p } = await makeProposal(west.standard, b);
    expect(p?.state).toBe("posted");
    await say(west.standard, T.alex, "A message buffered right before the app is removed from the team");
    expect((await bufferRows(b)).length).toBeGreaterThan(0);
    const res = await deliver(installationUpdate(west.team, "remove", T.priya));
    expect(res.status).toBe(200);
    expect((await one("SELECT status FROM surface_bindings WHERE id = ?", [b])).status).toBe("removed");
    expect(await bufferRows(b)).toHaveLength(0);
    for (const it0 of await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [p.id])) {
      expect(it0.state).toBe("withdrawn");
      expect(it0.title).toBeNull();
    }
    // Listening stopped: a late message is not buffered.
    await say(west.standard, T.alex, "A late message after the app was removed from this team");
    expect(await bufferRows(b)).toHaveLength(0);
    // Other teams keep listening.
    expect((await one("SELECT status FROM surface_bindings WHERE id = ?", [bindingPricing])).status).toBe("active");
  });

  it("AC-TMS-15: the bot removed by a teamMemberRemoved event is treated the same way", async () => {
    const east = makeTeam("East", ["aad-priya", "aad-alex", "aad-bob"]);
    await deliver(installationUpdate(east.team, "add", T.priya));
    const b = await bind(east.standard, ATLAS, priya.apiKey);
    await say(east.standard, T.alex, "A message buffered before the bot is removed from the team");
    await deliver(teamMemberUpdate(east.team, "removed", [{ id: BOT_ID }]));
    expect((await one("SELECT status FROM surface_bindings WHERE id = ?", [b])).status).toBe("removed");
    expect(await bufferRows(b)).toHaveLength(0);
  });

  it("EX-13 (off): FEATURE_SURFACES_TEAMS off → Control room shows no Teams card and the Teams endpoint processes nothing", async () => {
    process.env.FEATURE_SURFACES_TEAMS = "false";
    try {
      const status = await jsonRequest(app, "GET", "/surfaces/status", undefined, root.apiKey);
      expect(status.status).toBe(200);
      expect(status.data.teams_enabled).toBe(false);
      const seen = (await all("SELECT * FROM surface_events_seen")).length;
      const rows = (await bufferRows(bindingPricing)).length;
      const r = await postActivity(app, fake, installId, channelMessage(PRICING, T.priya, "a message while Teams is switched off entirely"));
      expect(r.status).toBe(404);
      expect((await jsonRequest(app, "POST", "/surfaces/teams/installs", { home_nest_id: ATLAS }, root.apiKey)).status).toBe(404);
      await S.work.waitForSurfacesWork();
      expect((await all("SELECT * FROM surface_events_seen")).length).toBe(seen);
      expect((await bufferRows(bindingPricing)).length).toBe(rows);
    } finally {
      process.env.FEATURE_SURFACES_TEAMS = "true";
    }
    const on = await jsonRequest(app, "GET", "/surfaces/status", undefined, root.apiKey);
    expect(on.data.teams_enabled).toBe(true);
  });

  it("AC-TMS-01/02 (outbound): every call went to a Microsoft endpoint the fake serves, with a single-tenant bot token", () => {
    expect(fake.netCalls).toEqual([]);
    // The bot authenticated its outbound calls with the single-tenant token endpoint.
    expect(fake.tokens.length).toBeGreaterThan(0);
    expect(fake.tokens.every((t) => t.tenant === TENANT && t.client_id === APP_ID)).toBe(true);
  });
});

// ═══ Card retry and restart ═══════════════════════════════════════════════════

describe("card retry and restart", () => {
  it("a retried postProposal for the same proposal posts no second card; after a restart a click still gets the refreshed card", async () => {
    const { p, card } = await makeProposal(PRICING, bindingPricing);
    expect(card, "no card posted").toBeTruthy();
    const [item] = await all("SELECT * FROM surface_proposal_items WHERE proposal_id = ?", [p.id]);
    const binding = { id: bindingPricing, install_id: installId, conversation_id: PRICING.channelId, nest_id: ATLAS };
    const view = {
      proposal_id: p.id as string,
      kind: "single" as const,
      title: String(item.title ?? "t"),
      summary: String(item.summary ?? "s"),
      folder: String(item.target_folder ?? "inbox/"),
      nest_name: "Atlas",
      draft_url: `${BASE}/surfaces/drafts/${item.id}`,
      thread_ref: card!.threadRoot,
    };
    const ref = JSON.parse(p.card_ref);

    // A retry from another connector instance in the same process.
    const before = fake.posted.length;
    const c1 = (await import("../src/surfaces/adapters/teams/connector.js")).createTeamsConnector();
    expect(await c1.postProposal(binding, view)).toMatchObject({ surface: "teams", message_ref: ref.message_ref });

    // Restart: a fresh module graph on the same database; in-memory state is gone.
    app = await createTestApp("key", APP_OPTS);
    S = await loadServices();
    const c2 = (await import("../src/surfaces/adapters/teams/connector.js")).createTeamsConnector();
    expect(await c2.postProposal(binding, view)).toMatchObject({ surface: "teams", message_ref: ref.message_ref });
    expect(cardsIn(PRICING.channelId, before)).toHaveLength(0);

    // A click after the restart is answered with the refreshed card, not a bare "Done.".
    const mine = await reviewerCard(card!, T.alex);
    const approve = executeAction(mine, /^Approve/);
    expect(approve, cardText(mine)).toBeTruthy();
    const r = await invoke(card!, T.alex, { verb: approve!.verb, data: approve!.data });
    expect(r.status).toBe(200);
    expect(shown(r.body)).not.toMatch(/^\s*Done\.?\s*$/);
    const refreshed = adaptiveCardOf(r.body);
    expect(refreshed, shown(r.body)).toBeTruthy();
    expect(cardText(refreshed)).toMatch(/Approved by Alex/);
    expect((await one("SELECT state FROM surface_proposal_items WHERE id = ?", [item.id])).state).toBe("approved");
  });
});
