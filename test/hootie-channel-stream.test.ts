/**
 * PO-1661: @hootie in a channel answers right away and streams into the thread.
 *
 * Before, the turn ran to the end and posted ONE message that no live event
 * announced, so an open chat screen showed it at its next slow poll (~60 s).
 * Now a working reply is in the thread (and announced) before the model
 * answers, the answer streams into that same message, and it settles with its
 * citations. The model is the one thing mocked (`streamRound`, as in
 * agents-c7-nest-in-conversation.test.ts); posting, events and access run for real.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type AskModule = typeof import("../src/agents/ask-nest.js");
type EventsModule = typeof import("../src/chat/events.js");
let ask: AskModule;
let events: EventsModule;

const GENERAL = "nodes/channels/general";
const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let alice: User;
let rita: User;
let nestId: string;
let pricingId: string;

// ─── The scripted model: chunks, each optionally after a pause ────────────
let chunks: Array<string | number> = [];
let scriptedError: unknown = null;
let beforeRound: ((n: number) => Promise<void>) | null = null;
let rounds = 0;
/** What each model round was handed (system prompt and messages), as text. */
let handed: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (...args: unknown[]) {
      handed.push(JSON.stringify(args));
      const n = ++rounds;
      if (beforeRound) await beforeRound(n);
      if (scriptedError) {
        const e = scriptedError;
        scriptedError = null;
        throw e;
      }
      let text = "";
      for (const c of chunks) {
        if (typeof c === "number") await sleep(c);
        else {
          text += c;
          yield c;
        }
      }
      return { toolCalls: [], assistant: [{ type: "text", text }] };
    },
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
});

const post = (u: User, body: string) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/${GENERAL}/annotations`, { body }, u.apiKey);
async function readThread(u: User, threadId: string) {
  const r = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${threadId}`, undefined, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.thread as { post: any; replies: any[] };
}
const hootieOf = (t: { post: any; replies: any[] }) => [t.post, ...t.replies].filter((m) => m.actor?.agent === "hootie");

/** Every chat event emitted while `run` runs (what an SSE subscriber gets). */
async function captureEvents<T>(run: () => Promise<T>): Promise<{ result: T; seen: Array<{ at: number; event: Record<string, unknown> }> }> {
  const seen: Array<{ at: number; event: Record<string, unknown> }> = [];
  const off = events.subscribeChat(nestId, { userId: owner.userId, deliver: (ev) => seen.push({ at: Date.now(), event: ev.event }) });
  try {
    return { result: await run(), seen };
  } finally {
    off();
  }
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.HOOTIE_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@stream.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  events = await import("../src/chat/events.js");
  owner = await registerUser(app, "olivia@stream.test", "Olivia Owner");
  alice = await registerUser(app, "alice@stream.test", "Alice Example");
  rita = await registerUser(app, "rita@stream.test", "Rita Reader");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Team" }, owner.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [alice, "write"],
    [rita, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, owner.apiKey);
  expect(ch.status, JSON.stringify(ch.data)).toBe(201);
  const pricing = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title: "Pricing plan", content: "We decided on three tiers. Enterprise is 40 dollars per seat.", type: "document", tags: ["#pricing"] },
    owner.apiKey,
  );
  pricingId = pricing.data.node.id;
});

afterAll(async () => {
  await ask.settleNestAsks();
  env.cleanup();
});

beforeEach(() => {
  chunks = ["Hoot."];
  scriptedError = null;
  beforeRound = null;
  rounds = 0;
  handed = [];
});
afterEach(async () => {
  await ask.settleNestAsks();
});

describe("PO-1661 EX-1: the reply is in the thread before the model answers", () => {
  it("EX-1 a working Hootie reply is posted and announced before the first model round", async () => {
    let during: any[] = [];
    let threadId = "";
    beforeRound = async (n) => {
      if (n !== 1) return;
      during = hootieOf(await readThread(alice, threadId));
    };
    const { seen } = await captureEvents(async () => {
      const r = await post(alice, "@hootie what did we decide about pricing?");
      expect(r.status).toBe(201);
      threadId = r.data.thread.id;
      await ask.settleNestAsks();
    });
    expect(during).toHaveLength(1);
    expect(during[0].streaming).toBe(true);
    expect(during[0].body).toBe("Looking in the nest…");
    expect(during[0].actor.label).toBe("Hootie, for Alice Example");
    // Announced: a message.new pointer for Hootie's reply in this thread.
    const news = seen.filter((s) => s.event.type === "message.new" && s.event.thread_id === threadId);
    expect(news.map((s) => s.event.author)).toContain("hootie");
  });
});

describe("PO-1661 EX-2: the answer streams into the same reply, settled", () => {
  it("EX-2 interim bodies hold the words so far, with no raw ** or [[ flash", async () => {
    chunks = ["**CFO dinner — [[Pri", 400, "cing plan]]** is the plan.", 400];
    let threadId = "";
    const interim: string[] = [];
    const { seen } = await captureEvents(async () => {
      const r = await post(alice, "@hootie what about the dinner?");
      threadId = r.data.thread.id;
      // Read the thread on every streamed change, as an open screen does.
      for (let i = 0; i < 40; i++) {
        await sleep(50);
        const h = hootieOf(await readThread(alice, threadId))[0];
        if (h?.streaming && h.body !== "Looking in the nest…") interim.push(h.body);
        if (h && !h.streaming) break;
      }
      await ask.settleNestAsks();
    });
    expect(interim.length).toBeGreaterThan(0);
    expect(interim[0]).toBe("**CFO dinner —**");
    for (const b of interim) expect(b).not.toMatch(/\[\[[^\]]*$/);
    const streamed = seen.filter((s) => s.event.type === "message.changed" && s.event.change === "stream" && s.event.thread_id === threadId);
    expect(streamed.length).toBeGreaterThan(0);
  });
});

describe("PO-1661 EX-3: one settled reply with its citations", () => {
  it("EX-3 the reply settles in place: one message, not streaming, chips for what it cites", async () => {
    chunks = ["Three tiers, ", 300, "see [[Pricing plan]]."];
    const r = await post(alice, "@hootie pricing?");
    await ask.settleNestAsks();
    const h = hootieOf(await readThread(alice, r.data.thread.id));
    expect(h).toHaveLength(1);
    expect(h[0].streaming).toBeUndefined();
    expect(h[0].body).toContain("[[Pricing plan]]");
    expect(h[0].citations).toEqual([{ id: pricingId, title: "Pricing plan" }]);
    expect(h[0].edited_at).toBeNull();
  });
});

describe("PO-1661 EX-4: events are pointers; the text travels only through the gated read", () => {
  it("EX-4 no streamed event carries the answer's text, and interim writes are not kept for replay", async () => {
    chunks = ["The secret is 42.", 300];
    const before = events.latestEventId();
    const { seen } = await captureEvents(async () => {
      await post(alice, "@hootie secret?");
      await ask.settleNestAsks();
    });
    for (const s of seen) expect(JSON.stringify(s.event)).not.toContain("secret is 42");
    const replay = events.replaySince(nestId, String(before));
    expect(replay.events.some((e) => e.event.change === "stream")).toBe(false);
    // The final change is kept, so a reconnecting screen still re-reads.
    expect(replay.events.some((e) => e.event.type === "message.changed")).toBe(true);
  });

  it("EX-4 a person cannot mark their own message as streaming", async () => {
    const r = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/${GENERAL}/annotations`,
      { body: "fake", client: { name: "x", streaming: true, model_answer: true } },
      alice.apiKey,
    );
    expect(r.status).toBe(201);
    const t = await readThread(alice, r.data.thread.id);
    expect(t.post.streaming).toBeUndefined();
    expect(t.post.model_answer).toBeUndefined();
  });
});

describe("PO-1661 EX-5: a failure never leaves the reply spinning", () => {
  it("EX-5 a model failure turns the working reply into \"I couldn't answer\"", async () => {
    scriptedError = Object.assign(new Error("boom"), { status: 529 });
    const r = await post(alice, "@hootie are we up?");
    await ask.settleNestAsks();
    const h = hootieOf(await readThread(alice, r.data.thread.id));
    expect(h).toHaveLength(1);
    expect(h[0].streaming).toBeUndefined();
    expect(h[0].body).toMatch(/^I couldn't answer: /);
  });
});

describe("PO-1661 EX-6: the asker loses the nest mid-answer", () => {
  it("EX-6 the working reply is removed: nothing retrieved for them stays", async () => {
    beforeRound = async () => {
      beforeRound = null;
      const collabs = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
      const row = collabs.data.collaborators.find((c: any) => c.email === rita.email);
      await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, owner.apiKey);
    };
    const r = await post(rita, "@hootie are you there?");
    await ask.settleNestAsks();
    expect(hootieOf(await readThread(owner, r.data.thread.id))).toHaveLength(0);
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: rita.email, permission: "read" }, owner.apiKey);
  });
});

describe("PO-1702: the model is never handed Hootie's own working line", () => {
  it("the thread is read before the working reply is posted", async () => {
    const r = await post(alice, "@hootie where is the offsite?");
    const threadId = r.data.thread.id;
    await ask.settleNestAsks();
    expect(handed.length).toBeGreaterThan(0);
    for (const h of handed) expect(h).not.toContain("Looking in the nest");
    // The working reply was still there for people (PO-1661 EX-1 holds).
    expect(hootieOf(await readThread(alice, threadId))).toHaveLength(1);
  });
});

describe("PO-1703: a reply cut off by a crash does not stay \"writing\" forever", () => {
  it("a stored streaming mark older than the longest turn is not served; a fresh one is", async () => {
    const r = await post(alice, "@hootie pricing?");
    await ask.settleNestAsks();
    const threadId = r.data.thread.id;
    const h = hootieOf(await readThread(alice, threadId))[0];
    // The process died mid-turn: the mark was never cleared.
    const db = (await import("../src/db/client.js")).getDb();
    const row = (await db.get("SELECT client_json FROM annotation_comments WHERE id = ?", [h.id])) as { client_json: string };
    const crashed = JSON.stringify({ ...JSON.parse(row.client_json), streaming: true });
    await db.run("UPDATE annotation_comments SET client_json = ? WHERE id = ?", [crashed, h.id]);
    expect(hootieOf(await readThread(alice, threadId))[0].streaming).toBe(true);
    const old = new Date(Date.now() - 10 * 60_000).toISOString().replace("T", " ").replace("Z", "");
    await db.run("UPDATE annotation_comments SET created_at = ? WHERE id = ?", [old, h.id]);
    const after = hootieOf(await readThread(alice, threadId))[0];
    expect(after.streaming).toBeUndefined();
    expect(after.model_answer).toBe(true);
  });
});

describe("red team (rollup 8): a since-poller gets the streamed answer", () => {
  it("an agent reading ?since= gets Hootie's final answer, not only the working line", async () => {
    chunks = ["The answer is ", 200, "three tiers."];
    let threadId = "";
    let firstRead: any = null;
    beforeRound = async (n) => {
      if (n !== 1) return;
      for (let i = 0; i < 50 && !threadId; i++) await sleep(20);
      const { getDb } = await import("../src/db/client.js");
      const q = (await getDb().get("SELECT id FROM annotation_comments WHERE thread_id = ? ORDER BY created_at ASC LIMIT 1", [threadId])) as { id: string };
      await sleep(5);
      firstRead = (await jsonRequest(app, "GET", `/nests/${nestId}/channels/general?since=${q.id}`, undefined, rita.apiKey)).data;
    };
    const r = await post(alice, "@hootie how many tiers?");
    threadId = r.data.thread.id;
    await ask.settleNestAsks();
    await sleep(5);
    const second = (await jsonRequest(app, "GET", `/nests/${nestId}/channels/general?since=${firstRead.next_since}`, undefined, rita.apiKey)).data;
    const bodies = [...firstRead.messages, ...second.messages].map((m: any) => m.body);
    expect(bodies.join("\n")).toContain("three tiers");
    // The working line is never handed to a since-reader as if it were the answer.
    expect(bodies).not.toContain("Looking in the nest…");
  });
});

describe("rollup 8: '@nest remember this' is the listener's ask, not a question for Hootie", () => {
  it("Hootie does not answer it, so its reply never joins the batch Approve always reads (#684 with #721)", async () => {
    const r = await post(alice, "The launch is on 12 March. @nest remember this");
    expect(r.status).toBe(201);
    await ask.settleNestAsks();
    expect(hootieOf(await readThread(alice, r.data.thread.id))).toHaveLength(0);
    // And the post does not claim a wake-up was sent.
    expect((r.data.mentions ?? []).some((m: any) => m.wake === "sent")).toBe(false);
  });
});

describe("review (rollup 8): a streamed answer's settle time", () => {
  const place = (threadId: string | null) => ({ nestId, nodeId: GENERAL, threadId, author: "hootie", client: { model_answer: true }, askedBy: alice.email, authorName: "Hootie" });
  const firstOf = async (threadId: string) => {
    const { getDb } = await import("../src/db/client.js");
    return ((await getDb().get("SELECT id FROM annotation_comments WHERE thread_id = ? ORDER BY created_at ASC, id ASC LIMIT 1", [threadId])) as { id: string }).id;
  };

  it("an answer that opens a thread stays first when someone replied while it streamed", async () => {
    const { ThreadAnswer } = await import("../src/agents/thread-answer.js");
    const a = await ThreadAnswer.open(place(null));
    await sleep(5);
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${GENERAL}/annotations/${a.threadId}/comments`, { body: "me too" }, rita.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    await a.settle("Three tiers.");
    expect(await firstOf(a.threadId)).toBe(a.messageId);
  });

  it("an answer whose process died is handed to a since-reader once it is past the longest turn", async () => {
    const { ThreadAnswer } = await import("../src/agents/thread-answer.js");
    const { LONGEST_TURN_MS } = await import("../src/hootie/turn.js");
    const { getDb } = await import("../src/db/client.js");
    const a = await ThreadAnswer.open(place(null)); // never settled: the process "died"
    const old = new Date(Date.now() - LONGEST_TURN_MS - 60_000).toISOString().replace("T", " ").slice(0, 23);
    await getDb().run("UPDATE annotation_comments SET created_at = ? WHERE id = ?", [old, a.messageId]);
    const later = await post(alice, "a later post");
    // The first read settles it at "now", which a since-read holds back one ms: the next read gets it.
    const since = (s: string) => jsonRequest(app, "GET", `/nests/${nestId}/channels/general?since=${s}`, undefined, rita.apiKey).then((r) => r.data);
    const first = await since(await firstOf(later.data.thread.id));
    await sleep(5);
    const read = { messages: [...first.messages, ...(await since(first.next_since)).messages] };
    const got = read.messages.find((m: any) => m.id === a.messageId);
    expect(got, JSON.stringify(read.messages.map((m: any) => m.id))).toBeTruthy();
    expect(got.streaming).toBeUndefined();
  });
});
