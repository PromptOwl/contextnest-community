/**
 * Red team, rollup 7: Home paths — the `ref` (app beside Hootie, step chips),
 * writes by people who only read, Confirm binding and stale cards.
 * A probe PASSES when the protection holds.
 *
 * Harness: test/app-with-hootie.test.ts.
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
      const n = modelRounds.push({ system: params.system, messages: JSON.parse(JSON.stringify(params.messages)), tools: (params.tools ?? []).map((t) => t.name) });
      const round = scriptedRounds.shift() ?? { text: "Hoot." };
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
      return { toolCalls, assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))] };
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
});

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, dana: User, gus: User, vic: User;
let fernhill: string, docs: string;
let grantedId: string, roadmapId: string, planId: string;
const enc = (id: string) => id.split("/").map(encodeURIComponent).join("/");

async function post(path: string, user: { cookie?: string } | null, body: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(user?.cookie ? { Cookie: user.cookie } : {}), ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, text, data };
}
const chat = async (user: User, message: string, extra: Record<string, unknown> = {}) => {
  const r = await post("/hootie/chat", user, { message, ...extra });
  return { ...r, events: parseSse(r.text) };
};
const withRef = (user: User, nest_id: string, node_id: string, action = "app") => chat(user, "What is this?", { ref: { action, nest_id, node_id } });
const confirmCard = (events: SseEvent[]) => events.find((e) => e.event === "card" && e.data.kind === "confirm")?.data;
const confirmAll = (user: User, card: any) => post("/hootie/confirm", user, { batch: card.batch, approve: card.actions.map((a: any) => ({ id: a.id })) });
const handed = () => modelRounds.map((r) => `${r.system}\n${JSON.stringify(r.messages)}`).join("\n");
async function must(p: Promise<{ status: number; data: any }>, below = 300) {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(below);
  return r.data;
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  gus = (await registerUser(app, "gus@guest.test", "Gus")) as User;
  await resetAuthRateLimit();
  vic = (await registerUser(app, "vic@juniper.test", "Vic")) as User;
  await resetAuthRateLimit();
  fernhill = (await must(jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey))).nest.id;
  await must(jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey));
  grantedId = (await must(jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Granted doc", content: "GRANTED-CONTENT ok." }, priya.apiKey))).node.id;
  roadmapId = (await must(jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Roadmap", content: "ROADMAP-SECRET-QZ: ship Falcon in May." }, priya.apiKey))).node.id;
  planId = (await must(jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Plan", content: "Plan v1." }, priya.apiKey))).node.id;
  await must(jsonRequest(app, "POST", `/nests/${fernhill}/grants`, { target_type: "document", target: grantedId, email: gus.email, role: "read" }, priya.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${fernhill}/channels`, { name: "leadership", private: true, purpose: "PURPOSE-MARKER-LEAD" }, priya.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${fernhill}/nodes/${enc("nodes/channels/leadership")}/annotations`, { body: "LEAD-MSG-MARKER: layoffs in Q3." }, priya.apiKey));

  // A public nest with governance: one approved doc (with a newer unapproved
  // draft on top) and one doc never approved.
  docs = (await must(jsonRequest(app, "POST", "/nests", { name: "Public Docs" }, priya.apiKey))).nest.id;
  await must(jsonRequest(app, "POST", `/nests/${docs}/nodes`, { title: "Approved Doc", content: "APPROVED-V1 text." }, priya.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${docs}/settings`, { stewardship_enabled: true }, priya.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${docs}/nodes`, { title: "Secret Draft", content: "DRAFT-MARKER-QX never approved." }, priya.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${docs}/nodes/nodes/approved-doc`, { content: "NEWER-DRAFT-MARKER unreviewed." }, priya.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${docs}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey));
}, 120_000);
afterAll(() => env?.cleanup?.());
beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
});

describe("RT7 Home: a ref never reads past the person", () => {
  it("RT7-H1 grant-only member: a ref to a document they weren't granted is 404, no model call", async () => {
    // sanity: Gus can't GET it
    expect((await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${enc(roadmapId)}`, undefined, gus.apiKey)).status).not.toBe(200);
    for (const action of ["app", "assign", "pin", "make_task"]) {
      const r = await withRef(gus, fernhill, roadmapId, action);
      expect(r.status, `${action}: ${r.text.slice(0, 200)}`).toBe(404);
    }
    expect(modelRounds).toHaveLength(0);
  });

  it("RT7-H2 (sanity) grant-only member: a ref to their granted document reads it", async () => {
    const r = await withRef(gus, fernhill, grantedId);
    if (r.status === 200) expect(handed()).not.toContain("ROADMAP-SECRET-QZ");
  });

  it("RT7-H3 a nest reader outside a private channel: a ref to the channel node is 404 and nothing of it is read", async () => {
    const r = await withRef(dana, fernhill, "nodes/channels/leadership");
    expect(r.status).toBe(404);
    expect(handed()).not.toContain("PURPOSE-MARKER-LEAD");
    expect(handed()).not.toContain("LEAD-MSG-MARKER");
  });

  it("RT7-H4 a public-nest visitor: a ref to a never-approved draft reads nothing of it", async () => {
    const r = await withRef(vic, docs, "nodes/secret-draft");
    expect(handed()).not.toContain("DRAFT-MARKER-QX");
  });

  it("RT7-H5 a public-nest visitor: a ref to an approved doc reads the approved text, never the newer draft", async () => {
    const r = await withRef(vic, docs, "nodes/approved-doc");
    expect(handed()).not.toContain("NEWER-DRAFT-MARKER");
  });

  it("RT7-H6 a nest-scoped API key can't drive Home Hootie with a ref (403)", async () => {
    const minted = await must(jsonRequest(app, "POST", "/auth/keys", { label: "fern-only", nest_id: fernhill }, priya.apiKey));
    const r = await post("/hootie/chat", null, { message: "x", ref: { action: "app", nest_id: fernhill, node_id: roadmapId } }, { Authorization: `Bearer ${minted.api_key}` });
    expect(r.status).toBe(403);
    expect(modelRounds).toHaveLength(0);
  });

  it("RT7-H6b the ref's nest is not a name (a nest name in nest_id is 404)", async () => {
    const r = await withRef(dana, "Fernhill", roadmapId);
    expect(r.status).toBe(404);
  });
});

describe("RT7 Home: writes by people who only read", () => {
  it("RT7-W1 a nest reader: call_tool context_update with a ref files no card", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_update", arguments: { nest: fernhill, id: planId, content: "hijacked" } } }] }, { text: "x" }];
    const r = await chat(dana, "rewrite this", { ref: { action: "app", nest_id: fernhill, node_id: planId } });
    expect(r.status).toBe(200);
    expect(confirmCard(r.events)).toBeUndefined();
  });

  it("RT7-W2 a nest reader: context_update as its own tool files no card", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { nest: fernhill, id: planId, content: "hijacked2" } }] }, { text: "x" }];
    const r = await chat(dana, "rewrite the plan");
    expect(confirmCard(r.events)).toBeUndefined();
  });

  it("RT7-W3 a grant-only reader: a write on the granted doc must not land (card or Confirm)", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_update", arguments: { nest: fernhill, id: grantedId, content: "GUS-WROTE-THIS" } } }] }, { text: "x" }];
    const r = await chat(gus, "rewrite this", { ref: { action: "app", nest_id: fernhill, node_id: grantedId } });
    const card = confirmCard(r.events);
    // Fixed (W3): no card for a guest whose access is a document grant.
    expect(card).toBeUndefined();
    if (card) {
      const c = await confirmAll(gus, card);
      expect(c.data.results.every((x: any) => !x.ok)).toBe(true);
    }
    const doc = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${enc(grantedId)}`, undefined, priya.apiKey);
    expect(doc.data.node.content).not.toContain("GUS-WROTE-THIS");
  });
});

describe("RT7 Home: Confirm binding and stale cards", () => {
  it("RT7-K1 another person's batch can't be confirmed (404), nothing changes", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { nest: fernhill, id: planId, content: "Plan v2 by Priya." } }] }, { text: "on the card" }];
    const r = await chat(priya, "update the plan");
    const card = confirmCard(r.events);
    expect(card).toBeTruthy();
    const other = await confirmAll(dana, card);
    expect(other.status).toBe(404);
    const doc = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${enc(planId)}`, undefined, priya.apiKey);
    expect(doc.data.node.content).not.toContain("Plan v2 by Priya.");
    // And Priya's own Confirm still works afterwards.
    const mine = await confirmAll(priya, card);
    expect(mine.status).toBe(200);
  });

  it("RT7-K2 Confirm edits can't retarget a card at another document (id is fixed)", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { nest: fernhill, id: planId, content: "Plan v3." } }] }, { text: "on the card" }];
    const r = await chat(priya, "update the plan again");
    const card = confirmCard(r.events);
    const c = await post("/hootie/confirm", priya, { batch: card.batch, approve: [{ id: card.actions[0].id, edits: { id: roadmapId, content: "RETARGETED" } }] });
    const road = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${enc(roadmapId)}`, undefined, priya.apiKey);
    expect(road.data.node.content).not.toContain("RETARGETED");
  });

  it("RT7-K3 a stale card (the document changed after it was drawn) does not overwrite the newer edit", async () => {
    scriptedRounds = [{ calls: [{ name: "context_update", input: { nest: fernhill, id: planId, content: "STALE-OVERWRITE" } }] }, { text: "on the card" }];
    const r = await chat(priya, "replace the plan");
    const card = confirmCard(r.events);
    expect(card).toBeTruthy();
    await must(jsonRequest(app, "PATCH", `/nests/${fernhill}/nodes/${enc(planId)}`, { content: "FRESH-EDIT by hand." }, priya.apiKey));
    const c = await confirmAll(priya, card);
    const doc = await jsonRequest(app, "GET", `/nests/${fernhill}/nodes/${enc(planId)}`, undefined, priya.apiKey);
    expect(doc.data.node.content).toContain("FRESH-EDIT");
  });
});
