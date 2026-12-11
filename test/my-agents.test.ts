/** One chat 8 (PO-1539): GET /me/chat/agents. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any, misha: any, ed: any, sal: any, nest: string;
const post = (u: any, channel: string, body: string, agent?: string, thread?: string) =>
  jsonRequest(app, "POST", `/nests/${nest}/nodes/nodes/channels/${channel}/annotations${thread ? `/${thread}/comments` : ""}`, { body, ...(agent ? { client: { agent } } : {}) }, u.apiKey);
const mine = async (u: any) => {
  (await import("../src/chat/my-agents.js"))._resetMyAgentsCache();
  return (await jsonRequest(app, "GET", "/me/chat/agents", undefined, u.apiKey)).data;
};

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key");
  misha = await registerUser(app, "misha-a@acme.com");
  ed = await registerUser(app, "ed-a@acme.com");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal-a@acme.com");
  nest = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, misha.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: ed.email, permission: "write" }, misha.apiKey);
  for (const name of ["general", "leads"]) await jsonRequest(app, "POST", `/nests/${nest}/channels`, { name }, misha.apiKey);
  await jsonRequest(app, "POST", `/nests/${nest}/channels/leads/private`, { private: true }, misha.apiKey);
});
afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  return env.cleanup();
});

describe("my agents", () => {
  it("EX-1 lists the agents that wrote under my login, with the nest", async () => {
    const r = await post(misha, "general", "Tiers conflict", "grok");
    expect(r.status).toBeLessThan(300);
    const m = await mine(misha);
    expect(m.agents.map((a: any) => a.handle)).toContain("grok");
    expect(m.threads).toHaveLength(1);
    expect(m.threads[0]).toMatchObject({ nest_name: "Fernhill", channel: "general", kind: "channel", answered: false });
  });
  it("EX-3 a reply by someone else marks the thread answered", async () => {
    const t = (await mine(misha)).threads[0].thread_id;
    const r = await post(ed, "general", "Use Priya", undefined, t);
    expect(r.status).toBeLessThan(300);
    expect((await mine(misha)).threads[0].answered).toBe(true);
  });
  it("my own typed reply is not an answer", async () => {
    const t = (await mine(misha)).threads[0].thread_id;
    expect((await post(misha, "general", "Thanks", undefined, t)).status).toBeLessThan(300);
    expect((await mine(misha)).threads[0].answered).toBe(false);
  });
  it("EX-14 an agent name someone else declares is theirs, not mine", async () => {
    await post(ed, "general", "from Ed's grok", "grok");
    expect((await mine(misha)).threads).toHaveLength(1);
    expect((await mine(ed)).threads[0].excerpt).toBe("from Ed's grok");
  });
  it("EX-12 nobody else sees my agents", async () => {
    // My agents are mine; the Agents room beside them (PO-1655) shows agent threads by what each reader can read.
    const s = await mine(sal);
    expect(JSON.stringify({ agents: s.agents, threads: s.threads })).toBe(JSON.stringify({ agents: [], threads: [] }));
    const e = await mine(ed);
    expect(JSON.stringify({ agents: e.agents, threads: e.threads })).not.toContain("Tiers conflict");
    // The room is by readability, not ownership: Ed reads #general, so he may watch an agent's thread there.
    expect(e.room.threads.every((t: any) => t.channel === "general")).toBe(true);
  });
  it("EX-13 a private channel or a nest I lost takes its rows with it", async () => {
    const add = await jsonRequest(app, "POST", `/nests/${nest}/channels/leads/members`, { member: ed.email }, misha.apiKey);
    expect(add.status).toBeLessThan(300);
    await post(ed, "leads", "secret from Ed's claude", "claude");
    expect(JSON.stringify(await mine(ed))).toContain("secret from Ed's claude");
    await jsonRequest(app, "POST", `/nests/${nest}/channels/leads/leave`, {}, ed.apiKey);
    expect(JSON.stringify(await mine(ed))).not.toContain("secret");
    const people = (await jsonRequest(app, "GET", `/nests/${nest}/collaborators`, undefined, misha.apiKey)).data;
    const row = (people.collaborators ?? people).find((c: any) => c.email === ed.email || c.user_email === ed.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nest}/collaborators/${row.id}`, undefined, misha.apiKey)).status).toBeLessThan(300);
    const left = await mine(ed);
    const still = await jsonRequest(app, "GET", `/nests/${nest}/channels`, undefined, ed.apiKey);
    expect(still.status).toBeGreaterThanOrEqual(400);
    expect(left).toEqual({ agents: [], threads: [], room: { rooms: [], threads: [], runs: [], health: [] } });
  });
  it("EX-1 a document comment by my agent is listed as one", async () => {
    const doc = (await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title: "Event", content: "x" }, misha.apiKey)).data.node.id;
    await jsonRequest(app, "POST", `/nests/${nest}/nodes/${doc}/annotations`, { body: "owner?", client: { agent: "claude" } }, misha.apiKey);
    expect((await mine(misha)).threads.find((t: any) => t.node_id === doc)).toMatchObject({ kind: "document", channel: null });
  });
  it("is empty while team chat is off", async () => {
    process.env.TEAM_CHAT_ENABLED = "false";
    const off = await jsonRequest(app, "GET", "/me/chat/agents", undefined, misha.apiKey);
    process.env.TEAM_CHAT_ENABLED = "true";
    expect(off.status).toBe(404);
  });
});
