/**
 * PO-2135: what waits on a person is complete, or My Work says that it isn't.
 *
 * GET /me/work and MCP context_my_work: a review the person can decide is
 * never hidden behind reviews they can't; a section that failed is named in
 * `failed_sections` and is not sent as an empty list; and
 * `assigned_pagination.has_more` says when there are more tasks than were sent.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

import { jsonRequest, settleSeals } from "./helpers.js";
import { onEachDatabase, type Suite, type User } from "./client-trust-helpers.js";

/** Sections that fail while named here, and the function each is read with. */
const broken = new Set<string>();
const READERS = {
  assigned: ["../src/nodes/assigned-service.js", "listAssignedTo"],
  mentions: ["../src/mentions/mention-index.js", "listOpenMentions"],
  saved: ["../src/channels/saved.js", "listSaved"],
  chat: ["../src/chat/unread.js", "chatUnreadSummary"],
  decisions: ["../src/governance/decision-service.js", "waitingOnAcross"],
} as const;
function breakableSections() {
  for (const [section, [path, fn]] of Object.entries(READERS)) {
    vi.doMock(path, async (original) => {
      const real = await original<Record<string, (...a: unknown[]) => Promise<unknown>>>();
      return {
        ...real,
        [fn]: async (...args: unknown[]) => {
          if (broken.has(section)) throw new Error("broken on purpose in /srv/secret-path");
          return real[fn](...args);
        },
      };
    });
  }
}

/** Measured on development at c59d5c23: GET /me/work, two nests, nothing waiting. */
const EMPTY_INBOX_STATEMENTS = { sqlite: 30, postgres: 30 };

const CHAT = { TEAM_CHAT_ENABLED: "true", EXPERIMENTAL_AGENT_STREAM: "true" };

const work = async (s: Suite, who: User, query = "") => {
  const r = await jsonRequest(s.app, "GET", `/me/work${query}`, undefined, who.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data;
};

onEachDatabase("PO-2135 a review that waits on you is not hidden behind others", (s) => {
  let me: User;
  let mine: string;
  let theirs: string;
  const waitsOnMe: string[] = [];
  let myOwn: string;

  beforeAll(async () => {
    me = await s.register("me@work.test");
    const boss = await s.register("boss@work.test");
    const writer = await s.register("writer@work.test");
    mine = await s.nest(me, "Mine");
    theirs = await s.nest(boss, "Theirs");
    await s.member(me, mine, writer, "write");
    // I may write in Theirs, and decide nothing there.
    await s.member(boss, theirs, me, "write");
    await s.member(boss, theirs, writer, "write");
    await s.ok("PATCH", `/nests/${mine}/settings`, { stewardship_enabled: true }, me);
    await s.ok("PATCH", `/nests/${theirs}/settings`, { stewardship_enabled: true }, boss);
    const ask = async (nestId: string, who: User, title: string) => {
      const id = (await s.ok("POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}` }, who)).node.id;
      await s.ok("POST", `/nests/${nestId}/nodes/${id}/submit-review`, {}, who);
      return id as string;
    };
    // The queue is newest first, so what is asked first comes after the rest.
    for (let i = 0; i < 3; i++) waitsOnMe.push(await ask(mine, writer, `Waits on me ${i}`));
    myOwn = await ask(theirs, me, "I asked for this");
    await new Promise((r) => setTimeout(r, 1_100));
    for (let i = 0; i < 60; i++) await ask(theirs, writer, `Somebody else decides ${i}`);
    await settleSeals();
  }, 240_000);

  const reviews = (rows: any[]) => rows.filter((i) => i.type === "review").map((i) => i.node_id);

  it("1 the reviews this person decides are in the first answer, after 60 that somebody else decides", async () => {
    const data = await work(s, me);
    expect(reviews(data.items).sort()).toEqual([...waitsOnMe].sort());
    expect(data.items.every((i: any) => i.nest_id === mine)).toBe(true);
    // What I asked for myself is still listed as waiting on others.
    expect(reviews(data.waiting)).toEqual([myOwn]);
  });

  it("1 has_more is true only while more of theirs is to come, and paging reaches all of it", async () => {
    expect((await work(s, me)).pagination.has_more).toBe(false);
    const seen: string[] = [];
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const data = await work(s, me, `?limit=1&offset=${offset}`);
      seen.push(...reviews(data.items), ...reviews(data.waiting));
      if (!data.pagination.has_more) break;
      offset += 1;
    }
    expect(seen.sort()).toEqual([...waitsOnMe, myOwn].sort());
  });
});

onEachDatabase(
  "PO-2135 a section that fails says so",
  (s) => {
    let me: User;

    beforeAll(async () => {
      me = await s.register("me@failed.test");
      const nestId = await s.nest(me, "Mine");
      await s.note(me, nestId, "A task", { type: "task", assignee: me.email });
      await settleSeals();
    }, 120_000);

    afterAll(() => {
      for (const [path] of Object.values(READERS)) vi.doUnmock(path);
    });
    afterEach(() => {
      broken.clear();
      vi.restoreAllMocks();
    });

    /** What would read as "nothing here" if the section failed quietly. */
    const cases: Array<[string, string, string[]]> = [
      ["assigned", "", ["assigned_open_total"]],
      ["mentions", "", ["mentions_pagination"]],
      ["saved", "", ["saved_pagination"]],
      ["chat", "", []],
      ["decisions", "?sections=decisions", ["decisions_total", "decisions_by_nest"]],
      ["assigned", "?sections=assigned,items", []],
    ];
    it.each(cases)("2 %s fails (GET /me/work%s): it is named, and not sent as an empty list", async (section, query, counts) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      broken.add(section);
      const data = await work(s, me, query);
      expect(data.failed_sections).toEqual([section]);
      for (const key of [section, ...counts]) expect(data[key] ?? null, key).toBeNull();
      if (query !== "?sections=decisions") expect(Array.isArray(data.items)).toBe(true);
      expect(JSON.stringify(data)).not.toContain("on purpose");
    });

    it("2 MCP says the same, in its data and in its text", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      broken.add("assigned");
      const tool = await s.tool(me, "/mcp", "context_my_work", {});
      expect(tool.data.failed_sections).toEqual(["assigned"]);
      expect(tool.data.assigned ?? null).toBeNull();
      expect(tool.text).toMatch(/(could ?n.t|could not|failed|unavailable).*assigned|assigned.*(could ?n.t|could not|failed|unavailable)/i);
      expect(JSON.stringify(tool)).not.toContain("on purpose");
    });

    it("2 when nothing fails the answer names no failure", async () => {
      const data = await work(s, me);
      expect(data).not.toHaveProperty("failed_sections");
      expect(data.assigned).toHaveLength(1);
      expect(data.assigned_open_total).toBe(1);
    });
  },
  { env: CHAT, mocks: breakableSections },
);

onEachDatabase("PO-2135 more tasks than one answer holds", (s) => {
  let me: User;
  let nestId: string;
  const task = (who: User, nest: string, title: string) => s.note(who, nest, title, { type: "task", assignee: me.email });
  const more = (data: any) => data.assigned_pagination?.has_more ?? false;

  beforeAll(async () => {
    me = await s.register("me@tasks.test");
    nestId = await s.nest(me, "Tasks");
    for (let i = 0; i < 100; i++) await task(me, nestId, `Task ${i}`);
    // Two more carry my name in a nest I only read: pending drafts proposed
    // from chat, which a reader is not shown.
    const boss = await s.register("boss@tasks.test");
    const closed = await s.nest(boss, "Drafts");
    await s.member(boss, closed, me, "read");
    const db = await s.db();
    await db.run(
      "INSERT INTO surface_proposals (id, window_id, binding_id, nest_id, card_kind, state, expires_at) VALUES ('p-tasks', 'w1', 'b1', ?, 'single', 'posted', '2999-01-01')",
      [closed],
    );
    for (const t of ["Hidden task 1", "Hidden task 2"]) {
      const id = await task(boss, closed, t);
      await db.run(
        "INSERT INTO surface_proposal_items (id, proposal_id, nest_id, node_id, item_kind, op, target_folder, state) VALUES (?, 'p-tasks', ?, ?, 'document', 'new', '', 'pending')",
        [randomUUID(), closed, id],
      );
      expect((await jsonRequest(s.app, "GET", `/nests/${closed}/nodes/${id}`, undefined, me.apiKey)).status).not.toBe(200);
    }
    await settleSeals();
  }, 240_000);

  it("3 exactly 100 is all of them: nothing says there are more, not even tasks the person can't open", async () => {
    const data = await work(s, me);
    expect(data.assigned).toHaveLength(100);
    expect(more(data)).toBe(false);
    expect(JSON.stringify(data)).not.toContain("Hidden task");
  });

  it("3 a limit that cuts the list says so", async () => {
    const data = await work(s, me, "?limit=10");
    expect(data.assigned).toHaveLength(10);
    expect(more(data)).toBe(true);
  });

  it("3 with more than 100 the answer says that there are more", async () => {
    await task(me, nestId, "Task 101");
    const data = await work(s, me);
    expect(data.assigned).toHaveLength(100);
    expect(more(data)).toBe(true);
    expect(more(await work(s, me, "?sections=assigned"))).toBe(true);
  });
});

onEachDatabase("PO-2135 an empty inbox costs no more", (s) => {
  it("4 no more database calls than now for a person with nothing waiting", async () => {
    const idle = await s.register("idle@work.test");
    await s.nest(idle, "One");
    await s.nest(idle, "Two");
    await settleSeals();
    const n = await s.statements(() => work(s, idle));
    expect(n).toBeLessThanOrEqual(EMPTY_INBOX_STATEMENTS[s.driver]);
  });
});
