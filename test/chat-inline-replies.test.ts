/**
 * Inline chat replies (PO-1790): the server side.
 *
 * Every timeline post carries `latest_replies` — at most two, the newest
 * replies, oldest first, never the post's opening message — on the channel
 * timeline (REST and MCP `context_channel_read`) and on the conversation
 * timeline (dm / group), so a channel can draw the replies under each post
 * without a thread read per post. The thread read, the `since` read and the
 * rules for who may reply are unchanged; the deny rows pin those.
 *
 * Principals (the ticket's examples): Priya owns nest Fernhill, Dana is a
 * writer in it, Sam a reader (both nest members, so both may post). Vic has
 * only a share on the #general node: he reads it but may not post. #old is
 * archived. #leads is private and Dana is not in it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const OWNER_EMAIL = "priya@fernhill.test";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const GENERAL = "nodes/channels/general";

type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let sam: User;
let vic: User;
let nestId: string;

const enc = (id: string) => encodeURIComponent(id);
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function rpc(path: string, method: string, params: Record<string, unknown>, apiKey: string) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return { status: res.status, body: await res.json() };
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, body: line ? JSON.parse(line.slice("data: ".length)) : { raw: text } };
}
async function callTool(apiKey: string, name: string, args: Record<string, unknown>) {
  const { body } = await rpc(`/nests/${nestId}/mcp`, "tools/call", { name, arguments: args }, apiKey);
  return {
    rpcError: body?.error as { message: string } | undefined,
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
  };
}

const postTo = (u: User, node: string, body: string) =>
  jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(node)}/annotations`, { body }, u.apiKey);
const replyTo = (u: User, node: string, threadId: string, body: string) =>
  jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(node)}/annotations/${threadId}/comments`, { body }, u.apiKey);
async function open(u: User, node: string, body: string) {
  const r = await postTo(u, node, body);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return { id: r.data.thread.id as string, message_id: r.data.comment_id as string };
}
async function reply(u: User, node: string, threadId: string, body: string) {
  await tick();
  const r = await replyTo(u, node, threadId, body);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data.comment_id as string;
}
const timeline = (u: User, name: string, qs = "") => jsonRequest(app, "GET", `/nests/${nestId}/channels/${name}${qs}`, undefined, u.apiKey);
const conversation = (u: User, id: string, qs = "") =>
  jsonRequest(app, "GET", `/nests/${nestId}/conversations/${enc(id)}${qs}`, undefined, u.apiKey);
const findPost = (posts: any[], id: string) => {
  const p = posts.find((x: any) => x.id === id);
  expect(p, `post ${id} on the timeline`).toBeTruthy();
  return p;
};

// One post with five replies (EX-6), one with one, one with none.
let five: { id: string; message_id: string };
let fiveReplies: string[] = [];
let one: { id: string; message_id: string };
let oneReply: string;
let none: { id: string; message_id: string };

beforeAll(async () => {
  env = setupTestEnv();
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: OWNER_EMAIL });
  priya = await registerUser(app, OWNER_EMAIL, "Priya Patel");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Diaz");
  await resetAuthRateLimit();
  sam = await registerUser(app, "sam@fernhill.test", "Sam Silva");
  vic = await registerUser(app, "vic@fernhill.test", "Vic Viewer");
  await resetAuthRateLimit();

  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [dana, "write"],
    [sam, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  for (const name of ["general", "old"]) {
    const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name }, priya.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBeLessThan(300);
  }
  const leads = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leads", private: true }, priya.apiKey);
  expect(leads.status, JSON.stringify(leads.data)).toBeLessThan(300);
  // Vic: a share on the #general node only — he reads it, he may not post.
  const g = await jsonRequest(app, "POST", `/nests/${nestId}/grants`, { target_type: "document", target: GENERAL, email: vic.email, role: "read" }, priya.apiKey);
  expect(g.status, JSON.stringify(g.data)).toBe(201);

  five = await open(priya, GENERAL, "Lunch at 12?");
  for (let i = 1; i <= 5; i++) fiveReplies.push(await reply(i % 2 ? dana : sam, GENERAL, five.id, `R${i}`));
  one = await open(dana, GENERAL, "Standup moved to 10");
  oneReply = await reply(priya, GENERAL, one.id, "Thanks for the heads up");
  none = await open(priya, GENERAL, "No one answers this");
});

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("PO-1790 latest_replies on the channel timeline (REST)", () => {
  it("EX-6 a post with 5 replies carries R4 then R5 (oldest first), with reply_count 5", async () => {
    const tl = await timeline(dana, "general");
    expect(tl.status, JSON.stringify(tl.data)).toBe(200);
    const p = findPost(tl.data.posts, five.id);
    expect(p.reply_count).toBe(5);
    expect(Array.isArray(p.latest_replies), "latest_replies is an array").toBe(true);
    expect(p.latest_replies.map((m: any) => m.body)).toEqual(["R4", "R5"]);
    expect(p.latest_replies.map((m: any) => m.id)).toEqual(fiveReplies.slice(3));
  });

  it("EX-6 each latest reply is a full message: id, author, author_name, body, created_at, mentions, cards", async () => {
    const p = findPost((await timeline(dana, "general")).data.posts, five.id);
    expect(p.latest_replies).toHaveLength(2);
    // R5 was Sam's (odd replies are Dana's).
    expect(p.latest_replies[0]).toMatchObject({ id: fiveReplies[3], author: sam.email, author_name: "Sam Silva", body: "R4" });
    expect(p.latest_replies[1]).toMatchObject({ id: fiveReplies[4], author: dana.email, author_name: "Dana Diaz", body: "R5" });
    for (const r of p.latest_replies) {
      for (const k of ["id", "author", "author_name", "body", "created_at", "mentions", "cards", "actor"]) expect(r, k).toHaveProperty(k);
    }
    // Same objects as the thread read gives for those replies.
    const th = await timeline(dana, "general", `?thread=${five.id}`);
    const fromThread = th.data.thread.replies.slice(-2).map((m: any) => ({ id: m.id, body: m.body, author: m.author, created_at: m.created_at }));
    expect(p.latest_replies.map((m: any) => ({ id: m.id, body: m.body, author: m.author, created_at: m.created_at }))).toEqual(fromThread);
  });

  it("EX-6 never the opening message", async () => {
    const p = findPost((await timeline(dana, "general")).data.posts, five.id);
    const ids = (p.latest_replies ?? []).map((m: any) => m.id);
    expect(p.latest_replies, "latest_replies present").toBeDefined();
    expect(ids).not.toContain(five.id);
    expect(ids).not.toContain(five.message_id);
    expect((p.latest_replies ?? []).map((m: any) => m.body)).not.toContain("Lunch at 12?");
  });

  it("EX-6 one reply → just that reply; no replies → []", async () => {
    const posts = (await timeline(dana, "general")).data.posts;
    const p1 = findPost(posts, one.id);
    expect(p1.latest_replies).toEqual([expect.objectContaining({ id: oneReply, body: "Thanks for the heads up", author: priya.email })]);
    const p0 = findPost(posts, none.id);
    expect(p0.latest_replies).toEqual([]);
  });

  it("EX-5 a reply written after the read comes through the since read (unchanged) and shows in latest_replies on the next timeline read", async () => {
    const tl = await timeline(priya, "general");
    const extra = await reply(dana, GENERAL, one.id, "I'm in");
    const since = await timeline(priya, "general", `?since=${tl.data.next_since}`);
    expect(since.status).toBe(200);
    expect(since.data.messages.map((m: any) => m.id)).toContain(extra);
    const p = findPost((await timeline(priya, "general")).data.posts, one.id);
    expect((p.latest_replies ?? []).map((m: any) => m.body)).toEqual(["Thanks for the heads up", "I'm in"]);
  });
});

describe("PO-1790 latest_replies over MCP context_channel_read", () => {
  it("EX-6 the MCP timeline carries the same latest_replies as REST", async () => {
    const mcp = await callTool(dana.apiKey, "context_channel_read", { channel: "general" });
    expect(mcp.isError, mcp.text).toBe(false);
    const p = findPost(mcp.data.posts, five.id);
    expect(p.latest_replies?.map((m: any) => m.body)).toEqual(["R4", "R5"]);
    const rest = findPost((await timeline(dana, "general")).data.posts, five.id);
    expect(p.latest_replies).toEqual(rest.latest_replies);
    expect(findPost(mcp.data.posts, none.id).latest_replies).toEqual([]);
  });
});

describe("PO-1790 EX-16 latest_replies on a conversation timeline (dm and group)", () => {
  it("EX-16 a dm's post carries its latest two replies", async () => {
    const c = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [priya.email] }, dana.apiKey);
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    const dm = c.data.conversation.id as string;
    const t = await open(priya, dm, "Coffee?");
    for (const b of ["sure", "when?", "3pm"]) await reply(b === "when?" ? priya : dana, dm, t.id, b);
    const tl = await conversation(dana, dm);
    expect(tl.status, JSON.stringify(tl.data)).toBe(200);
    const p = findPost(tl.data.posts, t.id);
    expect(p.reply_count).toBe(3);
    expect(p.latest_replies?.map((m: any) => m.body)).toEqual(["when?", "3pm"]);
  });

  it("EX-16 a group's post carries its latest replies; a post with none carries []", async () => {
    const c = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [priya.email, sam.email] }, dana.apiKey);
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    const group = c.data.conversation.id as string;
    const t = await open(dana, group, "Who has the keys?");
    await reply(sam, group, t.id, "I do");
    const quiet = await open(priya, group, "FYI the office is closed Friday");
    const tl = await conversation(priya, group);
    expect(tl.status, JSON.stringify(tl.data)).toBe(200);
    expect(findPost(tl.data.posts, t.id).latest_replies?.map((m: any) => m.body)).toEqual(["I do"]);
    expect(findPost(tl.data.posts, quiet.id).latest_replies).toEqual([]);
  });
});

describe("PO-1790 access: who may reply, and who may read", () => {
  it("EX-13 (denied) Vic (a share on the #general node, not a nest member) reads its threads but a reply from him is refused, and nothing is stored", async () => {
    const r = await replyTo(vic, GENERAL, five.id, "vic sneaks a reply");
    expect(r.status).toBe(403);
    const th = await timeline(priya, "general", `?thread=${five.id}`);
    expect(th.data.thread.replies.map((m: any) => m.body)).not.toContain("vic sneaks a reply");
    // He reads the channel's threads through his share on its node (the
    // channel page itself is members-only: GET /channels/general is 404 to him).
    const read = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(GENERAL)}/annotations`, undefined, vic.apiKey);
    expect(read.status, JSON.stringify(read.data)).toBe(200);
  });

  it("EX-13 (denied) a reader of a read-only (archived) nest: the timeline shows latest_replies, can_post is false, a reply is refused", async () => {
    // The channel page's "can read, can't post" case: a member of an archived
    // nest reads every channel and may post in none.
    const frozen = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill Archive" }, priya.apiKey)).data.nest.id as string;
    expect((await jsonRequest(app, "POST", `/nests/${frozen}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "POST", `/nests/${frozen}/channels`, { name: "general" }, priya.apiKey)).status).toBeLessThan(300);
    const opened = await jsonRequest(app, "POST", `/nests/${frozen}/nodes/${enc(GENERAL)}/annotations`, { body: "Last call" }, priya.apiKey);
    expect(opened.status, JSON.stringify(opened.data)).toBe(201);
    const threadId = opened.data.thread.id as string;
    await tick();
    expect((await jsonRequest(app, "POST", `/nests/${frozen}/nodes/${enc(GENERAL)}/annotations/${threadId}/comments`, { body: "on my way" }, dana.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "POST", `/nests/${frozen}/archive`, {}, priya.apiKey)).status).toBe(200);
    const refused = await jsonRequest(app, "POST", `/nests/${frozen}/nodes/${enc(GENERAL)}/annotations/${threadId}/comments`, { body: "too late" }, dana.apiKey);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const tl = await jsonRequest(app, "GET", `/nests/${frozen}/channels/general`, undefined, dana.apiKey);
    expect(tl.status, JSON.stringify(tl.data)).toBe(200);
    expect(tl.data.channel.can_post).toBe(false);
    expect(findPost(tl.data.posts, threadId).latest_replies?.map((m: any) => m.body)).toEqual(["on my way"]);
  });

  it("EX-14 (denied) #old is archived: the timeline still shows the replies, can_post is false, and a reply is refused", async () => {
    const t = await open(priya, "nodes/channels/old", "Old news");
    await reply(dana, "nodes/channels/old", t.id, "noted");
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels/old/archive`, {}, priya.apiKey)).status).toBe(200);
    const refused = await replyTo(dana, "nodes/channels/old", t.id, "after archive");
    expect(refused.status).toBe(409);
    const tl = await timeline(dana, "old");
    expect(tl.status, JSON.stringify(tl.data)).toBe(200);
    expect(tl.data.channel).toMatchObject({ archived: true, can_post: false });
    expect(findPost(tl.data.posts, t.id).latest_replies?.map((m: any) => m.body)).toEqual(["noted"]);
  });

  it("EX-15 (denied) Dana is not in private #leads: the timeline, the thread read and MCP refuse her with no message text", async () => {
    const t = await open(priya, "nodes/channels/leads", "Acme is ready to sign");
    await reply(priya, "nodes/channels/leads", t.id, "Draft the order form");
    for (const r of [await timeline(dana, "leads"), await timeline(dana, "leads", `?thread=${t.id}`)]) {
      expect(r.status).toBe(404);
      expect(JSON.stringify(r.data)).not.toContain("Acme");
      expect(JSON.stringify(r.data)).not.toContain("order form");
    }
    const mcp = await callTool(dana.apiKey, "context_channel_read", { channel: "leads", thread: t.id });
    expect(mcp.isError).toBe(true);
    expect(mcp.text).not.toContain("Acme");
    expect(mcp.text).not.toContain("order form");
    // Dana's #general timeline carries nothing from #leads either.
    const general = JSON.stringify((await timeline(dana, "general")).data);
    expect(general).not.toContain("order form");
  });

  it("EX-3 a member's reply is accepted and the thread read is unchanged (post + replies oldest first)", async () => {
    const id = await reply(dana, GENERAL, none.id, "I'm in");
    const th = await timeline(priya, "general", `?thread=${none.id}`);
    expect(th.status).toBe(200);
    expect(th.data.thread.post.id).toBe(none.id);
    expect(th.data.thread.replies.map((m: any) => m.id)).toEqual([id]);
    expect(findPost((await timeline(priya, "general")).data.posts, none.id).latest_replies?.map((m: any) => m.id)).toEqual([id]);
  });
});
