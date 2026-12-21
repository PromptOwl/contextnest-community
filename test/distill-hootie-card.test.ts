/**
 * PO-1955, review rounds 1 and 2 and walk 1: Hootie's card for a schedule of the person's
 * own in a nest that they can no longer open, that is archived, or that is not
 * the nest the call names; and the tools that find_tools lists in a turn.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { playRound, type ScriptedRound } from "../src/hootie/scripted-model.js";
import { describeModelError, ModelRefusedError, ToolsRejectedError } from "../src/hootie/model.js";
import { all, app, boot, fresh, jsonRequest, must, removeFrom, run, schedule, settle, shutdown, who } from "./distill-mcp/harness";

const NAME = "Bakery price watch";
const FLAGS = { HOOTIE_ENABLED: "true", TEAM_CHAT_ENABLED: "true", EXPERIMENTAL_AGENT_STREAM: "true" };
let rounds: ScriptedRound[] = [];
let given: any[] = [];
let n1 = "";
let n2 = "";

beforeAll(async () => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { messages: unknown[] }) {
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
  vi.doUnmock("../src/hootie/model.js");
  for (const k of Object.keys(FLAGS)) delete process.env[k];
  await shutdown();
});
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
});
afterEach(settle);

const nestName = async (id: string) => (await all("SELECT name FROM nests WHERE id = ?", [id]))[0]!.name as string;

async function post(path: string, body: unknown): Promise<string> {
  const res = (await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.ed.cookie }, body: JSON.stringify(body) })) as Response;
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return text;
}

/** ed asks Home Hootie for these calls to context_distill_schedules: the cards, and all that ed got. */
async function ask(...calls: Array<Record<string, unknown>>) {
  given = [];
  rounds = [{ calls: calls.map((args) => ({ name: "call_tool", input: { tool: "context_distill_schedules", arguments: args } })) }, { text: "Done." }];
  const text = await post("/hootie/chat", { message: "please do this with my distills" });
  return { text, cards: [...text.matchAll(/^data: ?(.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((d) => d?.kind === "confirm") };
}
/** One call: the rows of its card, and all that ed and the model got. */
async function card(args: Record<string, unknown>) {
  const { text, cards } = await ask(args);
  expect(cards, text).toHaveLength(1);
  const [action] = cards[0].actions;
  return { action, rows: Object.fromEntries(action.fields.map((f: { label: string; value: string }) => [f.label, f.value])), everything: text + JSON.stringify(given) };
}

describe("Hootie's card for a schedule whose nest the person lost", () => {
  it.each(["update", "delete", "restore", "run"])("%s: shows the schedule's name, says that the nest can't be opened, and never names the nest", async (action) => {
    const id = await schedule(who.ed, n1, { name: NAME, deleted: action === "restore" });
    const lost = await nestName(n1);
    await removeFrom(n1, who.ed);
    const r = await card({ action, id, ...(action === "update" ? { enabled: false } : {}) });
    expect(r.rows).toMatchObject({ Schedule: NAME, Nest: "one that you can't open" });
    expect(r.action.nest_name).toBeNull();
    expect(r.everything).not.toContain(lost);
    expect(r.everything).not.toContain(n1);
  });

  it.each(["update", "delete", "restore", "run"])("W4 %s: no card for an id that the call would not find, only \"Schedule not found.\"", async (action) => {
    const args = { action, ...(action === "update" ? { enabled: false } : {}) };
    const mine = await schedule(who.ed, n1, { name: NAME });
    const theirs = await schedule(who.o, n1, { name: "Quiet plan" });
    // Another person's, nobody's, and ed's own in another nest than the call names.
    for (const call of [{ id: theirs }, { id: "dsch_nobody" }, { id: mine, nest: n2 }]) {
      const r = await ask({ ...args, ...call });
      expect(r.cards).toEqual([]);
      const result = given[1].at(-1).content[0];
      expect(result.is_error).toBe(true);
      expect(String(result.content)).toContain("Schedule not found.");
      for (const leak of [NAME, "Quiet plan"]) expect(r.text + JSON.stringify(given)).not.toContain(leak);
    }
  });
});

describe("W3: the delete card tells the truth about undo", () => {
  const UNDO = "The schedule moves to Deleted. You can restore it, paused.";
  const confirm = async (c: any) => JSON.parse(await post("/hootie/confirm", { batch: c.batch, approve: c.actions.map((a: any) => ({ id: a.id })), strong: true })).results;

  it("the first delete can be undone, and still asks twice; the second one can't", async () => {
    const first = await ask({ action: "delete", id: await schedule(who.ed, n1, { name: NAME }) });
    expect(first.cards[0]).toMatchObject({ strong: true, actions: [{ effect: "remove", undo: UNDO }] });
    const second = await ask({ action: "delete", id: await schedule(who.ed, n1, { name: NAME, deleted: true }) });
    expect(second.cards[0]).toMatchObject({ strong: true, actions: [{ effect: "remove" }] });
    expect(second.cards[0].actions[0]).not.toHaveProperty("undo");
  });

  it("only a delete says it", async () => {
    for (const args of [{ action: "update", enabled: false }, { action: "run" }]) {
      expect((await card({ ...args, id: await schedule(who.ed, n1) })).action).not.toHaveProperty("undo");
    }
  });

  it("a card that promised undo never deletes for good", async () => {
    const id = await schedule(who.ed, n1, { name: NAME });
    const { cards } = await ask({ action: "delete", id }, { action: "delete", id });
    expect((await confirm(cards[0])).map((r: any) => r.ok)).toEqual([true, false]);
    expect((await all("SELECT deleted_at FROM distill_schedules WHERE id = ?", [id]))[0]!.deleted_at).not.toBeNull();
  });
});

describe("W5: the card says the day and the pause in words", () => {
  it.each<[Record<string, unknown>, Record<string, string>]>([
    [{ at_time: "09:00", time_zone: "UTC", weekday: 5 }, { Day: "Friday" }],
    [{ at_time: "09:00", time_zone: "UTC", weekday: null }, { Day: "Every day" }],
    [{ enabled: false }, { Paused: "Yes" }],
    [{ enabled: true }, { Paused: "No" }],
  ])("update %j", async (args, want) => {
    const { rows } = await card({ action: "update", id: await schedule(who.ed, n1), ...args });
    expect(rows).toMatchObject(want);
    expect(Object.keys(rows)).not.toEqual(expect.arrayContaining(["Weekday"]));
    expect(Object.keys(rows)).not.toEqual(expect.arrayContaining(["Enabled"]));
  });
});

describe("Hootie's card for a schedule in an archived nest", () => {
  const archive = (id: string) => run("UPDATE nests SET archived_at = ? WHERE id = ?", [new Date().toISOString(), id]);

  it("names the nest to a person who can still open it", async () => {
    const id = await schedule(who.ed, n1, { name: NAME });
    await archive(n1);
    must(await jsonRequest(app, "GET", `/nests/${n1}/nodes`, undefined, who.ed.apiKey));
    expect((await card({ action: "delete", id })).rows).toMatchObject({ Schedule: NAME, Nest: await nestName(n1) });
  });

  it("does not name it to a person who was removed", async () => {
    const id = await schedule(who.ed, n1, { name: NAME });
    await removeFrom(n1, who.ed);
    await archive(n1);
    const r = await card({ action: "delete", id });
    expect(r.rows).toMatchObject({ Schedule: NAME, Nest: "one that you can't open" });
    expect(r.everything).not.toContain(await nestName(n1));
  });
});

describe("find_tools lists only the tools that the turn offers", () => {
  /** The names that find_tools gave the model for a query. */
  async function found(query: string, ask: () => Promise<unknown>): Promise<string[]> {
    given = [];
    rounds = [{ calls: [{ name: "find_tools", input: { query } }] }, { text: "Done." }];
    await ask();
    return [...String(given[1].at(-1).content[0].content).matchAll(/^## (\w+)/gm)].map((m) => m[1]!);
  }
  const home = () => post("/hootie/chat", { message: "which tools are there?" });
  const inChannel = () => post(`/nests/${n1}/ask`, { channel: "bakers", question: "which tools are there?" });
  /** A query, the tools that a shared turn in a nest is not offered, and one that it is. */
  const CASES: Array<[string, string[], string]> = [
    ["distill jobs schedules", ["context_distill_jobs", "context_distill_schedules"], "context_distill"],
    ["nest index create search", ["nest_index", "nest_create"], "context_search"],
  ];

  it.each(CASES)("%s", async (query, withheld, kept) => {
    must(await jsonRequest(app, "POST", `/nests/${n1}/channels`, { name: "bakers", purpose: "Bakery talk" }, who.o.apiKey));
    expect(await found(query, home)).toEqual(expect.arrayContaining([...withheld, kept]));
    const shared = await found(query, inChannel);
    expect(shared).toContain(kept);
    for (const name of withheld) expect(shared).not.toContain(name);
  });
});
