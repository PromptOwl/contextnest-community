/**
 * po-1223: Reactions on document comment threads and stream posts.
 * Covers AC-RX-01, AC-RX-02, AC-RX-03, AC-RX-04, idempotency, shortcodes,
 * validation/caps, version scoping, public readers, and MCP parity.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, jsonRequest, registerUser, setupTestEnv } from "./helpers.js";
import { runMessageTool } from "../src/mcp/message-tools.js";
import { streamToolResult } from "../src/mcp/stream-tool.js";
import { getDb } from "../src/db/client.js";
import { streamReactionsFor } from "../src/channels/message-extras.js";
import { MAX_REACTIONS_PER_MESSAGE, MAX_REACTIONS_PER_PERSON, parseStreamItemId } from "../src/channels/reactions.js";

describe("po-1223 document comment and stream post reactions", () => {
  const env = setupTestEnv();
  const prevDocStream = process.env.EXPERIMENTAL_DOC_STREAM;
  const prevAgentStream = process.env.EXPERIMENTAL_AGENT_STREAM;
  const license: Record<string, unknown> = {};
  let app: any;
  let alice: any;
  let bob: any;
  let eve: any;
  let nestId: string;
  let nodeId: string;
  let annotBase: string;
  let threadId: string;
  let commentId: string;
  let streamItemV1: string;
  let streamItemV2: string;

  const post = (path: string, body: unknown, who: any) => jsonRequest(app, "POST", path, body, who.apiKey);
  const get = (path: string, who: any) => jsonRequest(app, "GET", path, undefined, who.apiKey);

  beforeAll(async () => {
    process.env.EXPERIMENTAL_DOC_STREAM = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    app = await createTestApp("key", { licenseOverrides: license });
    alice = await registerUser(app, "alice@acme.com", "Alice");
    bob = await registerUser(app, "bob@acme.com", "Bob");
    eve = await registerUser(app, "eve@other.com", "Eve");

    nestId = (await post("/nests", { name: "Reactions" }, alice)).data.nest.id;
    // Bob is a read-only collaborator; Eve has no access at all.
    await post(`/nests/${nestId}/collaborators`, { email: "bob@acme.com", permission: "read" }, alice);

    const created = await post(`/nests/${nestId}/nodes`, { title: "Spec", content: "# Spec\n\nv1" }, alice);
    nodeId = created.data.node.id;
    streamItemV1 = `${nestId}:${nodeId}@1`;

    // Create v2 so we can test version scoping on stream posts.
    const updated = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${nodeId}`,
      { content: "# Spec\n\nv2", change_note: "second version" },
      alice.apiKey,
    );
    expect(updated.status).toBe(200);
    const streamNow = await get("/me/stream?limit=20", alice);
    const versionsForNode = (streamNow.data.items as any[])
      .filter((i) => i.nestId === nestId && i.nodeId === nodeId)
      .sort((a, b) => a.version - b.version);
    streamItemV1 = versionsForNode[0]?.id ?? `${nestId}:${nodeId}@1`;
    streamItemV2 = versionsForNode[versionsForNode.length - 1]?.id ?? `${nestId}:${nodeId}@2`;

    annotBase = `/nests/${nestId}/nodes/${nodeId}/annotations`;
    const thread = await post(annotBase, { body: "Great draft!" }, alice);
    threadId = thread.data.thread.id;
    commentId = thread.data.comment_id;
  });

  afterAll(() => {
    if (prevDocStream === undefined) delete process.env.EXPERIMENTAL_DOC_STREAM;
    else process.env.EXPERIMENTAL_DOC_STREAM = prevDocStream;
    if (prevAgentStream === undefined) delete process.env.EXPERIMENTAL_AGENT_STREAM;
    else process.env.EXPERIMENTAL_AGENT_STREAM = prevAgentStream;
    env.cleanup();
  });

  it("parseStreamItemId parses valid stream item ids and rejects malformed ones", () => {
    expect(parseStreamItemId("nest-1:nodes/doc.md@3")).toEqual({
      nestId: "nest-1",
      nodeId: "nodes/doc.md",
      version: 3,
    });
    expect(parseStreamItemId("missing-version:nodes/doc.md")).toBeNull();
    expect(parseStreamItemId("bad:nodes/doc.md@0")).toBeNull();
    expect(parseStreamItemId("")).toBeNull();
  });

  it("AC-RX-01: readers can react to a document comment, stored once per person and emoji, visible to all readers", async () => {
    const reactUrl = `${annotBase}/${threadId}/comments/${commentId}/reactions`;
    const unreactUrl = `${reactUrl}/remove`;

    // Alice reacts with shortcode twice (idempotent).
    const r1 = await post(reactUrl, { emoji: ":+1:" }, alice);
    expect(r1.status).toBe(200);
    expect(r1.data.comment_id).toBe(commentId);
    expect(r1.data.reactions).toHaveLength(1);
    expect(r1.data.reactions[0]).toMatchObject({ emoji: "👍", count: 1, me: true });

    const r2 = await post(reactUrl, { emoji: "thumbsup" }, alice);
    expect(r2.status).toBe(200);
    expect(r2.data.reactions[0]).toMatchObject({ emoji: "👍", count: 1, me: true });

    // Read-only collaborator Bob sees count 1, me: false, and adds his own.
    const bobThreads = await get(annotBase, bob);
    expect(bobThreads.status).toBe(200);
    expect(bobThreads.data.threads[0].comments[0].reactions[0]).toMatchObject({
      emoji: "👍",
      count: 1,
      me: false,
    });

    const bobReact = await post(reactUrl, { emoji: "👍" }, bob);
    expect(bobReact.status).toBe(200);
    expect(bobReact.data.reactions[0]).toMatchObject({ emoji: "👍", count: 2, me: true });

    // Alice sees count 2.
    const aliceThreads = await get(annotBase, alice);
    expect(aliceThreads.data.threads[0].comments[0].reactions[0]).toMatchObject({
      emoji: "👍",
      count: 2,
      me: true,
    });

    // Remove Alice's reaction (and repeat as a safe no-op).
    const rem = await post(unreactUrl, { emoji: "👍" }, alice);
    expect(rem.status).toBe(200);
    expect(rem.data.reactions[0]).toMatchObject({ emoji: "👍", count: 1, me: false });
    const remAgain = await post(unreactUrl, { emoji: "👍" }, alice);
    expect(remAgain.status).toBe(200);
    expect(remAgain.data.reactions[0]).toMatchObject({ emoji: "👍", count: 1, me: false });

    // Clean up Bob's reaction too.
    await post(unreactUrl, { emoji: "👍" }, bob);
  });

  it("AC-RX-02: stream post reactions are version-scoped, idempotent, and returned by GET /me/stream", async () => {
    const add = await post("/me/stream/reactions", { item_id: streamItemV2, emoji: ":rocket:" }, bob);
    expect(add.status).toBe(200);
    expect(add.data.item_id).toBe(streamItemV2);
    expect(add.data.reactions[0]).toMatchObject({ emoji: "🚀", count: 1, me: true });

    // Duplicate add stays at count 1.
    const dup = await post("/me/stream/reactions", { item_id: streamItemV2, emoji: "🚀" }, bob);
    expect(dup.status).toBe(200);
    expect(dup.data.reactions[0]).toMatchObject({ emoji: "🚀", count: 1, me: true });

    // GET /me/stream shows the reaction on v2, NOT on v1.
    const stream = await get("/me/stream?limit=20", alice);
    expect(stream.status).toBe(200);
    const v2Item = stream.data.items.find((i: any) => i.id === streamItemV2);
    const v1Item = stream.data.items.find((i: any) => i.id === streamItemV1);
    expect(v2Item?.reactions?.[0]).toMatchObject({ emoji: "🚀", count: 1, me: false });
    expect(v1Item?.reactions ?? []).toEqual([]);

    // Remove reaction.
    const rem = await post("/me/stream/reactions/remove", { item_id: streamItemV2, emoji: "🚀" }, bob);
    expect(rem.status).toBe(200);
    expect(rem.data.reactions).toEqual([]);
  });

  it("AC-RX-03: MCP context_message reacts on stream post and comment with agent attribution, and context_stream shows counts", async () => {
    const ctx = {
      nestId,
      userId: alice.userId,
      userEmail: alice.email,
      capability: "write" as const,
      crossNest: false,
      client: { agent: "review-bot" },
    };

    const reactStream = await runMessageTool(
      "context_message",
      { action: "react", message: streamItemV2, emoji: ":fire:", client: { agent: "review-bot" } },
      ctx,
    );
    expect(reactStream.isError).toBeFalsy();
    expect(reactStream.text).toContain("🔥 1");
    expect((reactStream.data as any).reactions[0].by[0]).toContain("review-bot");

    const streamMcp = await streamToolResult(alice.userId, alice.email, { limit: 20 }, nestId);
    expect(streamMcp.text).toContain("🔥 1");
    const item = (streamMcp.data as any).items.find((i: any) => i.id === streamItemV2);
    expect(item?.reactions?.[0]).toMatchObject({ emoji: "🔥", count: 1, me: true });

    const reactComment = await runMessageTool(
      "context_message",
      { action: "react", message: commentId, emoji: ":tada:", client: { agent: "review-bot" } },
      ctx,
    );
    expect(reactComment.isError).toBeFalsy();
    expect(reactComment.text).toContain("🎉 1");

    // Nest-scoped MCP caller cannot react in another nest.
    const cross = await runMessageTool(
      "context_message",
      { action: "react", message: `other-nest:${nodeId}@1`, emoji: "👍" },
      ctx,
    );
    expect(cross.isError).toBe(true);
    expect((cross.data as any).code).toBe("DOCUMENT_NOT_FOUND");

    // Unreact cleanly.
    await runMessageTool("context_message", { action: "unreact", message: streamItemV2, emoji: "🔥" }, ctx);
    await runMessageTool("context_message", { action: "unreact", message: commentId, emoji: "🎉" }, ctx);
  });

  it("AC-RX-04: unauthorized reader cannot see or add reactions on comments or stream posts", async () => {
    const reactCommentUrl = `${annotBase}/${threadId}/comments/${commentId}/reactions`;
    expect([403, 404]).toContain((await get(annotBase, eve)).status);
    expect((await post(reactCommentUrl, { emoji: "👍" }, eve)).status).toBe(404);
    expect((await post("/me/stream/reactions", { item_id: streamItemV2, emoji: "👍" }, eve)).status).toBe(404);
    const eveStream = await get("/me/stream?limit=20", eve);
    expect(eveStream.data.items.find((i: any) => i.id === streamItemV2)).toBeUndefined();
  });

  it("AC-RX-01: a person with only a share on the document reacts to its comments, and to nothing else in the nest", async () => {
    const other = (await post(`/nests/${nestId}/nodes`, { title: "Other", content: "# Other" }, alice)).data.node.id;
    const thread = (await post(`/nests/${nestId}/nodes/${other}/annotations`, { body: "hidden" }, alice)).data;
    const grant = { email: "eve@other.com", target_type: "document", target: nodeId, role: "read" };
    const granted = await post(`/nests/${nestId}/grants`, grant, alice);
    expect(granted.status).toBe(201);

    const url = `${annotBase}/${threadId}/comments/${commentId}/reactions`;
    const mine = await post(url, { emoji: "👀" }, eve);
    expect(mine.status).toBe(200);
    expect(mine.data.reactions).toMatchObject([{ emoji: "👀", count: 1, me: true }]);
    expect((await post(`${url}/remove`, { emoji: "👀" }, eve)).status).toBe(200);

    const closed = `/nests/${nestId}/nodes/${other}/annotations/${thread.thread.id}/comments/${thread.comment_id}/reactions`;
    expect((await post(closed, { emoji: "👀" }, eve)).status).toBe(404);
    expect((await post("/me/stream/reactions", { item_id: `${nestId}:${other}@1`, emoji: "👀" }, eve)).status).toBe(404);

    // The share goes, and so does the right to react.
    await jsonRequest(app, "DELETE", `/nests/${nestId}/grants/${granted.data.grant.id}`, undefined, alice.apiKey);
    expect((await post(url, { emoji: "👀" }, eve)).status).toBe(404);
  });

  for (const visibility of ["org", "public"]) {
    it(`AC-RX-04: someone who reads the nest only because it is ${visibility} sees and adds no reaction`, async () => {
      const setVisibility = (v: string) =>
        jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: v, acknowledge_public: true }, alice.apiKey);
      const reactCommentUrl = `${annotBase}/${threadId}/comments/${commentId}/reactions`;
      await post(reactCommentUrl, { emoji: "👍" }, alice);
      await post("/me/stream/reactions", { item_id: streamItemV2, emoji: "👍" }, alice);
      expect((await setVisibility(visibility)).status).toBe(200);
      try {
        const threads = await get(annotBase, eve);
        expect(threads.status).toBe(200);
        const seen = threads.data.threads[0].comments[0];
        expect(seen.id).toBe(commentId);
        expect(seen).not.toHaveProperty("reactions");
        const item = (await get("/me/stream?limit=20", eve)).data.items.find((i: any) => i.id === streamItemV2);
        expect(item.reactions).toBeNull();

        for (const path of ["", "/remove"]) {
          const onComment = await post(`${reactCommentUrl}${path}`, { emoji: "👍" }, eve);
          const onPost = await post(`/me/stream/reactions${path}`, { item_id: streamItemV2, emoji: "👍" }, eve);
          for (const res of [onComment, onPost]) {
            expect(res.status).toBe(403);
            expect(res.data).not.toHaveProperty("reactions");
          }
        }
        // A read-only collaborator still sees both.
        expect((await get(annotBase, bob)).data.threads[0].comments[0].reactions).toMatchObject([{ emoji: "👍", count: 1 }]);
      } finally {
        await setVisibility("private");
        await post(`${reactCommentUrl}/remove`, { emoji: "👍" }, alice);
        await post("/me/stream/reactions/remove", { item_id: streamItemV2, emoji: "👍" }, alice);
      }
    });
  }

  it("a chat message takes reactions by the chat rules only, never through the document route", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    try {
      const ctx = { nestId, userId: alice.userId, userEmail: alice.email, capability: "write" as const, crossNest: false };
      const act = (action: string, message: string) => runMessageTool("context_message", { action, message, emoji: "👍" }, ctx);
      const rows = async (id: string) =>
        Number(((await getDb().get("SELECT COUNT(*) AS n FROM message_reactions WHERE comment_id = ?", [id])) as any).n);
      expect((await post(`/nests/${nestId}/channels`, { name: "ops", purpose: "Ops" }, alice)).status).toBe(201);
      const dm = await post(`/nests/${nestId}/conversations`, { members: [bob.email] }, alice);
      expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);

      for (const node of ["nodes/channels/ops", dm.data.conversation.id]) {
        const base = `/nests/${nestId}/nodes/${node}/annotations`;
        const sent = await post(base, { body: "hello" }, alice);
        expect(sent.status).toBe(201);
        const id = sent.data.comment_id;
        const url = `${base}/${sent.data.thread.id}/comments/${id}/reactions`;

        // Chat takes a reaction on a channel message only, not on a direct message.
        const inChannel = node === "nodes/channels/ops";
        const reacted = await act("react", id);
        expect(!reacted.isError, `${node}: ${reacted.text}`).toBe(inChannel);
        expect((await post(`${url}/remove`, { emoji: "👍" }, alice)).status).toBe(404);
        expect((await post(url, { emoji: "🎉" }, alice)).status).toBe(404);
        expect(await rows(id)).toBe(inChannel ? 1 : 0);

        if (!inChannel) continue;
        expect((await post(`/nests/${nestId}/channels/ops/archive`, {}, alice)).status).toBe(200);
        expect((await post(url, { emoji: "🚀" }, alice)).status).toBe(404);
        expect(await rows(id)).toBe(1);
      }
    } finally {
      delete process.env.TEAM_CHAT_ENABLED;
    }
  });

  it("a suspended server refuses stream reactions, add and remove, and keeps the ones it has", async () => {
    const reaction = { item_id: streamItemV2, emoji: "🔒" };
    expect((await post("/me/stream/reactions", reaction, bob)).status).toBe(200);
    license.suspended = true;
    try {
      expect((await post("/me/stream/reactions", { ...reaction, emoji: "🎉" }, bob)).status).toBe(503);
      const removed = await post("/me/stream/reactions/remove", reaction, bob);
      expect(removed.status).toBe(503);
      expect(removed.data.read_only).toBe(true);
    } finally {
      delete license.suspended;
    }
    const left = await post("/me/stream/reactions/remove", reaction, bob);
    expect(left.status).toBe(200);
    expect(left.data.reactions).toEqual([]);
  });

  it("MCP refuses a reaction on a stream post while the stream is off, and still takes one on a comment", async () => {
    const ctx = { nestId, userId: alice.userId, userEmail: alice.email, capability: "write" as const, crossNest: false };
    const act = (action: string, message: string) => runMessageTool("context_message", { action, message, emoji: "👀" }, ctx);
    process.env.EXPERIMENTAL_DOC_STREAM = "false";
    try {
      expect((await post("/me/stream/reactions", { item_id: streamItemV2, emoji: "👀" }, alice)).status).toBe(404);
      for (const action of ["react", "unreact"]) {
        const refused = await act(action, streamItemV2);
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain("document stream is not enabled");
      }
      expect((await act("react", commentId)).isError).toBeFalsy();
      expect((await act("unreact", commentId)).isError).toBeFalsy();
    } finally {
      process.env.EXPERIMENTAL_DOC_STREAM = "true";
    }
  });

  it("counts every reaction on a page of stream posts, past 10,000 rows", async () => {
    const posts = 60;
    const each = MAX_REACTIONS_PER_MESSAGE;
    await getDb().run(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${posts * each - 1})
       INSERT INTO message_reactions (nest_id, node_id, version, emoji, user_id, author, created_at)
       SELECT ?, 'nodes/busy', i / ${each} + 1, '👍', 'u' || i, 'u' || (i % 5) || '@acme.com', '2026-12-01' FROM n`,
      [nestId],
    );
    const targets = Array.from({ length: posts }, (_, i) => ({ nestId, nodeId: "nodes/busy", version: i + 1 }));
    const seen = await streamReactionsFor(alice.userId, targets);
    expect([...seen.values()].map((r) => r[0].count)).toEqual(Array(posts).fill(each));
  });

  it("validates emoji format and enforces per-person reaction cap", async () => {
    const reactUrl = `${annotBase}/${threadId}/comments/${commentId}/reactions`;
    expect((await post(reactUrl, { emoji: "not-an-emoji" }, alice)).status).toBe(400);
    expect((await post(reactUrl, { emoji: "" }, alice)).status).toBe(400);
    expect((await post("/me/stream/reactions", { item_id: "bad-id", emoji: "👍" }, alice)).status).toBe(400);

    const emojis = [
      "👍", "👎", "❤️", "👀", "🎉", "✅", "✔️", "❌", "🚀", "🔥",
      "😂", "😄", "🤔", "🙏", "👏", "💯", "👋", "🙌", "👌", "⚠️",
    ];
    expect(emojis).toHaveLength(MAX_REACTIONS_PER_PERSON);
    for (const emoji of emojis) {
      const res = await post(reactUrl, { emoji }, alice);
      expect(res.status).toBe(200);
    }
    const over = await post(reactUrl, { emoji: "⭐" }, alice);
    expect(over.status).toBe(400);
    expect(over.data.error).toContain(String(MAX_REACTIONS_PER_PERSON));
  });
});
