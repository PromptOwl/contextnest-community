/**
 * PO-1556 review fixes: the consent rules of a one-on-one's shared nest hold
 * under odd data and racing answers.
 *
 * R2. A thread whose start time cannot be read is not saved (fail closed):
 *     "started after the yes" must be proven, not assumed.
 * R3. The yes/no answer is one atomic step: two answers that race (a
 *     double-click, two tabs) leave exactly one outcome, the loser gets a
 *     409, and a losing yes leaves no nest behind.
 * R4. The asker must be able to make nests: the shared nest is theirs, so a
 *     person who cannot make one is told when they ask, not the other person
 *     with a confusing 403 when they say yes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User;
let fern: string;

const post = (u: User, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);
const cid = (id: string) => id.split("/").pop()!;

async function asSession(u: User, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: u.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const nestAction = (u: User, conv: string, body: Record<string, unknown>) => asSession(u, "POST", `/nests/${fern}/conversations/${cid(conv)}/nest`, body);

async function dmWith(a: User, b: User): Promise<string> {
  const c = await post(a, `/nests/${fern}/conversations`, { members: [b.email] });
  expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
  return c.data.conversation.id;
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  alex = (await registerUser(app, "alex@fernhill.test", "Alex")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  vic = (await registerUser(app, "vic@fernhill.test", "Vic")) as User;
  await resetAuthRateLimit();
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const u of [alex, dana, vic]) {
    const r = await post(priya, `/nests/${fern}/collaborators`, { email: u.email, permission: "write" });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1556 review: consent holds under odd data and races", () => {
  it("R2: a thread whose start time does not parse is not saved (fail closed)", async () => {
    const dm = await dmWith(alex, dana);
    expect((await nestAction(alex, dm, { action: "ask" })).status).toBe(200);
    expect((await nestAction(dana, dm, { action: "answer", yes: true })).status).toBe(200);
    const t = await post(alex, `/nests/${fern}/nodes/${enc(dm)}/annotations`, { body: "After the yes" });
    expect(t.status, JSON.stringify(t.data)).toBe(201);
    const threadId: string = t.data.thread?.id ?? t.data.id;

    const { getDb } = await import("../src/db/client.js");
    const { chatNestForContainer } = await import("../src/chat/chat-nests.js");
    const { assertDmThreadSavable } = await import("../src/chat/dm-nests.js");
    const link = (await chatNestForContainer(fern, dm))!;
    expect(link).toBeTruthy();
    await expect(assertDmThreadSavable(link, threadId)).resolves.toBeUndefined();

    await getDb().run("UPDATE annotation_comments SET created_at = ? WHERE thread_id = ?", ["not a time", threadId]);
    await expect(assertDmThreadSavable(link, threadId)).rejects.toThrow(/cannot tell when this thread started/);
  });

  it("R3: two answers that race → one wins, the other gets a 409, and a losing yes leaves no nest", async () => {
    const dm = await dmWith(alex, vic);
    expect((await nestAction(alex, dm, { action: "ask" })).status).toBe(200);
    const [yes, no] = await Promise.all([
      nestAction(vic, dm, { action: "answer", yes: true }),
      nestAction(vic, dm, { action: "answer", yes: false }),
    ]);
    const statuses = [yes.status, no.status].sort();
    expect(statuses, JSON.stringify([yes.data, no.data])).toEqual([200, 409]);
    const loser = yes.status === 409 ? yes : no;
    expect(String(loser.data.error)).toMatch(/already answered/);

    const state = await asSession(vic, "GET", `/nests/${fern}/conversations/${cid(dm)}/nest`);
    const { getDb } = await import("../src/db/client.js");
    const links = (await getDb().get("SELECT COUNT(*) AS n FROM container_nests WHERE parent_nest_id = ? AND container_id = ?", [fern, dm])) as {
      n: number;
    };
    if (yes.status === 200) {
      expect(state.data.status).toBe("on");
      expect(Number(links.n)).toBe(1);
    } else {
      expect(state.data.status).toBe("declined");
      expect(Number(links.n)).toBe(0);
    }
  });

  it("R3: the ask is answered between the read and the write → the yes is refused with a 409 and its new nest is removed", async () => {
    const dm = await dmWith(priya, dana);
    expect((await nestAction(priya, dm, { action: "ask" })).status).toBe(200);
    const { getDb } = await import("../src/db/client.js");
    const { dmNestTestHooks } = await import("../src/chat/dm-nests.js");
    const nestsBefore = Number(((await getDb().get("SELECT COUNT(*) AS n FROM nests")) as { n: number }).n);
    // A "no" from another tab lands after this yes read the ask, before it wrote.
    dmNestTestHooks.beforeAnswerWrite = async () => {
      await getDb().run(
        "UPDATE container_nest_consents SET status = 'declined', answered_by = ?, answered_at = ? WHERE parent_nest_id = ? AND container_id = ?",
        [dana.email, new Date().toISOString(), fern, dm],
      );
    };
    try {
      const yes = await nestAction(dana, dm, { action: "answer", yes: true });
      expect(yes.status, JSON.stringify(yes.data)).toBe(409);
      expect(String(yes.data.error)).toMatch(/already answered/);
    } finally {
      delete dmNestTestHooks.beforeAnswerWrite;
    }
    const state = await asSession(dana, "GET", `/nests/${fern}/conversations/${cid(dm)}/nest`);
    expect(state.data.status).toBe("declined");
    expect(state.data.nest).toBeNull();
    expect(Number(((await getDb().get("SELECT COUNT(*) AS n FROM nests")) as { n: number }).n)).toBe(nestsBefore);
    expect(await getDb().get("SELECT 1 AS x FROM container_nests WHERE parent_nest_id = ? AND container_id = ?", [fern, dm])).toBeFalsy();
  });

  it("R3: the yes fails to write → its new nest is removed and the ask stays open", async () => {
    const dm = await dmWith(priya, vic);
    expect((await nestAction(priya, dm, { action: "ask" })).status).toBe(200);
    const { getDb } = await import("../src/db/client.js");
    const { dmNestTestHooks } = await import("../src/chat/dm-nests.js");
    const nestsBefore = Number(((await getDb().get("SELECT COUNT(*) AS n FROM nests")) as { n: number }).n);
    dmNestTestHooks.beforeAnswerWrite = async () => {
      throw new Error("disk full");
    };
    try {
      expect((await nestAction(vic, dm, { action: "answer", yes: true })).status).toBe(500);
    } finally {
      delete dmNestTestHooks.beforeAnswerWrite;
    }
    expect(Number(((await getDb().get("SELECT COUNT(*) AS n FROM nests")) as { n: number }).n)).toBe(nestsBefore);
    expect(await getDb().get("SELECT 1 AS x FROM container_nests WHERE parent_nest_id = ? AND container_id = ?", [fern, dm])).toBeFalsy();
    expect((await asSession(vic, "GET", `/nests/${fern}/conversations/${cid(dm)}/nest`)).data.status).toBe("asked");
  });

  it("R5: two stops that race → one wins, the other gets a 409", async () => {
    const dm = await dmWith(priya, alex);
    expect((await nestAction(priya, dm, { action: "ask" })).status).toBe(200);
    expect((await nestAction(alex, dm, { action: "answer", yes: true })).status).toBe(200);
    const [a, b] = await Promise.all([nestAction(priya, dm, { action: "stop" }), nestAction(alex, dm, { action: "stop" })]);
    expect([a.status, b.status].sort(), JSON.stringify([a.data, b.data])).toEqual([200, 409]);
  });

  it("R7: both people ask at once → one ask stands, the other gets a 409, and the asker is not flipped", async () => {
    const dm = await dmWith(alex, priya);
    const [a, b] = await Promise.all([nestAction(alex, dm, { action: "ask" }), nestAction(priya, dm, { action: "ask" })]);
    expect([a.status, b.status].sort(), JSON.stringify([a.data, b.data])).toEqual([200, 409]);
    const winner = a.status === 200 ? alex : priya;
    const state = await asSession(winner, "GET", `/nests/${fern}/conversations/${cid(dm)}/nest`);
    expect(state.data).toMatchObject({ status: "asked", asked_by: winner.email, waiting_on_you: false });
  });

  it("R4: a person who cannot make nests is told when they ask, not the other person when they say yes", async () => {
    const dm = await dmWith(dana, vic);
    const before = process.env.NEST_CREATION;
    process.env.NEST_CREATION = "admins";
    try {
      const r = await nestAction(dana, dm, { action: "ask" });
      expect(r.status, JSON.stringify(r.data)).toBe(403);
      expect(String(r.data.error)).toMatch(/shared nest is a new nest of yours, and you cannot make one/);
      const state = await asSession(vic, "GET", `/nests/${fern}/conversations/${cid(dm)}/nest`);
      expect(state.data.status).toBe("none");
      expect(state.data.waiting_on_you).toBe(false);
    } finally {
      if (before === undefined) delete process.env.NEST_CREATION;
      else process.env.NEST_CREATION = before;
    }
  });
});
