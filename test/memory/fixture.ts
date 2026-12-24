/**
 * Shared fixture for the Memory screen examples (PRD section 6, approved
 * 2026-12-16). Built through public routes and the repo's test helpers.
 *
 * Written blind to the implementation (stage 6a). Three seams the PRD does not
 * name are assumed here and listed in test/memory/questions.md:
 *
 *  - Clock: `Date` is faked (vi.useFakeTimers({ toFake: ["Date"] })), set to
 *    the fixture's "now", Wed 2026-12-16 10:00 UTC. Q1.
 *  - Model: the judge's model call goes through the existing metacognition
 *    seam `createTurn` in src/metacognition/model.ts, which is replaced with a
 *    counting stub. Hootie's model goes through src/hootie/model.ts. Q2.
 *  - Scheduler and history: `tickMemoryScheduler()` in src/memory/scheduler.ts
 *    runs every rule that is due at the faked "now"; `seedMemoryHistory()` in
 *    src/memory/testing.ts records past runs, costs, decisions, restores and
 *    autopilot state the public routes cannot create after the fact. Q3, Q4.
 *
 * Memory routes the fixture calls are "soft": while they don't exist the
 * fixture records the failure and the tests fail on their own assertions
 * (missing behaviour), not in setup. Existing routes are "must".
 */
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";
import { authed, createTestApp, jsonRequest, registerUser, resetAuthRateLimit, settleSeals, setupTestEnv } from "../helpers.js";

// ---------------------------------------------------------------- constants

export const NOW = "2026-12-16T10:00:00.000Z";
export const TZ = "UTC";
/** Monday 00:00 that ends this week (Week in the glossary). */
export const WEEK_RESETS = /^2026-12-21T00:00:00(\.000)?Z$/;
export const API = ""; // Q5: the PRD's `/api/nests/...` is the existing nest API, mounted at `/nests/...`.
export const memoryPath = (nest: string, rest = "") => `${API}/nests/${nest}/memory${rest}`;
export const CONTROL_ROOM_MEMORY = `${API}/control-room/memory`;

export const PEOPLE = {
  dana: { email: "dana@northwind.test", name: "Dana Whitfield" },
  chris: { email: "chris@northwind.test", name: "Chris Patel" },
  tom: { email: "tom@northwind.test", name: "Tom Reyes" },
  marcus: { email: "marcus@northwind.test", name: "Marcus Lee" },
  priya: { email: "priya@northwind.test", name: "Priya Shah" },
  alex: { email: "alex@northwind.test", name: "Alex Romero" },
  rita: { email: "rita@northwind.test", name: "Rita Gomez" },
  sam: { email: "sam@northwind.test", name: "Sam Ortiz" },
  jordan: { email: "jordan@supportkb.test", name: "Jordan Kim" },
} as const;
export type PersonKey = keyof typeof PEOPLE;

/** ForgetRuleConfig as the tests send it (Q6: the PRD names the type, not its fields). */
export type ForgetRuleConfig = {
  scope: { folders: string[]; tags: string[] };
  due_when: { review_by_passed?: boolean; untouched_days?: number | null; all_matching?: boolean };
  prompt: string;
  cadence: { unit: "day" | "week" | "quarter"; every: number; weekday?: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"; at: string };
  max_output_tokens?: number;
};

export const RULES = {
  F1: {
    name: "Superseded pricing notes",
    author: "dana" as PersonKey,
    config: {
      scope: { folders: ["/pricing"], tags: [] },
      due_when: { review_by_passed: true, untouched_days: 90 },
      prompt: "Retire a pricing note if a newer note supersedes it. Keep the rest.",
      cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" },
    } as ForgetRuleConfig,
  },
  F2: {
    name: "Expired review_by dates",
    author: "dana" as PersonKey,
    config: {
      scope: { folders: [], tags: [] },
      due_when: { review_by_passed: true },
      prompt: "Retire a note whose review_by has passed if a newer note replaces it. Otherwise ask its owner to refresh it.",
      cadence: { unit: "day", every: 1, at: "06:00" },
    } as ForgetRuleConfig,
  },
  F3: {
    name: "Meeting notes older than 180 days",
    author: "dana" as PersonKey,
    config: {
      scope: { folders: ["/meetings"], tags: [] },
      due_when: { untouched_days: 180 },
      prompt: "Retire a meeting note when nothing in it is still open. Keep the rest.",
      cadence: { unit: "week", every: 2, weekday: "wed", at: "06:00" },
    } as ForgetRuleConfig,
  },
  F4: {
    name: "Customer contacts who have left",
    author: "chris" as PersonKey,
    config: {
      scope: { folders: ["/customers"], tags: [] },
      due_when: { untouched_days: 120 },
      prompt: "Retire a contact note if a newer note names a different contact. Keep the rest.",
      cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" },
    } as ForgetRuleConfig,
  },
} as const;
export type ForgetId = keyof typeof RULES;

/** The editor draft of EX-2a.1. */
export const DRAFT_2A1 = {
  kind: "forget",
  name: "Customer contacts who have left v2",
  config: {
    scope: { folders: ["/customers"], tags: [] },
    due_when: { untouched_days: 120 },
    prompt: "Retire a contact note if a newer note names a different contact. Keep the rest.",
    cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" },
  } as ForgetRuleConfig,
};

export const L1_NAME = "Keep meeting captures current";
export const L2_NAME = "Weekly pricing distill";

// ---------------------------------------------------------------- clock

export function setClock(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(iso));
}

// ---------------------------------------------------------------- model stub

export type Verdict = { verdict: "keep" | "refresh" | "merge" | "retire"; reason: string; newerNodeId?: string; survivorNodeId?: string; nextLook?: string };

/** Counts every judge model call and answers from a script keyed by note title. */
export const model = {
  calls: 0,
  requests: [] as any[],
  /** Verdicts by note title; anything else is a keep. */
  verdicts: new Map<string, Verdict>(),
  /** Answers in order, used before `verdicts` when non-empty. */
  queue: [] as Array<Verdict | "error">,
  /** When set, call number n (1-based) and later throw a model error. */
  failFrom: null as number | null,
  /** Usage reported per call (drives cost). */
  usage: { input_tokens: 2000, output_tokens: 150 } as Record<string, number>,
  /** While set, every call waits for it (a run that is still going). */
  hold: null as Promise<void> | null,
  /** Raw Messages-API turns, used first, in order (tool calls). Each gets the request. */
  raw: [] as Array<(request: any) => any>,
  reset() {
    this.hold = null;
    this.raw = [];
    this.calls = 0;
    this.requests = [];
    this.verdicts = new Map();
    this.queue = [];
    this.failFrom = null;
    this.usage = { input_tokens: 2000, output_tokens: 150 };
  },
  answer(request: any): Verdict | "error" {
    if (this.failFrom != null && this.calls >= this.failFrom) return "error";
    if (this.queue.length) return this.queue.shift()!;
    const text = JSON.stringify(request);
    let best: [string, Verdict] | null = null;
    for (const [title, v] of this.verdicts) if (text.includes(title) && (!best || title.length > best[0].length)) best = [title, v];
    return best ? best[1] : { verdict: "keep", reason: "Current. Nothing supersedes it." };
  },
};

/** Hootie's scripted rounds (src/hootie/model.ts streamRound). */
export const hootie = {
  rounds: [] as Array<{ text?: string; calls?: Array<{ name: string; input: any }> }>,
  seen: [] as any[],
  reset() {
    this.rounds = [];
    this.seen = [];
  },
};

function installModelMocks() {
  vi.doMock("../../src/metacognition/model.js", async () => {
    const actual = await vi.importActual<any>("../../src/metacognition/model.js");
    return {
      ...actual,
      createTurn: async (params: any) => {
        model.calls++;
        model.requests.push(JSON.parse(JSON.stringify(params.request ?? params)));
        if (model.hold) await model.hold;
        const scripted = model.raw.shift();
        if (scripted) return scripted(params.request ?? params);
        const v = model.answer(params.request ?? params);
        if (v === "error") throw Object.assign(new Error("model error: overloaded"), { status: 529 });
        return { content: [{ type: "text", text: JSON.stringify(v) }], stop_reason: "end_turn", usage: model.usage };
      },
    };
  });
  vi.doMock("../../src/hootie/model.js", async () => {
    const actual = await vi.importActual<any>("../../src/hootie/model.js");
    let n = 0;
    return {
      ...actual,
      streamAnswer: async function* () {
        yield "Hoot.";
      },
      streamRound: async function* (params: any) {
        n++;
        hootie.seen.push({ system: params.system, messages: params.messages, tools: (params.tools ?? []).map((t: any) => t.name) });
        const round = hootie.rounds.shift();
        if (!round) {
          yield "Done.";
          return { toolCalls: [], assistant: [{ type: "text", text: "Done." }] };
        }
        if (round.text) yield round.text;
        const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
        return { toolCalls, assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))] };
      },
    };
  });
}

// ---------------------------------------------------------------- world

export type Person = { key: PersonKey; name: string; email: string; userId: string; apiKey: string; cookie: string };
export type Keys = { owner: string; ro: string; other: string; tom: string; marcus: string; rita: string; sam: string; chris: string };
export type Note = { id: string; title: string; folder: string };

export type World = {
  app: any;
  env: ReturnType<typeof setupTestEnv>;
  nw: string;
  kb: string;
  fin: string;
  p: Record<PersonKey, Person>;
  keys: Keys;
  /** Rule ids by fixture id (L1, L2, F1–F4); the fixture id itself while Memory doesn't exist. */
  rules: Record<"L1" | "L2" | ForgetId, string>;
  /** Collaborator row ids in `nw`, for removing a member. */
  collab: Partial<Record<PersonKey, string>>;
  notes: Record<string, Note>;
  /** Memory calls the fixture could not make (missing behaviour), for the record. */
  missing: string[];
};

export type WorldOptions = {
  /** Notes created before review is switched on: [folder, title, { at, tags, content, review_by }]. */
  notes?: Array<{ folder: string; title: string; at: string; tags?: string[]; content?: string; review_by?: string }>;
  /** n filler notes in /pricing last published 2026-06-01 (due for F1). */
  pricingFiller?: number;
  /** Skip the seeded history (a world with rules but no runs). */
  noHistory?: boolean;
  /** Skip creating F1–F4, L1 and L2 (the "Fresh Ops" worlds). */
  noRules?: boolean;
  /** Name of the main nest (default "Northwind Ops"). */
  nestName?: string;
  /** Extra history merged into the default. */
  history?: History;
  /** Leave out F3's run of today 06:00 from the seeded history. */
  f3NotRunToday?: boolean;
  /** Story 4's nest kb rules (Jordan Kim). */
  story4?: boolean;
};

let worldEnvFlags: string[] = [];

/** Register a world for the enclosing describe/file: built in beforeAll, torn down in afterAll. */
export function useWorld(opts: WorldOptions = {}): () => World {
  let w: World | null = null;
  beforeAll(async () => {
    w = await buildWorld(opts);
  }, 240_000);
  beforeEach(() => model.reset());
  afterAll(async () => {
    vi.useRealTimers();
    for (const k of worldEnvFlags) delete process.env[k];
    if (w) await w.env.cleanup();
  });
  return () => {
    if (!w) throw new Error("fixture world was not built");
    return w;
  };
}

async function must(r: { status: number; data: any }, what: string) {
  expect(r.status, `${what}: ${JSON.stringify(r.data)}`).toBeLessThan(300);
  return r.data;
}

export async function buildWorld(opts: WorldOptions = {}): Promise<World> {
  worldEnvFlags = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_MEMORY", "METACOGNITION_STARTS_PER_HOUR", "HOOTIE_ENABLED", "FEATURE_SURFACES"];
  // A server model key, so a scheduled distill can be saved (no model is reached: calls are stubbed).
  process.env.ANTHROPIC_API_KEY = "sk-own-gateway";
  process.env.ANTHROPIC_BASE_URL = "https://llm.own.test";
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_MEMORY = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.METACOGNITION_STARTS_PER_HOUR = "1000";
  process.env.HOOTIE_ENABLED = "true";
  installModelMocks();
  model.reset();
  hootie.reset();
  setClock(NOW);
  const env = setupTestEnv();
  const app = await createTestApp("key", {
    superAdmins: [PEOPLE.sam.email],
    gateway: { baseUrl: "https://gateway.promptowl.test", key: "po-key", defaultModel: "default-claude/claude-sonnet-5" },
  });
  const p = {} as Record<PersonKey, Person>;
  let i = 0;
  for (const key of Object.keys(PEOPLE) as PersonKey[]) {
    if (i++ % 2 === 0) await resetAuthRateLimit();
    const u = await registerUser(app, PEOPLE[key].email, PEOPLE[key].name);
    p[key] = { key, name: PEOPLE[key].name, email: u.email, userId: u.userId, apiKey: u.apiKey, cookie: u.cookie };
  }
  const missing: string[] = [];
  const nw = (await must(await jsonRequest(app, "POST", "/nests", { name: opts.nestName ?? "Northwind Ops" }, p.dana.apiKey), "create nw")).nest.id as string;
  const fin = (await must(await jsonRequest(app, "POST", "/nests", { name: "Finance Private" }, p.priya.apiKey), "create fin")).nest.id as string;
  const kb = (await must(await jsonRequest(app, "POST", "/nests", { name: "Support KB" }, p.jordan.apiKey), "create kb")).nest.id as string;
  // review_by is a date custom field on every note type (Q10: if Memory ships it built in, this 409s and is ignored).
  await jsonRequest(app, "POST", `/nests/${nw}/fields`, { key: "review_by", label: "Review by", type: "date", applies_to: ["*"] }, p.dana.apiKey);
  const collab: World["collab"] = {};
  for (const [who, permission] of [["chris", "admin"], ["tom", "write"], ["marcus", "write"], ["priya", "write"], ["alex", "write"], ["rita", "read"]] as const) {
    const d = await must(await jsonRequest(app, "POST", `/nests/${nw}/collaborators`, { email: p[who].email, permission }, p.dana.apiKey), `add ${who}`);
    collab[who] = d?.collaborator?.id;
  }
  await must(await jsonRequest(app, "POST", `/nests/${kb}/collaborators`, { email: p.sam.email, permission: "write" }, p.jordan.apiKey), "sam in kb");
  await must(await jsonRequest(app, "POST", `/nests/${kb}/collaborators`, { email: p.dana.email, permission: "read" }, p.jordan.apiKey), "dana in kb");

  // Notes, published while the nest is still ungoverned.
  const notes: Record<string, Note> = {};
  const all = [...(opts.notes ?? [])];
  for (let n = 1; n <= (opts.pricingFiller ?? 0); n++) all.push({ folder: "pricing", title: `Pricing note ${String(n).padStart(3, "0")}`, at: "2026-06-01T09:00:00.000Z" });
  for (const n of all) {
    setClock(n.at);
    const body: any = { title: n.title, content: n.content ?? `# ${n.title}\n\nNotes.`, folder: n.folder.replace(/^\//, "") };
    if (n.tags) body.tags = n.tags;
    if (n.review_by) body.fields = { review_by: n.review_by };
    const d = await must(await jsonRequest(app, "POST", `/nests/${nw}/nodes`, body, p.dana.apiKey), `note ${n.title}`);
    notes[n.title] = { id: d.node.id, title: n.title, folder: n.folder };
  }
  setClock(NOW);

  // L1: a keep-current agent (the existing metacognition path).
  if (!opts.noRules) {
    const agent = await must(
      await jsonRequest(app, "POST", `/nests/${nw}/nodes`, { title: L1_NAME, content: "After each capture, propose edits that keep meeting captures current.", type: "agent", folder: "agents" }, p.dana.apiKey),
      "L1 agent",
    );
    const l1Node = agent.node.id as string;
    await must(
      await jsonRequest(app, "PUT", `/nests/${nw}/metacognition/${l1Node}`, {
        enabled: true,
        persona: { name: L1_NAME, avatar: null },
        scope: { read: ["meetings"], propose: ["meetings"] },
        caps: { max_steps: 12, max_tokens: 300_000, max_seconds: 300, max_proposals: 5, max_comments: 5 },
        feeds: [],
        mcp_servers: [],
      }, p.dana.apiKey),
      "L1 config",
    );
  }

  // Review on (Chris reviews the nest; the owner already may); folder and tag stewards.
  await must(await jsonRequest(app, "POST", `/nests/${nw}/stewards`, { scope: "nest", email: p.chris.email, role: "reviewer" }, p.dana.apiKey), "chris reviewer");
  for (const [who, folder] of [["marcus", "nodes/pricing"], ["priya", "nodes/meetings"], ["alex", "nodes/customers"]] as const) {
    await must(await jsonRequest(app, "POST", `/nests/${nw}/stewards`, { scope: "document", nodePattern: folder, email: p[who].email, role: "reviewer" }, p.dana.apiKey), `steward ${who}`);
  }

  // Keys.
  const mint = async (who: Person, label: string, body: Record<string, unknown>) =>
    (await must(await jsonRequest(app, "POST", "/auth/keys", { label, ...body }, who.apiKey), `key ${label}`)).api_key as string;
  const keys: Keys = {
    owner: await mint(p.dana, "k-owner", { nest_id: nw }),
    ro: await mint(p.dana, "k-ro", { nest_id: nw, capability: "read" }),
    other: await mint(p.dana, "k-other", { nest_id: kb }),
    tom: await mint(p.tom, "k-tom", { nest_id: nw }),
    marcus: await mint(p.marcus, "k-marcus", { nest_id: nw }),
    rita: await mint(p.rita, "k-rita", { nest_id: nw }),
    chris: await mint(p.chris, "k-chris", { nest_id: nw }),
    sam: await mint(p.sam, "k-sam", {}),
  };

  const rules = { L1: "L1", L2: "L2", F1: "F1", F2: "F2", F3: "F3", F4: "F4" } as World["rules"];
  const w: World = { app, env, nw, kb, fin, p, keys, rules, collab, notes, missing };

  if (!opts.noRules) {
    // L2: Priya's scheduled distill from fin into nw, Fridays 17:00 (existing distill schedules).
    const l2 = await jsonRequest(app, "POST", "/distill/schedules", {
      name: L2_NAME,
      nest_id: nw,
      // Q8: the existing source kinds are github, site, gdrive and mcp (mcp cannot be
      // scheduled); none is a nest. The PRD's "source fin" is sent as source_nest_id
      // beside a site source.
      source: { kind: "site", url: "https://finance.northwind.test/pricing/" },
      source_nest_id: fin,
      every_minutes: 10080,
      weekday: 5,
      at_time: "17:00",
      time_zone: TZ,
    }, p.priya.apiKey);
    if (l2.status < 300 && l2.data?.schedule?.id) rules.L2 = l2.data.schedule.id;
    else missing.push(`L2 distill schedule: ${l2.status} ${JSON.stringify(l2.data)}`);

    // F1–F4 through the Memory route, then approved in the existing review queue.
    for (const id of ["F1", "F2", "F3", "F4"] as const) {
      const spec = RULES[id];
      const created = await jsonRequest(app, "POST", memoryPath(nw, "/rules"), { kind: "forget", name: spec.name, config: spec.config }, p[spec.author].apiKey);
      if (created.status !== 201 || !created.data?.rule_id) {
        missing.push(`create ${id}: ${created.status}`);
        continue;
      }
      rules[id] = created.data.rule_id;
      await approveRule(w, rules[id], spec.author === "chris" ? p.dana : p.chris);
    }
    // L1's Memory id: whatever the list calls it.
    const list = await jsonRequest(app, "GET", memoryPath(nw), undefined, p.dana.apiKey);
    const l1 = list.data?.learn?.find((r: any) => r.name === L1_NAME);
    if (l1?.id) rules.L1 = l1.id;
    const l2row = list.data?.learn?.find((r: any) => r.name === L2_NAME);
    if (l2row?.id) rules.L2 = l2row.id;
    if (!opts.noHistory) await seed(w, mergeHistory(defaultHistory(w, opts), opts.history));
  }
  if (opts.story4) await buildStory4(w);
  await settleSeals().catch(() => {});
  setClock(NOW);
  return w;
}

/** Approve a rule's agent document in the existing review queue. */
export async function approveRule(w: World, ruleId: string, by: Person) {
  const got = await jsonRequest(w.app, "GET", memoryPath(w.nw, `/rules/${ruleId}`), undefined, w.p.dana.apiKey);
  const nodeId = got.data?.rule?.node_id ?? got.data?.node_id ?? ruleId;
  const r = await jsonRequest(w.app, "POST", `/nests/${w.nw}/nodes/${nodeId}/approve`, {}, by.apiKey);
  if (r.status >= 300) w.missing.push(`approve ${ruleId}: ${r.status} ${JSON.stringify(r.data)}`);
  return r;
}

// ---------------------------------------------------------------- history seam (Q4)

export type History = {
  runs?: Array<{ rule: string; at: string; trigger?: "schedule" | "run_now"; status?: "ok" | "failed" | "budget_used" | "cap_reached"; due: number; judged: number; lines: number; reviewer?: PersonKey; cost_usd: number; model_calls?: number }>;
  costs?: Array<{ rule: string; at: string; usd: number }>;
  decisions?: Array<{ rule: string; at: string; decider: PersonKey; approved: boolean; self_approved?: boolean; count?: number }>;
  restores?: Array<{ rule: string; at: string; by: PersonKey; node_id?: string }>;
  learn_proposals?: Array<{ rule: string; at: string; proposed: number; approved: number }>;
  autopilot?: Array<{ rule: string; on: boolean; since: string }>;
  spend_this_month_usd?: number;
  used_this_week?: number;
  open_digests?: Array<{ rule: string; reviewer: PersonKey; filed_at: string; lines: Array<{ node_id: string; verdict: Verdict["verdict"]; reason: string; version?: number }> }>;
  next_looks?: Array<{ rule: string; node_id: string; next_look: string; reason: string }>;
  held?: Array<{ rule: string; node_id: string; version: number; verdict: Verdict["verdict"]; reason: string }>;
};

function defaultHistory(w: World, opts: WorldOptions): History {
  const r = w.rules;
  return {
    runs: [
      { rule: r.F1, at: "2026-12-07T06:00:00.000Z", due: 140, judged: 10, lines: 6, reviewer: "marcus", cost_usd: 0.29, model_calls: 10 },
      { rule: r.F1, at: "2026-12-14T06:00:00.000Z", due: 130, judged: 10, lines: 9, reviewer: "marcus", cost_usd: 0.21, model_calls: 10 },
      { rule: r.F2, at: "2026-12-15T06:00:00.000Z", due: 1, judged: 1, lines: 0, cost_usd: 0.09, model_calls: 1 },
      { rule: r.F2, at: "2026-12-16T06:00:00.000Z", due: 0, judged: 0, lines: 0, cost_usd: 0, model_calls: 0 },
      { rule: r.F3, at: "2026-12-02T06:00:00.000Z", due: 6, judged: 6, lines: 0, cost_usd: 0.2, model_calls: 6 },
      ...(opts.f3NotRunToday ? [] : [{ rule: r.F3, at: "2026-12-16T06:00:00.000Z", due: 0, judged: 0, lines: 0, cost_usd: 0, model_calls: 0 }]),
    ],
    costs: [{ rule: r.L1, at: "2026-12-10T12:00:00.000Z", usd: 2.41 }],
    learn_proposals: [{ rule: r.L1, at: "2026-12-10T12:00:00.000Z", proposed: 14, approved: 12 }],
    decisions: [
      { rule: r.F2, at: "2026-11-20T09:00:00.000Z", decider: "priya", approved: true, count: 38 },
      { rule: r.F2, at: "2026-11-20T09:00:00.000Z", decider: "priya", approved: false, count: 1 },
      { rule: r.F2, at: "2026-11-21T09:00:00.000Z", decider: "dana", approved: true, self_approved: true, count: 2 },
    ],
    autopilot: [{ rule: r.F2, on: true, since: "2026-12-02T00:00:00.000Z" }],
  };
}

function mergeHistory(a: History, b?: History): History {
  if (!b) return a;
  const out: any = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Array.isArray(v) ? [...((a as any)[k] ?? []), ...v] : v;
  return out;
}

/** Record history through the seam (Q4). Person keys are turned into user ids. */
export async function seed(w: World, h: History) {
  const id = (k?: PersonKey) => (k ? w.p[k].userId : undefined);
  const payload = {
    nestId: w.nw,
    ...h,
    runs: h.runs?.map((r) => ({ ...r, reviewer: id(r.reviewer) })),
    decisions: h.decisions?.map((d) => ({ ...d, decider: id(d.decider) })),
    restores: h.restores?.map((d) => ({ ...d, by: id(d.by) })),
    open_digests: h.open_digests?.map((d) => ({ ...d, reviewer: id(d.reviewer) })),
  };
  try {
    const mod: any = await import("../../src/memory/testing.js");
    await mod.seedMemoryHistory(payload);
  } catch (e) {
    w.missing.push(`seedMemoryHistory: ${(e as Error).message.split("\n")[0]}`);
  }
}

async function buildStory4(w: World) {
  const { app, kb, p } = w;
  const lost = await jsonRequest(app, "POST", memoryPath(kb, "/rules"), {
    kind: "forget",
    name: "Lost deals older than a year",
    config: { scope: { folders: ["/deals"], tags: [] }, due_when: { untouched_days: 365 }, prompt: "Retire a lost deal with no activity in a year.", cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" } },
  }, p.jordan.apiKey);
  // "Article refresh from tickets": a keep-current agent (Learn) in kb, paused by Jordan Kim.
  const agent = await jsonRequest(app, "POST", `/nests/${kb}/nodes`, { title: "Article refresh from tickets", content: "Refresh support articles from recent tickets.", type: "agent", folder: "agents" }, p.jordan.apiKey);
  const agentNode = agent.data?.node?.id as string;
  await jsonRequest(app, "PUT", `/nests/${kb}/metacognition/${agentNode}`, {
    enabled: true,
    persona: { name: "Article refresh from tickets", avatar: null },
    scope: { read: ["articles"], propose: ["articles"] },
    caps: { max_steps: 12, max_tokens: 300_000, max_seconds: 300, max_proposals: 5, max_comments: 5 },
    feeds: [],
    mcp_servers: [],
  }, p.jordan.apiKey);
  const sch = await jsonRequest(app, "POST", `/nests/${kb}/schedules`, { agent_node: agentNode, every_minutes: 10080 }, p.jordan.apiKey);
  if (sch.data?.schedule?.id) await jsonRequest(app, "PATCH", `/nests/${kb}/schedules/${sch.data.schedule.id}`, { enabled: false }, p.jordan.apiKey);
  else w.missing.push(`kb learn schedule: ${sch.status}`);
  if (lost.status !== 201) w.missing.push(`kb rules: ${lost.status}`);
  try {
    const mod: any = await import("../../src/memory/testing.js");
    await mod.seedMemoryHistory({
      nestId: kb,
      runs: [{ rule: lost.data?.rule_id, at: "2026-12-14T06:00:00.000Z", due: 22, judged: 22, lines: 22, reviewer: p.jordan.userId, cost_usd: 0.74 }],
      decisions: [
        { rule: lost.data?.rule_id, at: "2026-12-14T12:00:00.000Z", decider: p.sam.userId, approved: true, count: 20 },
        { rule: lost.data?.rule_id, at: "2026-12-14T12:00:00.000Z", decider: p.sam.userId, approved: false, count: 2 },
      ],
      open_digests: [{ rule: lost.data?.rule_id, reviewer: p.jordan.userId, filed_at: "2026-12-14T06:05:00.000Z", lines: [{ node_id: "nodes/deals/lost-deal-corvid-labs-2025", verdict: "retire", reason: "Lost deal — Corvid Labs (2025): no activity in 14 months." }] }],
    });
    // nw this month: 23 of 26 decided lines approved (story 4 fixture).
    await mod.seedMemoryHistory({
      nestId: w.nw,
      decisions: [
        { rule: w.rules.F1, at: "2026-12-14T12:00:00.000Z", decider: p.marcus.userId, approved: true, count: 23 },
        { rule: w.rules.F1, at: "2026-12-14T12:00:00.000Z", decider: p.marcus.userId, approved: false, count: 3 },
      ],
    });
  } catch (e) {
    w.missing.push(`story4 seed: ${(e as Error).message.split("\n")[0]}`);
  }
}

// ---------------------------------------------------------------- requests

export type Who = Person | string | "anon" | { cookie: string };

/** A REST request as a person (their API key), a raw key, a session cookie, or anonymous. */
export async function req(w: World, who: Who, method: string, path: string, body?: any) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Confirm-Billing": "true" };
  if (who !== "anon") {
    if (typeof who === "string") Object.assign(headers, authed(who));
    else if ("apiKey" in who) Object.assign(headers, authed(who.apiKey));
    else headers.Cookie = who.cookie;
  }
  const res = await w.app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, data, text };
}

/** A request with the person's browser session (Control room and Hootie accept sessions only). */
export const session = (w: World, who: Person, method: string, path: string, body?: any) => req(w, { cookie: who.cookie }, method, path, body);

export const memory = (w: World, who: Who, nest = w.nw) => req(w, who, "GET", memoryPath(nest));

/** Assert a REST error: status and `error` code. */
export function expectError(r: { status: number; data: any }, status: number, code: string) {
  expect(r.status, JSON.stringify(r.data)).toBe(status);
  expect(r.data?.error, JSON.stringify(r.data)).toBe(code);
}

/** Row text for copy assertions: every field of the row, so the copy may live in any of them. */
export const rowText = (row: any) => JSON.stringify(row ?? null);

export async function forgetRow(w: World, id: ForgetId | string, who: Who = w.p.dana) {
  const r = await memory(w, who);
  const name = (RULES as any)[id]?.name ?? id;
  return (r.data?.forget ?? []).find((x: any) => x.name === name || x.id === w.rules[id as ForgetId]);
}
export async function learnRow(w: World, name: string, who: Who = w.p.dana) {
  const r = await memory(w, who);
  return (r.data?.learn ?? []).find((x: any) => x.name === name);
}

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

/** Call an MCP tool on a nest's MCP endpoint. `key` undefined = no key. */
export async function mcpTool(w: World, key: string | undefined, nest: string, name: string, args: Record<string, unknown>) {
  const headers: Record<string, string> = { ...MCP_HEADERS };
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await w.app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  const text = await res.text();
  if (ct.includes("application/json")) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  } else {
    const line = text.split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice(6)) : { raw: text };
  }
  const contentText = String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? "");
  let data = body?.result?.structuredContent;
  if (data === undefined) {
    try {
      data = JSON.parse(contentText);
    } catch {
      data = undefined;
    }
  }
  return {
    httpStatus: res.status,
    body,
    data,
    text: contentText,
    raw: JSON.stringify(body),
    isError: body?.result?.isError === true || !!body?.error || res.status >= 400,
  };
}

/** `context_memory_rules` with a key, on `nest` (default nw). */
export const memoryTool = (w: World, key: string | undefined, args: Record<string, unknown>) =>
  mcpTool(w, key, (args.nest as string) ?? w.nw, "context_memory_rules", { nest: w.nw, ...args });

/** An MCP error carries its code somewhere in the result: assert it is there. */
export function expectToolError(r: { isError: boolean; raw: string; httpStatus: number }, code: string) {
  expect(r.isError, r.raw).toBe(true);
  expect(r.raw).toContain(code);
}

/** An agent tool (propose_retire, propose_merge, propose_new) over MCP with a key (Q7: tool name). */
export async function agentTool(w: World, key: string, name: string, args: Record<string, unknown>) {
  const first = await mcpTool(w, key, w.nw, name, args);
  if (first.isError && /unknown tool|not found|Unknown/i.test(first.raw)) return mcpTool(w, key, w.nw, `context_${name}`, args);
  return first;
}

// ---------------------------------------------------------------- notes, scheduler, digests

/** Create a note at a given time and publish it through review (create, submit, approve). */
export async function addNote(w: World, n: { folder: string; title: string; at?: string; tags?: string[]; content?: string; review_by?: string }, by: Person = w.p.dana): Promise<Note> {
  if (n.at) setClock(n.at);
  try {
    const body: any = { title: n.title, content: n.content ?? `# ${n.title}\n\nNotes.`, folder: n.folder.replace(/^\//, "") };
    if (n.tags) body.tags = n.tags;
    if (n.review_by) body.fields = { review_by: n.review_by };
    const d = await must(await jsonRequest(w.app, "POST", `/nests/${w.nw}/nodes`, body, by.apiKey), `note ${n.title}`);
    const id = d.node.id as string;
    if (d.node.status === "draft") {
      await jsonRequest(w.app, "POST", `/nests/${w.nw}/nodes/${id}/submit-review`, {}, by.apiKey);
      const approver = by.key === "chris" ? w.p.dana : w.p.chris;
      await must(await jsonRequest(w.app, "POST", `/nests/${w.nw}/nodes/${id}/approve`, {}, approver.apiKey), `approve ${n.title}`);
    }
    const note = { id, title: n.title, folder: n.folder };
    w.notes[n.title] = note;
    return note;
  } finally {
    if (n.at) setClock(NOW);
  }
}

/** Edit a note through the existing edit path (a new published version). */
export async function editNote(w: World, noteId: string, patch: Record<string, unknown>, by: Person = w.p.dana) {
  const r = await jsonRequest(w.app, "PATCH", `/nests/${w.nw}/nodes/${noteId}`, patch, by.apiKey);
  const node = (await jsonRequest(w.app, "GET", `/nests/${w.nw}/nodes/${noteId}`, undefined, by.apiKey)).data?.node;
  if (node?.status === "draft" || node?.pending_review) {
    await jsonRequest(w.app, "POST", `/nests/${w.nw}/nodes/${noteId}/submit-review`, {}, by.apiKey);
    await jsonRequest(w.app, "POST", `/nests/${w.nw}/nodes/${noteId}/approve`, {}, (by.key === "chris" ? w.p.dana : w.p.chris).apiKey);
  }
  return r;
}

export async function getNote(w: World, noteId: string, who: Person = w.p.dana) {
  return jsonRequest(w.app, "GET", `/nests/${w.nw}/nodes/${noteId}`, undefined, who.apiKey);
}

/** Run every Memory rule due at the faked now (Q3). */
export async function tick(at?: string) {
  if (at) setClock(at);
  const mod: any = await import("../../src/memory/scheduler.js");
  return mod.tickMemoryScheduler();
}

/** Digests (document_archive deletion requests) visible to a person in nw. */
export async function digestsOf(w: World, who: Person) {
  const r = await jsonRequest(w.app, "GET", `/nests/${w.nw}/deletion-requests`, undefined, who.apiKey);
  const list = (r.data?.requests ?? r.data?.deletion_requests ?? []) as any[];
  return list.filter((d) => d.kind === "document_archive" && (d.reviewer_id ?? d.reviewer?.id ?? d.assigned_to) === who.userId);
}

/** All digests in nw (as the owner). */
export async function allDigests(w: World) {
  const r = await jsonRequest(w.app, "GET", `/nests/${w.nw}/deletion-requests`, undefined, w.p.dana.apiKey);
  return ((r.data?.requests ?? r.data?.deletion_requests ?? []) as any[]).filter((d) => d.kind === "document_archive");
}

export const decide = (w: World, who: Who, requestId: string, approveLineIds: string[]) =>
  req(w, who, "POST", `${API}/nests/${w.nw}/deletion-requests/${requestId}/decide`, { approve_line_ids: approveLineIds });

export const run = (w: World, who: Who, rule: ForgetId | string) => req(w, who, "POST", memoryPath(w.nw, `/rules/${(w.rules as any)[rule] ?? rule}/run`));

/** Search the nest the way the UI does (existing search route). */
export async function searchNest(w: World, who: Person, q: string) {
  const r = await jsonRequest(w.app, "GET", `/nests/${w.nw}/search?q=${encodeURIComponent(q)}`, undefined, who.apiKey);
  return JSON.stringify(r.data);
}

/** My Work items for a person (existing route). */
export async function myWork(w: World, who: Person) {
  const r = await session(w, who, "GET", "/me/work");
  return r;
}

/** Hootie chat as a signed-in person; returns the SSE events. */
export async function hootieChat(w: World, who: Person, message: string, extra: Record<string, unknown> = {}) {
  const res = await w.app.request(`/nests/${w.nw}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: who.cookie },
    body: JSON.stringify({ message, ...extra }),
  });
  const text = await res.text();
  const events = text
    .split("\n\n")
    .filter(Boolean)
    .map((chunk: string) => {
      let event = "message";
      const dataLines: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      const raw = dataLines.join("\n");
      let data: any = raw;
      try {
        data = JSON.parse(raw);
      } catch {
        /* raw */
      }
      return { event, data };
    });
  return { status: res.status, text, events, cards: events.filter((e: any) => e.event === "card" && e.data?.kind === "confirm").map((e: any) => e.data) };
}

/** Press "Confirm" on a Hootie card: every action on it, as the existing confirm route takes them. */
export async function hootieConfirm(w: World, who: Person, card: { batch: string; actions?: Array<{ id: string }> }) {
  const res = await w.app.request("/hootie/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: who.cookie },
    body: JSON.stringify({ batch: card.batch, approve: (card.actions ?? []).map((a) => ({ id: a.id })) }),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* raw */
  }
  return { status: res.status, data, text };
}

/** A rule's lists (rule page tabs). */
const listOf = (data: any, key: string): any[] => (Array.isArray(data) ? data : data?.[key] ?? data?.items ?? data?.rows ?? []);
export async function runsOf(w: World, rule: string, who: Who = w.p.dana) {
  return listOf((await req(w, who, "GET", memoryPath(w.nw, `/rules/${rule}/runs`))).data, "runs");
}
export async function keptOf(w: World, rule: string, who: Who = w.p.dana) {
  return listOf((await req(w, who, "GET", memoryPath(w.nw, `/rules/${rule}/kept`))).data, "kept");
}
export async function retiredOf(w: World, rule: string, who: Who = w.p.dana) {
  return listOf((await req(w, who, "GET", memoryPath(w.nw, `/rules/${rule}/retired`))).data, "retired");
}
export const rulePage = (w: World, rule: string, who: Who = w.p.dana) => req(w, who, "GET", memoryPath(w.nw, `/rules/${rule}`));
/** Lines of a digest (deletion request). */
export const linesOf = (d: any): any[] => d?.lines ?? d?.items ?? [];
/** Was this request text sent to the model in any call? */
export const judged = (title: string) => model.requests.some((r) => JSON.stringify(r).includes(title));
/** Is the note archived (existing node read)? */
export async function isArchived(w: World, noteId: string) {
  const r = await getNote(w, noteId);
  return r.data?.node?.status === "archived" || r.data?.node?.archived === true || r.data?.archived === true || r.data?.error === "archived";
}

/** jsonRequest as a person (their API key). */
export const jsonRequestAs = (w: World, who: Person, method: string, path: string, body?: any) => jsonRequest(w.app, method, path, body, who.apiKey);

/** Restore / ask-restore a retired note. */
export const restore = (w: World, who: Who, nodeId: string) => req(w, who, "POST", memoryPath(w.nw, `/retired/${encodeURIComponent(nodeId)}/restore`));
export const askRestore = (w: World, who: Who, nodeId: string, note?: string) => req(w, who, "POST", memoryPath(w.nw, `/retired/${encodeURIComponent(nodeId)}/ask-restore`), note ? { note } : {});

/** Core module, imported per test so a missing core fails each test on its own. */
export const core = (): Promise<any> => import("../../src/memory/core.js");
