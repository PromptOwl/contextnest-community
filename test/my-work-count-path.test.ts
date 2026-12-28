/**
 * PO-2078: the My Work badge stops grinding the database.
 *
 * `GET /me/work?limit=1` was read by the header badge, the rail badge and the
 * preview on every page, and it built every section for every visible nest.
 * The badge now reads `GET /me/work/count`: the same totals, from the same
 * code (buildMyWork with countOnly), without the work that only fills lists.
 *
 * Timing is by counting database calls, never by the wall clock.
 *  - EX-1: with 60 visible nests the count answers with the inbox's numbers,
 *    builds no list, and costs fewer database calls than the inbox.
 *  - EX-3: a client that goes away stops the database work for its request.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const spy = vi.hoisted(() => ({
  db: 0,
  onDb: null as null | ((n: number) => void),
  sql: [] as string[],
  params: [] as unknown[][],
  built: { displayNames: 0, listSaved: 0, chat: 0, decisions: 0, reviewPage: 0 },
  inFlight: 0,
  checks: 0,
  maxInFlight: 0,
}));

vi.mock("../src/db/client.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/db/client.js")>();
  const counted = new WeakMap<object, unknown>();
  const wrap = (db: any) => {
    if (counted.has(db)) return counted.get(db);
    const proxy = new Proxy(db, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop !== "get" && prop !== "all" && prop !== "run") return typeof v === "function" ? v.bind(target) : v;
        return async (sql: string, params?: unknown[]) => {
          spy.db++;
          spy.sql.push(sql);
          spy.params.push(params ?? []);
          spy.onDb?.(spy.db);
          return v.call(target, sql, params);
        };
      },
    });
    counted.set(db, proxy);
    return proxy;
  };
  return { ...real, getDb: () => wrap(real.getDb()) };
});

// What only fills the lists: none of it may run for the count.
vi.mock("../src/channels/message-meta.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/channels/message-meta.js")>();
  return { ...real, displayNames: async (emails: Iterable<string>) => {
      const list = [...emails];
      // Names looked up for rows: an empty ask labels nothing.
      if (list.length) spy.built.displayNames++;
      return real.displayNames(list);
    } };
});
vi.mock("../src/channels/saved.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/channels/saved.js")>();
  return { ...real, listSaved: async (...a: Parameters<typeof real.listSaved>) => (spy.built.listSaved++, real.listSaved(...a)) };
});
vi.mock("../src/chat/unread.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/chat/unread.js")>();
  return { ...real, chatUnreadSummary: async (...a: Parameters<typeof real.chatUnreadSummary>) => (spy.built.chat++, real.chatUnreadSummary(...a)) };
});
vi.mock("../src/governance/decision-service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/governance/decision-service.js")>();
  return { ...real, waitingOnAcross: async (...a: Parameters<typeof real.waitingOnAcross>) => (spy.built.decisions++, real.waitingOnAcross(...a)) };
});
vi.mock("../src/governance/review-service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/governance/review-service.js")>();
  return {
    ...real,
    // The page of reviews is a list; the count reads limit=1 totals only.
    getReviewQueue: async (...a: Parameters<typeof real.getReviewQueue>) => {
      if ((a[0].limit ?? 50) > 1) spy.built.reviewPage++;
      return real.getReviewQueue(...a);
    },
  };
});
// The per-nest role checks (canApproveInNest reads resolveUserRoles): how
// many run at once.
vi.mock("../src/governance/stewardship-service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/governance/stewardship-service.js")>();
  return {
    ...real,
    resolveUserRoles: async (...a: Parameters<typeof real.resolveUserRoles>) => {
      spy.checks++;
      spy.inFlight++;
      spy.maxInFlight = Math.max(spy.maxInFlight, spy.inFlight);
      try {
        await new Promise((r) => setTimeout(r, 1));
        return await real.resolveUserRoles(...a);
      } finally {
        spy.inFlight--;
      }
    },
  };
});

import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const NESTS = 60;
/** Nests with a pending review besides the first: the per-nest checks run there. */
const BUSY = 12;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; email: string; userId: string };
let member: { apiKey: string; email: string; userId: string };
const nests: string[] = [];

function reset() {
  spy.db = 0;
  spy.sql = [];
  spy.params = [];
  spy.onDb = null;
  for (const k of Object.keys(spy.built) as Array<keyof typeof spy.built>) spy.built[k] = 0;
  spy.maxInFlight = 0;
  spy.checks = 0;
}

async function clearApproveCache() {
  // canApproveInNest keeps a 30 s cache; each measured read starts cold.
  const mod = await import("../src/me/my-work.js");
  (mod as { _clearApproveCache?: () => void })._clearApproveCache?.();
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  app = await createTestApp("key");
  owner = await registerUser(app, "count-owner@example.com", "Owner");
  await resetAuthRateLimit();
  member = await registerUser(app, "count-member@example.com", "Member");
  for (let i = 0; i < NESTS; i++) {
    const r = await jsonRequest(app, "POST", "/nests", { name: `Nest ${i}` }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    nests.push(r.data.nest.id);
  }
  // Something in every total: a review the owner decides, a task, a notice.
  const reviewed = nests[0];
  expect((await jsonRequest(app, "PATCH", `/nests/${reviewed}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBeLessThan(300);
  await jsonRequest(app, "POST", `/nests/${reviewed}/collaborators`, { email: member.email, permission: "write" }, owner.apiKey);
  const draft = await jsonRequest(app, "POST", `/nests/${reviewed}/nodes`, { title: "Needs review", content: "# x\n", status: "draft" }, member.apiKey);
  expect(draft.status, JSON.stringify(draft.data)).toBeLessThan(300);
  await jsonRequest(app, "POST", `/nests/${reviewed}/nodes/${encodeURIComponent(draft.data.node.id)}/submit-review`, { priority: "urgent" }, member.apiKey);
  for (const t of ["one", "two"]) {
    const r = await jsonRequest(app, "POST", `/nests/${nests[1]}/nodes`, { title: `Task ${t}`, content: "x", type: "task", assignee: owner.email }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const { getDb } = await import("../src/db/client.js");
  for (let i = 0; i < BUSY; i++) {
    await getDb().run(
      "INSERT INTO review_requests (id, nest_id, node_id, version, requested_by, status) VALUES (?, ?, ?, 1, ?, 'pending')",
      [`busy-${i}`, nests[10 + i], `nodes/busy-${i}`, member.email],
    );
  }
}, 240_000);

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  env.cleanup();
});

const TOTALS = ["waiting_on_me_total", "assigned_open_total", "notifications_unread_total", "urgent_reviews_total"] as const;

describe("EX-1: the badge reads the count path (60 visible nests)", () => {
  it("EX-1 the count is the inbox's numbers, by construction", async () => {
    const full = await jsonRequest(app, "GET", "/me/work?limit=1", undefined, owner.apiKey);
    const count = await jsonRequest(app, "GET", "/me/work/count", undefined, owner.apiKey);
    expect(count.status, JSON.stringify(count.data)).toBe(200);
    for (const k of TOTALS) expect(count.data[k], k).toBe(full.data[k]);
    // Not a vacuous match: each part of the badge has something in it.
    expect(count.data.assigned_open_total).toBe(2);
    expect(count.data.waiting_on_me_total + count.data.notifications_unread_total).toBeGreaterThan(0);
    // Only totals come back: no list.
    for (const k of ["items", "waiting", "notifications", "assigned", "mentions", "saved", "chat"]) expect(count.data[k], k).toBeUndefined();
  });

  it("EX-1 the count path builds no list (section builders are not called)", async () => {
    await clearApproveCache();
    reset();
    const count = await jsonRequest(app, "GET", "/me/work/count", undefined, owner.apiKey);
    expect(count.status).toBe(200);
    expect(spy.built).toEqual({ displayNames: 0, listSaved: 0, chat: 0, decisions: 0, reviewPage: 0 });
    // Nor the "newest version of each review on this page" read.
    expect(spy.sql.some((s) => s.includes("FROM node_versions"))).toBe(false);
  });

  it("EX-1 the count costs fewer database calls than the inbox, and checks roles only where something is pending", async () => {
    await clearApproveCache();
    reset();
    await jsonRequest(app, "GET", "/me/work?limit=1", undefined, owner.apiKey);
    const inbox = spy.db;
    await clearApproveCache();
    reset();
    await jsonRequest(app, "GET", "/me/work/count", undefined, owner.apiKey);
    const count = spy.db;
    console.log(`[PO-2078] badge DB calls with ${NESTS} nests (${BUSY + 1} with a pending review): /me/work?limit=1 = ${inbox}, /me/work/count = ${count}`);
    expect(count).toBeLessThan(inbox);
    // No one-nest query (a role lookup) for a nest with nothing in it for
    // the owner: only the review nests and the one holding their tasks.
    const busy = new Set([nests[0], nests[1], ...nests.slice(10, 10 + BUSY)]);
    const idleLookups = spy.sql.filter(
      (q, i) => spy.params[i].length <= 3 && spy.params[i].some((v) => nests.includes(v as string) && !busy.has(v as string)),
    );
    expect(idleLookups).toEqual([]);
    // So the cost follows the busy nests, not the 60 visible ones: three role
    // reads per nest with a pending review (access, shared teams, steward
    // rows), and a fixed part that stays under one query per visible nest.
    const busyNests = BUSY + 1;
    expect(count).toBeLessThan(NESTS + 3 * busyNests);
  });

  it("EX-1 the per-nest checks run a few at a time, not one by one or all at once", async () => {
    await clearApproveCache();
    reset();
    await jsonRequest(app, "GET", "/me/work/count", undefined, owner.apiKey);
    expect(spy.maxInFlight).toBeGreaterThan(1);
    expect(spy.maxInFlight).toBeLessThanOrEqual(8);
  });

  it("EX-1 an access request in a nest with no review counts, as do urgent and overdue tasks", async () => {
    const read = (path: string) => jsonRequest(app, "GET", path, undefined, owner.apiKey);
    const before = (await read("/me/work/count")).data;
    const { getDb } = await import("../src/db/client.js");
    await getDb().run(
      "INSERT INTO access_requests (id, nest_id, requester_id, requested_by, target_type, target_id) VALUES ('mix-1', ?, ?, ?, 'nest', ?)",
      [nests[40], member.userId, member.email, nests[40]],
    );
    for (const extra of [{ priority: "urgent" }, { due: "2020-01-01" }]) {
      const r = await jsonRequest(app, "POST", `/nests/${nests[1]}/nodes`, { title: `Task ${Object.keys(extra)[0]}`, content: "x", type: "task", assignee: owner.email, ...extra }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    }
    const count = (await read("/me/work/count?today=2026-01-01")).data;
    const full = (await read("/me/work?limit=1")).data;
    for (const k of TOTALS) expect(count[k], k).toBe(full[k]);
    expect(count.waiting_on_me_total).toBe(before.waiting_on_me_total + 1);
    expect(count.urgent_tasks_total).toBe(2);
    // Without the caller's day only the urgent one counts.
    expect((await read("/me/work/count")).data.urgent_tasks_total).toBe(1);
  });
});

describe("GET /me/work/count: who is refused", () => {
  it("deny: signed out is 401", async () => {
    expect((await jsonRequest(app, "GET", "/me/work/count")).status).toBe(401);
  });

  it("deny: a key for one nest is 403, with no totals", async () => {
    const key = await jsonRequest(app, "POST", "/auth/keys", { label: "one nest", nest_id: nests[0] }, owner.apiKey);
    expect(key.status, JSON.stringify(key.data)).toBe(201);
    const res = await jsonRequest(app, "GET", "/me/work/count", undefined, key.data.api_key);
    expect(res.status).toBe(403);
    expect(res.data.waiting_on_me_total).toBeUndefined();
  });
});

describe("EX-3: a closed tab stops its /me/work", () => {
  it("EX-3 no database work continues once the client aborts", async () => {
    await clearApproveCache();
    reset();
    await jsonRequest(app, "GET", "/me/work?limit=1", undefined, owner.apiKey);
    const whole = spy.db;
    await clearApproveCache();
    reset();
    const ctl = new AbortController();
    // The client leaves while the first nest checks run.
    spy.onDb = () => {
      if (spy.inFlight > 0) ctl.abort();
    };
    const res = await app.request(
      new Request("http://localhost/me/work?limit=1", { headers: { Authorization: `Bearer ${owner.apiKey}` }, signal: ctl.signal }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(ctl.signal.aborted).toBe(true);
    // 499: nobody is there to read it; and no error was raised for it.
    expect(res.status).toBe(499);
    // The nest checks already running (at most 4) finish; none starts after
    // the abort, and nothing after them (mentions, tasks, notices) runs.
    expect(spy.checks).toBeLessThanOrEqual(4);
    expect(spy.db).toBeLessThan(whole);
    expect(spy.sql.some((q) => /node_index\s+WHERE assignee/.test(q))).toBe(false);
  });

  it("EX-3 the task and mention checks stop too: an aborted read starts no access check", async () => {
    const { listAssignedTo } = await import("../src/nodes/assigned-service.js");
    const { listOpenMentions } = await import("../src/mentions/mention-index.js");
    const names = new Map(nests.map((id) => [id, id] as [string, string]));
    const gone = new AbortController();
    gone.abort();
    reset();
    await expect(listAssignedTo(owner.email, owner.userId, names, { signal: gone.signal })).rejects.toThrow();
    // The task list is read; no task's access is checked.
    expect(spy.sql.some((q) => /node_index\s+WHERE assignee/.test(q))).toBe(true);
    expect(spy.sql.some((q) => q.includes("AS owner_id"))).toBe(false);
    // A mention to check, so the per-node check has work to refuse.
    const doc = (await jsonRequest(app, "POST", `/nests/${nests[0]}/nodes`, { title: "Talk", content: "# t\n" }, owner.apiKey)).data.node.id;
    const t = await jsonRequest(app, "POST", `/nests/${nests[0]}/nodes/${doc}/annotations`, { body: `@${owner.email.split("@")[0]} look` }, member.apiKey);
    expect(t.status, JSON.stringify(t.data)).toBe(201);
    expect((await listOpenMentions({ userId: owner.userId, email: owner.email, nestNames: names })).total).toBeGreaterThan(0);
    reset();
    await expect(
      listOpenMentions({ userId: owner.userId, email: owner.email, nestNames: names, signal: gone.signal }),
    ).rejects.toThrow();
    expect(spy.sql.some((q) => q.includes("AS owner_id"))).toBe(false);
  });
});
