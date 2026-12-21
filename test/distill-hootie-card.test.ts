/**
 * PO-1955, review round 1, I1: Hootie's card for a schedule of the person's own
 * in a nest that they can no longer open, or that is not the nest the call names.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { playRound, type ScriptedRound } from "../src/hootie/scripted-model.js";
import { describeModelError, ModelRefusedError, ToolsRejectedError } from "../src/hootie/model.js";
import { all, app, boot, fresh, removeFrom, schedule, settle, shutdown, who } from "./distill-mcp/harness";

const NAME = "Bakery price watch";
let rounds: ScriptedRound[] = [];
let given: unknown[] = [];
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
  process.env.HOOTIE_ENABLED = "true";
  await boot();
}, 120_000);
afterAll(async () => {
  vi.doUnmock("../src/hootie/model.js");
  delete process.env.HOOTIE_ENABLED;
  await shutdown();
});
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
});
afterEach(settle);

const nestName = async (id: string) => (await all("SELECT name FROM nests WHERE id = ?", [id]))[0]!.name as string;

/** ed asks Home Hootie to act on a schedule: the rows of the card, and all that ed and the model got. */
async function card(args: Record<string, unknown>) {
  given = [];
  rounds = [{ calls: [{ name: "call_tool", input: { tool: "context_distill_schedules", arguments: args } }] }, { text: "Done." }];
  const res = (await app.request("/hootie/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: who.ed.cookie },
    body: JSON.stringify({ message: "please do this with my distills" }),
  })) as Response;
  const text = await res.text();
  expect(res.status, text).toBe(200);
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
