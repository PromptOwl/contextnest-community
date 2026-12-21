/**
 * Cold start in channels, story 1 (PO-1549): a new channel starts with
 * something to say. Each test names the ticket's example id (EX-n).
 *
 * Test data from the ticket: the Fernhill nest with review on; Priya owner,
 * Alex editor and reviewer, Dana editor, Vic viewer, Sal no access. Approved:
 * Service Line (owner Alex), Event (no owner). In review: Campaign (hidden
 * from Vic: a pending chat-derived draft, which only editors see).
 *
 * Nothing is mocked. No model is called on this path.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User, sal: User;
let nestId: string;
let opener: typeof import("../src/channels/opener.js");
const ids: Record<string, string> = {};

async function rpcTool(apiKey: string, name: string, args: Record<string, unknown>) {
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
const timeline = (u: User, name: string) => jsonRequest(app, "GET", `/nests/${nestId}/channels/${name}?limit=200`, undefined, u.apiKey);
const firstOf = async (u: User, name: string) => {
  const r = await timeline(u, name);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.posts.filter((p: any) => p.opener) as any[];
};

beforeAll(async () => {
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  env = setupTestEnv();
  process.env.CHANNEL_OPENER = "true";
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  opener = await import("../src/channels/opener.js");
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
  const field = await jsonRequest(app, "POST", `/nests/${nestId}/fields`, { key: "owner", label: "Owner", type: "user", applies_to: ["*"] }, priya.apiKey);
  expect(field.status, JSON.stringify(field.data)).toBe(201);
  for (const [key, title, extra] of [
    ["service", "Service Line", { tags: ["#launch"], fields: { owner: alex.email } }],
    ["event", "Event", { tags: ["#launch"] }],
    ["campaign", "Campaign", { tags: ["#launch"] }],
    ["lunch", "Lunch Menu", { tags: ["#food"] }],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n\nNotes.`, ...extra }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    ids[key] = r.data.node.id;
  }
  // Review on: Alex reviews; Campaign gets an edit in review.
  expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, priya.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", email: alex.email, role: "reviewer" }, priya.apiKey)).status).toBeLessThan(300);
  const edit = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${ids.campaign}`, { content: "# Campaign\n\nNew plan." }, dana.apiKey);
  expect(edit.status, JSON.stringify(edit.data)).toBeLessThan(300);
  const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${ids.campaign}/submit-review`, {}, dana.apiKey);
  expect(sub.status, JSON.stringify(sub.data)).toBeLessThan(300);
  // Vic cannot read Campaign: a pending chat-derived draft is for editors only.
  const { getDb } = await import("../src/db/client.js");
  await getDb().run(
    "INSERT INTO surface_proposals (id, window_id, binding_id, nest_id, card_kind, state, expires_at) VALUES ('p1', 'w1', 'b1', ?, 'single', 'posted', '2999-01-01')",
    [nestId],
  );
  await getDb().run(
    "INSERT INTO surface_proposal_items (id, proposal_id, nest_id, node_id, item_kind, op, target_folder, state) VALUES ('i1', 'p1', ?, ?, 'document', 'new', '', 'pending')",
    [nestId, ids.campaign],
  );
});

afterAll(async () => {
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  delete process.env.CHANNEL_OPENER;
  opener.openerTestHooks.failSearch = undefined;
  await env.cleanup();
});

describe("PO-1549 cold start 1: a new channel starts with something to say", () => {
  it("EX-1: one first message from the nest agent names Service Line and Event, says Event has no owner, offers two questions", async () => {
    expect((await create(priya, "launch", { purpose: "Spring launch" })).status).toBe(201);
    const [first, ...more] = await firstOf(priya, "launch");
    expect(more).toHaveLength(0);
    expect(first.nest_agent).toBe(true);
    expect(first.actor.agent).toBe("Fernhill agent");
    expect(first.author_name).toBe("Fernhill agent");
    const titles = first.opener.docs.map((d: any) => d.title);
    expect(titles).toEqual(expect.arrayContaining(["Service Line", "Event"]));
    expect(first.opener.docs.find((d: any) => d.title === "Service Line")).toMatchObject({ status: "approved", owner: "Alex Rivera" });
    expect(first.opener.docs.find((d: any) => d.title === "Event")).toMatchObject({ owner: null });
    expect(first.body).toContain("Event, no owner named");
    expect(first.opener.questions.map((q: any) => q.text)).toEqual(["Who owns Event?", "What changed this week?"]);
    // Nothing on this path is a model call; it never claims to listen without a watch.
    expect(first.opener.listening).toBe(false);
    expect(first.body).not.toContain("I will suggest");
  });

  it("EX-2: a question is data on the message, never posted for the person (the composer fill is the UI test)", async () => {
    const posts = (await timeline(priya, "launch")).data.posts;
    expect(posts).toHaveLength(1);
    expect(posts[0].opener.questions[0].text).toBe("Who owns Event?");
  });

  it("EX-3 (empty): nothing matches → says so, with three ways to start; no invented document", async () => {
    expect((await create(priya, "random")).status).toBe(201);
    const [first] = await firstOf(priya, "random");
    expect(first.opener.state).toBe("empty");
    expect(first.opener.docs).toEqual([]);
    expect(first.body).toContain("Nothing in Fernhill matches #random yet.");
    expect(first.body).toContain("link a document with [[ ]], paste a link, or ask a question");
    // po-1858: the hint's blank [[ ]] is no link, so no "not available" card under it.
    expect(first.cards ?? []).toEqual([]);
  });

  it("EX-4 (hidden): Vic is in the channel and cannot read Campaign → Campaign is named for nobody", async () => {
    for (const u of [priya, alex, dana, vic]) {
      const r = await timeline(u, "launch");
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.data)).not.toContain("Campaign");
    }
    // MCP too.
    const read = await rpcTool(alex.apiKey, "context_channel_read", { channel: "launch" });
    expect(read.isError).toBe(false);
    expect(read.text).not.toContain("Campaign");
  });

  it("EX-4: a reader who cannot open a named document does not see it named (read-time check)", async () => {
    // Event is now hidden from Vic after the message was written.
    const { getDb } = await import("../src/db/client.js");
    await getDb().run(
      "INSERT INTO surface_proposal_items (id, proposal_id, nest_id, node_id, item_kind, op, target_folder, state) VALUES ('i2', 'p1', ?, ?, 'document', 'new', '', 'pending')",
      [nestId, ids.event],
    );
    try {
      const forVic = (await timeline(vic, "launch")).data.posts[0];
      expect(JSON.stringify(forVic)).not.toContain("Event");
      expect(forVic.opener.questions.map((q: any) => q.text)).not.toContain("Who owns Event?");
      const forAlex = (await timeline(alex, "launch")).data.posts[0];
      expect(forAlex.opener.docs.map((d: any) => d.title)).toContain("Event");
    } finally {
      await getDb().run("DELETE FROM surface_proposal_items WHERE id = 'i2'");
    }
  });

  it("EX-5 (hidden): #leads is private → Dana finds neither the channel nor its first message", async () => {
    expect((await create(priya, "leads", { private: true, purpose: "launch leads" })).status).toBe(201);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels/leads/members`, { member: alex.email }, priya.apiKey)).status).toBeLessThan(300);
    expect((await firstOf(priya, "leads")).length).toBe(1);
    expect((await timeline(dana, "leads")).status).toBe(404);
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/channels`, undefined, dana.apiKey);
    expect(list.data.channels.map((c: any) => c.name)).not.toContain("leads");
    for (const q of ["Fernhill", "launch", "channel starts"]) {
      const s = await jsonRequest(app, "GET", `/nests/${nestId}/channels/search?q=${encodeURIComponent(q)}`, undefined, dana.apiKey);
      expect(s.status).toBe(200);
      expect(JSON.stringify(s.data)).not.toContain("leads");
    }
    expect((await timeline(sal, "leads")).status).toBe(404);
  });

  it("EX-6: two people open it at once → one first message", async () => {
    expect((await create(priya, "launch-two", { purpose: "launch" })).status).toBe(201);
    const [a, b] = await Promise.all([timeline(alex, "launch-two"), timeline(dana, "launch-two")]);
    expect(a.data.posts.filter((p: any) => p.opener)).toHaveLength(1);
    expect(b.data.posts.filter((p: any) => p.opener)).toHaveLength(1);
    // Two creates at once: one channel, one first message.
    const both = await Promise.all([create(priya, "launch-race", { purpose: "launch" }), create(alex, "launch-race", { purpose: "launch" })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await firstOf(priya, "launch-race")).toHaveLength(1);
  });

  it("EX-7: Priya deletes the first message → after a reload it does not come back", async () => {
    const [first] = await firstOf(priya, "launch-two");
    const del = await jsonRequest(app, "DELETE", `/nests/${nestId}/channels/launch-two/messages/${first.message_id}`, {}, priya.apiKey);
    expect(del.status, JSON.stringify(del.data)).toBe(200);
    for (let i = 0; i < 2; i++) {
      const posts = (await timeline(priya, "launch-two")).data.posts;
      expect(posts.filter((p: any) => p.opener)).toHaveLength(0);
      expect(posts.filter((p: any) => !p.deleted)).toHaveLength(0);
    }
  });

  it("EX-8: chat on, no model key → documents are listed; nothing claims to be listening", async () => {
    const [first] = await firstOf(dana, "launch");
    expect(first.opener.docs.length).toBeGreaterThan(0);
    expect(first.opener.listening).toBe(false);
    expect(first.body).not.toMatch(/listening|I will suggest/);
  });

  it("EX-9 (error): search fails → the channel works; the message says it could not look, and Try again fills it in", async () => {
    opener.openerTestHooks.failSearch = true;
    try {
      expect((await create(priya, "launch-broken", { purpose: "launch" })).status).toBe(201);
    } finally {
      opener.openerTestHooks.failSearch = undefined;
    }
    const [first] = await firstOf(dana, "launch-broken");
    expect(first.opener.state).toBe("error");
    expect(first.body).toContain("I could not look through Fernhill just now");
    // The channel works: Dana posts.
    const post = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/launch-broken/annotations`, { body: "Hello" }, dana.apiKey);
    expect(post.status).toBe(201);
    // Vic (read-only member) may press Try again; Sal may not see it at all.
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels/launch-broken/messages/${first.message_id}/opener`, {}, sal.apiKey)).status).toBe(404);
    const retry = await jsonRequest(app, "POST", `/nests/${nestId}/channels/launch-broken/messages/${first.message_id}/opener`, {}, vic.apiKey);
    expect(retry.status, JSON.stringify(retry.data)).toBe(200);
    // The response names no document: the mark is not filtered for the caller, so it is not returned.
    expect(retry.data).toEqual({ ok: true });
    const [again] = await firstOf(dana, "launch-broken");
    expect(again.opener.state).toBe("found");
    expect(again.opener.docs.map((d: any) => d.title)).toContain("Service Line");
    // Only while it says it could not look.
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels/launch-broken/messages/${first.message_id}/opener`, {}, vic.apiKey)).status).toBe(409);
  });

  it("EX-9: two Try again at once → one composes, the other gets 409", async () => {
    opener.openerTestHooks.failSearch = true;
    try {
      expect((await create(priya, "launch-twice", { purpose: "launch" })).status).toBe(201);
    } finally {
      opener.openerTestHooks.failSearch = undefined;
    }
    const [first] = await firstOf(dana, "launch-twice");
    const url = `/nests/${nestId}/channels/launch-twice/messages/${first.message_id}/opener`;
    const both = await Promise.all([jsonRequest(app, "POST", url, {}, dana.apiKey), jsonRequest(app, "POST", url, {}, vic.apiKey)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("EX-8: with an active watch the first message says it will suggest things", async () => {
    const watcher = await import("../src/memory/watcher.js");
    const saved = { plane: process.env.FEATURE_WORKFLOW_PLANE, meta: process.env.FEATURE_METACOGNITION };
    process.env.FEATURE_WORKFLOW_PLANE = "true";
    process.env.FEATURE_METACOGNITION = "true";
    watcher.watcherTestHooks.credential = { apiKey: "test-key", baseUrl: null, source: "own", defaultModel: null } as any;
    try {
      expect((await create(priya, "launch-heard", { purpose: "Spring launch" })).status).toBe(201);
      const w = await jsonRequest(app, "PUT", `/nests/${nestId}/channels/launch-heard/watch`, { enabled: true, mode: "quiet", agent: "nodes/agents/nest-agent" }, priya.apiKey);
      expect(w.status, JSON.stringify(w.data)).toBe(200);
      const [first] = await firstOf(dana, "launch-heard");
      expect(first.opener.listening).toBe(true);
      expect(first.body).toContain("I will suggest it here");
    } finally {
      watcher.watcherTestHooks.credential = undefined;
      for (const [k, v] of [["FEATURE_WORKFLOW_PLANE", saved.plane], ["FEATURE_METACOGNITION", saved.meta]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("EX-10: an existing channel with messages gets no first message when this ships", async () => {
    process.env.CHANNEL_OPENER = "false";
    try {
      expect((await create(priya, "old-launch", { purpose: "launch" })).status).toBe(201);
      await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/old-launch/annotations`, { body: "We already talk here." }, alex.apiKey);
    } finally {
      process.env.CHANNEL_OPENER = "true";
    }
    for (let i = 0; i < 2; i++) {
      const posts = (await timeline(priya, "old-launch")).data.posts;
      expect(posts).toHaveLength(1);
      expect(posts[0].opener).toBeUndefined();
    }
  });

  it("EX-11 (agent): an agent reads #launch over MCP → the same first message, marked as the nest agent's", async () => {
    const read = await rpcTool(dana.apiKey, "context_channel_read", { channel: "launch" });
    expect(read.isError).toBe(false);
    expect(read.text).toContain("Fernhill agent (agent)");
    expect(read.text).toContain("Service Line, approved, owner Alex Rivera");
    expect(read.text).toContain("Event, no owner named");
  });

  it("a person cannot forge the nest agent's marks on their own message", async () => {
    const r = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/channels/launch/annotations`,
      { body: "fake", client: { nest_agent: true, opener: { state: "found", docs: [{ id: ids.campaign, title: "Campaign" }] } } },
      dana.apiKey,
    );
    // Refused outright, or stored without the marks: never shown as the agent.
    expect([201, 400]).toContain(r.status);
    const posts = (await timeline(vic, "launch")).data.posts;
    if (r.status === 400) return;
    const fake = posts.find((p: any) => p.body === "fake");
    expect(fake).toBeDefined();
    expect(fake.nest_agent).toBeUndefined();
    expect(fake.opener).toBeUndefined();
    expect(fake.actor.agent).toBeNull();
  });

  it("a conversation (direct message) gets no first message", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [alex.email] }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    const key = r.data.conversation?.key ?? r.data.conversation?.name ?? r.data.key;
    const t = await jsonRequest(app, "GET", `/nests/${nestId}/conversations/${encodeURIComponent(key)}`, undefined, priya.apiKey);
    expect(JSON.stringify(t.data ?? {})).not.toContain("starts with what");
  });
});
