/** PO-1223: reactions on comments on a document, and their count in the stream. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authed, createTestApp, jsonRequest, registerUser, resetAuthRateLimit, setupTestEnv } from "./helpers.js";
import { EMOJI_SHORTCODES, MAX_REACTIONS_PER_PERSON } from "../src/channels/reactions.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

/** A tool call's result (`content`, `isError`, `structuredContent`). */
async function callTool(app: any, path: string, apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(apiKey) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
  return { text: String(body?.result?.content?.[0]?.text ?? ""), isError: body?.result?.isError === true };
}

describe("PO-1223 reactions on document comments", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let alice: any;
  let bob: any;
  let eve: any;
  let nestId: string;
  let docId: string;
  let base: string;
  let at: string;
  let threadId: string;
  let commentId: string;

  const post = (path: string, body: unknown, who: any) => jsonRequest(app, "POST", base + path, body, who.apiKey);
  const threads = async (who: any) => (await jsonRequest(app, "GET", base, undefined, who.apiKey)).data.threads as any[];
  const reactionsOf = async (who: any) => (await threads(who)).find((t) => t.id === threadId).comments[0].reactions;

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.EXPERIMENTAL_DOC_STREAM = "true";
    app = await createTestApp("key");
    alice = await registerUser(app, "alice@acme.com", "Alice");
    bob = await registerUser(app, "bob@acme.com", "Bob");
    eve = await registerUser(app, "eve@acme.com", "Eve");
    nestId = (await jsonRequest(app, "POST", "/nests", { name: "Reactions" }, alice.apiKey)).data.nest.id;
    // Bob can only read: reacting is read tier, like commenting.
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "bob@acme.com", permission: "read" }, alice.apiKey);
    docId = (await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Doc", content: "# Doc\n\ntext" }, alice.apiKey)).data.node.id;
    base = `/nests/${nestId}/nodes/${docId}/annotations`;
    const made = await post("", { body: "Is the date right?" }, alice);
    threadId = made.data.thread.id;
    commentId = made.data.comment_id;
    at = `/${threadId}/comments/${commentId}`;
  });
  afterAll(async () => {
    delete process.env.EXPERIMENTAL_DOC_STREAM;
    await env.cleanup();
  });

  it("AC-RX-01: a read-only reader reacts; stored once per person and emoji; every reader sees the count", async () => {
    const res = await post(`${at}/react`, { emoji: ":+1:" }, bob);
    expect(res.status).toBe(200);
    expect(res.data.thread.comments[0].reactions).toEqual([{ emoji: "👍", count: 1, me: true, by: ["Bob"] }]);
    // Again, and as the character: still one.
    expect((await post(`${at}/react`, { emoji: "👍" }, bob)).status).toBe(200);
    expect(await reactionsOf(alice)).toEqual([{ emoji: "👍", count: 1, me: false, by: ["Bob"] }]);
    await post(`${at}/react`, { emoji: "👍" }, alice);
    expect((await reactionsOf(bob))[0]).toMatchObject({ count: 2, me: true });

    const gone = await post(`${at}/unreact`, { emoji: "thumbsup" }, bob);
    expect(gone.data.thread.comments[0].reactions).toEqual([{ emoji: "👍", count: 1, me: false, by: ["Alice"] }]);
  });

  it("refuses text that is not one emoji", async () => {
    expect((await post(`${at}/react`, { emoji: "nice work" }, bob)).status).toBe(400);
    expect((await post(`${at}/react`, {}, bob)).status).toBe(400);
  });

  it("caps the distinct emojis one person puts on one comment", async () => {
    await resetAuthRateLimit();
    const emojis = [...new Set(Object.values(EMOJI_SHORTCODES))];
    for (const emoji of emojis.slice(0, MAX_REACTIONS_PER_PERSON)) {
      expect((await post(`${at}/react`, { emoji }, bob)).status).toBe(200);
    }
    expect((await post(`${at}/react`, { emoji: emojis[MAX_REACTIONS_PER_PERSON] }, bob)).status).toBe(400);
    for (const emoji of emojis.slice(0, MAX_REACTIONS_PER_PERSON)) await post(`${at}/unreact`, { emoji }, bob);
    await resetAuthRateLimit();
  });

  it("AC-RX-04: someone who cannot open the document gets no reaction, count or name", async () => {
    // A stranger to the nest is stopped by the nest gate: 404, not even a 403.
    expect((await post(`${at}/react`, { emoji: "👍" }, eve)).status).toBe(404);
    expect((await jsonRequest(app, "GET", base, undefined, eve.apiKey)).status).toBe(404);
    const mcp = await callTool(app, `/nests/${nestId}/mcp`, eve.apiKey, "context_comments", { id: docId });
    expect(mcp.text).not.toContain("👍");
    const feed = await jsonRequest(app, "GET", "/me/stream", undefined, eve.apiKey);
    expect(feed.data.items.filter((i: any) => i.nestId === nestId)).toEqual([]);
  });

  it("a comment is reached only through its own thread, and a deleted one not at all", async () => {
    const other = await post("", { body: "second thread" }, bob);
    expect((await post(`/${other.data.thread.id}/comments/${commentId}/react`, { emoji: "👍" }, bob)).status).toBe(404);
    const otherAt = `/${other.data.thread.id}/comments/${other.data.comment_id}`;
    await post(`${otherAt}/delete`, {}, bob);
    expect((await post(`${otherAt}/react`, { emoji: "👍" }, bob)).status).toBe(404);
  });

  it("AC-RX-03: an agent reacts over MCP, attributed to the person and the agent; context_comments and context_stream show it", async () => {
    const path = `/nests/${nestId}/mcp`;
    const listed = await callTool(app, path, bob.apiKey, "context_comments", { id: docId });
    expect(listed.text).toContain(`[comment ${commentId}]`);

    const reacted = await callTool(app, path, bob.apiKey, "context_comment", {
      comment: commentId,
      react: "tada",
      client: { agent: "review-bot" },
    });
    expect(reacted.isError, reacted.text).toBe(false);
    expect(reacted.text).toContain("🎉 1");
    const tada = (await reactionsOf(alice)).find((r: any) => r.emoji === "🎉");
    expect(tada.by[0]).toContain("review-bot");
    expect(tada.by[0]).toContain("Bob");

    const stream = await callTool(app, path, alice.apiKey, "context_stream", {});
    expect(stream.text).toContain("2 reactions");

    const undone = await callTool(app, path, bob.apiKey, "context_comment", { comment: commentId, unreact: "🎉" });
    expect(undone.isError, undone.text).toBe(false);
    const missing = await callTool(app, path, bob.apiKey, "context_comment", { comment: "nope", react: "👍" });
    expect(missing.isError).toBe(true);
    // Posting still needs a body.
    expect((await callTool(app, path, bob.apiKey, "context_comment", { id: docId })).text).toContain("body is required");
  });

  it("AC-RX-02 (server half): the stream item carries the reaction count", async () => {
    const { data } = await jsonRequest(app, "GET", "/me/stream", undefined, alice.apiKey);
    const item = data.items.find((i: any) => i.nodeId === docId);
    expect(item.reactionCount).toBe(1);
  });
});
