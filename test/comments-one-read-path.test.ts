/**
 * One read path for a node's comments (Eng Ops ticket
 * comments-posted-over-rest-are-invisible-to-mcp-context-comments).
 *
 * A node had two comment stores: the flat REST one (POST/GET …/comments) and
 * the annotation threads the UI panel and MCP use. A comment posted over REST
 * never showed in `context_comments`, and one posted with `context_comment`
 * never showed in REST GET …/comments. Both reads now return both kinds;
 * the access checks are the ones each surface already had.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

async function callTool(
  app: any,
  path: string,
  name: string,
  args: Record<string, unknown>,
  apiKey: string,
): Promise<string> {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const line = (await res.text()).split("\n").find((l) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice(6)) : {};
  }
  if (body?.error) return `ERROR ${body.error.code}: ${body.error.message}`;
  return String(body?.result?.content?.[0]?.text ?? JSON.stringify(body));
}

describe("comments: REST and MCP read the same comments", () => {
  let app: any;
  let owner: { apiKey: string; email: string };
  let reader: { apiKey: string; email: string };
  let stranger: { apiKey: string; email: string };
  let nestId: string;
  let mcp: string;
  const rest = (nodeId: string) => `/nests/${nestId}/nodes/${nodeId}/comments`;

  afterAll(() => {
    delete process.env.EXPERIMENTAL_AGENT_STREAM;
  });

  beforeAll(async () => {
    setupTestEnv();
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    app = await createTestApp("key", { superAdmins: ["owner@acme.com"] });
    owner = await registerUser(app, "owner@acme.com", "Owner");
    reader = await registerUser(app, "reader@acme.com", "Reader");
    stranger = await registerUser(app, "stranger@acme.com", "Stranger");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Factory" }, owner.apiKey);
    nestId = nest.data.nest.id;
    mcp = `/nests/${nestId}/mcp`;
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: "reader@acme.com", permission: "read" },
      owner.apiKey,
    );
    for (const title of ["Story S01", "Story S02", "Story S03", "Story S04"]) {
      const r = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/nodes`,
        { title, content: `# ${title}\n\nthe outcome line` },
        owner.apiKey,
      );
      expect(r.status).toBe(201);
    }
  }, 30000);

  it("EX-1: a comment posted with REST POST /comments shows in MCP context_comments", async () => {
    const post = await jsonRequest(
      app,
      "POST",
      rest("nodes/story-s01"),
      { body: "Gate: test-writer passed." },
      owner.apiKey,
    );
    expect(post.status).toBe(201);
    const reply = await jsonRequest(
      app,
      "POST",
      rest("nodes/story-s01"),
      { body: "Developer picked it up.", parentId: post.data.comment.id },
      owner.apiKey,
    );
    expect(reply.status).toBe(201);

    const text = await callTool(app, mcp, "context_comments", { id: "nodes/story-s01" }, reader.apiKey);
    expect(text).not.toMatch(/No comments on/);
    expect(text).toContain("Gate: test-writer passed.");
    expect(text).toContain("Developer picked it up.");
    expect(text).toContain("owner@acme.com");
  });

  it("EX-1: a caller who cannot read the node still gets nothing", async () => {
    const res = await app.request(mcp, {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${stranger.apiKey}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "context_comments", arguments: { id: "nodes/story-s01" } },
      }),
    });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("Gate: test-writer passed.");
  });

  it("EX-2: a comment posted with MCP context_comment shows in REST GET /comments", async () => {
    const said = await callTool(
      app,
      mcp,
      "context_comment",
      { id: "nodes/story-s02", body: "Review: two nits, otherwise good." },
      owner.apiKey,
    );
    expect(said.toLowerCase()).toContain("story s02");

    const { status, data } = await jsonRequest(app, "GET", rest("nodes/story-s02"), undefined, reader.apiKey);
    expect(status).toBe(200);
    const bodies = (data.comments as Array<{ body: string; author: string }>).map((c) => c.body);
    expect(bodies).toContain("Review: two nits, otherwise good.");
    const hit = data.comments.find((c: any) => c.body === "Review: two nits, otherwise good.");
    expect(hit.author).toBe("owner@acme.com");
    expect(hit.status).toBe("open");

    // Same gate as before for someone who can't read the node.
    const none = await jsonRequest(app, "GET", rest("nodes/story-s02"), undefined, stranger.apiKey);
    expect((none.data?.comments ?? []).length).toBe(0);
  });

  it("EX-2: ?status filters the thread comments too", async () => {
    const open = await jsonRequest(app, "GET", `${rest("nodes/story-s02")}?status=resolved`, undefined, reader.apiKey);
    expect(open.data.comments.map((c: any) => c.body)).not.toContain("Review: two nits, otherwise good.");
  });

  it("EX-3: annotation threads keep their anchor, replies and resolve", async () => {
    const opened = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/story-s03/annotations`,
      { body: "Name the outcome.", anchor: { quote: "the outcome line", before: "", after: "" } },
      owner.apiKey,
    );
    expect(opened.status).toBe(201);
    const threadId = opened.data.thread.id;
    await callTool(
      app,
      mcp,
      "context_comment",
      { id: "nodes/story-s03", thread: threadId, body: "Renamed it." },
      owner.apiKey,
    );
    await callTool(app, mcp, "context_resolve_comment", { id: "nodes/story-s03", thread: threadId }, owner.apiKey);

    const list = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/nodes/story-s03/annotations`, undefined, owner.apiKey);
    expect(list.data.threads).toHaveLength(1);
    expect(list.data.threads[0].status).toBe("resolved");
    expect(list.data.threads[0].anchor.quote).toBe("the outcome line");
    expect(list.data.threads[0].comments.map((c: any) => c.body)).toEqual(["Name the outcome.", "Renamed it."]);

    const text = await callTool(app, mcp, "context_comments", { id: "nodes/story-s03" }, reader.apiKey);
    expect(text).toContain("1 thread(s), 0 open");
    expect(text).toContain("> the outcome line");
    expect(text).toContain("Renamed it.");

    const one = await callTool(app, mcp, "context_comments", { id: "nodes/story-s03", thread: threadId }, reader.apiKey);
    expect(one).toContain(`Thread ${threadId}`);
    expect(one).toContain("[resolved]");
  });

  it("EX-1: a flat comment listed over MCP also opens by its id, and says how to reply", async () => {
    const list = await jsonRequest(app, "GET", rest("nodes/story-s01"), undefined, reader.apiKey);
    const top = list.data.comments.find((c: any) => !c.parentId);
    const one = await callTool(app, mcp, "context_comments", { id: "nodes/story-s01", thread: top.id }, reader.apiKey);
    expect(one).toContain(`Thread ${top.id}`);
    expect(one).toContain("Developer picked it up.");
    expect(one).toContain(`parentId: "${top.id}"`);
    expect(one).not.toContain("Reply with context_comment");
  });

  it("a channel's threads still show in context_comments, and stay out of REST /comments", async () => {
    const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "ops" }, owner.apiKey);
    expect(ch.status).toBeLessThan(300);
    const posted = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/channels/ops/annotations`,
      { body: "Deploy is green." },
      owner.apiKey,
    );
    expect(posted.status).toBe(201);

    const text = await callTool(app, mcp, "context_comments", { id: "nodes/channels/ops" }, owner.apiKey);
    expect(text).toContain("Deploy is green.");

    const flat = await jsonRequest(app, "GET", rest("nodes/channels/ops"), undefined, owner.apiKey);
    expect(flat.status).toBe(200);
    expect(flat.data.comments).toEqual([]);
  });

  it("an archived document's comments are not found for a reader on either surface", async () => {
    const node = "nodes/story-s04";
    expect((await jsonRequest(app, "POST", rest(node), { body: "Flat note." }, owner.apiKey)).status).toBe(201);
    await callTool(app, mcp, "context_comment", { id: node, body: "Thread note." }, owner.apiKey);
    const before = await callTool(app, mcp, "context_comments", { id: node }, reader.apiKey);
    expect(before).toContain("Flat note.");
    expect(before).toContain("Thread note.");

    const archived = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${node}/archive`, {}, owner.apiKey);
    expect(archived.status).toBe(200);
    expect((await jsonRequest(app, "GET", rest(node), undefined, reader.apiKey)).status).toBe(404);
    expect(await callTool(app, mcp, "context_comments", { id: node }, reader.apiKey)).toBe(`Node not found: ${node}`);
  });
});
