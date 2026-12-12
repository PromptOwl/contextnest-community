/**
 * "What shaped this answer" (PO-1657, EX-21 … EX-29): every Hootie answer —
 * Home, a nest's panel, a channel — carries a `shaped` card built from the
 * turn record: the instruction layers and their versions, the skill it
 * followed, the cited sources with version, status and approver, what it did
 * in plain words, and the permission line. Nothing the asker can't read.
 *
 * The model call is mocked: each test queues the rounds it wants.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, authed } from "./helpers.js";

type Round = { text: string; toolCalls?: Array<{ id: string; name: string; input: unknown }> };
let rounds: Round[] = [];

const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    streamRound: async function* () {
      const r = rounds.shift() ?? { text: "Hoot." };
      yield r.text;
      const calls = r.toolCalls ?? [];
      return {
        toolCalls: calls,
        assistant: [{ type: "text", text: r.text }, ...calls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.input }))],
      };
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
});

type U = { apiKey: string; email: string; userId: string; cookie: string };
let rpc = 1;

describe("What shaped this answer", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: U;
  let dana: U;
  let vic: U;
  let nestId: string;
  let secretNest: string;

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.HOOTIE_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    const { _resetSystemNest } = await import("../src/hootie/system-nest.js");
    _resetSystemNest();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY, superAdmins: ["priya@fernhill.test"] });
    priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
    await resetAuthRateLimit();
    dana = await registerUser(app, "dana@fernhill.test", "Dana");
    vic = await registerUser(app, "vic@fernhill.test", "Vic");
    nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
    for (const u of [dana, vic]) await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "read" }, priya.apiKey);
    for (const [title, content, extra] of [
      ["House style", "Answer in bullet points.", { tags: ["always-include"] }],
      ["Refund policy", "Refunds within 30 days of purchase.", { tags: ["policy"] }],
      ["Refund how-to", "1. Find the order. 2. Check the 30 days.", { type: "skill", tags: ["skill"] }],
    ] as const) {
      const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content, ...extra }, priya.apiKey);
      expect(r.status).toBe(201);
    }
    // A nest Vic can't read, with a document whose title must never reach him.
    secretNest = (await jsonRequest(app, "POST", "/nests", { name: "Board room" }, priya.apiKey)).data.nest.id;
    await jsonRequest(app, "POST", `/nests/${secretNest}/nodes`, { title: "Secret refund plan", content: "Refunds end next year." }, priya.apiKey);
    await jsonRequest(app, "POST", `/nests/${secretNest}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey);
    // The layers.
    const save = (u: U, path: string, body: unknown) =>
      app.request(path, { method: "PUT", headers: { "Content-Type": "application/json", Cookie: u.cookie }, body: JSON.stringify(body) });
    await save(priya, "/hootie/instructions/organization", { text: "## Required\n\nNo legal advice.\n\n## Defaults\n\nTwo sentences, then sources." });
    // Publish names the draft it publishes (rollup 6 W-10/F-2).
    const { draft } = (await (await app.request("/hootie/instructions", { headers: { Cookie: priya.cookie } })).json()).organization;
    const pub = await app.request("/hootie/instructions/organization/publish", { method: "POST", headers: { "Content-Type": "application/json", Cookie: priya.cookie }, body: JSON.stringify({ version: draft.version, text: draft.text }) });
    expect(pub.status).toBe(200);
    await save(dana, "/hootie/instructions/me", { text: "Call me Dana." });
  }, 120_000);

  afterAll(async () => {
    delete process.env.HOOTIE_ENABLED;
    delete process.env.EXPERIMENTAL_AGENT_STREAM;
    await env.cleanup();
  });

  /** The `shaped` card of one turn, from the SSE stream. */
  async function shapedOf(u: U, path: string, message: string) {
    const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Cookie: u.cookie }, body: JSON.stringify({ message }) });
    expect(res.status).toBe(200);
    const text = await res.text();
    const done = text.split("\n\n").find((e: string) => e.includes("event: done"))!;
    const shaped = [JSON.parse(done.split("\n").find((l: string) => l.startsWith("data:"))!.slice(5)).shaped];
    expect(shaped[0]?.kind).toBe("shaped");
    return { shaped: shaped[0], raw: text };
  }

  it("EX-21 / EX-22 / EX-26: Home's answer carries the layers that applied, with versions, and the permission line", async () => {
    rounds = [{ text: "Refunds within 30 days. Source: [[Refund policy]]." }];
    const { shaped } = await shapedOf(dana, "/hootie/chat", "what is the refund policy?");
    expect(shaped.layers.map((l: any) => [l.layer, l.opens])).toEqual([
      ["organization", "settings"],
      ["person", "account"],
    ]);
    for (const l of shaped.layers) expect(l.version).toBeGreaterThan(0);
    expect(shaped.note).toBe("Answered only from what you can read.");
  });

  it("EX-24: sources carry version, status and who approved them, by name", async () => {
    rounds = [{ text: "Refunds within 30 days. Source: [[Refund policy]]." }];
    const { shaped } = await shapedOf(dana, `/nests/${nestId}/chat`, "what is the refund policy?");
    const src = shaped.sources.find((s: any) => s.title === "Refund policy");
    expect(src).toMatchObject({ status: "published", approved_by: "Priya Raman", nest_id: nestId });
    expect(src.version).toBeGreaterThan(0);
  });

  it("EX-28: the nest panel's answer names the nest's own layer too, linked to its document", async () => {
    rounds = [{ text: "Done." }];
    const { shaped } = await shapedOf(dana, `/nests/${nestId}/chat`, "hello");
    expect(shaped.layers.map((l: any) => l.layer)).toEqual(["organization", "nest", "person"]);
    expect(shaped.layers[1]).toMatchObject({ title: "House style", opens: "node", node_id: "nodes/house-style" });
  });

  it("EX-23 / EX-25: a skill it followed is named with its version; what it did is in plain words", async () => {
    rounds = [
      { text: "", toolCalls: [{ id: "t1", name: "use_skill", input: { nest: nestId, id: "nodes/refund-how-to" } }] },
      { text: "Find the order, then check the 30 days. [[Refund how-to]]" },
    ];
    const { shaped, raw } = await shapedOf(dana, "/hootie/chat", "how do I process a refund?");
    expect(shaped.skills).toEqual([expect.objectContaining({ title: "Refund how-to", nest_id: nestId, nest_name: "Fernhill" })]);
    expect(shaped.skills[0].version).toBeGreaterThan(0);
    expect(shaped.tools).toContain("Followed a skill");
    expect(JSON.stringify(shaped.tools)).not.toMatch(/use_skill|context_|nodes\//);
    expect(raw).toBeTruthy();
  });

  it("FIX-1657 EX-23: a skill handed over by retrieval and cited is named as the skill, once, without use_skill", async () => {
    rounds = [{ text: "Find the order, then check the 30 days. [[Refund how-to]] and [[Refund policy]]" }];
    const { shaped } = await shapedOf(dana, `/nests/${nestId}/chat`, "refund how-to: process a refund");
    expect(shaped.skills).toEqual([expect.objectContaining({ title: "Refund how-to", nest_id: nestId, node_id: "nodes/refund-how-to" })]);
    expect(shaped.skills[0].version).toBeGreaterThan(0);
    expect(shaped.sources.map((s: any) => s.title)).toEqual(["Refund policy"]);
    // What it did stays what it did: no use_skill call, no "Followed a skill".
    expect(shaped.tools).not.toContain("Followed a skill");
  });

  it("EX-27 (denied): nothing the asker can't read — no title, no count, no one else's layer", async () => {
    rounds = [{ text: "See [[Secret refund plan]] and [[Refund policy]]." }];
    const { shaped } = await shapedOf(vic, "/hootie/chat", "what is the refund policy?");
    const json = JSON.stringify(shaped);
    expect(json).not.toContain("Secret");
    expect(json).not.toContain(secretNest);
    expect(json).not.toContain("Call me Dana");
    expect(shaped.layers.map((l: any) => l.layer)).toEqual(["organization"]);
    expect(shaped.sources.every((s: any) => s.nest_id === nestId)).toBe(true);
  });

  describe("PO-1701 (denied): someone who reads a nest only through its visibility", () => {
    let openNest: string;
    let omar: U;
    const LEAVE = "nodes/leave-policy";
    const ask = (u: U, message: string, node_id?: string) =>
      app.request(`/nests/${openNest}/chat`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: u.cookie }, body: JSON.stringify({ message, ...(node_id ? { node_id } : {}) }) });
    const sourceOf = async (u: U, node_id?: string) => {
      rounds = [{ text: "Twenty days a year. Source: [[Leave policy]]." }];
      const res = await ask(u, "what is the leave policy?", node_id);
      expect(res.status).toBe(200);
      const done = (await res.text()).split("\n\n").find((e: string) => e.includes("event: done"))!;
      const shaped = JSON.parse(done.split("\n").find((l: string) => l.startsWith("data:"))!.slice(5)).shaped;
      return { shaped, src: shaped.sources.find((s: any) => s.title === "Leave policy") };
    };

    beforeAll(async () => {
      await resetAuthRateLimit();
      omar = await registerUser(app, "omar@fernhill.test", "Omar");
      openNest = (await jsonRequest(app, "POST", "/nests", { name: "Open house" }, priya.apiKey)).data.nest.id;
      // Approved by Priya (review is still off), then review on and a newer draft of hers.
      expect((await jsonRequest(app, "POST", `/nests/${openNest}/nodes`, { title: "Leave policy", content: "Twenty days a year." }, priya.apiKey)).status).toBe(201);
      expect((await jsonRequest(app, "PATCH", `/nests/${openNest}/settings`, { stewardship_enabled: true }, priya.apiKey)).status).toBe(200);
      expect((await jsonRequest(app, "PATCH", `/nests/${openNest}/nodes/${LEAVE}`, { content: "Twenty days a year. DRAFT: cut to ten." }, priya.apiKey)).status).toBe(200);
      expect((await jsonRequest(app, "PATCH", `/nests/${openNest}/visibility`, { visibility: "org" }, priya.apiKey)).status).toBe(200);
    });

    it("EX-1: no approver name on a source", async () => {
      const { shaped, src } = await sourceOf(omar);
      expect(src).toMatchObject({ status: "published", approved_by: null });
      expect(JSON.stringify(shaped)).not.toContain("Priya");
    });

    it("EX-2: a draft they were not given is not named: the open document shows its approved version", async () => {
      const { shaped, src } = await sourceOf(omar, LEAVE);
      expect(src).toMatchObject({ status: "published", approved_by: null, version: 1 });
      expect(JSON.stringify(shaped)).not.toContain("draft");
    });

    it("EX-3 / EX-4: the owner still sees who approved it, and the draft she has open", async () => {
      expect((await sourceOf(priya)).src).toMatchObject({ status: "published", approved_by: "Priya Raman" });
      const open = (await sourceOf(priya, LEAVE)).src;
      expect(open).toMatchObject({ status: "draft", approved_by: null });
      expect(open.version).toBeGreaterThan(1);
    });
  });

  it("EX-29: a channel answer carries it on the message, without the asker's own layer; nobody can post one", async () => {
    await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, priya.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
    rounds = [{ text: "Refunds within 30 days. [[Refund policy]]" }];
    const res = await app.request(`/nests/${nestId}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(dana.apiKey) },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name: "context_ask_nest", arguments: { channel: "general", question: "refund policy?", post: true } } }),
    });
    expect(res.status).toBe(200);
    const out = await res.text();
    expect(out).not.toMatch(/"isError":true/);
    const tl = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general`, undefined, vic.apiKey);
    const all = JSON.stringify(tl.data);
    const hootie = (tl.data.posts ?? tl.data.messages ?? []).find((m: any) => m.model_answer);
    expect(hootie, all.slice(0, 400)).toBeTruthy();
    expect(hootie.shaped.kind).toBe("shaped");
    expect(hootie.shaped.layers.map((l: any) => l.layer)).not.toContain("person");
    expect(hootie.shaped.sources.map((s: any) => s.title)).toContain("Refund policy");
    // A person's own message can't carry the mark.
    const forged = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/channels/general/annotations`,
      { body: "fake", client: { shaped: { kind: "shaped", layers: [], skills: [], sources: [], tools: [], note: "x" } } },
      dana.apiKey,
    );
    // Refused, or stored without the mark: either way no message of a person's renders it.
    const after = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general`, undefined, vic.apiKey);
    const fake = (after.data.posts ?? []).find((m: any) => m.body === "fake");
    expect(forged.status >= 400 || (fake && fake.shaped === undefined), JSON.stringify(forged.data)).toBe(true);
  });
});
