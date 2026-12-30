import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

// Red team 2026-12-07, L3 (PO-1726): a conversation's or a private channel's
// member list is rows that outlive a person's place in the nest, and
// canOpenNode took such a row as access once the person had none. Someone
// removed from the nest was still told about mentions in its DMs and private
// channels. A chat container now opens only to someone still in the nest.

beforeEach(() => {
  setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
});
afterEach(() => {
  delete process.env.TEAM_CHAT_ENABLED;
});

const enc = encodeURIComponent;

async function setup() {
  const app = await createTestApp("key");
  const owner = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  const dana = await registerUser(app, "dana@fernhill.test", "Dana Editor");
  const mallory = await registerUser(app, "mallory@fernhill.test", "Mallory Former");
  const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id as string;
  for (const u of [dana, mallory]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [mallory.email] }, dana.apiKey);
  expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
  const dmId = (dm.data.conversation?.id ?? dm.data.id) as string;
  const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "layoffs", private: true }, dana.apiKey);
  expect(ch.status, JSON.stringify(ch.data)).toBeLessThan(300);
  const inv = await jsonRequest(app, "POST", `/nests/${nestId}/channels/layoffs/members`, { member: mallory.email }, dana.apiKey);
  expect(inv.status, JSON.stringify(inv.data)).toBe(200);
  return { app, owner, dana, mallory, nestId, dmId, channelId: "nodes/channels/layoffs" };
}

async function removeFromNest(app: any, nestId: string, owner: { apiKey: string }, email: string) {
  const list = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
  const row = (list.data.collaborators as Array<{ id: string; email?: string; user_email?: string }>).find((c) => (c.email ?? c.user_email) === email);
  expect(row, JSON.stringify(list.data)).toBeTruthy();
  const r = await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row!.id}`, undefined, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
}

async function notices(email: string): Promise<string[]> {
  const { getDb } = await import("../src/db/client.js");
  const rows = (await getDb().all("SELECT subject_id FROM notifications WHERE user_email = ? AND kind = 'mention'", [email])) as Array<{ subject_id: string }>;
  return rows.map((r) => r.subject_id);
}

const say = (app: any, nestId: string, u: { apiKey: string }, node: string, body: string) =>
  jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(node)}/annotations`, { body }, u.apiKey);

describe("a chat container opens only to someone still in the nest (PO-1726)", () => {
  it("EX-3 control: a member of the DM and the private channel is told about a mention there", async () => {
    const { app, dana, mallory, nestId, dmId, channelId } = await setup();
    expect((await say(app, nestId, dana, dmId, "@mallory look at this")).status).toBe(201);
    expect((await say(app, nestId, dana, channelId, "@mallory and this")).status).toBe(201);
    expect((await notices(mallory.email)).sort()).toEqual([channelId, dmId].sort());
  });

  it("EX-1 EX-2 after removal from the nest: no notice for the DM or the private channel", async () => {
    const { app, owner, dana, mallory, nestId, dmId, channelId } = await setup();
    await removeFromNest(app, nestId, owner, mallory.email);
    expect((await say(app, nestId, dana, dmId, "@mallory the severance numbers")).status).toBe(201);
    expect((await say(app, nestId, dana, channelId, "@mallory the list")).status).toBe(201);
    expect(await notices(mallory.email)).toEqual([]);
    // The membership rows went with the removal (walk-through W-2), and a
    // row left behind by an older removal opens nothing either.
    const { getDb } = await import("../src/db/client.js");
    const stale = (await getDb().all("SELECT target FROM grants WHERE nest_id = ? AND user_id = ?", [nestId, mallory.userId])) as Array<{ target: string }>;
    expect(stale).toEqual([]);
    const now = new Date().toISOString();
    for (const [id, target] of [["left-1", dmId], ["left-2", channelId]]) {
      await getDb().run(
        "INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at) VALUES (?, ?, 'document', ?, ?, 'read', 'x', ?, ?)",
        [id, nestId, target, mallory.userId, now, now],
      );
    }
    const { canOpenNode } = await import("../src/governance/mention-notify.js");
    expect(await canOpenNode(nestId, dmId, mallory.userId, mallory.email)).toBe(false);
    expect(await canOpenNode(nestId, channelId, mallory.userId, mallory.email)).toBe(false);
  });

  it("EX-4 a share on one document still opens that document to someone outside the nest", async () => {
    const { app, owner, mallory, nestId } = await setup();
    await removeFromNest(app, nestId, owner, mallory.email);
    const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Handover", content: "# Handover" }, owner.apiKey);
    const g = await jsonRequest(app, "POST", `/nests/${nestId}/grants`, { target_type: "document", target: doc.data.node.id, email: mallory.email, role: "read" }, owner.apiKey);
    expect(g.status, JSON.stringify(g.data)).toBe(201);
    const { canOpenNode } = await import("../src/governance/mention-notify.js");
    expect(await canOpenNode(nestId, doc.data.node.id, mallory.userId, mallory.email)).toBe(true);
    // End to end (review of #753): a comment mention on that document reaches her.
    expect((await say(app, nestId, owner, doc.data.node.id, "@mallory please sign off")).status).toBe(201);
    expect(await notices(mallory.email)).toEqual([doc.data.node.id]);
  });

  it("EX-2 PO-1835 a reader who reaches a public nest only through its visibility is not told about a channel's mentions (review of #753)", async () => {
    const { app, owner, dana, nestId } = await setup();
    await resetAuthRateLimit();
    const visitor = await registerUser(app, "visitor@elsewhere.test", "Vera Visitor");
    const pub = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
    expect(pub.status, JSON.stringify(pub.data)).toBe(200);
    expect(pub.data.visibility).toBe("public");
    const persisted = await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, owner.apiKey);
    expect(persisted.status).toBe(200);
    expect(persisted.data.nest.visibility).toBe("public");
    const visitorRead = await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, visitor.apiKey);
    expect(visitorRead.status).toBe(200);
    const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general-chat" }, dana.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBeLessThan(300);
    const { canOpenNode } = await import("../src/governance/mention-notify.js");
    expect(await canOpenNode(nestId, "nodes/channels/general-chat", visitor.userId, visitor.email)).toBe(false);
    expect((await say(app, nestId, dana, "nodes/channels/general-chat", "@visitor hello")).status).toBe(201);
    expect(await notices(visitor.email)).toEqual([]);
  });
});
