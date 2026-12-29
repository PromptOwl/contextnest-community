/**
 * PO-2025: a session's `last_seen_at` is written at most once in 5 minutes.
 *
 * Every signed-in request wrote the session row. "Last active" on Teammates
 * needs minutes, not every request, so a recent value is left as it is.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;

/** UTC `YYYY-MM-DD HH:MM:SS`, `minutes` ago: the shape the column stores. */
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().slice(0, 19).replace("T", " ");

const asDate = (v: unknown) => {
  const s = v instanceof Date ? v.toISOString() : String(v);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(" ", "T") : `${s.replace(" ", "T")}Z`);
};

/** A signed-in person whose one session was last seen `minutes` ago. */
async function personSeen(email: string, minutes: number) {
  const user = await registerUser(app, email);
  const { getDb } = await import("../src/db/client.js");
  const db = getDb();
  const stamp = minutesAgo(minutes);
  await db.run("UPDATE sessions SET last_seen_at = ? WHERE user_id = ?", [stamp, user.userId]);
  const lastSeen = async () =>
    ((await db.get("SELECT last_seen_at FROM sessions WHERE user_id = ?", [user.userId])) as { last_seen_at: unknown })
      .last_seen_at;
  expect(asDate(await lastSeen()).getTime()).toBe(asDate(stamp).getTime());
  return { user, stamp, lastSeen };
}

/** A signed-in request: the caller's own key list, authenticated by the session cookie. */
async function signedInRequest(cookie: string) {
  const res = await app.request("/auth/keys", { headers: { Cookie: cookie } });
  return { status: res.status, data: await res.json() };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
});

afterAll(() => env.cleanup());

describe("PO-2025 session last_seen_at is written at most once in 5 minutes", () => {
  it("EX-5 a session seen less than 5 minutes ago is not written", async () => {
    // Given a session with last_seen_at 2 minutes old
    const { user, stamp, lastSeen } = await personSeen("recent@seen.test", 2);
    // When the person sends a request
    const res = await signedInRequest(user.cookie);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data.keys), JSON.stringify(res.data)).toBe(true);
    // Then last_seen_at does not change
    expect(asDate(await lastSeen()).getTime()).toBe(asDate(stamp).getTime());
  });

  it("EX-6 a session seen more than 5 minutes ago is written with now", async () => {
    // Given a session with last_seen_at 10 minutes old
    const { user, lastSeen } = await personSeen("stale@seen.test", 10);
    // When the person sends a request
    const res = await signedInRequest(user.cookie);
    expect(res.status).toBe(200);
    // Then last_seen_at changes to now
    const age = Date.now() - asDate(await lastSeen()).getTime();
    expect(age).toBeLessThan(60_000);
    expect(age).toBeGreaterThan(-60_000);
  });

  it("EX-6b EX-6 a last_seen_at in the future is rewritten with now", async () => {
    // Given a session with last_seen_at in the future
    const user = await registerUser(app, "future@seen.test");
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    await db.run("UPDATE sessions SET last_seen_at = ? WHERE user_id = ?", ["2099-01-01 00:00:00", user.userId]);
    // When the person sends a request
    const res = await signedInRequest(user.cookie);
    expect(res.status).toBe(200);
    // Then last_seen_at changes to now
    const row = (await db.get("SELECT last_seen_at FROM sessions WHERE user_id = ?", [user.userId])) as { last_seen_at: unknown };
    const age = Date.now() - asDate(row.last_seen_at).getTime();
    expect(age).toBeLessThan(60_000);
    expect(age).toBeGreaterThan(-60_000);
  });
});
