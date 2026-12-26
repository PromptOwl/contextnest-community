/**
 * PO-2133: what counts as a nonce, that it is not kept with the attribution,
 * and that it moves with its document. What a repeated nonce does is in
 * annotations-client-nonce.test.ts.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { jsonRequest } from "./helpers.js";
import { onEachDatabase, type User } from "./client-trust-helpers.js";

onEachDatabase("PO-2133 what counts as a nonce", (s) => {
  let owner: User;
  let nestId: string;
  let page: string;
  beforeAll(async () => {
    owner = await s.register("owner@nonce-kinds.test");
    nestId = await s.nest(owner, "Kinds");
    page = await s.note(owner, nestId, "Page");
  }, 120_000);
  const send = (client: unknown, body = "Hello") =>
    jsonRequest(s.app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(page)}/annotations`, { body, client }, owner.apiKey);

  it.each([[7], [""], [{ a: 1 }], [true], ["a\0b"], ["half \ud83d"]])("%j is refused and nothing is written", async (nonce) => {
    const before = (await s.ok("GET", `/nests/${nestId}/nodes/${encodeURIComponent(page)}/annotations`, undefined, owner)).threads.length;
    expect((await send({ nonce })).status).toBe(400);
    expect((await s.ok("GET", `/nests/${nestId}/nodes/${encodeURIComponent(page)}/annotations`, undefined, owner)).threads).toHaveLength(before);
  });

  it("an emoji, a whole pair, is text like any other", async () => {
    const [a, b] = [await send({ nonce: "sent 👋" }), await send({ nonce: "sent 👋" })];
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.data.comment_id).toBe(a.data.comment_id);
  });

  it("null is no nonce: two messages", async () => {
    const [a, b] = [await send({ nonce: null }), await send({ nonce: null })];
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.data.comment_id).not.toBe(b.data.comment_id);
  });

  it("the nonce is not kept with the attribution, which is; and it moves with its document", async () => {
    const nonce = randomUUID();
    const sent = await send({ nonce, agent: "scribe" }, "Attributed");
    const db = await s.db();
    const row = (await db.get("SELECT client_json FROM annotation_comments WHERE id = ?", [sent.data.comment_id])) as { client_json: string };
    expect(row.client_json).toContain("scribe");
    expect(row.client_json).not.toContain(nonce);
    expect(JSON.stringify(await db.all("SELECT * FROM api_events"))).not.toContain(nonce);
    page = (await s.ok("POST", `/nests/${nestId}/nodes/${page}/move`, { folder: "elsewhere" }, owner)).node.id;
    const again = await send({ nonce, agent: "scribe" }, "Attributed");
    expect(again.status).toBe(200);
    expect(again.data.comment_id).toBe(sent.data.comment_id);
  });
});
