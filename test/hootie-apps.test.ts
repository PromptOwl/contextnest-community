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

const build = (nest = "Fernhill") => [
  { name: "app_write", input: { nest, app: APP, file: "data", content: CSV } },
  { name: "app_write", input: { nest, app: APP, file: "page", content: HTML } },
  { name: "app_write", input: { nest, app: APP, file: "view" } },
];

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.EXPERIMENTAL_DOC_PINS = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  eli = (await registerUser(app, "eli@fernhill.test", "Eli")) as User;
  await resetAuthRateLimit();
  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  juniper = (await jsonRequest(app, "POST", "/nests", { name: "Juniper rollout" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: eli.email, permission: "write" }, priya.apiKey)).status).toBe(201);
  const mk = async (nest: string, body: Record<string, unknown>) => {
    const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data.node.id as string;
  };
  helperId = await mk(fernhill, {
    title: "App builder",
    type: "skill",
    content: "HELPER_SENTINEL Draft the page of an app with app_write.",
    tags: ["subagent", "tool:app_read", "tool:app_write", "tool:task", "steps:3"],
  });
  await mk(juniper, { title: "Juniper helper", type: "skill", content: "JUNIPER_HELPER", tags: ["subagent"] });
  await mk(fernhill, { title: "Curator", type: "agent", content: "Keep the nest current." });
}, 120_000);

beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
});

describe("tools, helpers and prompt lines are documents", () => {
  it("the system seed defines the app tools, the launch tools, the App builder and the apps prompt", async () => {
    const { systemSnapshot } = await import("../src/hootie/system-nest.js");
    const docs = await systemSnapshot();
    expect(docs.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["app_edit", "app_files", "app_read", "app_write", "context_app_pin", "context_metacognition_list", "context_metacognition_run"]));
    expect(docs.tools.find((t) => t.name === "app_write")).toMatchObject({ binds_to: "primitive:app_write", writes: true });
    expect(docs.helpers).toEqual([expect.objectContaining({ title: "App builder", tools: ["app_files", "app_read", "app_write", "app_edit"], steps: 4 })]);
    expect(docs.prompts.find((p) => p.requires.includes("app_write"))).toBeTruthy();
    // PO-1654: Home's briefing as a tool, its op's argument fixed by the document.
    expect(docs.tools.find((t) => t.name === "my_briefing")).toMatchObject({ binds_to: "mcp:context_my_work", writes: false, args: { sections: ["briefing"] } });
  });
  it("a document never widens a binding: a read doc on a writing primitive makes no tool; a missing op makes none", async () => {
    const { docTools } = await import("../src/hootie/tool-docs.js");
    const prim = { writes: true, kind: "read" as const, status: () => "", run: async () => ({ content: "" }) };
    const ctx: any = { proposals: {} };
    expect(docTools([{ name: "x", binds_to: "primitive:p", writes: false, description: "d" }], ctx, [], { p: prim })).toEqual([]);
    expect(docTools([{ name: "y", binds_to: "mcp:nope", writes: true, description: "d" }], ctx, [], {})).toEqual([]);
    expect(docTools([{ name: "z", binds_to: "primitive:p", writes: true, description: "d" }], ctx, [], { p: prim })[0]).toMatchObject({ name: "z", description: "d" });
  });
});

describe("pure parts", () => {
  it("exactReplace is an exact, unique replace (opencode's edit)", async () => {
    const { exactReplace } = await import("../src/views/app-recipe.js");
    expect(exactReplace("a,b", "b", "b,c")).toEqual({ ok: true, text: "a,b,c" });
    expect(exactReplace("x x", "x", "y").ok).toBe(false);
    expect(exactReplace("x x", "x", "y", true)).toEqual({ ok: true, text: "y y" });
    expect(exactReplace("abc", "z", "y").ok).toBe(false);
    // A $ pattern in the new text is literal.
    expect(exactReplace("a", "a", "$&$&")).toEqual({ ok: true, text: "$&$&" });
  });
  it("an app's folder, titles and layout follow the recipe", async () => {
    const r = await import("../src/views/app-recipe.js");
    expect(r.appFolder(APP)).toBe("apps/customer-follow-ups");
    expect(r.appFileTitle(APP, "data")).toBe("Customer follow-ups data");
    expect(r.appFileTitle(APP, "view")).toBe(APP);
    const layout = r.appViewLayout("nodes/t", "nodes/p");
    expect(r.appFilesOfView(layout)).toEqual({ data: "nodes/t", page: "nodes/p" });
    expect(JSON.stringify(layout)).toContain('"write_to":["d"]');
  });
  it("an approved file's served frontmatter is not part of its text (an edit after review still reads the table)", async () => {
    const { fileBody } = await import("../src/hootie/app-files.js");
    const { parseTable } = await import("../src/tables/service.js");
    const body = fileBody(`---\ntitle: ${APP} data\ntype: table\n---\n${CSV}`);
    expect(body).toBe(CSV);
    expect(parseTable(body).columns[0].key).toBe(true);
    expect(fileBody(CSV)).toBe(CSV);
  });
  it("the preview carries the rows in nest-data and no write token", async () => {
    const { appPreviewHtml } = await import("../src/views/app-recipe.js");
    const html = appPreviewHtml(HTML, CSV);
    const json = /<script type="application\/json" id="nest-data">([\s\S]*?)<\/script>/.exec(html)![1];
    expect(JSON.parse(json).d.rows[1]).toMatchObject({ id: "r2", customer: "Birch Ltd" });
  });
  it("the preview runs a page that reads its write token on load (the recipe's way): it draws the rows, and the token is empty", async () => {
    const { appPreviewHtml } = await import("../src/views/app-recipe.js");
    const vm = await import("node:vm");
    const page = HTML.replace("</script>", "var token=JSON.parse(document.getElementById('nest-write-token').textContent);window.rows=d.rows.length;</script>");
    const html = appPreviewHtml(page, CSV);
    const el = (id: string) => {
      const m = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`).exec(html);
      return m ? { textContent: m[1] } : null;
    };
    const win: { rows?: number } = {};
    vm.runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(html)![1], { document: { getElementById: el }, window: win });
    expect(win.rows).toBe(2);
    expect(el("nest-write-token")!.textContent).toBe("null");
  });
  it("a helper's settings come from its tags; it never gets the task tool", async () => {
    const { helperAgent, tagSettings, MAX_STEPS, DEFAULT_STEPS } = await import("../src/hootie/helper-agent.js");
    const of = (tags: string[]) => helperAgent({ nestId: "n", id: "nodes/h", title: "H", ...tagSettings(tags) });
    expect(of(["#tool:app_read", "tool:task", "steps:99"])).toMatchObject({ tools: ["app_read"], steps: MAX_STEPS });
    expect(of([])).toMatchObject({ tools: [], steps: DEFAULT_STEPS });
  });
});

describe("building and changing an app", () => {
  let card: any;
  it("EX-1: a build is one card (table, page with a live preview, app) and nothing exists yet", async () => {
    scriptedRounds = [{ calls: build() }, { text: "It's on the card." }];
    const r = await chat(priya, "build me a simple app to track customer follow-ups in Fernhill");
    expect(r.status).toBe(200);
    expect(modelRounds[0].tools).toEqual(expect.arrayContaining(["app_files", "app_read", "app_write", "app_edit", "context_app_pin", "show_view", "task"]));
    expect(modelRounds[0].system).toMatch(/apps\/<name>\//);
    card = confirmCard(r.events);
    expect(card.actions.map((a: any) => a.title)).toEqual([`Create the table for ${APP}`, `Create the page for ${APP}`, `Create the app ${APP}`]);
    expect(card.actions[1].preview.html).toContain("Birch Ltd");
    expect(card.actions[0].fields.find((f: any) => f.key === "columns").value).toBe("id, customer, next_step, done");
    expect((await getNode(fernhill, "nodes/apps/customer-follow-ups/customer-follow-ups")).status).toBe(404);
  });

  it("EX-2: Confirm makes the three nodes in the app's folder as Priya and shows the app inline", async () => {
    const r = await confirmAll(priya, card);
    expect(r.status, r.text).toBe(200);
    expect(r.data.results.every((x: any) => x.ok), r.text).toBe(true);
    const shown = r.data.results.at(-1).card;
    expect(shown).toMatchObject({ kind: "view", nest_id: fernhill, title: APP, app: true });
    const view = await getNode(fernhill, shown.node_id);
    expect(view.status).toBe(200);
    expect(shown.node_id).toBe("nodes/apps/customer-follow-ups/customer-follow-ups");
    expect(view.data.node.tags.map((t: string) => t.replace(/^#/, ""))).toContain("view:app");
    const table = await getNode(fernhill, "nodes/apps/customer-follow-ups/customer-follow-ups-data");
    expect(table.data.node.content).toContain("Birch Ltd");
    // The app's page is live: the view page gives the frame its rows.
    const page = await app.request(`/nests/${fernhill}/nodes/${shown.node_id}/view/hosted`, { headers: { Authorization: `Bearer ${priya.apiKey}` } });
    expect(page.status).toBe(200);
  });

  it("EX-10: context_get on the view names its app files, for an MCP agent too", async () => {
    const { handleToolCall } = await import("../src/mcp/tools.js");
    const out: any = await handleToolCall("context_get", { id: "nodes/apps/customer-follow-ups/customer-follow-ups" }, { nestId: fernhill, userId: priya.userId, userEmail: priya.email, baseUrl: "http://x" } as any);
    expect(out.text).toMatch(/\*\*App files:\*\* table nodes\/apps\/customer-follow-ups\/customer-follow-ups-data · page nodes\/apps\/customer-follow-ups\/customer-follow-ups-page/);
  });

  let edit: any;
  it("EX-3: \"add a due date column\" is an exact edit of the header; rows keep their values", async () => {
    scriptedRounds = [
      { calls: [{ name: "app_read", input: { nest: "Fernhill", app: APP, file: "data" } }] },
      { calls: [{ name: "app_edit", input: { nest: "Fernhill", app: APP, file: "data", old_string: "id:key,customer,next_step,done", new_string: "id:key,customer,next_step,done,due:date" } }] },
      { text: "On the card." },
    ];
    const r = await chat(priya, "add a due date column to it");
    expect(JSON.stringify(resultsAfter(0))).toContain("Birch Ltd");
    edit = confirmCard(r.events);
    expect(edit.actions[0].title).toBe(`Add the column due to ${APP}`);
    expect(edit.actions[0].diff).toEqual({ before: "id:key,customer,next_step,done", after: "id:key,customer,next_step,done,due:date" });
    const c = await confirmAll(priya, edit);
    expect(c.data.results[0].ok, c.text).toBe(true);
    const table = await getNode(fernhill, "nodes/apps/customer-follow-ups/customer-follow-ups-data");
    expect(table.data.node.content).toMatch(/^id:key,customer,next_step,done,due:date\n/);
    expect(table.data.node.content).toContain("r2,Birch Ltd,Send quote,");
  });

  it("EX-4: an edit that no longer fits at Confirm is not done and writes nothing", async () => {
    scriptedRounds = [{ calls: [{ name: "app_edit", input: { nest: "Fernhill", app: APP, file: "page", old_string: "<button id=add>Add</button>", new_string: "<button id=add>Add a follow-up</button>" } }] }, { text: "On the card." }];
    const r = await chat(priya, "rename the add button");
    const c1 = confirmCard(r.events);
    expect(c1.actions[0].preview.html).toContain("Add a follow-up");
    const page = "nodes/apps/customer-follow-ups/customer-follow-ups-page";
    const changed = HTML.replace("<button id=add>Add</button>", "<button id=add>New</button>");
    expect((await jsonRequest(app, "PATCH", `/nests/${fernhill}/nodes/${page}`, { content: changed }, priya.apiKey)).status).toBe(200);
    const c = await confirmAll(priya, c1);
    expect(c.data.results[0].ok).toBe(false);
    expect(c.data.results[0].text).toMatch(/changed since/);
    expect((await getNode(fernhill, page)).data.node.content).toContain("<button id=add>New</button>");
  });

  it("a table with rows is never replaced whole: app_write data asks for an edit instead", async () => {
    scriptedRounds = [{ calls: [{ name: "app_write", input: { nest: "Fernhill", app: APP, file: "data", content: "id:key,x" } }] }, { text: "ok" }];
    const r = await chat(priya, "redo the table");
    expect(JSON.stringify(resultsAfter(0))).toMatch(/already has rows/);
    expect(confirmCard(r.events)).toBeUndefined();
  });
});

describe("one card, one copy of each file", () => {
  it("a second create of the same app file (a helper's, say) is refused; the card keeps one", async () => {
    const data = { name: "app_write", input: { nest: "Fernhill", app: "Bird counts", file: "data", content: "id:key,species\nb1,Wren" } };
    scriptedRounds = [{ calls: [data, data] }, { text: "ok" }];
    modelRounds = [];
    const r = await chat(priya, "build me a bird counts app");
    expect(confirmCard(r.events).actions.map((a: any) => a.title)).toEqual(["Create the table for Bird counts"]);
    expect(JSON.stringify(resultsAfter(0))).toMatch(/already on the card/);
  });
});

describe("a file with a version waiting for review", () => {
  it("is not edited from the approved text: rows the app added wait for their reviewer instead of being dropped", async () => {
    const granite = (await jsonRequest(app, "POST", "/nests", { name: "Granite" }, priya.apiKey)).data.nest.id;
    const made = await jsonRequest(app, "POST", `/nests/${granite}/nodes`, { title: "Stock data", type: "table", content: "id:key,item\ns1,Bolts" }, priya.apiKey);
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const id = made.data.node.id as string;
    await jsonRequest(app, "PATCH", `/nests/${granite}/settings`, { stewardship_enabled: true, allow_self_approve: false }, priya.apiKey);
    const row = await jsonRequest(app, "POST", `/nests/${granite}/nodes/${id}/rows`, { ops: [{ op: "append", row: { id: "s2", item: "Nuts" } }] }, priya.apiKey);
    expect(row.status, JSON.stringify(row.data)).toBe(200);
    scriptedRounds = [
      { calls: [{ name: "app_edit", input: { nest: "Granite", app: "Stock", file: "data", old_string: "id:key,item", new_string: "id:key,item,qty" } }] },
      { text: "ok" },
    ];
    modelRounds = [];
    const r = await chat(priya, "add a qty column to Stock");
    expect(JSON.stringify(resultsAfter(0))).toMatch(/waiting for review/);
    expect(confirmCard(r.events)).toBeUndefined();
  });
});

describe("launching", () => {
  it("EX-5: \"pin it for the team\" proposes the existing pin op for the nest", async () => {
    scriptedRounds = [
      { calls: [{ name: "app_files", input: { nest: "Fernhill" } }] },
      { calls: [{ name: "context_app_pin", input: { nest: "Fernhill", node: "nodes/apps/customer-follow-ups/customer-follow-ups", target: "nest", pinned: true } }] },
      { text: "On the card." },
    ];
    const r = await chat(priya, "pin it for the team");
    const card = confirmCard(r.events);
    expect(card.actions[0].title).toBe("Pin for the whole team");
    const c = await confirmAll(priya, card);
    expect(c.data.results[0].ok, c.text).toBe(true);
  });

  it("EX-6: running an agent is proposed to an owner; an editor gets the owner-only answer", async () => {
    scriptedRounds = [{ calls: [{ name: "context_metacognition_run", input: { nest: "Fernhill", agent: "nodes/curator" } }] }, { text: "ok" }];
    const r = await chat(priya, "run the curator agent now");
    expect(modelRounds[0].tools).toContain("context_metacognition_run");
    expect(confirmCard(r.events).actions[0].tool).toBe("context_metacognition_run");
    scriptedRounds = [{ calls: [{ name: "context_metacognition_run", input: { nest: "Fernhill", agent: "nodes/curator" } }] }, { text: "ok" }];
    modelRounds = [];
    const e = await chat(eli, "run the curator agent now");
    expect(JSON.stringify(resultsAfter(0))).toMatch(/only its owner or an admin can do that/);
    expect(confirmCard(e.events)).toBeUndefined();
  });

  it("PO-1666 fix: pause and resume change only the agent's switch; extra settings the model adds never reach the op", async () => {
    const cfg = { persona: { name: "Curator", avatar: "CU" }, scope: { read: [], propose: [] }, caps: { max_proposals: 3 } };
    const put = await jsonRequest(app, "PUT", `/nests/${fernhill}/metacognition/nodes/curator`, cfg, priya.apiKey);
    expect(put.status, JSON.stringify(put.data)).toBe(200);
    const agent = async () => (await jsonRequest(app, "GET", `/nests/${fernhill}/metacognition/nodes/curator`, undefined, priya.apiKey)).data.agent;
    for (const enabled of [false, true]) {
      // What the recording run's model did: only some settings, beside the switch.
      scriptedRounds = [{ calls: [{ name: "pause_agent", input: { nest: "Fernhill", agent: "nodes/curator", enabled, caps: { max_steps: 5 } } }] }, { text: "On the card." }];
      const r = await chat(priya, enabled ? "resume the curator" : "pause the curator");
      const card = confirmCard(r.events);
      expect(card.actions[0].tool).toBe("context_metacognition_configure");
      const c = await confirmAll(priya, card);
      expect(c.data.results[0].ok, c.text).toBe(true);
      const a = await agent();
      expect(a.enabled).toBe(enabled);
      expect(a.persona.name).toBe("Curator");
      expect(a.caps.max_proposals).toBe(3);
    }
  });

  it("EX-6: listing a nest's agents is a read (the server's annotations say so): it runs at once, no card; an editor is still refused by the op", async () => {
    scriptedRounds = [{ calls: [{ name: "context_metacognition_list", input: { nest: "Fernhill" } }] }, { text: "ok" }];
    modelRounds = [];
    const r = await chat(priya, "which agents can run in Fernhill?");
    expect(confirmCard(r.events)).toBeUndefined();
    expect(JSON.stringify(resultsAfter(0))).not.toMatch(/is_error":true|only its owner/);
    scriptedRounds = [{ calls: [{ name: "context_metacognition_list", input: { nest: "Fernhill" } }] }, { text: "ok" }];
    modelRounds = [];
    const e = await chat(eli, "which agents can run in Fernhill?");
    expect(confirmCard(e.events)).toBeUndefined();
    expect(JSON.stringify(resultsAfter(0))).toMatch(/only its owner or an admin can do that/);
  });
});

describe("denied access", () => {
  it("EX-7: a reader asking to build gets the read-only answer with the offer to ask, and no card", async () => {
    scriptedRounds = [{ calls: build() }, { text: "Only an editor can." }];
    const r = await chat(dana, "build me a simple app to track customer follow-ups in Fernhill");
    const results = JSON.stringify(resultsAfter(0));
    expect(results).toMatch(/Fernhill is read-only for this person: only its owner, an admin or an editor can change it/);
    expect(results).toMatch(/offer to ask one/);
    expect(confirmCard(r.events)).toBeUndefined();
    const status = r.events.filter((e) => e.event === "status").map((e) => e.data.text);
    expect(status).toContain("Can't change Fernhill from here");
    expect(status.join(" ")).not.toMatch(/Proposed/);
  });

  it("EX-8: an app in a nest she can't read is not there for her", async () => {
    scriptedRounds = [{ calls: [{ name: "app_files", input: { nest: "Juniper rollout" } }] }, { text: "ok" }];
    await chat(dana, "show me the juniper apps");
    expect(resultsAfter(0)[0].content).toMatch(/No nest you can read/);
    expect(JSON.stringify(resultsAfter(0))).not.toMatch(/Juniper rollout/);
    // A name she can't open in a nest she reads: the same words as one that doesn't exist.
    modelRounds = [];
    scriptedRounds = [{ calls: [{ name: "app_read", input: { nest: "Fernhill", app: "Juniper helper", file: "page" } }] }, { text: "ok" }];
    await chat(dana, "read the juniper helper app");
    expect(resultsAfter(0)[0].content).toContain((await import("../src/hootie/app-files.js")).NO_SUCH_APP);
  });

  it("EX-9 (denied): a helper in a nest she can't read is never offered", async () => {
    scriptedRounds = [{ text: "Hoot." }];
    await chat(dana, "help");
    expect(modelRounds[0].system).not.toContain("Juniper helper");
    expect(modelRounds[0].system).toContain("App builder");
  });
});

describe("subagents", () => {
  it("EX-9: task runs a helper document as a child turn with only its tools, no task tool, and its proposals land on the one card", async () => {
    scriptedRounds = [
      { calls: [{ name: "task", input: { nest: "Fernhill", agent: "App builder", prompt: "Draft the page of Bird counts: columns id, species, count." } }] },
      // The helper's rounds.
      { calls: [{ name: "app_write", input: { nest: "Fernhill", app: "Bird counts", file: "page", content: HTML } }] },
      { text: "Drafted the page." },
      // Back in the turn.
      { text: "The page is on the card." },
    ];
    const r = await chat(priya, "have the app builder draft a bird count page");
    expect(modelRounds[1].tools.sort()).toEqual(["app_read", "app_write"]);
    expect(modelRounds[1].system).toMatch(/<nest_authored_[0-9a-f]+>\nHELPER_SENTINEL/);
    expect(modelRounds[1].messages).toHaveLength(1);
    expect(JSON.stringify(resultsAfter(2))).toContain("Drafted the page.");
    expect(confirmCard(r.events).actions[0].title).toBe("Create the page for Bird counts");
  });

  it("EX-9: a helper run is a child turn with its own budget, and its record names the parent, steps and result", async () => {
    const { taskTool, helperBudget } = await import("../src/hootie/task-provider.js");
    const { resolvePrincipal } = await import("../src/hootie/principal.js");
    const { TurnContext } = await import("../src/hootie/turn.js");
    const { Proposals } = await import("../src/hootie/confirm.js");
    const principal = await resolvePrincipal(priya.userId, priya.email, "http://x");
    const parent = new TurnContext({ nestId: null, turnId: "parent-1", caller: { userId: priya.userId, email: priya.email }, userText: "x" });
    const ctx: any = { principal, turn: parent, client: { agent: "hootie" }, seen: new Map(), names: new Map(), proposals: new Proposals(priya.userId) };
    const fern = principal.resolveNest("Fernhill")!;
    const runs: any[] = [];
    let childTurn: any = null;
    let childTools: string[] = [];
    const tool = taskTool(ctx, [{ nestId: fern.id, id: helperId, handle: null, title: "App builder", description: null, instructions: null, tools: [], steps: 3 }], {
      toolsFor: () => [{ name: "task" }, { name: "app_read" }] as any,
      run: async function* (p) {
        childTurn = p.turn;
        childTools = p.tools.map((t) => t.name);
        yield { type: "status", tool: "app_read", text: "Read the app", input: {} };
        yield { type: "text", text: "Done." };
      },
      onRun: (run) => runs.push(JSON.parse(JSON.stringify(run))),
    });
    const out = await tool.run({ nest: "Fernhill", agent: "App builder", prompt: "go" }, new AbortController().signal);
    expect(out.content).toContain("Done.");
    expect(childTurn).not.toBe(parent);
    expect(childTurn.parentTurnId).toBe("parent-1");
    expect(childTurn.budget).toEqual(helperBudget(3));
    expect(childTools).toEqual(["app_read"]);
    expect(runs.map((r) => r.status)).toEqual(["running", "running", "done"]);
    expect(runs.at(-1)).toMatchObject({ parent_turn_id: "parent-1", result: "Done.", steps: [{ tool: "app_read", text: "Read the app" }] });
    expect(runs.at(-1).run_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
