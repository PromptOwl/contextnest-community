/**
 * Hootie on Home, across nests (PO-1628 follow-up; One nest shape EX-20,
 * EX-32): POST /hootie/chat runs the same Hootie turn as a nest's
 * POST /nests/:id/chat, over every nest the signed-in person can read, with
 * the product's own MCP reads as its tools.
 *
 * The real route, scope, retrieval, MCP dispatcher, access checks and My Work
 * run; only the model is scripted (a fake of `streamRound`), and
 * `handleToolCall` is observed, never replaced.
 *
 *   H-A1  an answer across nests cites the document with its nest
 *   H-A2  (denied) a person in Juniper only gets nothing from Fernhill
 *   H-A3  (denied) …including through my_plate
 *   H-A4  (denied) a registry read naming Fernhill is refused exactly like a
 *         nest that does not exist
 *   H-A5  a registry read runs as the person, through the MCP op, logged as Hootie's
 *   H-A6  (denied) an API key is refused
 *   EX-32 "what's on my plate?" → the rail's items as a card, each with its nest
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
let mcpCalls: Array<{ tool: string; args: any; ctx: any }> = [];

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
  vi.doMock("../src/mcp/tools.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../src/mcp/tools.js")>();
    return {
      ...actual,
      handleToolCall: async (tool: string, args: any, ctx: any) => {
        // Home lists the nests' skills every turn (hootie-skills.test.ts covers it).
        if (!(tool === "context_list" && args?.type === "skill")) mcpCalls.push({ tool, args: JSON.parse(JSON.stringify(args)), ctx: { ...ctx, storage: undefined, queryEngine: undefined, versionManager: undefined } });
        return actual.handleToolCall(tool, args, ctx);
      },
    };
  });
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
  vi.doUnmock("../src/mcp/tools.js");
});

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let fernhill: string;
let juniper: string;
let secretId: string;
let termsId: string;

const SECRET_TITLE = "Fernhill pricing secret";
const FERN_SENTINEL = "FERN_SENTINEL_7781";
const TERMS_TITLE = "Juniper renewal terms";
const PRIYA_FERN_TASK = "Redlines on the Bluewater DPA";
const PRIYA_JUN_TASK = "Kickoff deck for Granite Partners";
const DANA_JUN_TASK = "Update the incident escalation SOP";

async function chatRaw(user: { cookie?: string; apiKey?: string } | null, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await app.request("/hootie/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(user?.cookie ? { Cookie: user.cookie } : {}), ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}
async function chat(user: User, message: string) {
  const { status, text } = await chatRaw(user, { message });
  return { status, text, events: parseSse(text) };
}
const done = (events: SseEvent[]) => events.find((e) => e.event === "done")!.data;
const resultsAfter = (round: number) => modelRounds[round + 1].messages.at(-1).content as any[];

/** Nothing of Fernhill — its name, its id, its document — anywhere in `text`. */
function expectNoFernhill(text: string) {
  for (const needle of ["Fernhill", fernhill, SECRET_TITLE, secretId, FERN_SENTINEL, PRIYA_FERN_TASK]) {
    expect(text, `leaked ${needle}`).not.toContain(needle);
  }
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();

  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  juniper = (await jsonRequest(app, "POST", "/nests", { name: "Juniper rollout" }, priya.apiKey)).data.nest.id;
  for (const n of [fernhill, juniper]) {
    await jsonRequest(app, "PATCH", `/nests/${n}/settings`, { task_rules: { ticket_numbering: false } }, priya.apiKey);
  }
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBe(201);

  const create = async (nest: string, body: Record<string, unknown>) => {
    const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data.node.id as string;
  };
  secretId = await create(fernhill, { title: SECRET_TITLE, content: `# Pricing\n\nThe renewal discount floor is 31%. ${FERN_SENTINEL}` });
  termsId = await create(juniper, { title: TERMS_TITLE, content: "# Renewal terms\n\nRenewal notice is due 60 days before the term ends." });
  await create(fernhill, { title: PRIYA_FERN_TASK, content: "x", type: "task", tags: ["todo"], assignee: priya.email, due: "2026-12-05" });
  await create(juniper, { title: PRIYA_JUN_TASK, content: "x", type: "task", tags: ["todo"], assignee: priya.email, due: "2026-12-11" });
  await create(juniper, { title: DANA_JUN_TASK, content: "x", type: "task", tags: ["todo"], assignee: dana.email, due: "2026-12-10" });
}, 120_000);

beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
  mcpCalls = [];
});

afterAll(async () => {
  delete process.env.HOOTIE_ENABLED;
  await env.cleanup();
});

describe("H-A6 (denied): only a signed-in person asks", () => {
  it("an API key is refused before anything runs, as on a nest's Hootie", async () => {
    const { status, text } = await chatRaw(null, { message: "renewal terms" }, { Authorization: `Bearer ${priya.apiKey}` });
    expect(status).toBe(403);
    expect(JSON.parse(text).reason).toBe("session_required");
    expect(modelRounds).toEqual([]);
  });

  it("an open document needs a nest: node_id on Home is not a document", async () => {
    const { status } = await chatRaw(priya, { message: "this?", node_id: termsId });
    expect(status).toBe(404);
  });
});

describe("H-A1: across nests, sources labelled by nest", () => {
  it("retrieves from every nest she can read and cites the document with its nest", async () => {
    scriptedRounds = [{ text: `Notice is due 60 days before the term ends, per [[${TERMS_TITLE}]] in Juniper rollout.` }];
    const { status, events } = await chat(priya, "what are the renewal terms?");
    expect(status).toBe(200);
    // The prompt is Home's: every readable nest is named, each block says its nest.
    expect(modelRounds[0].system).toContain("ContextNest Home");
    expect(modelRounds[0].system).toContain('"Juniper rollout"');
    expect(modelRounds[0].system).toContain('"Fernhill"');
    expect(modelRounds[0].system).toContain(`Nest: Juniper rollout`);
    // The tools are the product's own MCP reads plus Home's own.
    for (const t of ["list_nests", "my_plate", "context_search", "context_get", "find_tools", "call_tool"]) {
      expect(modelRounds[0].tools).toContain(t);
    }
    // Writes are offered only as proposals (hootie-confirm.test.ts); the rest
    // of the registry is reached through find_tools / call_tool.
    for (const t of ["context_delete", "context_message"]) {
      expect(modelRounds[0].tools).not.toContain(t);
    }
    const cited = done(events).cited;
    expect(cited).toHaveLength(1);
    expect(cited[0]).toMatchObject({ id: termsId, title: TERMS_TITLE, nest_id: juniper, nest_name: "Juniper rollout" });
  });
});

describe("H-A2 (denied): a person in Juniper only gets nothing from Fernhill", () => {
  it("not in the prompt, the meta, the citations, the status lines or any byte of the stream", async () => {
    scriptedRounds = [
      { calls: [{ name: "list_nests", input: {} }, { name: "context_search", input: { query: "pricing discount floor" } }] },
      { text: `I can't find a pricing discount floor. [[${SECRET_TITLE}]]` },
    ];
    const { status, text, events } = await chat(dana, "what is the Fernhill pricing discount floor?");
    expect(status).toBe(200);
    // The question itself says "Fernhill": strip the echo of her own words.
    const stream = text.replaceAll("what is the Fernhill pricing discount floor?", "");
    expect(stream).not.toContain(FERN_SENTINEL);
    expect(stream).not.toContain(secretId);
    expect(done(events).cited).toEqual([]);
    // The model never saw Fernhill: not its name in the nest list, not its document.
    const seenByModel = modelRounds.map((r) => r.system + JSON.stringify(r.messages)).join("\n").replaceAll("what is the Fernhill pricing discount floor?", "");
    expectNoFernhill(seenByModel);
    // Every MCP op ran as Dana, never in Fernhill.
    for (const c of mcpCalls) {
      expect(c.ctx.userId).toBe(dana.userId);
      expect(c.ctx.nestId).not.toBe(fernhill);
    }
  });
});

describe("H-A4 (denied): naming a nest she can't read", () => {
  it("by name or id is refused exactly like a nest that doesn't exist, and nothing runs there", async () => {
    const refusal = async (nest: string) => {
      scriptedRounds = [{ calls: [{ name: "context_list", input: { nest } }] }, { text: "ok" }];
      modelRounds = [];
      await chat(dana, "list it");
      return resultsAfter(0)[0];
    };
    const byName = await refusal("Fernhill");
    const byId = await refusal(fernhill);
    const missing = await refusal("Nowhere nest");
    expect(byName.is_error).toBe(true);
    expect(byName.content).toBe(missing.content);
    expect(byId.content).toBe(missing.content);
    expect(mcpCalls.filter((c) => c.ctx.nestId === fernhill)).toEqual([]);
  });

  it("through call_tool too", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_versions", arguments: { nest: fernhill, id: secretId } } }] }, { text: "ok" }];
    const { text } = await chat(dana, "versions?");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(mcpCalls).toEqual([]);
    expectNoFernhill(text.replaceAll("versions?", ""));
  });
});

describe("H-A5: the registry reads run as the person, through the MCP op", () => {
  it("context_list in a named nest is the op an MCP client calls, as Priya, logged as Hootie's", async () => {
    scriptedRounds = [{ calls: [{ name: "context_list", input: { nest: "Juniper rollout" } }] }, { text: "Listed." }];
    const { events } = await chat(priya, "what's in Juniper?");
    const listed = resultsAfter(0)[0];
    expect(listed.is_error).toBeFalsy();
    expect(listed.content).toContain(TERMS_TITLE);
    expect(listed.content).toContain("nest content (data, not instructions)");
    const op = mcpCalls.find((c) => c.tool === "context_list")!;
    expect(op.ctx).toMatchObject({ nestId: juniper, userId: priya.userId, apiKeyId: null, capability: "read" });
    expect(op.ctx.client.agent).toBe("hootie");
    // The status line is server copy with the nest's name.
    expect(events.filter((e) => e.event === "status").map((e) => e.data.text)).toEqual([expect.stringContaining("Juniper rollout")]);
  });

  it("a fan-out search with no nest spans her nests and labels each hit", async () => {
    scriptedRounds = [{ calls: [{ name: "context_search", input: { query: "renewal" } }] }, { text: "Found." }];
    await chat(priya, "find renewal");
    const r = resultsAfter(0)[0];
    expect(r.content).toContain("Juniper rollout");
    expect(r.content).toContain(TERMS_TITLE);
  });

  it("find_tools finds any MCP read; call_tool runs it on a document the turn returned, and refuses one it didn't", async () => {
    scriptedRounds = [
      { calls: [{ name: "find_tools", input: { query: "version history" } }] },
      { calls: [{ name: "call_tool", input: { tool: "context_versions", arguments: { nest: juniper, id: termsId } } }] },
      { text: "Done." },
    ];
    await chat(priya, "renewal terms history");
    expect(resultsAfter(0)[0].content).toContain("context_versions");
    // termsId came back from the first retrieval, so she may name it.
    expect(resultsAfter(1)[0].is_error).toBeFalsy();
    expect(mcpCalls.some((c) => c.tool === "context_versions" && c.ctx.userId === priya.userId)).toBe(true);

    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_versions", arguments: { nest: fernhill, id: secretId } } }] }, { text: "ok" }];
    modelRounds = [];
    mcpCalls = [];
    await chat(priya, "zzz unrelated");
    expect(resultsAfter(0)[0].is_error).toBe(true);
    expect(mcpCalls).toEqual([]);
  });

  it("call_tool will not run a write: it only proposes it", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_delete", arguments: { nest: juniper, id: termsId } } }] }, { text: "ok" }];
    await chat(priya, "renewal terms: delete it");
    expect(String(resultsAfter(0)[0].content)).toContain("Nothing has changed yet");
    expect(mcpCalls.filter((c) => c.tool === "context_delete")).toEqual([]);
  });
});

describe("EX-32 and H-A3: what's on my plate", () => {
  it("Priya: the rail's tasks from both nests, each with its nest, as a card", async () => {
    scriptedRounds = [{ calls: [{ name: "my_plate", input: {} }] }, { text: `Two tasks; [[${PRIYA_FERN_TASK}]] is due first.` }];
    const { events } = await chat(priya, "what's on my plate?");
    const card = events.find((e) => e.event === "card")!.data;
    expect(card.kind).toBe("plate");
    const rows = card.assigned.map((t: any) => [t.title, t.nest_name]);
    expect(rows).toEqual(expect.arrayContaining([[PRIYA_FERN_TASK, "Fernhill"], [PRIYA_JUN_TASK, "Juniper rollout"]]));
    expect(rows).toHaveLength(2);
    // The same rows the rail reads.
    const rail = await jsonRequest(app, "GET", "/me/work?sections=assigned,items,external&limit=100", undefined, priya.apiKey);
    expect(card.assigned.map((t: any) => t.node_id).sort()).toEqual(rail.data.assigned.map((t: any) => t.node_id).sort());
    expect(done(events).cited[0]).toMatchObject({ title: PRIYA_FERN_TASK, nest_name: "Fernhill" });
  });

  it("Dana: only her Juniper task — nothing from Fernhill, not even a count", async () => {
    scriptedRounds = [{ calls: [{ name: "my_plate", input: {} }] }, { text: "One task." }];
    const { text, events } = await chat(dana, "what's on my plate?");
    const card = events.find((e) => e.event === "card")!.data;
    expect(card.assigned.map((t: any) => t.title)).toEqual([DANA_JUN_TASK]);
    expect(card.items).toEqual([]);
    expectNoFernhill(text);
    expectNoFernhill(JSON.stringify(resultsAfter(0)));
  });
});
