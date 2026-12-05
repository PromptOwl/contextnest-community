/**
 * PO-1555 follow-up: a private channel's own nest is part of its channel, not
 * a nest of its own in lists. Found recording product videos:
 *  - Getting started (onboarding) picked the newest nest the person owns, and
 *    the channel creator owns the channel's nest, so it pointed at #leads'
 *    nest instead of Fernhill.
 *  - The nest list showed the channel nest as one more top-level nest, with
 *    nothing saying which channel it belongs to; Chat listed it as a nest
 *    group with no channels; My agents named it with no channel.
 * The nest is still readable by its members (PO-1555 access is unchanged).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User;
let fern: string;
let leads: string;

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  expect((await post(priya, `/nests/${fern}/collaborators`, { email: alex.email, permission: "write" })).status).toBeLessThan(300);
  expect((await post(priya, `/nests/${fern}/channels`, { name: "launch", purpose: "Launch" })).status).toBe(201);
  // Made AFTER Fernhill, so it is Priya's newest owned nest.
  const r = await post(priya, `/nests/${fern}/channels`, { name: "leads", purpose: "Leads", private: true, own_nest: true });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const inv = await post(priya, `/nests/${fern}/channels/leads/members`, { member: alex.email, confirm_nest: true });
  expect(inv.status, JSON.stringify(inv.data)).toBeLessThan(300);
  const mine = (await get(priya, "/nests")).data.nests as Array<{ id: string; name: string }>;
  leads = mine.find((n) => n.id !== fern)!.id;
  expect(leads).toBeTruthy();
}, 60_000);

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1555 follow-up: a channel's own nest in lists", () => {
  it("Getting started points the channel creator at Fernhill, not #leads' nest", async () => {
    // Nests are stamped to the second; put Fernhill clearly first so the
    // channel nest is unambiguously Priya's newest owned nest.
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE nests SET created_at = ? WHERE id = ?", ["2020-01-01 00:00:00", fern]);
    const { status, data } = await get(priya, "/onboarding");
    expect(status).toBe(200);
    expect(data.nest?.id).toBe(fern);
  });

  it("Getting started never offers a channel nest even when it is the only nest the person owns", async () => {
    // Alex makes a private channel with its own nest: the only nest he owns.
    const r = await post(alex, `/nests/${fern}/channels`, { name: "alex-room", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const { data } = await get(alex, "/onboarding");
    expect(data.nest).toBeNull();
  });

  it("the nest list says which channel and nest the channel nest belongs to; other nests say nothing", async () => {
    for (const u of [priya, alex]) {
      const nests = (await get(u, "/nests")).data.nests as Array<{ id: string; channel_of?: unknown }>;
      const row = nests.find((n) => n.id === leads);
      expect(row, u.email).toBeTruthy();
      expect(row!.channel_of).toEqual({ nest_id: fern, nest_name: "Fernhill", channel: "leads" });
      expect(nests.find((n) => n.id === fern)!.channel_of ?? null).toBeNull();
    }
  });

  it("follow-up 2026-12-05: the channel nest's description names its private channel without #", async () => {
    const nests = (await get(priya, "/nests")).data.nests as Array<{ id: string; description: string | null }>;
    const d = nests.find((n) => n.id === leads)!.description ?? "";
    expect(d).toContain("the leads channel");
    expect(d).not.toContain("#leads");
  });

  it("Chat lists Fernhill's channels and no group for the channel nest", async () => {
    const { status, data } = await get(alex, "/me/chat/unread");
    expect(status).toBe(200);
    const ids = (data.nests as Array<{ nest_id: string }>).map((n) => n.nest_id);
    expect(ids).toContain(fern);
    expect(ids).not.toContain(leads);
  });
});
