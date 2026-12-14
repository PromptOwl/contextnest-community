/**
 * PO-1853 (epic: no friction, a new nest works at once and nobody is stuck).
 * The server half of the approved examples: #general at birth (EX-1 to EX-5),
 * adding someone not in the nest from where you are (EX-9), a team from the
 * nest's people (EX-10) and the invite as a notice, not a gate (EX-12).
 * Each test is named by the example it proves; REST and MCP side by side.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser as register, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const registerUser = async (a: any, email: string, name: string) => {
  await resetAuthRateLimit();
  return register(a, email, name);
};

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, vic: User, wes: User, ed: User, tom: User;
let juniper: string;

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);
const del = (u: User, path: string) => jsonRequest(app, "DELETE", path, undefined, u.apiKey);

async function rpc(u: User, path: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json() : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return { text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""), isError: body?.result?.isError === true, data: body?.result?.structuredContent };
}

const channels = async (u: User, nest = juniper) => {
  const r = await get(u, `/nests/${nest}/channels`);
  return { status: r.status, list: (r.data?.channels ?? []) as Array<{ name: string; member?: boolean; private?: boolean; can_post?: boolean }> };
};
const general = async (u: User, nest = juniper) => (await channels(u, nest)).list.find((c) => c.name === "general");
const members = async (nest = juniper) => ((await get(priya, `/nests/${nest}/channels/general/members`)).data.members as Array<{ email?: string }>).map((m) => m.email);
const addCollab = (email: string, permission = "read", nest = juniper) => post(priya, `/nests/${nest}/collaborators`, { email, permission });
const collabId = async (email: string, nest = juniper) =>
  ((await get(priya, `/nests/${nest}/collaborators`)).data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email === email)!.id;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  process.env.GENERAL_CHANNEL = "true";
  app = await createTestApp("key", { superAdmins: ["priya@juniper.test"] });
  priya = await registerUser(app, "priya@juniper.test", "Priya");
  vic = await registerUser(app, "vic@juniper.test", "Vic");
  wes = await registerUser(app, "wes@juniper.test", "Wes");
  ed = await registerUser(app, "ed@juniper.test", "Ed");
  tom = await registerUser(app, "tom@acme.test", "Tom");
  const r = await post(priya, "/nests", { name: "Juniper" });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  juniper = r.data.nest.id;
}, 120_000);

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  delete process.env.GENERAL_CHANNEL;
  await env.cleanup();
});

describe("PO-1853 #general at birth", () => {
  it("PO-1853 EX-1: Priya creates Juniper (REST); #general exists, she is in it, she can post", async () => {
    const g = await general(priya);
    expect(g).toMatchObject({ name: "general", member: true, private: false, can_post: true });
    expect(await members()).toEqual([priya.email]);
    const posted = await post(priya, `/nests/${juniper}/nodes/${encodeURIComponent("nodes/channels/general")}/annotations`, { body: "Hello" });
    expect(posted.status, JSON.stringify(posted.data)).toBe(201);
  });

  it("PO-1853 EX-1: a nest made over MCP (nest_create) has #general too", async () => {
    const r = await rpc(priya, "/mcp", "nest_create", { name: "Juniper MCP" });
    expect(r.text).toMatch(/Created nest/);
    const id = /id: ([0-9a-f-]{36})/.exec(r.text)![1];
    expect(await general(priya, id)).toMatchObject({ name: "general", member: true });
  });

  it("PO-1853 EX-1: #general is chat, not a document: a new nest still counts 0 documents", async () => {
    const r = await post(priya, "/nests", { name: "Empty one" });
    const listed = ((await get(priya, "/nests")).data.nests as Array<{ id: string; document_count: number }>).find((n) => n.id === r.data.nest.id)!;
    expect(listed.document_count).toBe(0);
  });

  it("PO-1853 EX-2: Vic added as a reader is in #general and can read it; posting follows can_post", async () => {
    expect((await addCollab(vic.email, "read")).status).toBeLessThan(300);
    const g = await general(vic);
    expect(g).toMatchObject({ name: "general", member: true });
    expect((await get(vic, `/nests/${juniper}/channels/general`)).status).toBe(200);
    const posted = await post(vic, `/nests/${juniper}/nodes/${encodeURIComponent("nodes/channels/general")}/annotations`, { body: "Hi from Vic" });
    expect(posted.status === 201, JSON.stringify(posted.data)).toBe(g!.can_post === true);
    expect(await members()).toContain(vic.email);
  });

  it("PO-1853 EX-2: someone in through a team shared onto the nest is in #general too", async () => {
    const team = (await post(priya, "/teams", { name: "Ops" })).data.team;
    expect((await post(priya, `/teams/${team.id}/members`, { email: wes.email, role: "viewer" })).status).toBeLessThan(300);
    expect((await post(priya, `/nests/${juniper}/teams`, { team_id: team.id })).status).toBe(201);
    expect(await general(wes)).toMatchObject({ member: true });
    // A person added to that team later joins as well.
    expect((await post(priya, `/teams/${team.id}/members`, { email: ed.email, role: "viewer" })).status).toBeLessThan(300);
    expect(await general(ed)).toMatchObject({ member: true });
  });

  it("PO-1853 EX-3: Vic removed from Juniper: #general is gone for him (404, like a made-up id)", async () => {
    expect((await del(priya, `/nests/${juniper}/collaborators/${await collabId(vic.email)}`)).status).toBe(200);
    expect((await channels(vic)).status).toBe(404);
    expect((await get(vic, `/nests/${juniper}/channels/general`)).status).toBe(404);
    expect(await members()).not.toContain(vic.email);
  });

  it("PO-1853 EX-5: a chat nest (a private channel's own nest) and Hootie's system nest get no #general", async () => {
    const own = await post(priya, `/nests/${juniper}/channels`, { name: "leads", private: true, own_nest: true });
    expect(own.status, JSON.stringify(own.data)).toBe(201);
    const chatNest = own.data.channel.nest.id as string;
    expect((await channels(priya, chatNest)).list.map((c) => c.name)).not.toContain("general");

    process.env.HOOTIE_ENABLED = "true";
    try {
      const sys = await import("../src/hootie/system-nest.js");
      sys._resetSystemNest();
      const id = await sys.ensureSystemNest(priya.userId);
      const { readChannelDoc } = await import("../src/channels/channel-node.js");
      expect(await readChannelDoc(id, "nodes/channels/general")).toBeNull();
    } finally {
      delete process.env.HOOTIE_ENABLED;
    }
  });
});

describe("PO-1853 EX-4: migration 122 gives existing nests one #general", () => {
  it("PO-1853 EX-4: a nest made before the change gets #general with every member; running it again adds nothing", async () => {
    process.env.GENERAL_CHANNEL = "false";
    let old: string;
    try {
      old = (await post(priya, "/nests", { name: "Old nest" })).data.nest.id;
      expect((await addCollab(wes.email, "write", old)).status).toBeLessThan(300);
    } finally {
      process.env.GENERAL_CHANNEL = "true";
    }
    expect(await general(priya, old)).toBeUndefined();

    const { migrateGeneralChannels, ensureGeneral, GENERAL_MIGRATION } = await import("../src/channels/general.js");
    const { getDb } = await import("../src/db/client.js");
    expect(await migrateGeneralChannels()).toBeGreaterThan(0);
    expect(await general(priya, old)).toMatchObject({ member: true, private: false });
    expect((await members(old)).sort()).toEqual([priya.email, wes.email].sort());
    expect(await getDb().get("SELECT id FROM schema_migrations WHERE id = ?", [GENERAL_MIGRATION])).toBeTruthy();

    // Again: recorded, so nothing runs; and the step itself adds nothing.
    expect(await migrateGeneralChannels()).toBe(0);
    await ensureGeneral(old);
    expect((await channels(priya, old)).list.filter((c) => c.name === "general")).toHaveLength(1);
    expect((await members(old)).sort()).toEqual([priya.email, wes.email].sort());
  });

  it("W-11: a rerun that makes nothing reports 0, not the nests it looked at", async () => {
    const { migrateGeneralChannels, GENERAL_MIGRATION } = await import("../src/channels/general.js");
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("DELETE FROM schema_migrations WHERE id = ?", [GENERAL_MIGRATION]);
    expect(await migrateGeneralChannels()).toBe(0);
    expect(await getDb().get("SELECT id FROM schema_migrations WHERE id = ?", [GENERAL_MIGRATION])).toBeTruthy();
  });
});

describe("W-2: #general is chat, never a document change", () => {
  it("W-2: Home's 'Changed since your last visit' does not list #general for a member", async () => {
    process.env.EXPERIMENTAL_DOC_STREAM = "true";
    try {
      const since = new Date(Date.now() - 60_000).toISOString();
      const nest = (await post(priya, "/nests", { name: "Briefed" })).data.nest.id as string;
      expect((await addCollab(ed.email, "read", nest)).status).toBeLessThan(300);
      const { buildBriefing } = await import("../src/hootie/briefing.js");
      const b = await buildBriefing({ userId: ed.userId, email: ed.email, since, onlyNestId: nest });
      expect(b.changed.map((l) => l.node_id)).not.toContain("nodes/channels/general");
      expect(b.changed_total).toBe(0);
    } finally {
      delete process.env.EXPERIMENTAL_DOC_STREAM;
    }
  });
});

describe("PO-1853 EX-9: add someone who is not in the nest, from where you are", () => {
  it("PO-1853 EX-9: a channel's members list offers 'add Sal to the nest' (REST 409 not_in_nest), then the ordinary nest share and the invite land her in both", async () => {
    const sal = "sal@outside.test";
    const r = await post(priya, `/nests/${juniper}/channels/general/members`, { member: sal });
    expect(r.status).toBe(409);
    expect(r.data.code).toBe("not_in_nest");
    expect(r.data.nest_level).toBe("read");
    expect(r.data.needs_access).toEqual([expect.objectContaining({ email: sal, in_nest: false, can_add: ["nest"] })]);
    // The one add-to-the-nest step: the nest share every surface already uses.
    expect((await addCollab(sal, "read")).status).toBeLessThan(300);
    const again = await post(priya, `/nests/${juniper}/channels/general/members`, { member: sal });
    expect(again.status, JSON.stringify(again.data)).toBe(200);
    expect(await members()).toContain(sal);
  });

  it("PO-1853 EX-9: over MCP the invite says how to add them (context_share_nest), and grants nothing", async () => {
    const r = await rpc(priya, `/nests/${juniper}/mcp`, "context_channel_members", { action: "invite", channel: "general", member: "newbie@outside.test" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/isn't in this nest/);
    expect(r.text).toMatch(/context_share_nest/);
    expect(await members()).not.toContain("newbie@outside.test");
  });

  it("PO-1853 EX-9: an @mention of a typed address outside the nest offers the add, whether or not the account exists", async () => {
    const node = encodeURIComponent("nodes/channels/general");
    for (const who of [tom.email, "nobody-yet@acme.test"]) {
      const r = await post(priya, `/nests/${juniper}/nodes/${node}/annotations`, { body: `@${who} can you look?` });
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      expect(r.data.needs_access).toEqual([expect.objectContaining({ email: who, in_nest: false, can_add: ["nest"] })]);
    }
  });

  it("PO-1853 EX-9: a reader is offered only Ask an owner (nothing they cannot do)", async () => {
    expect((await addCollab(vic.email, "read")).status).toBeLessThan(300);
    const r = await post(vic, `/nests/${juniper}/channels/general/members`, { member: "zed@outside.test" });
    expect(r.status).toBe(409);
    expect(r.data.needs_access[0].can_add).toEqual([]);
  });
});

describe("PO-1853 EX-10: a team from the nest's people", () => {
  it("PO-1853 EX-10: Priya makes a team from people in Juniper in one call (REST); each keeps their nest role; nothing retyped", async () => {
    const before = (await get(priya, `/nests/${juniper}/settings`)).data;
    const r = await post(priya, `/nests/${juniper}/teams`, { name: "Core", members: [vic.email, "sal@outside.test"] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.team.name).toBe("Core");
    expect(r.data.team.members.map((m: { email: string; role: string }) => [m.email, m.role]).sort()).toEqual([
      ["sal@outside.test", "viewer"],
      [vic.email, "viewer"],
    ]);
    expect(r.data.teams.map((t: { teamName: string }) => t.teamName)).toContain("Core");
    // Nobody gained access, so review is not switched on by the share.
    const after = (await get(priya, `/nests/${juniper}/settings`)).data;
    expect(after?.stewardship_enabled ?? null).toBe(before?.stewardship_enabled ?? null);
  });

  it("PO-1853 EX-10: someone not in the nest is refused and no team is made; MCP create does the same as REST", async () => {
    const bad = await post(priya, `/nests/${juniper}/teams`, { name: "Outsiders", members: ["stranger@else.test"] });
    expect(bad.status).toBe(400);
    expect(((await get(priya, "/teams")).data.teams as Array<{ name: string }>).map((t) => t.name)).not.toContain("Outsiders");
    const m = await rpc(priya, `/nests/${juniper}/mcp`, "context_nest_teams", { action: "create", name: "Readers", members: [vic.email] });
    expect(m.isError, m.text).toBe(false);
    expect(m.text).toMatch(/Made the team "Readers"/);
  });

  it("W-4: a team of people who already hold their role asks no billing confirm (REST and MCP)", async () => {
    const nest = (await post(priya, "/nests", { name: "Seats" })).data.nest.id as string;
    expect((await addCollab(wes.email, "write", nest)).status).toBeLessThan(300);
    expect((await addCollab(ed.email, "read", nest)).status).toBeLessThan(300);
    // No X-Confirm-Billing: nobody's billed role rises, so nothing to confirm.
    const res = await app.request(`/nests/${nest}/teams`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${priya.apiKey}` },
      body: JSON.stringify({ name: "Writers", members: [wes.email, ed.email] }),
    });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(body.team.members.map((m: { email: string; role: string }) => [m.email, m.role]).sort()).toEqual([
      [ed.email, "viewer"],
      [wes.email, "editor"],
    ]);
    const m = await rpc(priya, `/nests/${nest}/mcp`, "context_nest_teams", { action: "create", name: "Writers 2", members: [wes.email] });
    expect(m.isError, m.text).toBe(false);
  });
});

describe("PO-1853 EX-12: an invite is a notice, not a gate", () => {
  it("PO-1853 EX-12: the person added sees 'Priya added you to Juniper' and the nest is already in their list", async () => {
    const zoe = await registerUser(app, "zoe@juniper.test", "Zoe");
    expect((await addCollab(zoe.email, "read")).status).toBeLessThan(300);
    const nests = (await get(zoe, "/nests")).data.nests as Array<{ id: string }>;
    expect(nests.map((n) => n.id)).toContain(juniper);
    const inbox = (await get(zoe, "/me/notifications")).data.notifications as Array<{ kind: string; message: string }>;
    expect(inbox.find((n) => n.kind === "nest_invite")?.message).toMatch(/^Priya added you to "Juniper"/);
  });
});
