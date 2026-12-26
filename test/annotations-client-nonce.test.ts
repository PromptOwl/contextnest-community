/**
 * PO-2133: a client that never got the answer to a message can send it again.
 *
 * The author's client names the message (`client.nonce`). A second POST with
 * the same nonce, by the same author, in the same conversation is answered
 * with the message that is already there: nothing is written and nobody is
 * notified. The nonce is between the author and the server.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestApp, jsonRequest } from "./helpers.js";
import { onEachDatabase, type User } from "./client-trust-helpers.js";

/** The longest nonce taken; a UUID is 36. */
const NONCE_MAX = 200;
/** Measured on development at c59d5c23: one message in a conversation, no nonce. */
const POST_STATEMENTS = { sqlite: 34, postgres: 33 };

onEachDatabase(
  "PO-2133 a message sent twice is one message",
  (s) => {
    let owner: User;
    let alice: User;
    let bob: User;
    let nestId: string;
    let chat: string; // alice and bob
    let other: string; // alice and the owner
    let page: string; // a document
    const channel = "nodes/channels/general";
    const enc = encodeURIComponent;

    beforeAll(async () => {
      owner = await s.register("olivia@nonce.test", "Olivia");
      alice = await s.register("alice@nonce.test", "Alice");
      bob = await s.register("bob@nonce.test", "Bob");
      nestId = await s.nest(owner, "Chat");
      await s.member(owner, nestId, alice, "write");
      await s.member(owner, nestId, bob, "write");
      await s.ok("POST", `/nests/${nestId}/channels`, { name: "general", purpose: "team" }, owner);
      const start = async (who: User) => {
        const r = await s.ok("POST", `/nests/${nestId}/conversations`, { members: [who.email] }, alice);
        return (r.conversation ?? r).id as string;
      };
      chat = await start(bob);
      other = await start(owner);
      page = await s.note(owner, nestId, "Launch plan");
    }, 120_000);

    const send = (who: User, node: string, body: string, nonce?: unknown, app = s.app, nest = nestId) =>
      jsonRequest(app, "POST", `/nests/${nest}/nodes/${enc(node)}/annotations`, { body, ...(nonce === undefined ? {} : { client: { nonce } }) }, who.apiKey);
    const reply = (who: User, node: string, thread: string, body: string, nonce: string) =>
      jsonRequest(s.app, "POST", `/nests/${nestId}/nodes/${enc(node)}/annotations/${thread}/comments`, { body, client: { nonce } }, who.apiKey);
    const read = async (who: User, node: string) =>
      (await s.ok("GET", `/nests/${nestId}/nodes/${enc(node)}/annotations`, undefined, who)).threads as any[];
    /** How often this text stands in the conversation. */
    const copies = async (who: User, node: string, body: string) =>
      (await read(who, node)).flatMap((t) => t.comments).filter((c: any) => c.body === body).length;

    it.each([
      ["a conversation", () => chat],
      ["a channel", () => channel],
      ["a document", () => page],
    ])("the same nonce again in %s is answered with the message that is already there", async (_where, at) => {
      const nonce = randomUUID();
      const body = `Sent once ${nonce.slice(0, 8)}`;
      const first = await send(alice, at(), body, nonce);
      expect(first.status, JSON.stringify(first.data)).toBe(201);
      const again = await send(alice, at(), body, nonce);
      expect(again.status, JSON.stringify(again.data)).toBeLessThan(300);
      expect(again.data.comment_id).toBe(first.data.comment_id);
      expect(again.data.thread.id).toBe(first.data.thread.id);
      expect(again.data.thread.comments.map((c: any) => c.body)).toEqual([body]);
      expect(Array.isArray(again.data.mentions)).toBe(true);
      expect(await copies(alice, at(), body)).toBe(1);
    });

    it("the same nonce again on a reply is one reply", async () => {
      const root = (await send(bob, chat, "A question")).data.thread.id;
      const nonce = randomUUID();
      const first = await reply(alice, chat, root, "One answer", nonce);
      expect(first.status, JSON.stringify(first.data)).toBeLessThan(300);
      const again = await reply(alice, chat, root, "One answer", nonce);
      expect(again.status, JSON.stringify(again.data)).toBeLessThan(300);
      expect(again.data.comment_id).toBe(first.data.comment_id);
      expect(await copies(alice, chat, "One answer")).toBe(1);
    });

    it("a retry notifies nobody again", async () => {
      const db = await s.db();
      const notices = async () =>
        Number(((await db.get("SELECT COUNT(*) AS c FROM notifications WHERE LOWER(user_email) = ?", [bob.email])) as any).c);
      const nonce = randomUUID();
      const start = await notices();
      await send(alice, channel, "Can you look, @bob?", nonce);
      expect(await notices()).toBe(start + 1);
      // Read it, as Bob would: a second notice could not hide in the first.
      await db.run("UPDATE notifications SET read_at = ? WHERE LOWER(user_email) = ?", [new Date().toISOString(), bob.email]);
      await send(alice, channel, "Can you look, @bob?", nonce);
      expect(await notices()).toBe(start + 1);
    });

    it("eight requests at the same moment make one message", async () => {
      const nonce = randomUUID();
      const all = await Promise.all(Array.from({ length: 8 }, () => send(alice, chat, "All at once", nonce)));
      for (const r of all) expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
      expect(new Set(all.map((r) => r.data.comment_id)).size).toBe(1);
      expect(await copies(bob, chat, "All at once")).toBe(1);
    });

    it("the author gets the nonce back with the message, in the answer and when they read", async () => {
      const nonce = randomUUID();
      const sent = await send(alice, chat, "Mine to recognise", nonce);
      expect(sent.data.thread.comments[0].client?.nonce).toBe(nonce);
      const mine = (await read(alice, chat)).flatMap((t) => t.comments).find((c: any) => c.id === sent.data.comment_id);
      expect(mine.client?.nonce).toBe(nonce);
    });

    it("access: nobody else is ever shown the nonce", async () => {
      const nonce = `secret-${randomUUID()}`;
      const inChat = await send(alice, chat, "For Bob to read", nonce);
      const inChannel = await send(alice, channel, "For the room to read", nonce);
      await send(alice, page, "On the page", nonce);
      // Bob's answer carries the whole thread, Alice's message included.
      const answered = await jsonRequest(
        s.app,
        "POST",
        `/nests/${nestId}/nodes/${enc(chat)}/annotations/${inChat.data.thread.id}/comments`,
        { body: "Read it" },
        bob.apiKey,
      );
      expect(answered.data.thread.comments).toHaveLength(2);
      expect(JSON.stringify(answered.data)).not.toContain(nonce);
      const places = [
        `/nests/${nestId}/nodes/${enc(chat)}/annotations`,
        `/nests/${nestId}/nodes/${enc(channel)}/annotations`,
        `/nests/${nestId}/nodes/${enc(page)}/annotations`,
        `/nests/${nestId}/nodes/${enc(page)}/comments`,
        `/nests/${nestId}/conversations/${enc(chat)}`,
        `/nests/${nestId}/channels/general`,
        `/nests/${nestId}/messages/${inChannel.data.comment_id}`,
        `/nests/${nestId}/stream`,
        "/me/work",
      ];
      for (const path of places) {
        const r = await jsonRequest(s.app, "GET", path, undefined, bob.apiKey);
        expect(JSON.stringify(r.data), path).not.toContain(nonce);
      }
      const tool = await s.tool(bob, `/nests/${nestId}/mcp`, "context_comments", { id: page });
      expect(JSON.stringify(tool)).not.toContain(nonce);
    });

    it("access: another author's same nonce is their own message, and tells them nothing", async () => {
      const nonce = randomUUID();
      const hers = await send(alice, channel, "Alice said this", nonce);
      const his = await send(bob, channel, "Bob said that", nonce);
      expect(his.status).toBe(201);
      expect(his.data.comment_id).not.toBe(hers.data.comment_id);
      expect(his.data.thread.comments.map((c: any) => c.body)).toEqual(["Bob said that"]);
      // …and each of them still finds their own by it.
      expect((await send(alice, channel, "Alice said this", nonce)).data.comment_id).toBe(hers.data.comment_id);
      expect((await send(bob, channel, "Bob said that", nonce)).data.comment_id).toBe(his.data.comment_id);
    });

    it("access: the same nonce in another conversation is another message, and the answer is about that one", async () => {
      const nonce = randomUUID();
      const toBob = await send(alice, chat, "Only for Bob", nonce);
      const toOwner = await send(alice, other, "Only for Olivia", nonce);
      expect(toOwner.status).toBe(201);
      expect(toOwner.data.comment_id).not.toBe(toBob.data.comment_id);
      expect(JSON.stringify(toOwner.data)).not.toContain("Only for Bob");
      expect(await copies(owner, other, "Only for Olivia")).toBe(1);
      expect((await send(alice, chat, "Only for Bob", nonce)).data.comment_id).toBe(toBob.data.comment_id);
    });

    it("access: the same channel name in another nest is another conversation", async () => {
      const elsewhere = await s.nest(alice, "Elsewhere");
      await s.ok("POST", `/nests/${elsewhere}/channels`, { name: "general", purpose: "team" }, alice);
      const nonce = randomUUID();
      const here = await send(alice, channel, "In this nest", nonce);
      const there = await send(alice, channel, "In the other nest", nonce, s.app, elsewhere);
      expect(there.status).toBe(201);
      expect(there.data.comment_id).not.toBe(here.data.comment_id);
      expect(JSON.stringify(there.data)).not.toContain("In this nest");
      expect((await send(alice, channel, "In this nest", nonce)).data.comment_id).toBe(here.data.comment_id);
    });

    it("access: a retry by someone who was removed since is refused like any other message", async () => {
      const carol = await s.register("carol@nonce.test", "Carol");
      await s.member(owner, nestId, carol, "write");
      const nonce = randomUUID();
      expect((await send(carol, channel, "Before I left", nonce)).status).toBe(201);
      const people = await s.ok("GET", `/nests/${nestId}/collaborators`, undefined, owner);
      const row = (people.collaborators ?? people).find((p: any) => p.email === carol.email);
      await s.ok("DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, owner);
      const again = await send(carol, channel, "Before I left", nonce);
      expect([403, 404]).toContain(again.status);
      expect(JSON.stringify(again.data)).not.toContain("Before I left");
    });

    it("a retry doesn't bring back a message its author has deleted", async () => {
      const nonce = randomUUID();
      const sent = await send(alice, channel, "Said too much", nonce);
      await s.ok("DELETE", `/nests/${nestId}/channels/general/messages/${sent.data.comment_id}`, undefined, alice);
      const again = await send(alice, channel, "Said too much", nonce);
      expect(again.status).toBeLessThan(500);
      expect(await copies(bob, channel, "Said too much")).toBe(0);
    });

    it(`a nonce has at most ${NONCE_MAX} characters; a longer one is refused and nothing is sent`, async () => {
      const longest = "n".repeat(NONCE_MAX);
      const taken = await send(alice, chat, "Longest nonce", longest);
      expect(taken.status).toBe(201);
      expect((await send(alice, chat, "Longest nonce", longest)).data.comment_id).toBe(taken.data.comment_id);
      const refused = await send(alice, chat, "Nonce too long", `${longest}n`);
      expect(refused.status).toBe(400);
      expect(await copies(alice, chat, "Nonce too long")).toBe(0);
    });

    it("without a nonce nothing changed: the same words twice are two messages, with no client on them", async () => {
      const a = await send(alice, chat, "Hello again");
      const b = await send(alice, chat, "Hello again");
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(await copies(bob, chat, "Hello again")).toBe(2);
      expect(a.data.thread.comments[0]).not.toHaveProperty("client");
      expect(Object.keys(a.data).sort()).toEqual(["comment_id", "mentions", "thread"]);
    });

    it("without a nonce a message asks no more of the database than before", async () => {
      expect(await s.statements(() => send(alice, chat, "Counted"))).toBeLessThanOrEqual(POST_STATEMENTS[s.driver]);
    });

    // Postgres only: SQLite serves one server. Last, because it starts a second
    // server and the first keeps running beside it.
    it.runIf(s.driver === "postgres")("two servers on one database make one message of two requests at the same moment", async () => {
      const firstSeals = await import("../src/nodes/seal-queue.js");
      const firstDb = await import("../src/db/client.js");
      const second = await createTestApp("key");
      try {
        for (let i = 0; i < 5; i++) {
          const nonce = randomUUID();
          const [a, b] = await Promise.all([send(alice, chat, `Two servers ${i}`, nonce), send(alice, chat, `Two servers ${i}`, nonce, second)]);
          for (const r of [a, b]) expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
          expect(a.data.comment_id).toBe(b.data.comment_id);
          expect(await copies(alice, chat, `Two servers ${i}`)).toBe(1);
        }
      } finally {
        await firstSeals.stopSeals();
        await firstDb.resetDb();
      }
    });
  },
  { env: { TEAM_CHAT_ENABLED: "true", EXPERIMENTAL_AGENT_STREAM: "true" } },
);
