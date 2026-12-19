/**
 * po-1887: when a private channel's nest changes owner (its owner left the
 * channel), the new owner takes a seat. A reader who holds no seat becomes
 * the owner only while the plan has room; on a full plan the move skips them.
 * firstWhoMayOwn already checks this through assertCanCreateNest (assertCanGrant).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

type U = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: U, alex: U, vic: U;
let fern: string;
const entitlement: Record<string, any> = { plan: "free", maxUsers: 100 };

const get = (u: U, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: U, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);
const seats = async () => (await (await import("../src/auth/seats.js")).countBilled()).users;

/** Alex makes a private channel with its own nest and adds Vic (a reader); returns the nest id. */
async function channelWithVic(name: string): Promise<string> {
  const r = await post(alex, `/nests/${fern}/channels`, { name, private: true, own_nest: true });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  expect((await post(alex, `/nests/${fern}/channels/${name}/members`, { member: vic.email, confirm_nest: true })).status).toBe(200);
  return r.data.channel.nest.id;
}

async function ownerOf(nestId: string): Promise<string> {
  const { getDb } = await import("../src/db/client.js");
  return ((await getDb().get("SELECT user_id FROM nests WHERE id = ?", [nestId])) as { user_id: string }).user_id;
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test", entitlement });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic Reader");
  await resetAuthRateLimit();
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  expect((await post(priya, `/nests/${fern}/collaborators`, { email: alex.email, permission: "write" })).status).toBeLessThan(300);
  expect((await post(priya, `/nests/${fern}/collaborators`, { email: vic.email, permission: "read" })).status).toBeLessThan(300);
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("po-1887: a chat nest's owner move respects the seat limit", () => {
  it("full plan: the owner leaves, the reader does not become owner, and no seat is taken", async () => {
    const nest = await channelWithVic("full");
    entitlement.maxUsers = await seats();
    try {
      const before = await seats();
      const left = await post(alex, `/nests/${fern}/channels/full/leave`);
      expect(left.status, JSON.stringify(left.data)).toBe(200);
      expect(await ownerOf(nest)).not.toBe(vic.userId);
      expect(await seats()).toBe(before);
    } finally {
      entitlement.maxUsers = 100;
    }
  });

  it("plan with room: the reader becomes owner and takes one seat", async () => {
    const nest = await channelWithVic("room");
    const before = await seats();
    entitlement.maxUsers = before + 1;
    try {
      const left = await post(alex, `/nests/${fern}/channels/room/leave`);
      expect(left.status, JSON.stringify(left.data)).toBe(200);
      expect(await ownerOf(nest)).toBe(vic.userId);
      expect(await seats()).toBe(before + 1);
    } finally {
      entitlement.maxUsers = 100;
    }
  });
});
