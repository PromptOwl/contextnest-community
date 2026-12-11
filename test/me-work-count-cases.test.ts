/**
 * PO-1679 (red-team fixes): the My Work count, one table of cases.
 *
 * The count is the three totals `/me/work` works out in myWorkTotals
 * (src/me/my-work-count.ts), read the way the badge reads them: a limit=1
 * answer. Each case gets its own nest, so a row stands alone.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { insertNotification } from "../src/notify/inbox.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: any, wes: any, ann: any;
let n = 0;

const req = (u: any, method: string, path: string, body?: Record<string, unknown>) =>
  jsonRequest(app, method, path, body, u.apiKey);

/** What the badge shows: the three totals of a limit=1 read, added up. */
async function count(u: any) {
  const { data } = await req(u, "GET", "/me/work?limit=1");
  return {
    count: data.waiting_on_me_total + data.assigned_open_total + data.notifications_unread_total,
    reviews: data.waiting_on_me_total,
    tasks: data.assigned_open_total,
    notices: data.notifications_unread_total,
  };
}

/** Ann on a fresh nest with nothing waiting: the last case's nest is deleted
 *  and her notices are read (the test licence seats three people, so the
 *  cases share Ann rather than each registering their own). */
let lastNest: string | null = null;
async function scene(opts: { reviewer?: boolean } = {}) {
  n++;
  if (lastNest) await req(owner, "DELETE", `/nests/${lastNest}`);
  const made = await req(owner, "POST", "/nests", { name: `Fernhill ${n}` });
  if (!made.data?.nest) throw new Error(`nest create: ${made.status} ${JSON.stringify(made.data)}`);
  const nestId = (lastNest = made.data.nest.id as string);
  for (const u of [ann, wes]) {
    await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" });
  }
  if (opts.reviewer) {
    await req(owner, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true });
    await req(owner, "POST", `/nests/${nestId}/stewards`, { scope: "nest", users: [{ email: ann.email, role: "reviewer" }] });
  }
  await req(ann, "POST", "/me/notifications/read", { ids: "all" });
  expect((await count(ann)).count).toBe(0);
  return { me: ann, nestId };
}

const task = (nestId: string, assignee: string, title = "Book the venue") =>
  req(owner, "POST", `/nests/${nestId}/nodes`, { title, content: "x", type: "task", assignee });

/** Wes writes a document and sends it for review. */
async function submitted(nestId: string, title: string, before?: (nodeId: string) => Promise<unknown>) {
  const nodeId = (await req(wes, "POST", `/nests/${nestId}/nodes`, { title, content: "first" })).data.node.id;
  await before?.(nodeId);
  const r = await req(wes, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, { note: "please" });
  expect([200, 201]).toContain(r.status);
  return nodeId;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@fernhill.test", "Owner");
  wes = await registerUser(app, "wes@fernhill.test", "Wes");
  ann = await registerUser(app, "ann@fernhill.test", "Ann");
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1679 EX-1, EX-2: what the My Work count counts", () => {
  const cases: Array<{ name: string; expected: number; run: () => Promise<any> }> = [
    {
      name: "an open task assigned to me counts once (the 'assigned you' notice is not a second one)",
      expected: 1,
      run: async () => {
        const s = await scene();
        await task(s.nestId, s.me.email);
        return s.me;
      },
    },
    {
      name: "a task I finished stops counting",
      expected: 0,
      run: async () => {
        const s = await scene();
        await task(s.nestId, s.me.email);
        expect((await count(s.me)).count).toBe(1);
        await req(s.me, "PATCH", `/nests/${s.nestId}/nodes/nodes/book-the-venue`, { tags: ["done"] });
        return s.me;
      },
    },
    {
      name: "a task handed to someone else stops counting",
      expected: 0,
      run: async () => {
        const s = await scene();
        await task(s.nestId, s.me.email);
        expect((await count(s.me)).count).toBe(1);
        await req(owner, "PATCH", `/nests/${s.nestId}/nodes/nodes/book-the-venue`, { assignee: wes.email });
        return s.me;
      },
    },
    {
      name: "a review I can decide counts once",
      expected: 1,
      run: async () => {
        const s = await scene({ reviewer: true });
        await submitted(s.nestId, "Pricing page");
        return s.me;
      },
    },
    {
      name: "a review I can decide on a document I watch still counts once",
      expected: 1,
      run: async () => {
        const s = await scene({ reviewer: true });
        await submitted(s.nestId, "Launch plan", (nodeId) =>
          req(owner, "POST", `/nests/${s.nestId}/nodes/${nodeId}/watchers`, { email: s.me.email }),
        );
        // The watcher notice is in the list; it is just not counted again.
        const full = (await req(s.me, "GET", "/me/work")).data;
        expect(full.notifications.map((x: any) => x.kind)).toEqual(["review_requested"]);
        return s.me;
      },
    },
    {
      name: "a watched document under review that I cannot decide counts as its notice",
      expected: 1,
      run: async () => {
        const s = await scene();
        await req(owner, "PATCH", `/nests/${s.nestId}/settings`, { stewardship_enabled: true });
        await submitted(s.nestId, "Roadmap", (nodeId) =>
          req(owner, "POST", `/nests/${s.nestId}/nodes/${nodeId}/watchers`, { email: s.me.email }),
        );
        return s.me;
      },
    },
    {
      name: "a comment that mentions me counts once",
      expected: 1,
      run: async () => {
        const s = await scene();
        const nodeId = (await req(owner, "POST", `/nests/${s.nestId}/nodes`, { title: "Agenda", content: "x" })).data.node.id;
        await req(owner, "POST", `/nests/${s.nestId}/nodes/${nodeId}/annotations`, { body: `@${s.me.email} can you confirm?` });
        return s.me;
      },
    },
    {
      name: "more than 50 unread notices are all counted",
      expected: 60,
      run: async () => {
        const s = await scene();
        for (let i = 0; i < 60; i++) {
          await insertNotification({ nestId: s.nestId, userEmail: s.me.email, kind: "review_approved", subjectId: null, message: `Notice ${i}` });
        }
        // The list itself stays a page.
        expect((await req(s.me, "GET", "/me/work")).data.notifications.length).toBe(50);
        return s.me;
      },
    },
  ];

  it.each(cases)("PO-1679 EX-1, EX-2: $name", async ({ expected, run }) => {
    const me = await run();
    expect((await count(me)).count).toBe(expected);
  }, 60_000);
});

// Review finding on #744: an "assigned you" notice counts 0 only because its
// task is counted. A read that did not count tasks keeps the notice.
describe("PO-1679 EX-2: myWorkTotals: an assigned notice never vanishes from the count", () => {
  it("PO-1679 EX-2: counts it 0 beside the task, 1 when tasks were not read", async () => {
    const { myWorkTotals } = await import("../src/me/my-work-count.js");
    const base = { decidable: 0, openMentions: 0, openTasks: 1, notices: [{ nest_id: "n", kind: "assigned" }], decides: () => false };
    expect(myWorkTotals(base).notifications_unread_total).toBe(0);
    expect(myWorkTotals({ ...base, openTasks: 0, tasksCounted: false }).notifications_unread_total).toBe(1);
  });
});
