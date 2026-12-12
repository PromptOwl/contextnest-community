/**
 * The app with Hootie beside it (rollup 7, PROPOSED examples): the full-page
 * app link from PO-1585, with Hootie next to the app. Hootie there asks
 * about the view (`ref.action: "app"`), and every write it proposes waits on
 * the one Confirm card. The UI half (the link, the frame reload) is covered
 * in ui/src/lib/view-app-mode.test.ts and ui/src/lib/hootie-changes.test.ts.
 *
 * The real route, scope, MCP dispatcher, access checks and confirm run; only
 * the model is scripted.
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
let vic: User;
let fernhill: string;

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

const build = [
  { name: "app_write", input: { nest: "Fernhill", app: APP, file: "data", content: CSV } },
  { name: "app_write", input: { nest: "Fernhill", app: APP, file: "page", content: HTML } },
  { name: "app_write", input: { nest: "Fernhill", app: APP, file: "view" } },
];
const VIEW = "nodes/apps/customer-follow-ups/customer-follow-ups";
const PAGE = "nodes/apps/customer-follow-ups/customer-follow-ups-page";
const withApp = (user: User, message: string, node_id = VIEW, nest_id = fernhill, path = "/hootie/chat") =>
  post(path, user, { message, ref: { action: "app", nest_id, node_id } }).then((r) => ({ ...r, events: parseSse(r.text) }));
const retitle = { name: "app_edit", input: { nest: "Fernhill", app: APP, file: "page", old_string: "<ul id=l>", new_string: "<h1>Follow-ups</h1><ul id=l>" } };

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  vic = (await registerUser(app, "vic@juniper.test", "Vic")) as User;
  await resetAuthRateLimit();
  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey)).status).toBe(201);
  // The app, built the way Home builds it: one card, confirmed.
  scriptedRounds = [{ calls: build }, { text: "On the card." }];
  const r = await chat(priya, "build me a customer follow-ups app in Fernhill");
  const built = await confirmAll(priya, confirmCard(r.events));
  expect(built.data.results.every((x: any) => x.ok), built.text).toBe(true);
});
afterAll(() => env?.cleanup?.());
beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
});

describe("The app with Hootie beside it", () => {
  it("EX-3: Hootie reads the view first and is told \"this app\" means it; neither its title nor its id is outside the documents", async () => {
    scriptedRounds = [{ text: "It tracks follow-ups." }];
    const r = await withApp(priya, "What does this app track?");
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    const system = modelRounds[0].system;
    const docs = system.indexOf("<documents>");
    expect(docs).toBeGreaterThan(0);
    expect(system.slice(0, docs)).toMatch(/has this app open beside you/);
    expect(system.slice(0, docs)).not.toContain(VIEW);
    expect(system.slice(docs).split("\n\n---\n\n")[0]).toContain(`Id: ${VIEW}`);
    // The app tools are there, as on Home.
    expect(modelRounds[0].tools).toEqual(expect.arrayContaining(["app_read", "app_edit", "app_write"]));
  });

  let card: any;
  it("EX-4: a change Hootie proposes waits on the Confirm card: nothing changes before Confirm", async () => {
    scriptedRounds = [{ calls: [retitle] }, { text: "It's on the card." }];
    const r = await withApp(priya, "Put a heading on this app");
    expect(r.status).toBe(200);
    card = confirmCard(r.events);
    expect(card?.actions.map((a: any) => a.title)).toEqual([`Change the page of ${APP}`]);
    expect((await getNode(fernhill, PAGE)).data.node.content).not.toContain("<h1>Follow-ups</h1>");
  });

  it("EX-4: Confirm writes it, as Priya", async () => {
    const r = await confirmAll(priya, card);
    expect(r.status, r.text).toBe(200);
    expect(r.data.results.every((x: any) => x.ok), r.text).toBe(true);
    expect((await getNode(fernhill, PAGE)).data.node.content).toContain("<h1>Follow-ups</h1>");
  });

  it("EX-6 (denied): a reader asks for a change: no card, the app is unchanged", async () => {
    const before = (await getNode(fernhill, PAGE)).data.node.content;
    scriptedRounds = [{ calls: [{ ...retitle, input: { ...retitle.input, old_string: "<h1>Follow-ups</h1>", new_string: "<h1>Mine</h1>" } }] }, { text: "I can't." }];
    const r = await withApp(dana, "Rename this app's heading to Mine");
    expect(r.status).toBe(200);
    expect(confirmCard(r.events)).toBeUndefined();
    const result = JSON.stringify(modelRounds[1].messages.at(-1).content);
    expect(result).toMatch(/read|can't|cannot/i);
    expect((await getNode(fernhill, PAGE)).data.node.content).toBe(before);
  });

  it("EX-7 (denied): the app of a nest the person isn't in is a missing one: 404, no model call", async () => {
    const r = await withApp(vic, "What does this app track?");
    expect(r.status).toBe(404);
    expect(modelRounds).toHaveLength(0);
  });

  it("EX-7 (denied): someone removed from the nest gets the same 404, no model call", async () => {
    const rex = (await registerUser(app, "rex@fernhill.test", "Rex")) as User;
    await resetAuthRateLimit();
    expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: rex.email, permission: "write" }, priya.apiKey)).status).toBe(201);
    expect((await withApp(rex, "What does this app track?")).status).toBe(200);
    modelRounds = [];
    const row = (await jsonRequest(app, "GET", `/nests/${fernhill}/collaborators`, undefined, priya.apiKey)).data.collaborators.find((c: any) => c.email === rex.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${fernhill}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBeLessThan(300);
    expect((await withApp(rex, "What does this app track?")).status).toBe(404);
    expect(modelRounds).toHaveLength(0);
  });

  it("EX-7 (denied): sent to a nest's own Hootie, or for a document that isn't there: 404, no model call", async () => {
    expect((await withApp(priya, "x", VIEW, fernhill, `/nests/${fernhill}/chat`)).status).toBe(404);
    expect((await withApp(priya, "x", "nodes/apps/no-such-app/no-such-app")).status).toBe(404);
    expect(modelRounds).toHaveLength(0);
  });
});
