/**
 * PO-1955, review rounds 1 and 2: Hootie's card for a schedule of the person's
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

/** ed asks Home Hootie to act on a schedule: the rows of the card, and all that ed and the model got. */
async function card(args: Record<string, unknown>) {
  given = [];
  rounds = [{ calls: [{ name: "call_tool", input: { tool: "context_distill_schedules", arguments: args } }] }, { text: "Done." }];
  const text = await post("/hootie/chat", { message: "please do this with my distills" });
  const cards = [...text.matchAll(/^data: ?(.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((d) => d?.kind === "confirm");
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

  it("a call that names another nest shows neither the schedule's name nor its nest", async () => {
    const id = await schedule(who.ed, n1, { name: NAME });
    const r = await card({ action: "delete", id, nest: n2 });
    expect(r.rows).toEqual({ Schedule: "not one of yours, or no longer there" });
    expect(r.action.nest_name).toBe(await nestName(n2));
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
