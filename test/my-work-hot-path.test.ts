/**
 * My Work's hot path (PO-1687). `/me/work?limit=1` is re-read in every open
 * tab on each change (PO-1681), so it must not:
 *  - check inbox access one document at a time (canOpenNode per row: about
 *    1,000 queries per read on a busy inbox), nor
 *  - crawl every file of every chat nest to list channels for chat unread.
 * The rows and channels that come back must not change.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const opened = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../src/governance/mention-notify.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/governance/mention-notify.js")>();
  return {
    ...real,
    canOpenNode: async (...args: Parameters<typeof real.canOpenNode>) => {
      opened.calls++;
      return real.canOpenNode(...args);
    },
  };
});

import { setupTestEnv, createTestApp, registerUser, jsonRequest, settleSeals } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import { engineCache } from "../src/nodes/engine.js";
import { listNotifications } from "../src/governance/notify-service.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; email: string; userId: string };
let member: { apiKey: string; email: string };
let grantee: { apiKey: string; email: string; userId: string };
let nestId: string;
const docs: string[] = [];
const enc = encodeURIComponent;

async function notice(email: string, nodeId: string) {
  await getDb().run(
    "INSERT INTO notifications (id, nest_id, user_email, kind, subject_id, message, created_at) VALUES (?, ?, ?, 'mention', ?, 'mentioned you', ?)",
    [randomUUID(), nestId, email, nodeId, new Date().toISOString()],
  );
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key");
  owner = await registerUser(app, "hot-owner@example.com", "Owner");
  member = await registerUser(app, "hot-member@example.com", "Member");
  grantee = await registerUser(app, "hot-grantee@example.com", "Grantee");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Hot path" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: member.email, permission: "write" }, owner.apiKey);
  for (let i = 0; i < 12; i++) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Doc ${i}`, content: `# Doc ${i}\n` }, owner.apiKey);
    docs.push(r.data.node.id);
  }
  // The grantee reaches one document through a share, nothing else.
  const share = await jsonRequest(app, "POST", `/nests/${nestId}/grants`, { target_type: "document", target: docs[0], email: grantee.email, role: "read" }, owner.apiKey);
  expect(share.status).toBeLessThan(300);
  await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "team" }, owner.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "launch", purpose: "launch" }, owner.apiKey);
  for (const d of docs) {
    await notice(member.email, d);
    await notice(grantee.email, d);
  }
  await settleSeals();
}, 120_000);

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("inbox access is checked per nest, not per document", () => {
  it("EX-1: a member's inbox about 12 documents comes back whole without a per-document check", async () => {
    opened.calls = 0;
    const rows = await listNotifications(member.email, { unreadOnly: true, limit: 50 });
    expect(rows.filter((r) => r.kind === "mention")).toHaveLength(12);
    expect(opened.calls).toBe(0);
  });

  it("EX-2: a row about a document the person can no longer open is left out", async () => {
    const rows = await listNotifications(member.email, { unreadOnly: true, limit: 50 });
    expect(rows.every((r) => r.nest_id === nestId)).toBe(true);
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
    const row = (list.data.collaborators ?? list.data).find((c: any) => c.email === member.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    expect(await listNotifications(member.email, { unreadOnly: true, limit: 50 })).toEqual([]);
  });

  it("EX-3: a grant-only person sees only the rows for the document shared with them", async () => {
    const rows = await listNotifications(grantee.email, { unreadOnly: true, limit: 50 });
    expect(rows.map((r) => r.node_id)).toEqual([docs[0]]);
  });
});

describe("chat unread lists channels without crawling the nest", () => {
  it("EX-4: the channels come from node_index; archived channels stay out", async () => {
    const { _resetUnreadCache, chatUnreadSummary } = await import("../src/chat/unread.js");
    await jsonRequest(app, "POST", `/nests/${nestId}/channels/launch/archive`, {}, owner.apiKey);
    _resetUnreadCache();
    const { storage } = await engineCache.get(nestId);
    const crawl = vi.spyOn(storage, "discoverDocuments");
    const data = await chatUnreadSummary({ userId: owner.userId, email: owner.email });
    const mine = data.nests.find((n: any) => n.nest_id === nestId);
    expect(mine.channels.map((c: any) => c.id)).toEqual(["nodes/channels/general"]);
    expect(crawl).not.toHaveBeenCalled();
    crawl.mockRestore();
  });
});
