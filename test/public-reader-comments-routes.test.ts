/**
 * PO-26: public reader comments, through the real routes and MCP. Each test
 * covers one way a reader could get around moderation, or a person who is not
 * a public reader being treated as one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, jsonRequest, registerUser, resetAuthRateLimit, setupTestEnv } from "./helpers.js";

type Person = { apiKey: string; userId: string; email: string; cookie: string };

describe("PO-26 public reader comments", () => {
  const env = setupTestEnv();
  let app: any;
  let owner: Person;
  let reader: Person;
  let other: Person;
  let grantee: Person;
  let member: Person;
  let steward: Person;
  let nestId: string;
  let doc: string;
  let base: string;

  /** A request from a browser session, which is what a reader comments with. */
  const browser = async (who: Person, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { "Content-Type": "application/json", Cookie: who.cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: (await res.json()) as any };
  };
  const byKey = (who: Person, method: string, path: string, body?: unknown) =>
    jsonRequest(app, method, path, body, who.apiKey);
  const setMode = async (mode: "off" | "moderated") =>
    expect((await byKey(owner, "PATCH", `/nests/${nestId}/reader-mode`, { public_comments: mode })).status).toBe(200);
  const mcp = async (who: Person, name: string, args: Record<string, unknown>) => {
    const res = await app.request(`/nests/${nestId}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${who.apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return await res.text();
  };
  /** A reader's comment; its thread and comment ids. */
  const comment = async (body: string, who = reader) => {
    const r = await browser(who, "POST", base, { body });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return { at: `${base}/${r.data.thread.id}`, id: r.data.comment_id as string, res: r.data };
  };
  const moderate = (c: { at: string; id: string }, decision: string, body?: string, who = owner) =>
    byKey(who, "POST", `${c.at}/comments/${c.id}/moderate`, { decision, body });
  const seenBy = async (who: Person) => JSON.stringify((await browser(who, "GET", base)).data.threads);

  beforeAll(async () => {
    app = await createTestApp("key", { superAdmins: ["root@acme.com"] });
    const person = async (email: string, name: string): Promise<Person> => {
      await resetAuthRateLimit();
      return registerUser(app, email, name);
    };
    owner = await person("owner@acme.com", "Olivia Owner");
    reader = await person("reader@else.test", "Rae Reader");
    other = await person("other@else.test", "Otto Other");
    grantee = await person("grantee@else.test", "Gia Grantee");
    member = await person("member@acme.com", "Mo Member");
    steward = await person("steward@acme.com", "Sol Steward");

    nestId = (await byKey(owner, "POST", "/nests", { name: "Docs" })).data.nest.id;
    doc = (await byKey(owner, "POST", `/nests/${nestId}/nodes`, { title: "Welcome", content: "# Hi\n\ntext" })).data.node.id;
    base = `/nests/${nestId}/nodes/${doc}/annotations`;
    const must = async (r: Promise<{ status: number; data: any }>) => {
      const { status, data } = await r;
      expect(status, JSON.stringify(data)).toBeLessThan(300);
    };
    await must(byKey(owner, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }));
    await must(byKey(owner, "POST", `/nests/${nestId}/collaborators`, { email: member.email, permission: "read" }));
    await must(byKey(owner, "POST", `/nests/${nestId}/grants`, { target_type: "document", target: doc, email: grantee.email, role: "read" }));
    await must(byKey(owner, "POST", `/nests/${nestId}/stewards`, { scope: "document", documentId: doc, users: [{ email: steward.email, role: "reviewer" }] }));
  });
  afterAll(() => env.cleanup());

  beforeEach(async () => {
    // Each test starts with moderation on, no comments and a fresh daily limit.
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("DELETE FROM annotation_comments");
    await getDb().run("DELETE FROM annotation_threads");
    await resetAuthRateLimit();
    await setMode("moderated");
  });

  it("off: a reader's comment is refused, a member's is not", async () => {
    await setMode("off");
    expect((await browser(reader, "POST", base, { body: "hi" })).status).toBe(403);
    expect((await browser(member, "POST", base, { body: "hi" })).status).toBe(201);
  });

  it("a reader's comment waits: hidden from others, open to its author and the owner", async () => {
    const c = await comment("PENDING_TEXT");
    expect(c.res.thread.moderationStatus).toBe("pending");
    expect(c.res.mentions).toEqual([]);
    expect(await seenBy(reader)).toContain("PENDING_TEXT");
    expect(await seenBy(owner)).toContain("PENDING_TEXT");
    for (const who of [other, member, grantee]) expect(await seenBy(who)).not.toContain("PENDING_TEXT");

    expect((await moderate(c, "approved", "PENDING_TEXT")).status).toBe(200);
    const shown = await seenBy(other);
    expect(shown).toContain("PENDING_TEXT");
    expect(shown).toContain("Rae Reader");
    expect(shown).not.toContain("@else.test");
  });

  it("blocker 1: MCP and API keys give a reader no way past the gate", async () => {
    for (const mode of ["off", "moderated"] as const) {
      await setMode(mode);
      expect(await mcp(reader, "context_comment", { id: doc, body: "VIA_MCP" })).toContain("public reader");
      expect((await byKey(reader, "POST", base, { body: "VIA_KEY" })).status).toBe(403);
    }
    const c = await comment("mine");
    expect(await mcp(reader, "context_resolve_comment", { thread: c.at.split("/").pop() })).toContain("public reader");
    const all = await seenBy(owner);
    expect(all).not.toContain("VIA_");
    expect(all).not.toContain('"status":"resolved"');
    // A member still comments over MCP.
    await mcp(member, "context_comment", { id: doc, body: "MEMBER_MCP" });
    expect(await seenBy(owner)).toContain("MEMBER_MCP");
  });

  it("blocker 2: MCP, the feed and the counts do not show a waiting or rejected comment", async () => {
    await comment("PENDING_TEXT");
    const no = await comment("REJECTED_TEXT");
    expect((await moderate(no, "rejected")).status).toBe(200);
    for (const who of [other, member]) {
      const views = [
        await mcp(who, "context_comments", { id: doc }),
        JSON.stringify((await byKey(who, "GET", `/nests/${nestId}/feed?filter=comments`)).data),
      ].join("\n");
      expect(views).not.toContain("PENDING_TEXT");
      expect(views).not.toContain("REJECTED_TEXT");
      expect(views).not.toContain(reader.email);
      expect((await byKey(who, "GET", `/nests/${nestId}/comment-counts`)).data.counts).toEqual({});
    }
    expect(await mcp(owner, "context_comments", { id: doc })).toContain("PENDING_TEXT");
  });

  it("blocker 3: editing an approved comment sends it back to review", async () => {
    const c = await comment("harmless");
    await moderate(c, "approved", "harmless");
    const edit = await browser(reader, "POST", `${c.at}/comments/${c.id}/edit`, { body: `SWAPPED @${owner.email}` });
    expect(edit.status, JSON.stringify(edit.data)).toBe(200);
    expect(edit.data.thread.comments[0].moderationStatus).toBe("pending");
    expect(await seenBy(other)).not.toContain("SWAPPED");
    const mentions = (await byKey(owner, "GET", "/me/notifications")).data.notifications.filter((n: any) => n.kind === "mention");
    expect(mentions).toEqual([]);
    // Approving it again publishes the thread again.
    expect((await moderate(c, "approved", `SWAPPED @${owner.email}`)).status).toBe(200);
    expect(await seenBy(other)).toContain("SWAPPED");
  });

  it("a rejected comment stays rejected: its author cannot edit it back into the queue", async () => {
    const c = await comment("spam");
    expect((await moderate(c, "rejected")).status).toBe(200);
    expect((await browser(reader, "POST", `${c.at}/comments/${c.id}/edit`, { body: "spam again" })).status).toBe(409);
    expect((await byKey(owner, "GET", "/me/reader-comments")).data.comments).toEqual([]);
  });

  it("promote and remember copy approved comments only into a node", async () => {
    const save = (thread: string, how: "promote" | "remember", title: string) =>
      byKey(owner, "POST", `/nests/${nestId}/threads/${thread}/${how}`, { kind: "decision", title });
    const c = await comment("GOOD_QUESTION");
    const thread = c.at.split("/").pop()!;
    // Nothing approved in it yet: there is no thread to save.
    for (const how of ["promote", "remember"] as const) expect((await save(thread, how, `Early ${how}`)).status).toBe(404);

    await moderate(c, "approved", "GOOD_QUESTION");
    await browser(other, "POST", `${c.at}/comments`, { body: "HIDDEN_REPLY" });
    for (const how of ["promote", "remember"] as const) {
      const r = await save(thread, how, `Saved by ${how}`);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
      const node = JSON.stringify((await byKey(owner, "GET", `/nests/${nestId}/nodes/${r.data.node.id}`)).data);
      expect(node).toContain("GOOD_QUESTION");
      expect(node).not.toContain("HIDDEN_REPLY");
    }
  });

  it("blocker 3: approving names the text that was read, and an edit since then refuses it", async () => {
    const c = await comment("first");
    await browser(reader, "POST", `${c.at}/comments/${c.id}/edit`, { body: "second" });
    expect((await moderate(c, "approved")).status).toBe(400);
    expect((await moderate(c, "approved", "first")).status).toBe(409);
    expect(await seenBy(other)).not.toContain("second");
  });

  it("blocker 4: the answer to a reply shows neither another reader's waiting text nor an email", async () => {
    const c = await comment("open question");
    await moderate(c, "approved", "open question");
    await browser(other, "POST", `${c.at}/comments`, { body: "OTHERS_PENDING" });
    const mine = await browser(reader, "POST", `${c.at}/comments`, { body: "my reply" });
    expect(mine.status, JSON.stringify(mine.data)).toBe(200);
    const text = JSON.stringify(mine.data);
    expect(text).toContain("my reply");
    expect(text).not.toContain("OTHERS_PENDING");
    expect(text).not.toContain("@");
  });

  it("blocker 5: the waiting list reaches the people who may decide, and only them", async () => {
    const c = await comment("decide me");
    const list = async (who: Person) => (await byKey(who, "GET", "/me/reader-comments")).data.comments as any[];
    for (const who of [owner, steward]) {
      expect(await list(who)).toMatchObject([{ id: c.id, nestId, nodeId: doc, title: "Welcome", body: "decide me" }]);
    }
    for (const who of [reader, other, member, grantee]) {
      expect(await list(who)).toEqual([]);
      expect((await moderate(c, "approved", "decide me", who)).status).toBe(403);
    }
    expect((await moderate(c, "approved", "decide me", steward)).status).toBe(200);
    expect(await list(owner)).toEqual([]);
  });

  it("blocker 6: a person the document is shared with comments, resolves and is not moderated", async () => {
    await setMode("off");
    const r = await byKey(grantee, "POST", base, { body: "from a share" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.thread.moderationStatus).toBe("approved");
    expect((await byKey(grantee, "POST", `${base}/${r.data.thread.id}/resolve`, {})).status).toBe(200);
    expect((await byKey(grantee, "POST", `/nests/${nestId}/nodes/${doc}/comments`, { body: "flat" })).status).toBe(201);
  });

  it("the team's own threads are not shown to public readers, and cannot be moderated", async () => {
    const r = await byKey(owner, "POST", base, { body: "INTERNAL_NOTE" });
    expect(await seenBy(member)).toContain("INTERNAL_NOTE");
    expect(await seenBy(reader)).not.toContain("INTERNAL_NOTE");
    expect(await mcp(reader, "context_comments", { id: doc })).not.toContain("INTERNAL_NOTE");
    expect((await moderate({ at: `${base}/${r.data.thread.id}`, id: r.data.comment_id }, "rejected", undefined, steward)).status).toBe(409);
  });

  it("a reader cannot reply in a thread they cannot see", async () => {
    const team = (await byKey(owner, "POST", base, { body: "INTERNAL_NOTE" })).data.thread.id;
    const waiting = await comment("Rae is waiting");
    expect((await browser(reader, "POST", `${base}/${team}/comments`, { body: "SNEAKED_IN" })).status).toBe(404);
    expect((await browser(other, "POST", `${waiting.at}/comments`, { body: "SNEAKED_IN" })).status).toBe(404);
    expect(await seenBy(owner)).not.toContain("SNEAKED_IN");
  });

  it("a person who is not signed in cannot comment, also when comments are on", async () => {
    const res = await app.request(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "ANONYMOUS" }),
    });
    expect([401, 403]).toContain(res.status);
    expect(await seenBy(owner)).not.toContain("ANONYMOUS");
  });

  it("limits: 4,000 characters, 10 waiting comments, 20 posts and edits a day", async () => {
    expect((await browser(reader, "POST", base, { body: "x".repeat(4001) })).status).toBe(400);
    const first = await comment("x".repeat(4000));
    for (let i = 2; i <= 10; i++) await comment(`waiting ${i}`);
    const eleventh = await browser(reader, "POST", base, { body: "one too many" });
    expect(eleventh.status).toBe(429);
    expect(eleventh.data.error).toContain("awaiting steward review");
    // Another reader has their own allowance.
    await comment("Otto's", other);
    // Ten posts so far: ten edits more reach the daily limit.
    const edit = (n: number) => browser(reader, "POST", `${first.at}/comments/${first.id}/edit`, { body: `edit ${n}` });
    for (let n = 1; n <= 10; n++) expect((await edit(n)).status).toBe(200);
    expect((await edit(11)).status).toBe(429);
  });

  it("Hootie does not post a comment for a public reader, and does for a member", async () => {
    const { Proposals, confirmBatch, propose } = await import("../src/hootie/confirm.js");
    const confirmed = async (who: Person) => {
      const proposals = new Proposals(who.userId);
      propose({ proposals, turn: { userText: "" } }, {
        tool: "context_comment",
        args: { body: "HOOTIE_POST" },
        nest: { id: nestId, name: "Docs", permission: "read" },
        title: "Comment on Welcome",
        fields: [],
        run: "mention",
        ref: { node_id: doc, message: "hello" },
      });
      const card = (await proposals.commit())!;
      const out = await confirmBatch({
        who: { userId: who.userId, email: who.email, baseUrl: "http://localhost" },
        batch: card.batch,
        approve: card.actions.map((a) => ({ id: a.id })),
        strong: false,
        stillInScope: async () => true,
      });
      return out.status === "done" ? out.results[0] : out;
    };
    expect(await confirmed(reader)).toMatchObject({ ok: false, text: expect.stringContaining("public reader") });
    expect(await seenBy(owner)).not.toContain("HOOTIE_POST");
    expect(await confirmed(member)).toMatchObject({ ok: true });
    expect(await seenBy(owner)).toContain("HOOTIE_POST");
  });

  it("access table: what a public reader and a signed-out visitor may see and decide, switch on or off", async () => {
    const signedOut = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, text: await res.text() };
    };
    await byKey(owner, "POST", base, { body: "INTERNAL_NOTE" });
    const shown = await comment("SHOWN_TEXT");
    await moderate(shown, "approved", "SHOWN_TEXT");
    const no = await comment("REJECTED_TEXT");
    await moderate(no, "rejected");
    const waiting = await comment("WAITING_TEXT");

    for (const mode of ["moderated", "off"] as const) {
      await setMode(mode);
      // A rejected comment: only the people who decide still see it.
      for (const who of [reader, other, grantee, member]) expect(await seenBy(who), `${mode} ${who.email}`).not.toContain("REJECTED_TEXT");
      for (const who of [owner, steward]) expect(await seenBy(who), `${mode} ${who.email}`).toContain("REJECTED_TEXT");

      const visitor = await signedOut("GET", base);
      expect(visitor.status, visitor.text).toBe(200);
      for (const text of [visitor.text, await seenBy(other)]) {
        expect(text, mode).toContain("SHOWN_TEXT");
        expect(text, mode).not.toMatch(/REJECTED_TEXT|WAITING_TEXT|INTERNAL_NOTE|@else\.test|@acme\.com/);
      }

      for (const action of ["resolve", "reopen"]) {
        expect((await browser(reader, "POST", `${shown.at}/${action}`, {})).status, `${mode} ${action}`).toBe(403);
        expect([401, 403], `${mode} ${action}`).toContain((await signedOut("POST", `${shown.at}/${action}`, {})).status);
      }
      const decide = `${waiting.at}/comments/${waiting.id}/moderate`;
      const approve = { decision: "approved", body: "WAITING_TEXT" };
      expect((await browser(reader, "POST", decide, approve)).status, mode).toBe(403);
      expect([401, 403], mode).toContain((await signedOut("POST", decide, approve)).status);
    }
    // Nothing above changed anything.
    const now = await seenBy(owner);
    expect(now).toContain('"moderationStatus":"pending"');
    expect(now).not.toContain('"status":"resolved"');
  });

  it("a reader cannot resolve or reopen a thread", async () => {
    const c = await comment("mine");
    for (const action of ["resolve", "reopen"]) {
      expect((await browser(reader, "POST", `${c.at}/${action}`, {})).status).toBe(403);
    }
  });
});
