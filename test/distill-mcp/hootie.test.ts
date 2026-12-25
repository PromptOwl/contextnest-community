/**
 * PO-1955, EX-48, EX-91 and EX-92: Hootie with the three distill tools. The
 * model is scripted (as in hootie-confirm.test.ts); the route, the provider,
 * the confirm cards and the tools are real. The fixtures are in harness.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { playRound, type ScriptedRound } from "../../src/hootie/scripted-model.js";
import { describeModelError, ModelRefusedError, ToolsRejectedError } from "../../src/hootie/model.js";
import { ACME, app, boot, fresh, pastJob, schedule, scheduleRow, scheduleRows, settle, shutdown, who, writesNothing } from "./harness";

let rounds: ScriptedRound[] = [];
/** The messages that the model was given, for each round. */
let given: any[][] = [];
let n1 = "";
let n2 = "";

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
  process.env.HOOTIE_ENABLED = "true";
  await boot();
}, 120_000);
afterAll(async () => {
  vi.doUnmock("../../src/hootie/model.js");
  delete process.env.HOOTIE_ENABLED;
  await shutdown();
});
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
  rounds = [];
  given = [];
});
afterEach(settle);

async function post(path: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = (await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.ed.cookie }, body: JSON.stringify(body) })) as Response;
  return { status: res.status, text: await res.text() };
}
/** `ed` asks Home Hootie, and the model calls one tool. */
async function ask(message: string, tool: string, args: Record<string, unknown>) {
  rounds = [{ calls: [{ name: "call_tool", input: { tool, arguments: args } }] }, { text: "Done." }];
  const r = await post("/hootie/chat", { message });
  expect(r.status, r.text).toBe(200);
  const events = r.text.split("\n\n").flatMap((chunk) => {
    const event = /^event: ?(.*)$/m.exec(chunk)?.[1];
    const data = /^data: ?(.*)$/m.exec(chunk)?.[1];
    return event && data ? [{ event, data: JSON.parse(data) }] : [];
  });
  expect(given.length, "the model saw the result of the tool").toBeGreaterThanOrEqual(2);
  const result = given[1]!.at(-1).content[0] as { content: unknown; is_error?: boolean };
  return {
    result: String(result.content),
    isError: result.is_error === true,
    statuses: events.filter((e) => e.event === "status").map((e) => e.data.text as string),
    cards: events.filter((e) => e.event === "card" && e.data.kind === "confirm").map((e) => e.data),
  };
}
const confirm = async (card: any, strong = false) => {
  const r = await post("/hootie/confirm", { batch: card.batch, approve: [{ id: card.actions[0].id }], ...(strong ? { strong: true } : {}) });
  return { status: r.status, data: JSON.parse(r.text) };
};
const CREATE = { action: "create", name: "X", url: ACME, every_minutes: 60 };

describe("Home Hootie", () => {
  it("EX-48 a create that also names nest_id is not run: the tool does not take that argument", async () => {
    await writesNothing([n1, n2], async () => {
      const r = await ask("schedule Acme every hour", "context_distill_schedules", { ...CREATE, nest: n1, nest_id: n2 });
      expect(r.result).toMatch(/^Not run: context_distill_schedules takes only these arguments: /m);
      expect(r.isError).toBe(true);
      expect(r.cards).toEqual([]);
    });
  });

  it("EX-91 the schedules list runs with no card", async () => {
    await schedule(who.ed, n1, { name: "Acme docs" });
    const r = await ask("list my distill schedules", "context_distill_schedules", { action: "list" });
    expect(r.isError, r.result).toBe(false);
    expect(r.result).toContain("Acme docs");
    expect(r.cards).toEqual([]);
    expect(r.statuses.length).toBeGreaterThan(0);
    for (const s of r.statuses) expect(s).not.toMatch(/^Proposed:/);
  });

  it("EX-91 the jobs read runs with no card", async () => {
    await pastJob(who.ed, n1);
    const r = await ask("show my distill jobs", "context_distill_jobs", {});
    expect(r.isError, r.result).toBe(false);
    expect(r.result).toContain(ACME);
    expect(r.cards).toEqual([]);
    expect(r.statuses.length).toBeGreaterThan(0);
    for (const s of r.statuses) expect(s).not.toMatch(/^Proposed:/);
  });

  it("EX-92 a create is a confirm card: no schedule exists until the person confirms", async () => {
    const r = await ask("schedule Acme every hour", "context_distill_schedules", { ...CREATE, nest: n1 });
    expect(r.cards, r.result).toHaveLength(1);
    expect(r.cards[0]).toMatchObject({ kind: "confirm", strong: false, actions: [{ tool: "context_distill_schedules", nest_id: n1 }] });
    expect(await scheduleRows()).toEqual([]);
    const done = await confirm(r.cards[0]);
    expect(done.status).toBe(200);
    expect(done.data.results[0], JSON.stringify(done.data)).toMatchObject({ ok: true });
    expect(await scheduleRows()).toMatchObject([{ user_id: who.ed.userId, nest_id: n1, name: "X" }]);
  });

  it("EX-92 a delete is a confirm-strong card: nothing changes until the person confirms twice", async () => {
    const s = await schedule(who.ed, n1);
    const before = await scheduleRow(s);
    const r = await ask("delete my schedule Acme docs", "context_distill_schedules", { action: "delete", id: s });
    expect(r.cards, r.result).toHaveLength(1);
    expect(r.cards[0]).toMatchObject({ kind: "confirm", strong: true, actions: [{ tool: "context_distill_schedules", effect: "remove" }] });
    expect(await scheduleRow(s)).toEqual(before);
    expect((await confirm(r.cards[0])).status).toBe(409);
    expect(await scheduleRow(s)).toEqual(before);
    const done = await confirm(r.cards[0], true);
    expect(done.data.results?.[0], JSON.stringify(done.data)).toMatchObject({ ok: true });
    expect((await scheduleRow(s))!.deleted_at).not.toBeNull();
  });

  it("EX-92 the agent prompt that Home Hootie gives does not speak of an MCP address", async () => {
    const r = await ask("distill our Notion roadmap", "context_distill", { nest: n1, source: { kind: "mcp", what: "the Notion page Roadmap" } });
    expect(r.cards, r.result).toHaveLength(1);
    const done = await confirm(r.cards[0]);
    expect(done.data.results?.[0], JSON.stringify(done.data)).toMatchObject({ ok: true });
    expect(done.data.results[0].text).toContain("Read the Notion page Roadmap with your own tools");
    expect(done.data.results[0].text).not.toContain("on this MCP address");
  });
});

describe("a nest's own Hootie", () => {
  it("EX-92 the agent prompt that it gives does not speak of an MCP address", async () => {
    const { callAs } = await import("../../src/hootie/mcp-provider.js");
    const { resolvePrincipal } = await import("../../src/hootie/principal.js");
    const principal = await resolvePrincipal(who.ed.userId, who.ed.email, "https://s.test", { nestId: n1 });
    const nest = principal.resolveNest(undefined);
    const out = await callAs("context_distill", { nest: n1, source: { kind: "mcp", what: "the Notion page Roadmap" } }, nest, { principal, turn: { turnId: "t" }, client: { agent: "hootie" } as any }, "write");
    const text = typeof out === "string" ? out : out.text;
    expect(text).toContain("Read the Notion page Roadmap with your own tools");
    expect(text).not.toContain("on this MCP address");
  });
});
