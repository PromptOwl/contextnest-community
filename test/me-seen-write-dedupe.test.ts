/**
 * PR #818 review: POST /me/seen writes a session's last_active_at at most
 * once per 30 s, so a burst of pings (focus, visibility, timer, more tabs)
 * costs one write. The email gate reads it in minutes.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, resetAuthRateLimit } from "./helpers.js";
import { defaultEnv, clearEnv, signIn, dbGet, db } from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let userId = "";
let cookie = "";

const seen = () => app.request("/me/seen", { method: "POST", headers: { Cookie: cookie } });
const stamp = async () =>
  (await dbGet("SELECT last_active_at FROM sessions WHERE user_id = ? AND last_active_at IS NOT NULL", [userId]))?.last_active_at ?? null;

beforeAll(async () => {
  clearEnv();
  defaultEnv();
  env = setupTestEnv();
  app = await createTestApp("key");
  userId = (await registerUser(app, "seen@dedupe.test", "Seen")).userId;
  await resetAuthRateLimit();
  cookie = await signIn(app, "seen@dedupe.test");
}, 240_000);

afterAll(async () => {
  clearEnv();
  await env.cleanup();
});

describe("POST /me/seen write dedupe", () => {
  it("a second ping within 30 s leaves last_active_at as the first ping set it", async () => {
    expect((await seen()).status).toBeLessThan(300);
    const first = await stamp();
    expect(first).not.toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect((await seen()).status).toBeLessThan(300);
    expect(await stamp()).toBe(first);
  });

  it("a ping after a stamp older than 30 s writes a new last_active_at", async () => {
    const old = new Date(Date.now() - 60_000).toISOString();
    await (await db()).run("UPDATE sessions SET last_active_at = ? WHERE user_id = ? AND last_active_at IS NOT NULL", [old, userId]);
    expect((await seen()).status).toBeLessThan(300);
    const now = await stamp();
    expect(now).not.toBe(old);
    expect(Date.parse(now)).toBeGreaterThan(Date.parse(old));
  });
});
