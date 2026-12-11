/**
 * PO-1661 EX-7: the calls one model round asks for run at once, and their
 * results go back in the order asked (src/hootie/agent.ts).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import type { HootieTool } from "../src/hootie/tools.js";
import { TurnContext } from "../src/hootie/turn.js";

let rounds: Array<{ messages: any[] }> = [];
beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (p: { messages: any[] }) {
      rounds.push({ messages: JSON.parse(JSON.stringify(p.messages)) });
      if (rounds.length === 1) {
        const calls = [
          { id: "a", name: "slow", input: { n: 1 } },
          { id: "b", name: "slow", input: { n: 2 } },
          { id: "c", name: "nope", input: {} },
        ];
        return { toolCalls: calls, assistant: calls.map((c) => ({ type: "tool_use", ...c })) };
      }
      yield "done";
      return { toolCalls: [], assistant: [{ type: "text", text: "done" }] };
    },
  }));
});
afterAll(() => vi.doUnmock("../src/hootie/model.js"));

// Rollup 7 made the turn required: its budget sets the call cap (was maxCalls).
const newTurn = () => new TurnContext({ nestId: null, turnId: "t", caller: { userId: "u1", email: "p@x.test" }, userText: "q" });

describe("PO-1661 EX-7 parallel tool calls", () => {
  it("EX-7 two calls in one round overlap; results keep the asked order; statuses come first", async () => {
    const { runAgent } = await import("../src/hootie/agent.js");
    const log: string[] = [];
    const slow: HootieTool = {
      name: "slow",
      description: "",
      input_schema: { type: "object" },
      kind: "read",
      status: (input: any) => `reading ${input.n}`,
      run: async (input: any) => {
        log.push(`start ${input.n}`);
        await new Promise((r) => setTimeout(r, input.n === 1 ? 150 : 50));
        log.push(`end ${input.n}`);
        return { content: `result ${input.n}` };
      },
    };
    const events: any[] = [];
    const started = Date.now();
    for await (const ev of runAgent({
      apiKey: "k",
      model: "m",
      system: "s",
      turns: [{ role: "user", content: "q" }],
      tools: [slow],
      turn: newTurn(),
      signal: new AbortController().signal,
      stillAllowed: async () => true,
    })) {
      events.push(ev);
    }
    const took = Date.now() - started;
    // Both started before either ended: they ran at once (150 ms, not 200).
    expect(log.slice(0, 2).sort()).toEqual(["start 1", "start 2"]);
    expect(took).toBeLessThan(195);
    expect(events.filter((e) => e.type === "status").map((e) => e.text)).toEqual(["reading 1", "reading 2"]);
    const results = rounds[1].messages.at(-1).content;
    expect(results.map((r: any) => r.tool_use_id)).toEqual(["a", "b", "c"]);
    expect(results[0].content).toContain("result 1");
    expect(results[1].content).toContain("result 2");
    expect(results[2].is_error).toBe(true);
  });

  it("EX-7 the access check still runs before any tool, and a lost person runs none", async () => {
    rounds = [];
    const { runAgent, AccessLostError } = await import("../src/hootie/agent.js");
    let ran = 0;
    let checks = 0;
    const tool: HootieTool = {
      name: "slow",
      description: "",
      input_schema: { type: "object" },
      kind: "read",
      status: () => "x",
      run: async () => {
        ran++;
        return { content: "x" };
      },
    };
    const go = async () => {
      for await (const _ of runAgent({
        apiKey: "k",
        model: "m",
        system: "s",
        turns: [{ role: "user", content: "q" }],
        tools: [tool],
        turn: newTurn(),
        signal: new AbortController().signal,
        // Allowed for the round, gone by the time tools would run.
        stillAllowed: async () => ++checks < 2,
      })) {
        /* drain */
      }
    };
    await expect(go()).rejects.toBeInstanceOf(AccessLostError);
    expect(ran).toBe(0);
  });
});
