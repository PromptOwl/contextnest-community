/**
 * Slack scaling load test (po-1596, scaling approach section 7). Report only: it prints a
 * table and writes load-report.json, and never fails on a number.
 *
 *   npm run load:surfaces          (vitest.load.config.ts; not part of `vitest run`)
 *
 * In-process: the real app and services, a fake Slack Web API and a fake model, each
 * with a simulated delay. Slack's per-minute limits return 429 + Retry-After while a
 * scenario is measured (setup runs without them). Uses only functions that also exist
 * before PR #644, so the same file gives a baseline on older code.
 */
import { describe, it, beforeAll, afterAll, vi } from "vitest";
import { createHmac, randomBytes, randomUUID } from "crypto";
import { writeFileSync } from "fs";
import { monitorEventLoopDelay } from "perf_hooks";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "../helpers.js";

// ─── knobs ───────────────────────────────────────────────────────────────────
const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
const SLACK_MS = num("LOAD_SLACK_MS", 50); // one Slack Web API round trip
const STORAGE_MS = num("LOAD_STORAGE_MS", 20); // one storage read on a network mount
const MODEL_MS = num("LOAD_MODEL_MS", 2000); // one model turn
const BIG_CHANNEL = num("LOAD_BIG_CHANNEL", 2000);
const CHANNELS = num("LOAD_CHANNELS", 100);
const PER_CHANNEL = num("LOAD_PER_CHANNEL", 40);
const BUSY_WINDOWS = num("LOAD_BUSY_WINDOWS", 50);
const NEST_DOCS = num("LOAD_NEST_DOCS", 1000);
const ROUND_MS = num("LOAD_ROUND_MS", 30_000); // guard round interval (GUARD_TICK_MS)
const STEADY_PER_MIN = num("LOAD_STEADY_PER_MIN", 100); // scenario 5: Slack events a minute into one pod
const STEADY_MINUTES = num("LOAD_STEADY_MINUTES", 10);
const STEADY_CHANNELS = num("LOAD_STEADY_CHANNELS", 20);
/** Calls per minute per method (Slack tiers: Tier 4 ≈ 100+, Tier 3 ≈ 50+). */
const LIMITS: Record<string, number> = { "users.info": 100, "conversations.members": 100, "conversations.info": 50, "users.list": 20 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── report ──────────────────────────────────────────────────────────────────
const report: Record<string, Record<string, number | string>> = {};
const put = (scenario: string, key: string, value: number | string) => ((report[scenario] ??= {})[key] = value);

// ─── fake model: delay + concurrency count ───────────────────────────────────
const model = { inFlight: 0, peak: 0, calls: 0 };
function verdict(req: any) {
  const c = req.messages?.[0]?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b.text ?? "").join("") : "";
  const ids = [...text.matchAll(/<message_[0-9a-f]+ id="(m\d+)"/g)].map((m) => m[1]);
  return {
    content: [
      {
        type: "tool_use",
        id: `tu_${randomUUID().slice(0, 8)}`,
        name: "submit_window_verdict",
        input: {
          verdict: "propose",
          reason_code: "proposed",
          ask_signature: null,
          items: [
            {
              kind: "decision", op: "new", target_folder: "inbox/", target_node_id: null,
              title: `Load decision ${randomUUID().slice(0, 8)} for the team`,
              summary: "The team agreed on a change worth keeping.",
              body: "Decision: the team switches to the new approach from next quarter.",
              owner: null, due_date: null, evidence_message_ids: [ids[ids.length - 1] ?? "m1"],
              why: "An agreed decision", confidence: 0.9, sensitive: false, conflict: null,
            },
          ],
        },
      },
    ],
    stop_reason: "tool_use",
    usage: { input_tokens: 3000, output_tokens: 400 },
  };
}
beforeAll(() => {
  vi.doMock("../../src/metacognition/model.js", async () => {
    const actual = await vi.importActual<typeof import("../../src/metacognition/model.js")>("../../src/metacognition/model.js");
    return {
      ...actual,
      createTurn: async (params: any) => {
        model.calls++;
        model.peak = Math.max(model.peak, ++model.inFlight);
        try {
          await sleep(MODEL_MS);
          return verdict(params.request);
        } finally {
          model.inFlight--;
        }
      },
    };
  });
});

// ─── fake Slack Web API: delay, paging, per-minute limits ────────────────────
const slack = {
  users: new Map<string, { id: string; team_id: string; email?: string; is_bot?: boolean }>(),
  convs: new Map<string, { info: Record<string, unknown>; members: string[] }>(),
  oauth: null as null | Record<string, unknown>,
  calls: new Map<string, number>(),
  limited: 0,
  limitsOn: false,
  window: new Map<string, number[]>(), // method → call times in the last minute
  posted: [] as Array<{ channel: string; thread_ts?: string; blocks?: string; at: number }>,
};
function resetSlackCounters() {
  slack.calls.clear();
  slack.limited = 0;
  slack.window.clear();
}
const slackCalls = (m: string) => slack.calls.get(m) ?? 0;

async function fakeFetch(url: any, init?: any): Promise<Response> {
  const u = String(url);
  if (!u.startsWith("https://slack.com/api/")) throw new Error(`network guard: ${u}`);
  const method = u.slice("https://slack.com/api/".length).split("?")[0];
  const body = typeof init?.body === "string" ? init.body : "";
  const isJson = String(init?.headers?.["Content-Type"] ?? init?.headers?.["content-type"] ?? "").includes("json");
  const params: Record<string, string> = isJson ? JSON.parse(body || "{}") : Object.fromEntries(new URLSearchParams(body));
  const json = (o: unknown, status = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...h } });
  await sleep(SLACK_MS);
  slack.calls.set(method, slackCalls(method) + 1);
  const limit = LIMITS[method];
  if (slack.limitsOn && limit) {
    const now = Date.now();
    const recent = (slack.window.get(method) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) {
      slack.limited++;
      slack.window.set(method, recent);
      return json({ ok: false, error: "ratelimited" }, 429, { "retry-after": String(Math.max(1, Math.ceil((60_000 - (now - recent[0])) / 1000))) });
    }
    recent.push(now);
    slack.window.set(method, recent);
  }
  switch (method) {
    case "oauth.v2.access":
      return json(slack.oauth ?? { ok: false, error: "invalid_code" });
    case "users.info": {
      const user = slack.users.get(params.user);
      if (!user) return json({ ok: false, error: "user_not_found" });
      return json({
        ok: true,
        user: { id: user.id, team_id: user.team_id, name: user.id, deleted: false, is_bot: !!user.is_bot, is_restricted: false, is_ultra_restricted: false, is_email_confirmed: true, profile: { email: user.email, display_name: user.id, real_name: user.id } },
      });
    }
    case "users.list": {
      const all = [...slack.users.values()];
      const start = Number(params.cursor || 0);
      const size = Number(params.limit || 200);
      const next = start + size < all.length ? String(start + size) : "";
      const members = all.slice(start, start + size).map((u) => ({
        id: u.id, team_id: u.team_id, name: u.id, deleted: false, is_bot: !!u.is_bot, is_restricted: false, is_ultra_restricted: false,
        is_email_confirmed: true, profile: { email: u.email, display_name: u.id, real_name: u.id },
      }));
      return json({ ok: true, members, response_metadata: { next_cursor: next } });
    }
    case "conversations.info": {
      const c = slack.convs.get(params.channel);
      return json(c ? { ok: true, channel: c.info } : { ok: false, error: "channel_not_found" });
    }
    case "conversations.members": {
      const c = slack.convs.get(params.channel);
      if (!c) return json({ ok: false, error: "channel_not_found" });
      const start = Number(params.cursor || 0);
      const size = Number(params.limit || 200);
      const next = start + size < c.members.length ? String(start + size) : "";
      return json({ ok: true, members: c.members.slice(start, start + size), response_metadata: { next_cursor: next } });
    }
    case "chat.postMessage":
      slack.posted.push({ channel: params.channel, thread_ts: params.thread_ts, blocks: params.blocks, at: Date.now() });
      return json({ ok: true, channel: params.channel, ts: `${Date.now() / 1000}` });
    case "chat.postEphemeral":
      return json({ ok: true, message_ts: "1.1" });
    case "chat.getPermalink":
      return json({ ok: true, permalink: `https://acme.slack.com/archives/${params.channel}/p${String(params.message_ts).replace(".", "")}` });
    default:
      return json({ ok: true });
  }
}

// ─── app ─────────────────────────────────────────────────────────────────────
const SIGNING = "load-signing-secret";
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: { apiKey: string; userId: string; email: string };
let alice: { apiKey: string; userId: string; email: string };
let N: string;
let installId: string;
let S: {
  db: typeof import("../../src/db/client.js");
  work: typeof import("../../src/surfaces/services/work.js");
  windows: typeof import("../../src/surfaces/services/window-service.js");
  identity: typeof import("../../src/surfaces/services/identity-service.js");
  runner: typeof import("../../src/surfaces/services/guard-runner.js");
  listener: typeof import("../../src/surfaces/services/listener-service.js");
  spend: typeof import("../../src/surfaces/services/spend-service.js");
  invalidate: typeof import("../../src/surfaces/invalidate.js");
};
const db = () => S.db.getDb();
const one = (sql: string, p: any[] = []) => db().get(sql, p) as Promise<any>;
const all = (sql: string, p: any[] = []) => db().all(sql, p) as Promise<any[]>;

let tsSeq = 1_700_000_000;
const nextTs = () => `${++tsSeq}.000100`;
let evSeq = 0;
async function postEvent(event: Record<string, unknown>) {
  const raw = JSON.stringify({ type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${++evSeq}`, event_time: Math.floor(Date.now() / 1000), event });
  const ts = Math.floor(Date.now() / 1000);
  const sig = `v0=${createHmac("sha256", SIGNING).update(`v0:${ts}:${raw}`).digest("hex")}`;
  return app.request(`/surfaces/slack/${installId}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Slack-Request-Timestamp": String(ts), "X-Slack-Signature": sig },
    body: raw,
  });
}
function setChannel(id: string, members: string[]) {
  slack.convs.set(id, { info: { id, name: id.toLowerCase(), is_channel: false, is_group: true, is_im: false, is_mpim: false, is_private: true, is_ext_shared: false, is_general: false }, members });
}
const pool = (i: number) => `U${String(i).padStart(5, "0")}`;
async function bind(channel: string, nestId = N): Promise<{ status: number; id?: string }> {
  const r = await jsonRequest(app, "POST", "/surfaces/bindings", { install_id: installId, conversation_id: channel, nest_id: nestId }, alice.apiKey);
  const id = r.data?.binding?.id as string | undefined;
  if (id) await S.listener.setListenerFolders(id, ["/", "inbox/"]);
  return { status: r.status, id };
}
const status = async (id: string) => (await one("SELECT status FROM surface_bindings WHERE id = ?", [id]))?.status as string;
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = Date.now();
  const v = await fn();
  return [v, Date.now() - t];
}
/** Wait until a card (a message with blocks) appears in this thread; ms since `from`, or -1. */
async function cardIn(channel: string, threadTs: string, from: number, maxMs = 120_000): Promise<number> {
  while (Date.now() - from < maxMs) {
    const c = slack.posted.find((p) => p.channel === channel && p.thread_ts === threadTs && p.blocks && p.at >= from);
    if (c) return c.at - from;
    await sleep(20);
  }
  return -1;
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = "https://nest.load.test";
  process.env.METACOGNITION_STARTS_PER_HOUR = "100000";
  vi.stubGlobal("fetch", fakeFetch);
  env = setupTestEnv();
  process.env.SLACK_CALL_BUDGET = "true"; // the per-workspace budget is what this test measures
  app = await createTestApp("key", {
    superAdmins: ["root@load.test"],
    gateway: { baseUrl: "https://gateway.promptowl.test", key: "po-key", defaultModel: "default-claude/claude-sonnet-5" },
  });
  root = await registerUser(app, "root@load.test", "Root");
  alice = await registerUser(app, "alice@load.test", "Alice");
  await resetAuthRateLimit();
  S = {
    db: await import("../../src/db/client.js"),
    work: await import("../../src/surfaces/services/work.js"),
    windows: await import("../../src/surfaces/services/window-service.js"),
    identity: await import("../../src/surfaces/services/identity-service.js"),
    runner: await import("../../src/surfaces/services/guard-runner.js"),
    listener: await import("../../src/surfaces/services/listener-service.js"),
    spend: await import("../../src/surfaces/services/spend-service.js"),
    invalidate: await import("../../src/surfaces/invalidate.js"),
  };
  N = (await jsonRequest(app, "POST", "/nests", { name: "Load team" }, alice.apiKey)).data.nest.id;

  slack.users.set("U_ROOT", { id: "U_ROOT", team_id: "T1", email: "root@load.test" });
  slack.users.set("U_ALICE", { id: "U_ALICE", team_id: "T1", email: "alice@load.test" });
  slack.users.set("UBOT", { id: "UBOT", team_id: "T1", is_bot: true });
  for (let i = 1; i <= Math.max(BIG_CHANNEL, CHANNELS * PER_CHANNEL); i++) slack.users.set(pool(i), { id: pool(i), team_id: "T1", email: `p${i}@people.load.test` });

  // Install T1 through the real OAuth flow.
  const created = await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: N }, root.apiKey);
  installId = created.data.install_id;
  await jsonRequest(app, "PUT", `/surfaces/slack/installs/${installId}/credentials`, { client_id: "cid.1", client_secret: "csecret", signing_secret: SIGNING }, root.apiKey);
  const login = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: root.email, password: "testpass" }) });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const start = await app.request(`/surfaces/slack/installs/${installId}/oauth/start`, { headers: { Cookie: cookie } });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  slack.oauth = { ok: true, access_token: "xoxb-T1", token_type: "bot", bot_user_id: "UBOT", app_id: "A1", team: { id: "T1", name: "T1" }, enterprise: null, is_enterprise_install: false, authed_user: { id: "U_ROOT" } };
  await app.request(`/surfaces/slack/oauth/callback?code=c-T1&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
  await S.identity.linkExplicit({ installId, surfaceUserId: "U_ALICE", communityUserId: alice.userId });
}, 600_000);

afterAll(async () => {
  const lines = Object.entries(report).flatMap(([s, kv]) => Object.entries(kv).map(([k, v]) => `${s.padEnd(18)} ${k.padEnd(44)} ${v}`));
  console.log(`\n── Slack scaling load report (slack ${SLACK_MS} ms, storage ${STORAGE_MS} ms, model ${MODEL_MS} ms) ──\n${lines.join("\n")}\n`);
  writeFileSync(process.env.LOAD_REPORT || "load-report.json", JSON.stringify({ at: new Date().toISOString(), knobs: { SLACK_MS, STORAGE_MS, MODEL_MS, ROUND_MS, STEADY_PER_MIN, STEADY_MINUTES, STEADY_CHANNELS, BIG_CHANNEL, CHANNELS, PER_CHANNEL, BUSY_WINDOWS, NEST_DOCS, LIMITS }, report }, null, 2));
  vi.unstubAllGlobals();
  vi.doUnmock("../../src/metacognition/model.js");
  await env?.cleanup();
});

// ─── scenarios ───────────────────────────────────────────────────────────────
describe("Slack scaling load", () => {
  it("1. one big channel", async () => {
    const sc = "1-big-channel";
    setChannel("CBIG", ["U_ALICE", "UBOT", ...Array.from({ length: BIG_CHANNEL }, (_, i) => pool(i + 1))]);
    put(sc, "members", BIG_CHANNEL);

    // Cold: no profile cached.
    resetSlackCounters();
    slack.limitsOn = true;
    const [cold, coldMs] = await timed(() => bind("CBIG"));
    put(sc, "cold bind: HTTP status", cold.status);
    put(sc, "cold bind: ms", coldMs);
    put(sc, "cold bind: users.info calls", slackCalls("users.info"));
    put(sc, "cold bind: 429s", slack.limited);

    // Fill: the guard round starts the bulk profile fill (users.list), Slack limits on.
    resetSlackCounters();
    const [, fillMs] = await timed(async () => {
      await S.runner.runGuardSweep(Date.now());
      await S.work.waitForSurfacesWork();
    });
    const cached = Number((await one("SELECT COUNT(*) AS n FROM surface_users_cache WHERE install_id = ?", [installId])).n);
    put(sc, "profile fill: ms", fillMs);
    put(sc, "profile fill: users.list calls", slackCalls("users.list"));
    put(sc, "profile fill: 429s", slack.limited);
    put(sc, "profile fill: profiles cached", cached);
    // Code without the bulk fill: cache the profiles the slow way so the re-check can still be measured.
    slack.limitsOn = false;
    if (cached < BIG_CHANNEL) {
      for (let i = 1; i <= BIG_CHANNEL; i++) {
        await S.identity.recordUserChange(installId, {
          surface_user_id: pool(i), home_team_id: "T1", enterprise_id: null, email: `p${i}@people.load.test`, email_confirmed: true,
          is_restricted: false, is_ultra_restricted: false, is_stranger: false, is_bot: false, deleted: false, user_role: null, display_name: pool(i),
        });
      }
    }
    let id = cold.id;
    if (!id) {
      // Cold bind refused: bind again now the cache is full, Slack limits on.
      resetSlackCounters();
      slack.limitsOn = true;
      const [again, againMs] = await timed(() => bind("CBIG"));
      slack.limitsOn = false;
      put(sc, "bind after fill: HTTP status", again.status);
      put(sc, "bind after fill: ms", againMs);
      put(sc, "bind after fill: users.info calls", slackCalls("users.info"));
      id = again.id ?? (await bind("CBIG")).id;
    }
    put(sc, "binding exists", id ? "yes" : "no");
    if (!id) return;
    await S.runner.runGuardSweep(Date.now());
    resetSlackCounters();
    slack.limitsOn = true;
    await S.invalidate.invalidateConversationGuards(installId, "CBIG");
    const [, warmMs] = await timed(() => S.runner.runGuardSweep(Date.now()));
    put(sc, "warm re-check: ms", warmMs);
    put(sc, "warm re-check: users.info calls", slackCalls("users.info"));
    put(sc, "warm re-check: conversations.members calls", slackCalls("conversations.members"));
    put(sc, "warm re-check: 429s", slack.limited);
    put(sc, "binding status after", await status(id));
    slack.limitsOn = false;
  }, 900_000);

  it("2. many channels", async () => {
    const sc = "2-many-channels";
    slack.limitsOn = false;
    const ids: string[] = [];
    const [, bindMs] = await timed(async () => {
      for (let c = 0; c < CHANNELS; c++) {
        const ch = `CM${String(c).padStart(3, "0")}`;
        setChannel(ch, ["U_ALICE", "UBOT", ...Array.from({ length: PER_CHANNEL }, (_, i) => pool(c * PER_CHANNEL + i + 1))]);
        const b = await bind(ch);
        if (b.id) ids.push(b.id);
      }
    });
    put(sc, "channels bound", ids.length);
    put(sc, "bind all (no Slack limits): ms", bindMs);
    await S.runner.runGuardSweep(Date.now());

    // One person's profile changes: they are in exactly one of these channels.
    resetSlackCounters();
    slack.limitsOn = true;
    await postEvent({ type: "user_change", user: { id: pool(1), team_id: "T1", name: pool(1), is_email_confirmed: true, profile: { email: "p1@people.load.test", display_name: "P one" } } });
    await S.work.waitForSurfacesWork();
    const [one1, oneMs] = await timed(() => S.runner.runGuardSweep(Date.now()));
    put(sc, "profile change: bindings re-checked", Array.isArray(one1) ? one1.length : String(one1));
    put(sc, "profile change: guard round ms", oneMs);
    put(sc, "profile change: Slack calls", [...slack.calls.values()].reduce((a, b) => a + b, 0));
    put(sc, "profile change: 429s", slack.limited);

    const pausedCount = async () => {
      let n = 0;
      for (const id of ids) if ((await status(id)) !== "active") n++;
      return n;
    };
    // The 24-hour re-check of every channel: all checks a day old, guard rounds ROUND_MS apart.
    resetSlackCounters();
    const dayOld = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    await db().run(`UPDATE surface_bindings SET guard_checked_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`, [dayOld, ...ids]);
    let rounds = 0;
    const [, dayMs] = await timed(async () => {
      for (; rounds < 60; ) {
        await S.runner.runGuardSweep(Date.now());
        rounds++;
        const left = await one(`SELECT COUNT(*) AS n FROM surface_bindings WHERE guard_checked_at = ? AND id IN (${ids.map(() => "?").join(",")})`, [dayOld, ...ids]);
        if (!Number(left.n)) break;
        await sleep(ROUND_MS);
      }
    });
    put(sc, "24 h re-check: guard rounds", rounds);
    put(sc, "24 h re-check: ms", dayMs);
    put(sc, "24 h re-check: Slack calls", [...slack.calls.values()].reduce((a, b) => a + b, 0));
    put(sc, "24 h re-check: 429s", slack.limited);
    put(sc, "24 h re-check: bindings paused after", await pausedCount());

    // A server-wide change (for example a new server admin) marks every channel at once.
    await sleep(60_000); // a fresh Slack minute
    resetSlackCounters();
    await S.invalidate.invalidateAllGuards();
    const [full, fullMs] = await timed(() => S.runner.runGuardSweep(Date.now()));
    put(sc, "server-wide change: bindings re-checked", Array.isArray(full) ? full.length : String(full));
    put(sc, "server-wide change: ms", fullMs);
    put(sc, "server-wide change: 429s", slack.limited);
    put(sc, "server-wide change: bindings paused after", await pausedCount());
    slack.limitsOn = false;
  }, 1_800_000);

  it("3. a busy moment", async () => {
    const sc = "3-busy-moment";
    slack.limitsOn = false;
    setChannel("CBUSY", ["U_ALICE", "UBOT", pool(1), pool(2)]);
    const b = await bind("CBUSY");
    put(sc, "binding", b.id ? "ok" : `refused ${b.status}`);
    if (!b.id) return;
    await S.spend.setBudgetForTest(N, { cap_micros: 1_000_000_000_000, spent_micros: 0 });
    // One buffered message to ask about later.
    const askTs = nextTs();
    await postEvent({ type: "message", channel: "CBUSY", user: pool(1), text: "we agreed the support rotation starts monday with the platform team", ts: askTs, channel_type: "group" });
    await S.work.waitForSurfacesWork();

    model.peak = 0;
    const callsBefore = model.calls;
    const long = "the team discussed the migration plan in detail and agreed on the next steps ".repeat(45).slice(0, 3500);
    const t0 = Date.now();
    // BUSY_WINDOWS threads fill at once; the 4th message closes each window by size.
    for (let m = 0; m < 4; m++) {
      for (let w = 0; w < BUSY_WINDOWS; w++) {
        await postEvent({ type: "message", channel: "CBUSY", user: pool(2), text: `${long} ${w}-${m}`, ts: nextTs(), thread_ts: `${1_600_000_000 + w}.000100`, channel_type: "group" });
      }
    }
    // An explicit ask in the middle of it.
    const askAt = Date.now();
    await postEvent({ type: "reaction_added", user: "U_ALICE", reaction: "brain", item_user: pool(1), item: { type: "message", channel: "CBUSY", ts: askTs }, event_ts: nextTs() });
    const askMs = await cardIn("CBUSY", askTs, askAt);
    put(sc, "windows closing at once", BUSY_WINDOWS);
    put(sc, "explicit ask during it: ms to card", askMs);

    // Drain: the 1-minute tick, run back to back.
    for (let i = 0; i < 500; i++) {
      await S.work.waitForSurfacesWork();
      const left = await one("SELECT COUNT(*) AS n FROM surface_windows WHERE binding_id = ? AND status IN ('closing', 'judging')", [b.id]);
      if (!Number(left.n)) break;
      await S.windows.windowTick(Date.now());
    }
    put(sc, "all judged: ms", Date.now() - t0);
    put(sc, "model calls", model.calls - callsBefore);
    put(sc, "most model calls at once", model.peak);
    const judged = await one("SELECT COUNT(*) AS n FROM surface_windows WHERE binding_id = ? AND status = 'judged'", [b.id]);
    put(sc, "windows judged", Number(judged.n));
  }, 1_800_000);

  it("4. a big nest", async () => {
    const sc = "4-big-nest";
    slack.limitsOn = false;
    const nb = (await jsonRequest(app, "POST", "/nests", { name: "Big nest" }, alice.apiKey)).data.nest.id as string;
    const [, createMs] = await timed(async () => {
      for (let i = 0; i < NEST_DOCS; i++) {
        await jsonRequest(app, "POST", `/nests/${nb}/nodes`, { title: `Load doc ${i}`, content: `Document ${i}: the team keeps notes about project ${i} here.`, folder: "inbox" }, alice.apiKey);
      }
      await settleSeals();
    });
    put(sc, "documents in the listener folder", NEST_DOCS);
    put(sc, "setup (create docs): ms", createMs);
    setChannel("CNEST", ["U_ALICE", "UBOT", pool(1)]);
    const b = await bind("CNEST", nb);
    put(sc, "binding", b.id ? "ok" : `refused ${b.status}`);
    if (!b.id) return;
    await S.spend.setBudgetForTest(nb, { cap_micros: 1_000_000_000_000, spent_micros: 0 });

    // Every storage read costs a network round trip.
    const { engineCache } = await import("../../src/nodes/engine.js");
    const { storage } = await engineCache.get(nb);
    const original = storage.readDocument.bind(storage);
    let reads = 0;
    const spy = vi.spyOn(storage, "readDocument").mockImplementation((async (...args: Parameters<typeof original>) => {
      reads++;
      await sleep(STORAGE_MS);
      return original(...args);
    }) as any);
    try {
      const askTs = nextTs();
      await postEvent({ type: "message", channel: "CNEST", user: pool(1), text: "we agreed the launch review moves to thursday afternoon for everyone", ts: askTs, channel_type: "group" });
      await S.work.waitForSurfacesWork();
      const askAt = Date.now();
      await postEvent({ type: "reaction_added", user: "U_ALICE", reaction: "brain", item_user: pool(1), item: { type: "message", channel: "CNEST", ts: askTs }, event_ts: nextTs() });
      const askMs = await cardIn("CNEST", askTs, askAt, 600_000);
      put(sc, "explicit ask: ms to card", askMs);
      put(sc, "explicit ask: ms to card minus model time", askMs < 0 ? -1 : askMs - MODEL_MS);
      put(sc, "storage reads", reads);
      await S.work.waitForSurfacesWork();
    } finally {
      spy.mockRestore();
    }
  }, 3_600_000);

  it("5. steady traffic", async () => {
    const sc = "5-steady-traffic";
    slack.limitsOn = false;
    const channels: string[] = [];
    const bindingIds: string[] = [];
    for (let c = 0; c < STEADY_CHANNELS; c++) {
      const ch = `CST${String(c).padStart(2, "0")}`;
      setChannel(ch, ["U_ALICE", "UBOT", ...Array.from({ length: 5 }, (_, i) => pool(i + 1))]);
      const b = await bind(ch);
      if (!b.id) throw new Error(`setup: bind ${ch} refused (${b.status})`);
      channels.push(ch);
      bindingIds.push(b.id);
    }
    await S.spend.setBudgetForTest(N, { cap_micros: 1_000_000_000_000, spent_micros: 0 });
    await S.runner.runGuardSweep(Date.now());
    await S.work.waitForSurfacesWork();

    // One pod: the events, plus the server's own timers (guard round 30 s, window tick 60 s).
    resetSlackCounters();
    slack.limitsOn = true;
    model.peak = 0;
    const loop = monitorEventLoopDelay({ resolution: 20 });
    loop.enable();
    const rss: number[] = [process.memoryUsage().rss];
    const acks: number[] = [];
    let notOk = 0;
    const waiting: number[] = [];
    const total = STEADY_PER_MIN * STEADY_MINUTES;
    const gap = 60_000 / STEADY_PER_MIN;
    const ph = (ids: string[]) => ids.map(() => "?").join(",");
    const t0 = Date.now();
    const timers = [
      setInterval(() => void S.runner.runGuardSweep(Date.now()).catch(() => {}), 30_000),
      setInterval(() => void S.windows.windowTick(Date.now()).catch(() => {}), 60_000),
      setInterval(async () => {
        rss.push(process.memoryUsage().rss);
        const w = await one(`SELECT COUNT(*) AS n FROM surface_windows WHERE status IN ('closing', 'judging') AND binding_id IN (${ph(bindingIds)})`, bindingIds);
        waiting.push(Number(w.n));
      }, 10_000),
    ];
    const sends: Promise<void>[] = [];
    const long = "the team walked through the rollout plan and agreed who owns each step ".repeat(55).slice(0, 3500);
    let thread = "";
    try {
      for (let i = 0; i < total; i++) {
        await sleep(Math.max(0, t0 + i * gap - Date.now()));
        const ch = channels[i % channels.length];
        // Every 20 events: 4 long messages in one new thread (closes a window by size), 16 short ones.
        const k = i % 20;
        if (k === 0) thread = nextTs();
        const event =
          k < 4
            ? { type: "message", channel: channels[Math.floor(i / 20) % channels.length], user: pool(1 + (k % 5)), text: `${long} ${i}`, ts: nextTs(), thread_ts: thread, channel_type: "group" }
            : { type: "message", channel: ch, user: pool(1 + (i % 5)), text: `status update ${i}: the project timeline still holds for this week`, ts: nextTs(), channel_type: "group" };
        const s = Date.now();
        sends.push(
          postEvent(event).then((res: Response) => {
            acks.push(Date.now() - s);
            if (res.status !== 200) notOk++;
          }),
        );
      }
      await Promise.all(sends);
    } finally {
      for (const t of timers) clearInterval(t);
    }
    const sendMs = Date.now() - t0;
    const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : 0);
    put(sc, "events sent", total);
    put(sc, "events per minute (target / actual)", `${STEADY_PER_MIN} / ${Math.round((total / sendMs) * 60_000)}`);
    put(sc, "ack ms p50 / p95 / p99 / max", `${pct(acks, 50)} / ${pct(acks, 95)} / ${pct(acks, 99)} / ${Math.max(...acks)}`);
    put(sc, "acks over 3 s (Slack retries these)", acks.filter((a) => a > 3000).length);
    put(sc, "non-200 replies", notOk);
    put(sc, "windows waiting for a judge, max during run", Math.max(0, ...waiting));
    put(sc, "windows waiting for a judge, at end of run", waiting[waiting.length - 1] ?? 0);

    // Drain what is left with the minute tick, then measure close → judged.
    const d0 = Date.now();
    for (let i = 0; i < 300; i++) {
      await S.work.waitForSurfacesWork();
      const left = await one(`SELECT COUNT(*) AS n FROM surface_windows WHERE status IN ('closing', 'judging') AND binding_id IN (${ph(bindingIds)})`, bindingIds);
      if (!Number(left.n)) break;
      await S.windows.windowTick(Date.now());
    }
    put(sc, "drain after the last event: ms", Date.now() - d0);
    const judged = await all(`SELECT closed_at, updated_at FROM surface_windows WHERE status = 'judged' AND closed_at IS NOT NULL AND binding_id IN (${ph(bindingIds)})`, bindingIds);
    const waits = judged.map((w) => Date.parse(w.updated_at) - Date.parse(w.closed_at)).filter((n) => Number.isFinite(n) && n >= 0);
    put(sc, "windows judged", judged.length);
    // judged_at is stamped with the judge's start time, so this is the wait for a judge slot, not judge duration.
    put(sc, "window close → judge start (queue wait) ms p50 / p95 / max", `${pct(waits, 50)} / ${pct(waits, 95)} / ${Math.max(0, ...waits)}`);
    put(sc, "most model calls at once", model.peak);
    put(sc, "Slack 429s", slack.limited);
    loop.disable();
    put(sc, "event-loop delay ms p50 / p99 / max", `${Math.round(loop.percentile(50) / 1e6)} / ${Math.round(loop.percentile(99) / 1e6)} / ${Math.round(loop.max / 1e6)}`);
    put(sc, "memory RSS MB start / peak / end", `${Math.round(rss[0] / 1e6)} / ${Math.round(Math.max(...rss) / 1e6)} / ${Math.round(process.memoryUsage().rss / 1e6)}`);
    slack.limitsOn = false;
  }, 3_600_000);
});
