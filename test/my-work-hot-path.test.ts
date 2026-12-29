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

const indexReads = vi.hoisted(() => ({ channels: 0 }));
vi.mock("../src/nodes/node-index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/nodes/node-index.js")>();
  return {
    ...real,
    readIndexedNodes: async (...args: Parameters<typeof real.readIndexedNodes>) => {
      if (args[1]?.folder === "channels") indexReads.channels++;
      return real.readIndexedNodes(...args);
    },
  };
});

import { setupTestEnv, createTestApp, registerUser, jsonRequest, settleSeals, resetAuthRateLimit } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import { listNotifications } from "../src/governance/notify-service.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; email: string; userId: string };
let member: { apiKey: string; email: string };
let grantee: { apiKey: string; email: string; userId: string };
let reader: { apiKey: string; email: string; userId: string };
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
  await resetAuthRateLimit();
  reader = await registerUser(app, "hot-reader@example.com", "Reader");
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
    // Email a nest rollup 2: the share itself also writes a doc_shared row (for the same document).
    expect(rows.filter((r) => r.kind === "mention").map((r) => r.node_id)).toEqual([docs[0]]);
    expect([...new Set(rows.map((r) => r.node_id))]).toEqual([docs[0]]);
  });
});

describe("chat unread lists channels without crawling the nest", () => {
  it("EX-4: the channels come from node_index; archived channels stay out", async () => {
    const { chatUnreadSummary } = await import("../src/chat/unread.js");
    const { _resetUnreadCache } = await import("../src/chat/unread-cache.js");
    await jsonRequest(app, "POST", `/nests/${nestId}/channels/launch/archive`, {}, owner.apiKey);
    _resetUnreadCache();
    indexReads.channels = 0;
    const data = await chatUnreadSummary({ userId: owner.userId, email: owner.email });
    const mine = data.nests.find((n: any) => n.nest_id === nestId);
    expect(mine.channels.map((c: any) => c.id)).toEqual(["nodes/channels/general"]);
    // Read from node_index's channels/ folder (on development: a crawl).
    expect(indexReads.channels).toBeGreaterThan(0);
  });
});

describe("the rows kept are exactly the per-document rule's", () => {
  // A public nest under review: a public reader reaches it by visibility and
  // may open approved documents only. Same rows as canOpenNode per row.
  let pubNest: string;
  const approved: string[] = [];
  const drafts: string[] = [];

  beforeAll(async () => {
    const made = await jsonRequest(app, "POST", "/nests", { name: "Public handbook" }, owner.apiKey);
    expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
    pubNest = made.data.nest.id;
    for (let i = 0; i < 4; i++) {
      approved.push((await jsonRequest(app, "POST", `/nests/${pubNest}/nodes`, { title: `Page ${i}`, content: `# Page ${i}\n` }, owner.apiKey)).data.node.id);
    }
    expect((await jsonRequest(app, "PATCH", `/nests/${pubNest}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBeLessThan(300);
    for (let i = 0; i < 3; i++) {
      const res = await jsonRequest(app, "POST", `/nests/${pubNest}/nodes`, { title: `Draft ${i}`, content: `# Draft ${i}\n`, status: "draft" }, owner.apiKey);
      expect(res.status, JSON.stringify(res.data)).toBeLessThan(300);
      drafts.push(res.data.node.id);
    }
    expect((await jsonRequest(app, "PATCH", `/nests/${pubNest}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey)).status).toBe(200);
    for (const d of [...approved, ...drafts]) {
      await getDb().run(
        "INSERT INTO notifications (id, nest_id, user_email, kind, subject_id, message, created_at) VALUES (?, ?, ?, 'comment', ?, 'commented', ?)",
        [randomUUID(), pubNest, reader.email, d, new Date().toISOString()],
      );
    }
    await settleSeals();
  }, 120_000);

  it("a public reader keeps the rows about approved documents and loses the drafts, as canOpenNode decides", async () => {
    const { canOpenNode } = await import("../src/governance/mention-notify.js");
    const userId = reader.userId;
    const expected: string[] = [];
    for (const d of [...approved, ...drafts]) if (await canOpenNode(pubNest, d, userId, reader.email)) expected.push(d);
    const got = (await listNotifications(reader.email, { unreadOnly: true, limit: 50 })).filter((r) => r.nest_id === pubNest).map((r) => r.node_id);
    expect(new Set(got)).toEqual(new Set(expected));
    expect(new Set(got)).toEqual(new Set(approved));
  });
});


// Rollup 3 review follow-up (#750): the access-table cells that had no test.
describe("the deny and hidden cells of the access table", () => {
  let nest: string;
  let steward: { apiKey: string; email: string; userId: string };
  let colleague: { apiKey: string; email: string; userId: string };
  const covered: string[] = [];
  const uncovered: string[] = [];

  beforeAll(async () => {
    await resetAuthRateLimit();
    steward = await registerUser(app, "hot-steward@example.com", "Steward");
    colleague = await registerUser(app, "hot-colleague@example.com", "Colleague");
    nest = (await jsonRequest(app, "POST", "/nests", { name: "Scoped" }, owner.apiKey)).data.nest.id;
    for (let i = 0; i < 2; i++) {
      covered.push((await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title: `Covered ${i}`, content: `# Covered ${i}\n` }, owner.apiKey)).data.node.id);
      uncovered.push((await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title: `Other ${i}`, content: `# Other ${i}\n` }, owner.apiKey)).data.node.id);
    }
    expect((await jsonRequest(app, "PATCH", `/nests/${nest}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBeLessThan(300);
    for (const d of covered) {
      const r = await jsonRequest(app, "POST", `/nests/${nest}/stewards`, { scope: "document", nodePattern: d, email: steward.email, role: "reviewer" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    }
    for (const d of [...covered, ...uncovered]) {
      await getDb().run(
        "INSERT INTO notifications (id, nest_id, user_email, kind, subject_id, message, created_at) VALUES (?, ?, ?, 'mention', ?, 'mentioned you', ?)",
        [randomUUID(), nest, steward.email, d, new Date().toISOString()],
      );
    }
    // Chat: a member of the first nest who is not in its private channel.
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: colleague.email, permission: "write" }, owner.apiKey);
    const priv = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "board", private: true }, owner.apiKey);
    expect(priv.status, JSON.stringify(priv.data)).toBe(201);
    await settleSeals();
  }, 120_000);

  it("a steward-scoped member keeps exactly the rows canOpenNode keeps (batch, then the re-check)", async () => {
    const { canOpenNode } = await import("../src/governance/mention-notify.js");
    const expected: string[] = [];
    for (const d of [...covered, ...uncovered]) if (await canOpenNode(nest, d, steward.userId, steward.email)) expected.push(d);
    const got = (await listNotifications(steward.email, { unreadOnly: true, limit: 50 })).filter((r) => r.nest_id === nest).map((r) => r.node_id);
    expect(new Set(got)).toEqual(new Set(expected));
    for (const d of covered) expect(got).toContain(d);
  });

  it("a grant-only person gets no chat unread for the nest (not a member)", async () => {
    const { chatUnreadSummary } = await import("../src/chat/unread.js");
    const { _resetUnreadCache } = await import("../src/chat/unread-cache.js");
    _resetUnreadCache();
    const data = await chatUnreadSummary({ userId: grantee.userId, email: grantee.email });
    expect(data.nests.map((n) => n.nest_id)).not.toContain(nestId);
  });

  it("a private channel the caller is not in stays out of their chat unread; its member sees it", async () => {
    const { chatUnreadSummary } = await import("../src/chat/unread.js");
    const { _resetUnreadCache } = await import("../src/chat/unread-cache.js");
    _resetUnreadCache();
    const theirs = (await chatUnreadSummary({ userId: colleague.userId, email: colleague.email })).nests.find((n) => n.nest_id === nestId);
    expect(theirs?.channels.map((c) => c.id)).toEqual(["nodes/channels/general"]);
    const mine = (await chatUnreadSummary({ userId: owner.userId, email: owner.email })).nests.find((n) => n.nest_id === nestId);
    expect(mine?.channels.map((c) => c.id).sort()).toEqual(["nodes/channels/board", "nodes/channels/general"]);
  });
});
