/**
 * PO-1639: a private channel is named with its lock, never "#".
 *
 * The one-chat summary (Home, /chat) and mention rows (Mentions, My Work) must
 * say whether a channel is private, so the UI can draw the lock the nest's own
 * channel list draws. A person outside the private channel still never sees it
 * listed (EX-P4, denied).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string; cookie: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner
let dana: User; // writer, in leadership
let vic: User; // reader, not in leadership
let nestId: string;
const enc = (id: string) => encodeURIComponent(id);

beforeAll(async () => {
  env = setupTestEnv();
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Shah");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Ortiz");
  vic = await registerUser(app, "vic@fernhill.test", "Vic Viewer");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill Operations" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [[dana, "write"], [vic, "read"]] as const) {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey)).status).toBeLessThan(300);
  }
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general" }, priya.apiKey)).status).toBeLessThan(300);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leadership", private: true }, priya.apiKey)).status).toBeLessThan(300);
  const add = await jsonRequest(app, "POST", `/nests/${nestId}/channels/leadership/members`, { member: dana.email }, priya.apiKey);
  expect(add.status, JSON.stringify(add.data)).toBe(200);
  for (const ch of ["general", "leadership"]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(`nodes/channels/${ch}`)}/annotations`, { body: `@priya@fernhill.test news in ${ch}` }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
  }
});

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("PO-1639 the one-chat summary says which channels are private", () => {
  it("EX-P1 a member gets leadership with private: true and general with private: false", async () => {
    const u = await jsonRequest(app, "GET", "/me/chat/unread", undefined, priya.apiKey);
    expect(u.status).toBe(200);
    const nest = u.data.nests.find((n: { nest_id: string }) => n.nest_id === nestId);
    const byName = Object.fromEntries(nest.channels.map((c: { name: string; private: boolean }) => [c.name, c.private]));
    expect(byName).toEqual({ general: false, leadership: true });
  });

  it("EX-P4 (denied) a reader outside leadership is not told it exists", async () => {
    const u = await jsonRequest(app, "GET", "/me/chat/unread", undefined, vic.apiKey);
    const nest = u.data.nests.find((n: { nest_id: string }) => n.nest_id === nestId);
    expect(nest.channels.map((c: { name: string }) => c.name)).toEqual(["general"]);
    expect(JSON.stringify(u.data)).not.toContain("leadership");
  });
});

describe("PO-1639 mention rows say when the channel is private", () => {
  it("EX-P2 a mention in leadership carries channel_private: true; one in general false", async () => {
    const w = await jsonRequest(app, "GET", "/me/work", undefined, priya.apiKey);
    expect(w.status).toBe(200);
    const rows = (w.data.mentions as Array<{ channel: string | null; channel_private?: boolean }>).filter((m) => m.channel);
    const byName = Object.fromEntries(rows.map((m) => [m.channel, m.channel_private]));
    expect(byName).toEqual({ general: false, leadership: true });
  });
});
