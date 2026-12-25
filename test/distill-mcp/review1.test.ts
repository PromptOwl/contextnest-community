/**
 * PO-1955, review round 1: one group for each finding (B1, I1, I2, I3, I4),
 * as ruled in run/s5-review/rulings-r1.md. "control" marks what a fix must
 * leave as it is. The fixtures are in harness.ts; the model that Hootie talks
 * to is scripted, as in hootie.test.ts.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { playRound, type ScriptedRound } from "../../src/hootie/scripted-model.js";
import { describeModelError, ModelRefusedError, ToolsRejectedError } from "../../src/hootie/model.js";
import {
  ACME, all, app, boot, distill, DRAFT_TEXT, expectOk, expectRefused, expectStarted, fresh, HOUR, jobRows, jobs, jsonRequest, MARK, model, must, nestKey, nestMcp, noModelKey, ontology, pastJob, run, schedule, scheduleRow, schedules,
  SERVER, settle, shutdown, SITE, tick, who, writesNothing,
} from "./harness";

const BUNDLED = readFileSync(join(process.cwd(), "seeds", "distill-ontology.md"), "utf8").trim();
const FLAGS = { HOOTIE_ENABLED: "true", TEAM_CHAT_ENABLED: "true", EXPERIMENTAL_AGENT_STREAM: "true" };

let rounds: ScriptedRound[] = [];
/** The messages that the model was given, for each round. */
let given: any[][] = [];
let n1 = "";
let n2 = "";
let nestAddress = "";

beforeAll(async () => {
  vi.doMock("../../src/hootie/model.js", () => ({
    streamRound: async function* (params: { messages: any[] }) {
      const n = given.push(JSON.parse(JSON.stringify(params.messages)));
      return yield* playRound(rounds.shift() ?? { text: "Hoot." }, n);
    },
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    describeModelError,
    ModelRefusedError,
    ToolsRejectedError,
  }));
  Object.assign(process.env, FLAGS);
  await boot();
}, 120_000);
afterAll(async () => {
  vi.doUnmock("../../src/hootie/model.js");
  for (const k of Object.keys(FLAGS)) delete process.env[k];
  await shutdown();
});
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
  nestAddress = nestMcp(n1);
  rounds = [];
  given = [];
});
afterEach(settle);

const nestName = async (id: string) => (await all("SELECT name FROM nests WHERE id = ?", [id]))[0]!.name as string;

// ─── Hootie ─────────────────────────────────────────────────────────────────

/** The model calls one tool through call_tool, then ends its turn. */
const script = (tool: string, args: Record<string, unknown>) => {
  given = [];
  rounds = [{ calls: [{ name: "call_tool", input: { tool, arguments: args } }] }, { text: "Done." }];
};
/** What the tool answered to the model. */
function toolResult(): { text: string; isError: boolean } {
  expect(given.length, "the model saw the result of the tool").toBeGreaterThanOrEqual(2);
  const result = given[1]!.at(-1).content[0] as { content: unknown; is_error?: boolean };
  return { text: String(result.content), isError: result.is_error === true };
}
async function post(path: string, body: unknown): Promise<string> {
  const res = (await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.ed.cookie }, body: JSON.stringify(body) })) as Response;
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return text;
}
/** `ed` asks Home Hootie, in a conversation of their own. */
async function askHome(tool: string, args: Record<string, unknown>) {
  script(tool, args);
  const text = await post("/hootie/chat", { message: "please do this with my distills" });
  const cards = [...text.matchAll(/^data: ?(.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((d) => d?.kind === "confirm");
  return { ...toolResult(), cards };
}
/** The words that a person reads on a card for its one action. */
function wordsOf(card: any): string {
  expect(card.actions).toHaveLength(1);
  const a = card.actions[0];
  return [a.title, a.nest_name, a.caution, a.preview, ...a.fields.flatMap((f: any) => [f.label, f.value])].filter(Boolean).join("\n");
}

// ─── B1 ─────────────────────────────────────────────────────────────────────

const archive = async (id: string) => must(await jsonRequest(app, "POST", `/nests/${n1}/nodes/${id}/archive`, {}, who.o.apiKey));

/** Every prompt that the server's model got in the run that just started. */
async function prompts(): Promise<string[]> {
  await settle();
  expect((await jobRows()).map((j) => j.status)).toEqual(["done"]);
  expect(model.systems.length).toBeGreaterThanOrEqual(2);
  return model.systems;
}

const STARTS: Array<[string, () => Promise<unknown>]> = [
  ["a start over MCP", async () => expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }))],
  ["a start over REST", async () => must(await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey))],
  ["run now", async () => expectStarted(await schedules(nestAddress, who.ed.apiKey, "run", { id: await schedule(who.ed, n1) }))],
  [
    "the scheduler",
    async () => {
      await schedule(who.ed, n1);
      expect(await tick(Date.now() + 2 * HOUR)).toHaveLength(1);
    },
  ],
];
const AGENT_STARTS: Array<[string, () => Promise<any>]> = [
  ["MCP", async () => expectOk(await distill(nestAddress, who.ed.apiKey, { url: ACME }))],
  ["REST", async () => must(await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey))],
];

describe("B1: an archived ontology counts as not approved", () => {
  it.each(STARTS)("B1 %s uses the bundled text, not the archived one", async (_name, start) => {
    await archive(await ontology(n1, true));
    await start();
    for (const s of await prompts()) {
      expect(s).not.toContain(MARK);
      expect(s).not.toContain(DRAFT_TEXT);
      expect(s).toContain(BUNDLED);
    }
  });

  it.each(AGENT_STARTS)("B1 the agent prompt over %s has the bundled text and names no copy in the nest", async (_name, start) => {
    await archive(await ontology(n1, true));
    noModelKey();
    const d = await start();
    expect(d.mode).toBe("agent");
    expect(d.prompt).not.toContain(MARK);
    expect(d.prompt).not.toContain(DRAFT_TEXT);
    expect(d.prompt).toContain(BUNDLED);
    expect(d.prompt).not.toContain("also in the nest");
    expect(d.prompt).not.toContain("nest copy");
  });

  it.each(STARTS)("B1 control: %s still uses an approved ontology that is not archived", async (_name, start) => {
    await ontology(n1, true);
    await start();
    for (const s of await prompts()) expect(s).toContain(MARK);
  });

  it.each(AGENT_STARTS)("B1 control: the agent prompt over %s still has an approved ontology that is not archived, and names it", async (_name, start) => {
    const id = await ontology(n1, true);
    noModelKey();
    const d = await start();
    expect(d.prompt).toContain(MARK);
    expect(d.prompt).toContain(`It is also in the nest as ${id}`);
  });

  it("B1 control: a distill leaves the archived ontology as it was", async () => {
    const id = await ontology(n1, true);
    await archive(id);
    const look = async () => [
      await all("SELECT * FROM approved_versions WHERE nest_id = ? AND node_id = ?", [n1, id]),
      must(await jsonRequest(app, "GET", `/nests/${n1}/nodes?archived=1&limit=200`, undefined, who.o.apiKey)),
    ];
    const before = await look();
    expect(JSON.stringify(before[1])).toContain("default-ontology");
    expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }));
    await settle();
    expect(await look()).toEqual(before);
  });
});

// ─── I1 ─────────────────────────────────────────────────────────────────────

const NAME = "Bakery price watch";
/** Each action on a schedule that exists, and what the row must be first. */
const ACTIONS: Array<[string, Record<string, unknown>, Parameters<typeof schedule>[2]]> = [
  ["update", { enabled: false }, {}],
  ["delete", {}, {}],
  ["restore", {}, { deleted: true }],
  ["run", {}, {}],
];

describe("I1: Hootie's card says which schedule, and which nest", () => {
  it.each(ACTIONS)("I1 the card for %s shows the schedule's name and its nest, and not the id", async (action, args, row) => {
    const id = await schedule(who.ed, n1, { name: NAME, ...row });
    const r = await askHome("context_distill_schedules", { action, id, ...args });
    expect(r.cards, r.text).toHaveLength(1);
    const words = wordsOf(r.cards[0]);
    expect(words).toContain(NAME);
    expect(words).toContain(await nestName(n1));
    expect(words).not.toContain(id);
  });

  it("I1 the card has a title of its own for each action", async () => {
    const titles: string[] = [];
    for (const [action, args, row] of ACTIONS) {
      const id = await schedule(who.ed, n1, { name: NAME, ...row });
      titles.push((await askHome("context_distill_schedules", { action, id, ...args })).cards[0].actions[0].title);
    }
    expect(new Set(titles).size, titles.join(" | ")).toBe(ACTIONS.length);
  });

  it("I1 control: with two schedules of one name, the confirmed one is deleted and the other is not", async () => {
    const [a, b] = [await schedule(who.ed, n1, { name: NAME }), await schedule(who.ed, n1, { name: NAME })];
    const [card] = (await askHome("context_distill_schedules", { action: "delete", id: a })).cards;
    await post("/hootie/confirm", { batch: card.batch, approve: [{ id: card.actions[0].id }], strong: true });
    expect((await scheduleRow(a))!.deleted_at).not.toBeNull();
    expect((await scheduleRow(b))!.deleted_at).toBeNull();
  });

  it.each(ACTIONS)("I1 control: %s with the id of another person's schedule shows no name and no nest, the same as an id of nobody", async (action, args, row) => {
    const plan = "Quiet acquisition plan";
    const hidden = "Nest that ed cannot open";
    const n3 = must(await jsonRequest(app, "POST", "/nests", { name: `${hidden} ${action}` }, who.o.apiKey)).nest.id;
    /** All that the model and the person got, with the id taken out. */
    const seen = async (id: string) => {
      const r = await askHome("context_distill_schedules", { action, id, ...args });
      return JSON.stringify({ text: r.text.replace(/nest_content_[0-9a-f]+/g, "fence"), isError: r.isError, words: r.cards.map(wordsOf) }).replaceAll(id, "ID");
    };
    const nobody = await seen("dsch_00000000-0000-4000-8000-000000000000");
    for (const nest of [n3, n1]) {
      const got = await seen(await schedule(who.o, nest, { name: plan, ...row }));
      expect(got).not.toContain(plan);
      expect(got).not.toContain(hidden);
      expect(got).not.toContain(await nestName(nest));
      expect(got).toBe(nobody);
    }
  });
});

// ─── I2 ─────────────────────────────────────────────────────────────────────

const FIXED_SOURCE = "The source cannot be changed. Create a new schedule instead.";
const NOTHING = "Nothing to change. Give name, enabled, every_minutes or at_time.";
const OTHER = "https://other.test/";

describe("I2: an update never says that it changed something when it did not", () => {
  it.each([
    ["url", { url: OTHER }, FIXED_SOURCE],
    ["source", { source: { kind: "site", url: OTHER } }, FIXED_SOURCE],
    ["url and a name", { url: OTHER, name: "New name" }, FIXED_SOURCE],
    ["source and enabled", { source: { kind: "site", url: OTHER }, enabled: false }, FIXED_SOURCE],
    ["only the id", {}, NOTHING],
    ["only weekday", { weekday: 3 }, NOTHING],
    ["only time_zone", { time_zone: "Europe/London" }, NOTHING],
    ["weekday and time_zone, and no at_time", { weekday: 3, time_zone: "Europe/London" }, NOTHING],
  ])("I2 an update with %s is refused on both addresses, and the row stays as it was", async (_name, args, message) => {
    const id = await schedule(who.ed, n1);
    for (const path of [nestAddress, SERVER]) {
      await writesNothing([n1], async () => expectRefused(await schedules(path, who.ed.apiKey, "update", { id, ...args }), "VALIDATION_FAILED", message));
    }
  });

  it.each([
    ["name", { name: "New name" }, { name: "New name", every_minutes: 60 }],
    ["enabled", { enabled: false }, { enabled: false, status: "inactive" }],
    ["every_minutes", { every_minutes: 120 }, { every_minutes: 120 }],
    ["at_time, time_zone and weekday", { at_time: "09:00", time_zone: "Europe/London", weekday: 3 }, { at_time: "09:00", time_zone: "Europe/London", weekday: 3, every_minutes: null }],
  ])("I2 control: an update of %s still works on both addresses", async (_name, args, want) => {
    for (const path of [nestAddress, SERVER]) {
      const id = await schedule(who.ed, n1);
      expect(expectOk(await schedules(path, who.ed.apiKey, "update", { id, ...args })).schedule).toMatchObject({ id, source: SITE, ...want });
    }
  });
});

// ─── I3 ─────────────────────────────────────────────────────────────────────

describe("I3: two access rules that had no test", () => {
  it.each(["read", "write"] as const)("I3 on /mcp a %s key for one nest that names no nest gets that nest's jobs and schedules only", async (capability) => {
    const here = [await pastJob(who.ed, n1), await schedule(who.ed, n1, { name: "In one" })];
    const there = [await pastJob(who.ed, n2), await schedule(who.ed, n2, { name: "In two" })];
    const key = await nestKey(who.ed, n1, capability);
    const [j, s] = [await jobs(SERVER, key), await schedules(SERVER, key, "list")];
    expect([...expectOk(j).jobs, ...expectOk(s).schedules].map((x: any) => x.id)).toEqual(here);
    for (const leak of [...there, "In two", n2]) expect(JSON.stringify([j, s])).not.toContain(leak);
  });

  it("I3 a system key is told of no person's schedule in its nest", async () => {
    const id = await schedule(who.ed, n1, { name: "In one" });
    const key = must(await jsonRequest(app, "POST", "/systems", { name: `Sys ${n1.slice(0, 8)}`, capability: "write", nest_ids: [n1] }, who.o.apiKey)).api_key;
    for (const r of [await schedules(nestAddress, key, "list"), await schedules(SERVER, key, "list", { nest: n1 })]) {
      expect(expectOk(r)).toEqual({ schedules: [], nest_schedules: [] });
      for (const leak of [id, "In one", who.ed.email]) expect(JSON.stringify(r)).not.toContain(leak);
    }
  });
});

// ─── I4 ─────────────────────────────────────────────────────────────────────

const READS: Array<[string, Record<string, unknown>]> = [
  ["context_distill_jobs", {}],
  ["context_distill_schedules", { action: "list" }],
];
const NOT_OFFERED = "No such tool. find_tools lists them.";
const PRIVATE_SOURCE = "https://private-page.test/";
/** A job and a schedule of ed's that both name a source only ed may know of. */
async function privateDistills(): Promise<void> {
  await run("UPDATE distill_jobs SET url = ? WHERE id = ?", [PRIVATE_SOURCE, await pastJob(who.ed, n1)]);
  await schedule(who.ed, n1, { source: { kind: "site", url: PRIVATE_SOURCE } });
}

/** ed tags Hootie in a channel; Hootie answers in the background, as ed. */
async function tagHootie(place: string): Promise<void> {
  must(await jsonRequest(app, "POST", `/nests/${n1}/nodes/${place}/annotations`, { body: "@hootie what do my distills read?" }, who.ed.apiKey));
  await (await import("../../src/agents/ask-nest.js")).settleNestAsks();
}
const channel = async () => {
  must(await jsonRequest(app, "POST", `/nests/${n1}/channels`, { name: "bakers", purpose: "Bakery talk" }, who.o.apiKey));
  return "nodes/channels/bakers";
};
/**
 * Every way to ask Hootie where other people are. It does not answer in a
 * direct conversation (post-message.ts: channels only), so there is none here.
 */
const SHARED: Array<[string, () => Promise<() => Promise<unknown>>]> = [
  ["an answer posted in a channel", async () => ((id) => () => tagHootie(id))(await channel())],
  [
    "an answer to POST /ask about a channel",
    async () => (await channel(), () => post(`/nests/${n1}/ask`, { channel: "bakers", question: "what do my distills read?" })),
  ],
];

describe("I4: Hootie where other people are", () => {
  it.each(SHARED.flatMap(([where, ask]) => READS.map(([tool, args]) => [tool, where, args, ask] as const)))("I4 %s is not offered in %s, and the model gets no source", async (tool, _where, args, place) => {
    await privateDistills();
    const ask = await place();
    script(tool, args);
    await ask();
    expect(JSON.stringify(given)).not.toContain(PRIVATE_SOURCE);
    const r = toolResult();
    expect(r.text).toContain(NOT_OFFERED);
    expect(r.isError).toBe(true);
  });

  it.each(READS)("I4 control: %s still runs in the person's own conversation, with the source", async (tool, args) => {
    await privateDistills();
    const r = await askHome(tool, args);
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain(PRIVATE_SOURCE);
    expect(r.cards).toEqual([]);
  });
});
