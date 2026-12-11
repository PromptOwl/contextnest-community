/**
 * The runner (runner.ts): one way every Hootie turn reaches the model. An
 * answer is never re-run because of its wording (PO-1720); a helper's clock
 * never runs past what its parent needs to answer.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

let scripted: Array<{ text?: string; calls?: Array<{ name: string; input: unknown }> }> = [];
let rounds: Array<{ messages: any[] }> = [];

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", async (orig) => ({
    ...((await orig()) as object),
    streamRound: async function* (params: { messages: any[] }) {
      const n = rounds.push({ messages: JSON.parse(JSON.stringify(params.messages)) });
      const round = scripted.shift() ?? { text: "Hoot." };
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `c${n}_${i}`, name: c.name, input: c.input }));
      return { toolCalls, assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))] };
    },
  }));
});
afterAll(() => vi.doUnmock("../src/hootie/model.js"));
beforeEach(() => {
  scripted = [];
  rounds = [];
});

async function setup() {
  const { runTurn } = await import("../src/hootie/runner.js");
  const { ModelRoute } = await import("../src/shared/model-route.js");
  const { TurnContext } = await import("../src/hootie/turn.js");
  const hr = { picked: "m", route: new ModelRoute({ apiKey: "k", baseUrl: null, source: "own" } as any, "m") };
  const turn = new TurnContext({ nestId: null, turnId: "t", caller: { userId: "u", email: "u@x.test" }, userText: "q" });
  let filed = 0;
  const propose = { name: "propose_it", description: "", input_schema: { type: "object" }, kind: "lookup", status: () => "Proposing", run: async () => ((filed += 1), { content: "Proposed." }) } as any;
  const events: any[] = [];
  const run = () =>
    runTurn(hr as any, {
      prompt: () => ({ system: "s" }),
      turns: [{ role: "user", content: "give it to Dana" }],
      tools: [propose],
      turn,
      fenceTag: "f",
      signal: new AbortController().signal,
      stillAllowed: async () => true,
      sink: (ev) => void events.push(ev),
    });
  return { run, events, filed: () => filed };
}

describe("runTurn", () => {
  it("PO-1720: an ordinary answer that says \"proposed\" is left alone: one round, no retry, no card", async () => {
    for (const said of ["Dana proposed the new pricing in March.", "I've proposed reassigning it to Dana.", "That is on the card the team printed."]) {
      rounds = [];
      scripted = [{ text: said }, { calls: [{ name: "propose_it", input: {} }] }, { text: "It's on the card." }];
      const { run, events, filed } = await setup();
      const out = await run();
      expect(out.answer).toBe(said);
      expect(rounds).toHaveLength(1);
      expect(filed()).toBe(0);
      expect(events.some((e) => e.type === "status")).toBe(false);
      expect(JSON.stringify(rounds)).not.toContain("Nothing was proposed");
    }
  });
  it("a proposal the model makes is one round of tools and one answer", async () => {
    scripted = [{ calls: [{ name: "propose_it", input: {} }] }, { text: "I've proposed it; it's on the card." }];
    const a = await setup();
    expect((await a.run()).answer).toBe("I've proposed it; it's on the card.");
    expect(a.filed()).toBe(1);
    expect(rounds).toHaveLength(2);
  });
});

describe("never an empty answer (PO-1674)", () => {
  it("an empty answer is asked for once more, without tools, on the person's own question", async () => {
    scripted = [{ text: "" }, { text: "Here is what I found." }];
    const { run } = await setup();
    const out = await run();
    expect(out.answer).toBe("Here is what I found.");
    expect(rounds).toHaveLength(2);
    const { EMPTY_RETRY } = await import("../src/hootie/runner.js");
    const last = rounds[1].messages.at(-1);
    expect(last.role).toBe("user");
    expect(JSON.stringify(last.content)).toContain("give it to Dana");
    expect(JSON.stringify(last.content)).toContain(EMPTY_RETRY.slice(0, 30));
  });
  it("still empty: the fixed line, never an empty bubble", async () => {
    scripted = [{ text: "" }, { text: "" }];
    const { run, events } = await setup();
    const { EMPTY_ANSWER } = await import("../src/hootie/runner.js");
    expect((await run()).answer).toBe(EMPTY_ANSWER);
    expect(events.filter((e) => e.type === "text").map((e) => e.text).join("")).toBe(EMPTY_ANSWER);
  });
});

describe("a helper's clock", () => {
  it("ends by the parent's `until`, not the helper's own budget", async () => {
    const { taskTool } = await import("../src/hootie/task-provider.js");
    const { TurnContext } = await import("../src/hootie/turn.js");
    const parent = new TurnContext({ nestId: null, turnId: "p", caller: { userId: "u", email: "u@x.test" }, userText: "x" });
    const ctx: any = { principal: { email: "u@x.test", userId: "u", resolveNest: () => null }, turn: parent, client: {}, seen: new Map(), names: new Map() };
    let aborted = 0;
    const started = Date.now();
    const tool = taskTool(ctx, [{ nestId: null, id: null, handle: null, title: "Slow", description: null, instructions: "Work.", tools: [], steps: 3 }], {
      toolsFor: () => [],
      until: Date.now() + 1_200,
      run: async function* (p) {
        await new Promise<void>((r) => p.signal.addEventListener("abort", () => ((aborted = Date.now() - started), r()), { once: true }));
      },
    });
    const out = await tool.run({ agent: "Slow", prompt: "go" }, new AbortController().signal);
    expect(out.content).toContain("ran out of time");
    expect(aborted).toBeGreaterThan(900);
    expect(aborted).toBeLessThan(5_000);
  });
});
