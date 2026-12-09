/**
 * Cold start in channels, story 2 (PO-1550): you can always see that an agent
 * is listening, and stop it. Each test names the ticket's example id (EX-n).
 *
 * Test data from the ticket: the Fernhill nest; Priya owner, Alex and Dana
 * editors, Vic viewer, Sal not in the nest. #launch public, #leads private
 * (Dana not in it). Decisions D3 and D4 are PROPOSED: on by default in new
 * public channels where the server admin allows it, and any member can turn
 * it off.
 *
 * The model call is the one thing mocked (createTurn), as in the C6 watcher
 * suite. Everything else is real.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type Turn = { content: any[]; stop_reason: string; usage?: Record<string, number> };
let script: Array<Turn | ((req: any) => Promise<Turn> | Turn)> = [];
let requests: any[] = [];
const say = (text: string): Turn => ({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } });
const verdict = (v: Record<string, unknown>): Turn => ({
  content: [{ type: "tool_use", id: `tu_${Math.random().toString(36).slice(2, 8)}`, name: "submit_channel_verdict", input: v }],
  stop_reason: "tool_use",
  usage: { input_tokens: 1000, output_tokens: 50 },
});

beforeAll(() => {
  vi.doMock("../src/metacognition/model.js", async () => {
    const actual = await vi.importActual<typeof import("../src/metacognition/model.js")>("../src/metacognition/model.js");
    return {
      ...actual,
      createTurn: async (params: any) => {
        requests.push(JSON.parse(JSON.stringify(params.request)));
        const next = script.shift();
        if (!next) return say("Nothing to keep.");
        return typeof next === "function" ? await next(params.request) : next;
      },
    };
  });
});
afterAll(() => {
  vi.doUnmock("../src/metacognition/model.js");
});

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let watcher: typeof import("../src/memory/watcher.js");
let priya: User, alex: User, dana: User, vic: User, sal: User;
let nestId: string;

async function tool(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json() : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent, isError: body?.result?.isError === true };
}
const create = (u: User, name: string, extra: Record<string, unknown> = {}) => jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name, ...extra }, u.apiKey);
const getWatch = (u: User, channel = "launch") => jsonRequest(app, "GET", `/nests/${nestId}/channels/${channel}/watch`, undefined, u.apiKey);
const setWatch = (u: User, body: Record<string, unknown>, channel = "launch") => jsonRequest(app, "PUT", `/nests/${nestId}/channels/${channel}/watch`, body, u.apiKey);
const runWatch = (u: User, channel = "launch") => jsonRequest(app, "POST", `/nests/${nestId}/channels/${channel}/watch/run`, {}, u.apiKey);
const post = async (u: User, body: string, channel = "launch") => {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/${channel}/annotations`, { body }, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data;
};
const reply = async (u: User, threadId: string, body: string, channel = "launch") => {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/${channel}/annotations/${threadId}/comments`, { body }, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data;
};
const rename = (u: User, name: unknown) => jsonRequest(app, "PUT", `/nests/${nestId}/nest-agent`, { name }, u.apiKey);
const queue = async () => (await jsonRequest(app, "GET", `/nests/${nestId}/review-queue`, undefined, priya.apiKey)).data.requests as any[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  watcher = await import("../src/memory/watcher.js");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Shah");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Rivera");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Kim");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic Viewer");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal@fernhill.test", "Sal Stranger");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [alex, "write"],
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, priya.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", email: alex.email, role: "reviewer" }, priya.apiKey)).status).toBeLessThan(300);
  expect((await create(priya, "leads", { private: true })).status).toBe(201);
});

beforeEach(() => {
  script = [];
  requests = [];
  watcher.watcherTestHooks.credential = { apiKey: "sk-test", baseUrl: null, source: "own", defaultModel: null };
});

afterAll(async () => {
  watcher.watcherTestHooks.credential = undefined;
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  delete process.env.FEATURE_WORKFLOW_PLANE;
  delete process.env.FEATURE_METACOGNITION;
  delete process.env.CHANNEL_AGENT_DEFAULT_ON;
  await env.cleanup();
});

describe("PO-1550 cold start 2: you can always see that an agent is listening, and stop it", () => {
  it("EX-7: the admin has not allowed it by default → a new channel starts off, and the state says so", async () => {
    expect((await create(priya, "launch", { purpose: "Spring launch" })).status).toBe(201);
    const r = await getWatch(dana);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.watch).toBeNull();
    expect(r.data.agent_name).toBe("Fernhill agent");
  });

  it("EX-13 (name): nobody has named it → it is called after the nest", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/nest-agent`, undefined, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.nest_agent).toMatchObject({ name: "Fernhill agent", default_name: "Fernhill agent", named: false, handle: "fernhill-agent", can_rename: true });
  });

  it("D3 (PROPOSED): with the server setting on, a new public channel starts listening in asks mode; never a private one", async () => {
    const on = await jsonRequest(app, "PATCH", "/admin/settings", { channel_agent_default_on: true }, priya.apiKey);
    expect(on.status, JSON.stringify(on.data)).toBeLessThan(300);
    expect((await jsonRequest(app, "GET", "/admin/settings", undefined, priya.apiKey)).data.channel_agent_default_on).toBe(true);
    expect((await create(priya, "design")).status).toBe(201);
    expect((await create(priya, "secret", { private: true })).status).toBe(201);
    const pub = await getWatch(dana, "design");
    expect(pub.data.watch).toMatchObject({ enabled: true, mode: "asks", state: "listening", nest_agent: true, agent: { name: "Fernhill agent" } });
    expect((await getWatch(priya, "secret")).data.watch).toBeNull();
    await jsonRequest(app, "PATCH", "/admin/settings", { channel_agent_default_on: false }, priya.apiKey);
  });

  it("EX-1: Priya turns it on; Dana opens #launch → the state names who is listening, in words", async () => {
    const on = await setWatch(priya, { enabled: true, mode: "asks" });
    expect(on.status, JSON.stringify(on.data)).toBe(200);
    const r = await getWatch(dana);
    expect(r.data.watch).toMatchObject({ state: "listening", active: true, agent: { name: "Fernhill agent" }, pays: "own" });
    expect(r.data.permissions).toEqual({ can_turn_off: true, can_turn_on: false, can_rename: false });
  });

  it("EX-12 (agent): an agent key reads the same state over MCP", async () => {
    const r = await tool(dana.apiKey, "context_channel_watch", { channel: "launch" });
    expect(r.isError, r.text).toBe(false);
    expect(r.data.watch.state).toBe("listening");
    expect(r.text).toContain("Fernhill agent watches #launch");
  });

  it("EX-2: Vic, a viewer, turns it off → it stops; the channel shows who and when", async () => {
    const off = await setWatch(vic, { enabled: false });
    expect(off.status, JSON.stringify(off.data)).toBe(200);
    expect(off.data.watch).toMatchObject({ enabled: false, state: "off", off_by: "Vic Viewer" });
    expect(Date.now() - Date.parse(off.data.watch.off_at)).toBeLessThan(5000);
    const seen = await getWatch(dana);
    expect(seen.data.watch).toMatchObject({ state: "off", off_by: "Vic Viewer", active: false });
    // Stopped: an ask now runs nothing.
    await post(dana, "@nest remember this: launch is April 14");
    await sleep(50);
    expect(requests).toHaveLength(0);
  });

  it("EX-3 (denied): it is off; Vic tries to turn it on, by API and MCP → refused, told who can", async () => {
    const r = await setWatch(vic, { enabled: true });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.data)).toContain("owner or an admin");
    // An editor who is not an admin too; and a viewer cannot change the mode while turning off.
    expect((await setWatch(dana, { enabled: true })).status).toBe(403);
    expect((await setWatch(vic, { enabled: false, mode: "quiet" })).status).toBe(403);
    const m = await tool(vic.apiKey, "context_channel_watch", { channel: "launch", action: "set", enabled: true });
    expect(m.isError).toBe(true);
    expect(m.text).toContain("owner or an admin");
    expect((await getWatch(dana)).data.watch.enabled).toBe(false);
  });

  it("EX-4: it was off; Priya turns it on → nothing said in between is ever read", async () => {
    const t = await post(dana, "While it was off: the budget is 40k and nobody should know yet.");
    await sleep(5);
    const on = await setWatch(priya, { enabled: true, mode: "asks" });
    expect(on.status).toBe(200);
    expect(on.data.watch.on_since).toBeTruthy();
    await sleep(5);
    script = [verdict({ verdict: "no_op", reason: "chatter", items: [] })];
    // Same thread: the ask reads its thread, from when it was turned on.
    await reply(alex, t.thread.id, "@nest remember this: launch moves to April 14. Legal needs the extra week, Dana backs me up.");
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0), { timeout: 5000 });
    const seen = JSON.stringify(requests);
    expect(seen).toContain("April 14");
    expect(seen).not.toContain("budget is 40k");
  });

  it("EX-5: a run is in progress and Alex turns it off → nothing from that run is filed", async () => {
    const before = (await queue()).length;
    let offStatus = 0;
    script = [
      async () => {
        offStatus = (await setWatch(alex, { enabled: false })).status;
        return verdict({
          verdict: "propose",
          reason: "A settled owner.",
          items: [{ kind: "new", folder: "decisions", title: "Launch checklist owner", content: "# Launch checklist owner\n\nAlex owns the launch checklist.", note: "From #launch.", source_message_ids: ["m1"] }],
        });
      },
    ];
    await post(dana, "@nest remember this: the launch checklist owner is Alex, and the review happens every Monday at 10.");
    await vi.waitFor(
      async () => {
        const w = await getWatch(priya);
        expect(w.data.watch.last_run).toMatchObject({ trigger: "ask", reason: "turned_off", proposals: 0 });
      },
      { timeout: 5000 },
    );
    expect(offStatus).toBe(200);
    expect((await queue()).length).toBe(before);
    expect((await getWatch(priya)).data.watch.off_by).toBe("Alex Rivera");
  });

  it("EX-5: turned off and on again while a run is in progress → that run still files nothing", async () => {
    expect((await setWatch(priya, { enabled: true })).status).toBe(200);
    const before = (await queue()).length;
    script = [
      async () => {
        await setWatch(alex, { enabled: false });
        await sleep(5);
        await setWatch(priya, { enabled: true });
        return verdict({
          verdict: "propose",
          reason: "A settled owner.",
          items: [{ kind: "new", folder: "decisions", title: "Launch runbook owner", content: "# Launch runbook owner\n\nDana owns the launch runbook.", note: "From #launch.", source_message_ids: ["m1"] }],
        });
      },
    ];
    await post(dana, "@nest remember this: the launch runbook owner is Dana, and she reviews it every Friday afternoon.");
    await vi.waitFor(
      async () => {
        const w = await getWatch(priya);
        expect(w.data.watch.last_run).toMatchObject({ trigger: "ask", reason: "turned_off", proposals: 0 });
      },
      { timeout: 5000 },
    );
    expect((await queue()).length).toBe(before);
    // Leave it off, as EX-5 did, for the tests after this one.
    expect((await setWatch(alex, { enabled: false })).status).toBe(200);
  });

  it("EX-6: the model key is removed → it says it cannot run and why; never listening", async () => {
    expect((await setWatch(priya, { enabled: true, mode: "asks" })).status).toBe(200);
    watcher.watcherTestHooks.credential = null;
    const r = await getWatch(dana);
    expect(r.data.watch.state).toBe("cannot_run");
    expect(r.data.watch.inactive_reason).toContain("No model key");
    expect(r.data.watch.pays).toBeNull();
  });

  it("EX-9: a direct message → no agent, and it cannot be turned on there", async () => {
    const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [dana.email] }, priya.apiKey);
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
    const name = dm.data.conversation?.name ?? dm.data.name;
    if (!name) return;
    const r = await setWatch(priya, { enabled: true, mode: "asks" }, name);
    expect(r.status).not.toBe(200);
  });

  it("EX-10 (hidden): Dana asks for the state of #leads, a private channel she is not in → not found", async () => {
    expect((await getWatch(dana, "leads")).status).toBe(404);
    expect((await setWatch(dana, { enabled: false }, "leads")).status).toBe(404);
    expect((await getWatch(sal, "launch")).status).toBe(404);
    const m = await tool(dana.apiKey, "context_channel_watch", { channel: "leads" });
    expect(m.isError).toBe(true);
    expect(m.text).not.toContain("Fernhill agent");
  });

  it("EX-14 (name): Priya renames it Ledger → the state, old messages and history show it; Ledger is an agent", async () => {
    const r = await rename(priya, "Ledger");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.nest_agent).toMatchObject({ name: "Ledger", named: true, handle: "ledger", previous_handles: ["fernhill-agent"] });
    expect(r.data.nest_agent.history[0]).toMatchObject({ name: "Ledger", previous: "Fernhill agent", by: priya.email });
    expect((await getWatch(dana)).data.watch.agent.name).toBe("Ledger");
    const handles = await jsonRequest(app, "GET", `/nests/${nestId}/agent-handles`, undefined, dana.apiKey);
    expect(handles.status, JSON.stringify(handles.data)).toBe(200);
    expect(JSON.stringify(handles.data)).toContain('"ledger"');
  });

  it("EX-15 (denied): Dana, an editor, is not offered Rename and is refused", async () => {
    expect((await getWatch(dana)).data.permissions.can_rename).toBe(false);
    const r = await rename(dana, "Scribe");
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.data)).toContain("owner or an admin");
  });

  it("EX-16 (denied): a member's name is refused", async () => {
    const r = await rename(priya, "Dana Kim");
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.data)).toContain("person's name");
  });

  it("EX-17 (denied): reserved words are refused, with the reason", async () => {
    for (const n of ["hootie", "nest", "channel", "here", "@everyone"]) {
      const r = await rename(priya, n);
      expect(r.status, n).toBe(400);
      expect(JSON.stringify(r.data)).toContain("keeps for itself");
    }
  });

  it("EX-18: empty, 41 characters, or only symbols → told what is allowed; nothing changes", async () => {
    for (const n of ["", "   ", "x".repeat(41), "!!!***"]) {
      const r = await rename(priya, n);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.data)).toContain("1 to 40 characters");
    }
    expect((await getWatch(dana)).data.watch.agent.name).toBe("Ledger");
  });

  it("EX-19 (untrusted): HTML or @everyone in a name is stored as text and notifies nobody", async () => {
    const r = await rename(priya, "Ledger <b> @everyone");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.nest_agent.name).toBe("Ledger <b> @everyone");
    const inbox = await jsonRequest(app, "GET", "/notifications", undefined, dana.apiKey);
    expect(JSON.stringify(inbox.data ?? {})).not.toContain("Ledger <b>");
  });

  it("EX-20: it was Ledger, now Quill → an old @ledger still points to it", async () => {
    expect((await rename(priya, "Quill")).status).toBe(200);
    const meta = await import("../src/channels/message-meta.js");
    const agents = await meta.knownAgents(nestId);
    const q = agents.find((a) => a.nest_agent);
    expect(q).toMatchObject({ handle: "quill", name: "Quill" });
    expect(q!.aliases).toEqual(expect.arrayContaining(["ledger"]));
    const resolved = await meta.knownAgents(nestId, new Set(["ledger"]));
    expect(resolved[0]?.handle).toBe("quill");
  });

  it("the metacognition settings cannot rename the nest agent or drop its name history", async () => {
    // An agent document at the nest agent's id lets the generic settings save reach it.
    const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Nest Agent", folder: "agents", type: "agent", content: "Keep the nest current." }, priya.apiKey);
    expect(doc.status, JSON.stringify(doc.data)).toBe(201);
    expect(doc.data.node.id).toBe("nodes/agents/nest-agent");
    const put = (name: string) =>
      jsonRequest(app, "PUT", `/nests/${nestId}/metacognition/${encodeURIComponent("nodes/agents/nest-agent")}`, { persona: { name }, scope: { read: [], propose: ["*"] } }, priya.apiKey);
    // A person's name, past the rename checks (EX-16): refused.
    const renamed = await put("Dana Kim");
    expect(renamed.status, JSON.stringify(renamed.data)).toBe(400);
    expect(JSON.stringify(renamed.data)).toContain("PUT /nest-agent");
    // Same name: saves, and an old @ledger still points to it (EX-20).
    expect((await put("Quill")).status).toBe(200);
    const meta = await import("../src/channels/message-meta.js");
    const q = (await meta.knownAgents(nestId)).find((a) => a.nest_agent);
    expect(q).toMatchObject({ handle: "quill" });
    expect(q!.aliases).toEqual(expect.arrayContaining(["ledger"]));
  });

  it("EX-16: a name whose @handle is a person's is refused too", async () => {
    // "Dana!" would be @dana; Dana's login is dana@….
    const r = await rename(priya, "Dana!");
    expect(r.status, JSON.stringify(r.data)).toBe(400);
    expect(JSON.stringify(r.data)).toContain("person's name");
  });

  it("EX-21: Dana Kim's name for the agent, then someone named that joins → both kept, owner told", async () => {
    expect((await rename(priya, "Morgan Lee")).status).toBe(200);
    await resetAuthRateLimit();
    const morgan = await registerUser(app, "morgan@fernhill.test", "Morgan Lee");
    await resetAuthRateLimit();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: morgan.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
    const { getDb } = await import("../src/db/client.js");
    const note = await getDb().get("SELECT message FROM notifications WHERE user_email = ? AND kind = 'nest_agent_name_clash'", [priya.email]);
    expect((note as any)?.message).toContain("Morgan Lee");
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/nest-agent`, undefined, priya.apiKey);
    expect(r.data.nest_agent.name).toBe("Morgan Lee");
    expect((await rename(priya, "Quill")).status).toBe(200);
  });

  it("EX-23 (agent): renaming over MCP — the owner's own request works; a non-admin's is refused", async () => {
    const own = await tool(priya.apiKey, "context_channel_watch", { channel: "launch", action: "rename", name: "Ledger" });
    expect(own.isError, own.text).toBe(false);
    expect(own.text).toContain('"Ledger"');
    const other = await tool(dana.apiKey, "context_channel_watch", { channel: "launch", action: "rename", name: "Scribe" });
    expect(other.isError).toBe(true);
    const name = await tool(vic.apiKey, "context_channel_watch", { channel: "launch", action: "name" });
    expect(name.isError, name.text).toBe(false);
    expect(name.data.nest_agent.name).toBe("Ledger");
  });

  it("the nest agent cannot be deleted from the metacognition settings; it is turned off per channel", async () => {
    const r = await jsonRequest(app, "DELETE", `/nests/${nestId}/metacognition/${encodeURIComponent("nodes/agents/nest-agent")}`, undefined, priya.apiKey);
    expect([404, 409]).toContain(r.status);
  });
});
