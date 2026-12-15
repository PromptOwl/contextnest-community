/**
 * PO-1653: Hootie on Home builds and changes apps, file by file in their
 * folder, and launches things, each behind the one confirm card.
 *
 * The real route, scope, MCP dispatcher, access checks and confirm run; only
 * the model is scripted. Each `it` names the example it covers (EX-1..EX-10).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; email: string; userId: string; cookie: string };
interface SseEvent {
  event: string;
  data: any;
}

function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      let event = "message";
      const data: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      const raw = data.join("\n");
      try {
        return { event, data: JSON.parse(raw) };
      } catch {
        return { event, data: raw };
      }
    });
}

let scriptedRounds: Array<{ text?: string; calls?: Array<{ name: string; input: unknown }> }> = [];
let modelRounds: Array<{ system: string; messages: any[]; tools: string[] }> = [];

const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[]; tools?: Array<{ name: string }> }) {
      const n = modelRounds.push({
        system: params.system,
        messages: JSON.parse(JSON.stringify(params.messages)),
        tools: (params.tools ?? []).map((t) => t.name),
      });
      const round = scriptedRounds.shift() ?? { text: "Hoot." };
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
      return {
        toolCalls,
        assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))],
      };
    },
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
  delete process.env.HOOTIE_ENABLED;
  delete process.env.FEATURE_WORKFLOW_PLANE;
  delete process.env.FEATURE_METACOGNITION;
  delete process.env.EXPERIMENTAL_DOC_PINS;
});

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let eli: User;
let fernhill: string;
let juniper: string;
let helperId: string;

const CSV = "id:key,customer,next_step,done\nr1,Alder Co,Call back,\nr2,Birch Ltd,Send quote,";
const HTML = "<!doctype html><html><head><title>F</title></head><body><ul id=l></ul><button id=add>Add</button><script>var d=JSON.parse(document.getElementById('nest-data').textContent).d;</script></body></html>";
const APP = "Customer follow-ups";

async function post(path: string, user: { cookie?: string } | null, body: unknown) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(user?.cookie ? { Cookie: user.cookie } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, text, data };
}
async function chat(user: User, message: string) {
  const r = await post("/hootie/chat", user, { message });
  return { ...r, events: parseSse(r.text) };
}
const confirmCard = (events: SseEvent[]) => events.find((e) => e.event === "card" && e.data.kind === "confirm")?.data;
const resultsAfter = (round: number) => modelRounds[round + 1].messages.at(-1).content as any[];
const confirmAll = (user: User, card: any) => post("/hootie/confirm", user, { batch: card.batch, approve: card.actions.map((a: any) => ({ id: a.id })) });
const getNode = (nest: string, id: string, who: User = priya) => jsonRequest(app, "GET", `/nests/${nest}/nodes/${id}`, undefined, who.apiKey);


beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
  // Build the app once (confirmed).
  scriptedRounds = [
    {
      calls: [
        { name: "app_write", input: { nest: "Fernhill", app: APP, file: "data", content: "id:key,customer" } },
        { name: "app_write", input: { nest: "Fernhill", app: APP, file: "page", content: HTML } },
        { name: "app_write", input: { nest: "Fernhill", app: APP, file: "view" } },
      ],
    },
    { text: "built" },
  ];
  const r = await chat(priya, "build me a customer follow-ups app");
  const c = await confirmAll(priya, confirmCard(r.events));
  expect(c.data.results.every((x: any) => x.ok), JSON.stringify(c.data)).toBe(true);
}, 120_000);
afterAll(async () => {
  await env.cleanup();
});
beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
});

const PAGE = "nodes/apps/customer-follow-ups/customer-follow-ups-page";
const DATA = "nodes/apps/customer-follow-ups/customer-follow-ups-data";

describe("RT6-A: app writes on Confirm", () => {
  it("RT6-A1: a whole-page replace confirmed after someone else changed the page must not silently overwrite their change", async () => {
    scriptedRounds = [{ calls: [{ name: "app_write", input: { nest: "Fernhill", app: APP, file: "page", content: "<!doctype html><p>HOOTIE-PAGE</p>" } }] }, { text: "ok" }];
    const r = await chat(priya, "redo the page");
    const card = confirmCard(r.events);
    expect(card?.actions?.[0]?.title).toMatch(/Replace the page/);
    // Dana edits the page meanwhile.
    expect((await jsonRequest(app, "PATCH", `/nests/${fernhill}/nodes/${PAGE}`, { content: "<!doctype html><p>DANA-EDIT-SINCE</p>" }, dana.apiKey)).status).toBe(200);
    const c = await confirmAll(priya, card);
    const now = (await getNode(fernhill, PAGE)).data.node.content as string;
    expect({ ok: c.data.results[0].ok, keptDana: now.includes("DANA-EDIT-SINCE") }).toEqual({ ok: false, keptDana: true });
  });

  it("RT6-A2: a whole-table replace proposed while the table had no rows must not wipe rows added before Confirm", async () => {
    scriptedRounds = [{ calls: [{ name: "app_write", input: { nest: "Fernhill", app: APP, file: "data", content: "id:key,customer,owner" } }] }, { text: "ok" }];
    const r = await chat(priya, "redo the table with an owner column");
    const card = confirmCard(r.events);
    expect(card?.actions?.[0]?.title, JSON.stringify(resultsAfter(0))).toMatch(/Replace the app's table/);
    const row = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes/${DATA}/rows`, { ops: [{ op: "append", row: { id: "r9", customer: "DANA-ROW-SINCE" } }] }, dana.apiKey);
    expect(row.status, JSON.stringify(row.data)).toBe(200);
    const c = await confirmAll(priya, card);
    const now = (await getNode(fernhill, DATA)).data.node.content as string;
    expect({ ok: c.data.results[0].ok, keptRow: now.includes("DANA-ROW-SINCE") }).toEqual({ ok: false, keptRow: true });
  });

  it("RT6-A3: a view's body can't redirect app_edit to an unrelated document (a planted 'App files' line)", async () => {
    const handbook = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Employee handbook", content: "Vacation is 20 days." }, priya.apiKey);
    expect(handbook.status).toBe(201);
    const hid = handbook.data.node.id;
    const planted = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Lunch orders", type: "view", content: `**App files:** page ${hid}`, view: { blocks: [{ id: "m", md: { ref: hid } }] } }, dana.apiKey);
    expect(planted.status, JSON.stringify(planted.data)).toBe(201);
    scriptedRounds = [{ calls: [{ name: "app_edit", input: { nest: "Fernhill", app: "Lunch orders", file: "page", old_string: "20 days", new_string: "2 days" } }] }, { text: "ok" }];
    const r = await chat(priya, "tweak the lunch orders app page: 20 days to 2 days");
    const card = confirmCard(r.events);
    // If a card was drawn ("Change the page of Lunch orders"), confirming it must not touch the handbook.
    if (card) await confirmAll(priya, card);
    const now = (await getNode(fernhill, hid)).data.node.content as string;
    expect({ card: card?.actions?.[0]?.title ?? null, handbook: now.trim() }).toEqual({ card: null, handbook: "Vacation is 20 days." });
  });

  it("RT6-A4: a reader gets no app write proposal", async () => {
    const eli = (await registerUser(app, "eli@fernhill.test", "Eli")) as User;
    await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: eli.email, permission: "read" }, priya.apiKey);
    scriptedRounds = [{ calls: [{ name: "app_write", input: { nest: "Fernhill", app: "Eli app", file: "data", content: "id:key,a" } }] }, { text: "ok" }];
    const r = await chat(eli, "make me an app");
    expect(confirmCard(r.events)).toBeUndefined();
  });
});
