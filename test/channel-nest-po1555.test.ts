/**
 * PO-1555 (cold start 7): a private channel gets a nest that matches its people.
 *
 * Test data is the ticket's: the Fernhill nest, Priya (owner), Alex (editor),
 * Dana (editor), Vic (viewer), Sal (no access), a server admin, the channel
 * #leads (private, with its own nest). Each `it` carries the example id it
 * covers (EX-1 … EX-12).
 *
 * The rule under test: the nest's readers are exactly the channel's members,
 * and access follows the channel at once on every surface (REST with a key,
 * MCP, a direct document link). A member is added through the channel only.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const SUPER = "sully.super@fernhill.test";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User, sal: User, sup: User;
let fern: string; // the Fernhill nest
let leads: string; // the #leads channel's own nest

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);

async function rpc(path: string, method: string, params: Record<string, unknown>, apiKey: string) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return { status: res.status, body: await res.json() };
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, body: line ? JSON.parse(line.slice("data: ".length)) : { raw: text } };
}
async function tool(u: User, nest: string, name: string, args: Record<string, unknown>) {
  const { status, body } = await rpc(`/nests/${nest}/mcp`, "tools/call", { name, arguments: args }, u.apiKey);
  return {
    status,
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error || status >= 400,
  };
}

/** Every way a person reads the nest: the nest, the document list, a
 *  document by link (when `doc` is given) and MCP. All must agree. An
 *  archived nest does not exist for agents (app.ts), so `archived` skips MCP. */
async function canRead(u: User, nest = leads, doc: string | null = "nodes/salary-bands", opts: { archived?: boolean } = {}): Promise<boolean> {
  const mcp = opts.archived ? null : await tool(u, nest, doc ? "context_get" : "context_list", doc ? { id: doc } : {});
  const results = [
    (await get(u, `/nests/${nest}`)).status === 200,
    (await get(u, `/nests/${nest}/nodes`)).status === 200,
    ...(doc ? [(await get(u, `/nests/${nest}/nodes/${doc}`)).status === 200] : []),
    ...(mcp ? [!mcp.isError] : []),
  ];
  expect(new Set(results).size, `surfaces disagree for ${u.email}: ${results} (MCP: ${mcp?.text.slice(0, 200)})`).toBe(1);
  return results[0];
}

async function nestCollaborators(nest = leads): Promise<string[]> {
  const r = await get(priya, `/nests/${nest}/collaborators`);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return (r.data.collaborators as Array<{ email: string }>).map((c) => c.email.toLowerCase()).sort();
}

async function invite(by: User, channel: string, who: User, confirm = true) {
  return post(by, `/nests/${fern}/channels/${channel}/members`, { member: who.email, ...(confirm ? { confirm_nest: true } : {}) });
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: [SUPER] });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana Editor");
  vic = await registerUser(app, "vic@fernhill.test", "Vic Viewer");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal@fernhill.test", "Sal Outsider");
  sup = await registerUser(app, SUPER, "Sully Super");
  await resetAuthRateLimit();

  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const [u, permission] of [
    [alex, "write"],
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await post(priya, `/nests/${fern}/collaborators`, { email: u.email, permission });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  expect((await post(priya, `/nests/${fern}/channels`, { name: "launch", purpose: "Launch" })).status).toBe(201);
  expect((await post(priya, `/nests/${fern}/nodes`, { title: "Service Line", content: "# Service Line" })).status).toBe(201);
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

afterEach(async () => {
  const { chatNestTestHooks } = await import("../src/chat/chat-nests.js");
  chatNestTestHooks.failSyncAfterRemovals = false;
});

describe("PO-1555: a private channel gets a nest that matches its people", () => {
  it("EX-1: Priya makes #leads private with a nest and adds Alex → a nest named leads with exactly Priya and Alex; Priya owns it", async () => {
    const r = await post(priya, `/nests/${fern}/channels`, { name: "leads", purpose: "Leads", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.channel.private).toBe(true);
    expect(r.data.channel.nest?.name).toBe("leads");
    leads = r.data.channel.nest.id;
    expect((await invite(priya, "leads", alex)).status).toBe(200);

    const n = await get(priya, `/nests/${leads}`);
    expect(n.status).toBe(200);
    expect(n.data.nest.name).toBe("leads");
    expect(n.data.nest.user_id).toBe(priya.userId);
    expect(n.data.nest.visibility).toBe("private");
    expect(await nestCollaborators()).toEqual([alex.email]);
    // Alex, an editor on Fernhill, writes in the nest.
    const doc = await post(alex, `/nests/${leads}/nodes`, { title: "Salary Bands", content: "# Salary Bands\n\nL5: 180k" });
    expect(doc.status, JSON.stringify(doc.data)).toBe(201);
    expect(await canRead(alex)).toBe(true);
    // MCP create follows the same rule.
    const mcp = await tool(alex, leads, "context_create", { title: "Hiring Plan", content: "two leads" });
    expect(mcp.isError, mcp.text).toBe(false);
  });

  it("EX-1 (MCP): a member sees the channel's nest over MCP; context_channels create own_nest works", async () => {
    const r = await tool(priya, fern, "context_channels", { action: "create", name: "board", private: true, own_nest: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.data?.channel?.nest?.name).toBe("board");
  });

  it("EX-6 (hidden): Dana, not a member, finds no name, count or trace of the nest", async () => {
    expect(await canRead(dana)).toBe(false);
    const nests = await get(dana, "/nests");
    expect(JSON.stringify(nests.data)).not.toContain(leads);
    const s = await get(dana, "/search?q=Salary");
    expect(s.status).toBe(200);
    expect(s.data.count ?? 0).toBe(0);
    expect(JSON.stringify(s.data.nodes ?? s.data.results ?? [])).not.toContain("Salary Bands");
    expect(JSON.stringify(s.data)).not.toContain(leads);
    const ch = await get(dana, `/nests/${fern}/channels`);
    expect(JSON.stringify(ch.data)).not.toContain("leads");
    const miss = await get(dana, `/nests/${leads}`);
    expect(miss.status).toBe(404);
    expect(JSON.stringify(miss.data)).not.toContain("leads");
    for (const p of ["/me/work", "/me/notifications", "/me/chat/unread"]) {
      const w = await get(dana, p);
      expect(JSON.stringify(w.data), p).not.toContain(leads);
    }
    const graph = await get(dana, `/nests/${fern}/graph`);
    expect(JSON.stringify(graph.data)).not.toContain(leads);
    const mcp = await rpc("/mcp", "tools/call", { name: "context_search", arguments: { query: "Salary" } }, dana.apiKey);
    expect(JSON.stringify(mcp.body)).not.toContain("Salary Bands");
  });

  it("EX-6 (hidden): the parent nest's owner, not in the channel, cannot see a channel nest Alex made", async () => {
    const r = await post(alex, `/nests/${fern}/channels`, { name: "alex-room", private: true, own_nest: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const own = r.data.channel.nest.id;
    expect(await canRead(priya, own, null)).toBe(false);
    expect(JSON.stringify((await get(priya, "/nests")).data)).not.toContain(own);
    expect(JSON.stringify((await get(priya, `/nests/${fern}/channels`)).data)).not.toContain("alex-room");
  });

  it("EX-5 (denied): nobody adds Vic to the nest directly; the answer says to add Vic to the channel", async () => {
    const tries = [
      await post(priya, `/nests/${leads}/collaborators`, { email: vic.email, permission: "read" }),
      await post(priya, `/nests/${leads}/grants`, { email: vic.email, target_type: "document", target: "nodes/salary-bands", role: "read" }),
      await jsonRequest(app, "PATCH", `/nests/${leads}/visibility`, { visibility: "org" }, priya.apiKey),
    ];
    for (const t of tries) {
      expect(t.status, JSON.stringify(t.data)).toBeGreaterThanOrEqual(400);
      expect(String(t.data.error)).toMatch(/#leads/);
      expect(String(t.data.error)).toMatch(/channel/);
    }
    const mcp = await tool(priya, leads, "context_share_nest", { email: vic.email, permission: "read" });
    expect(mcp.text).toMatch(/add the person to the channel #leads/);
    expect(await canRead(vic)).toBe(false);
    expect(await nestCollaborators()).toEqual([alex.email]);
  });

  it("EX-5: a stray collaborator row (as an old mention once made) opens nothing", async () => {
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES (?, ?, ?, 'read', ?)", [
      "stray-vic",
      leads,
      vic.userId,
      priya.userId,
    ]);
    try {
      expect(await canRead(vic)).toBe(false);
      expect(JSON.stringify((await get(vic, "/nests")).data)).not.toContain(leads);
    } finally {
      await getDb().run("DELETE FROM nest_collaborators WHERE id = ?", ["stray-vic"]);
    }
  });

  it("EX-3: Dana is told the nest exists and its past is visible before she is added; then she reads it", async () => {
    const ask = await invite(priya, "leads", dana, false);
    expect(ask.status, JSON.stringify(ask.data)).toBe(409);
    expect(ask.data.code).toBe("nest_notice");
    expect(String(ask.data.error)).toMatch(/leads/);
    expect(String(ask.data.error)).toMatch(/before/i);
    expect(await canRead(dana)).toBe(false);

    expect((await invite(priya, "leads", dana)).status).toBe(200);
    expect(await canRead(dana)).toBe(true);
    const inbox = await get(dana, "/me/notifications");
    expect(JSON.stringify(inbox.data)).toMatch(/saved there before you joined/);
  });

  it("EX-2: Alex is removed from #leads → at once he cannot read the nest by REST, MCP, key or link", async () => {
    const key = (await post(alex, "/auth/keys", { label: "alex-agent", nest_id: leads })).data;
    const agentKey: string = key.key ?? key.apiKey ?? key.api_key;
    expect(agentKey).toBeTruthy();
    expect(await canRead(alex)).toBe(true);

    const r = await post(priya, `/nests/${fern}/channels/leads/remove`, { member: alex.email });
    expect(r.status, JSON.stringify(r.data)).toBe(200);

    expect(await canRead(alex)).toBe(false);
    const asAgent = { ...alex, apiKey: agentKey };
    expect(await canRead(asAgent)).toBe(false);
    expect(JSON.stringify((await get(alex, "/nests")).data)).not.toContain(leads);
    expect(await nestCollaborators()).toEqual([dana.email]);
  });

  it("EX-2: removal from the parent nest is removal from the channel nest, at once", async () => {
    expect((await invite(priya, "leads", alex)).status).toBe(200);
    expect(await canRead(alex)).toBe(true);
    const list = await get(priya, `/nests/${fern}/collaborators`);
    const row = (list.data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email === alex.email)!;
    expect((await jsonRequest(app, "DELETE", `/nests/${fern}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBe(200);
    expect(await canRead(alex)).toBe(false);
    expect(await nestCollaborators()).not.toContain(alex.email);
    // Removal took his channel membership with it (rollup 4 walk-through
    // W-2: someone removed from a nest keeps nothing). Back on Fernhill he is
    // not in #leads until he is invited again, and the nest follows the channel.
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: alex.email, permission: "write" })).status).toBe(201);
    expect(await canRead(alex)).toBe(false);
    expect((await invite(priya, "leads", alex)).status).toBe(200);
    expect(await canRead(alex)).toBe(true);
  });

  it("EX-4 (race): Alex saves while he is removed → refused, or saved and not readable by him; never half", async () => {
    const [save, removal] = await Promise.all([
      post(alex, `/nests/${leads}/nodes`, { title: "Race Note", content: "written during removal" }),
      post(priya, `/nests/${fern}/channels/leads/remove`, { member: alex.email }),
    ]);
    expect(removal.status).toBe(200);
    expect(await canRead(alex)).toBe(false);
    const byPriya = await get(priya, `/nests/${leads}/nodes/nodes/race-note`);
    if (save.status === 201) {
      expect(byPriya.status).toBe(200);
      expect(String(byPriya.data.node?.body ?? byPriya.data.body ?? JSON.stringify(byPriya.data))).toContain("written during removal");
    } else {
      expect(save.status).toBeGreaterThanOrEqual(400);
      expect(byPriya.status).toBe(404);
    }
    expect((await get(alex, `/nests/${leads}/nodes/nodes/race-note`)).status).toBe(404);
    expect((await invite(priya, "leads", alex)).status).toBe(200);
  });

  it("EX-8: the channel is archived → the nest is read-only, same people", async () => {
    expect((await post(priya, `/nests/${fern}/channels/leads/archive`, { archived: true })).status).toBe(200);
    expect(await canRead(alex, leads, "nodes/salary-bands", { archived: true })).toBe(true);
    expect(await canRead(dana, leads, "nodes/salary-bands", { archived: true })).toBe(true);
    expect(await canRead(sal, leads, "nodes/salary-bands", { archived: true })).toBe(false);
    const w = await post(alex, `/nests/${leads}/nodes`, { title: "After Archive", content: "x" });
    expect(w.status).toBe(403);
    expect((await post(priya, `/nests/${fern}/channels/leads/archive`, { archived: false })).status).toBe(200);
    expect((await post(alex, `/nests/${leads}/nodes`, { title: "After Restore", content: "x" })).status).toBe(201);
  });

  it("EX-9: the sync fails halfway → access is the smaller set until it finishes; an admin sees it", async () => {
    const { chatNestTestHooks } = await import("../src/chat/chat-nests.js");
    chatNestTestHooks.failSyncAfterRemovals = true;
    const r = await invite(priya, "leads", vic);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(await canRead(vic)).toBe(false);
    const admin = await get(sup, "/admin/chat-nests");
    expect(admin.status, JSON.stringify(admin.data)).toBe(200);
    const row = (admin.data.nests as Array<{ nest_id: string; sync_pending: boolean }>).find((n) => n.nest_id === leads);
    expect(row?.sync_pending).toBe(true);

    chatNestTestHooks.failSyncAfterRemovals = false;
    // Any member opening the channel finishes the sync.
    expect((await get(priya, `/nests/${fern}/channels/leads`)).status).toBe(200);
    expect(await canRead(vic)).toBe(true);
    // Vic is a viewer on Fernhill, so a reader here.
    expect((await post(vic, `/nests/${leads}/nodes`, { title: "Vic Note", content: "x" })).status).toBe(403);
    const after = (await get(sup, "/admin/chat-nests")).data.nests.find((n: { nest_id: string }) => n.nest_id === leads);
    expect(after.sync_pending).toBe(false);
  });

  it("EX-10: a server admin sees the nest's name and size only, and cannot open it", async () => {
    const admin = await get(sup, "/admin/chat-nests");
    const row = (admin.data.nests as Array<Record<string, unknown>>).find((n) => n.nest_id === leads)!;
    expect(Object.keys(row).sort()).toEqual(["created_at", "documents", "name", "nest_id", "sync_pending"]);
    expect(row.name).toBe("leads");
    expect(Number(row.documents)).toBeGreaterThan(0);
    expect(JSON.stringify(admin.data)).not.toContain("Salary");
    expect(await canRead(sup)).toBe(false);
    expect((await get(alex, "/admin/chat-nests")).status).toBe(403);
  });

  it("EX-11: the plan's nest limit is reached → told before the channel is made", async () => {
    const before = process.env.NEST_CREATION;
    process.env.NEST_CREATION = "admins";
    try {
      const r = await post(alex, `/nests/${fern}/channels`, { name: "capped", private: true, own_nest: true });
      expect(r.status, JSON.stringify(r.data)).toBe(403);
      expect(String(r.data.error)).toMatch(/nest/i);
      expect((await get(alex, `/nests/${fern}/channels/capped`)).status).toBe(404);
    } finally {
      if (before === undefined) delete process.env.NEST_CREATION;
      else process.env.NEST_CREATION = before;
    }
  });

  it("EX-12 (agent): what is saved from #leads lands in the leads nest only, never in Fernhill", async () => {
    const thread = await post(priya, `/nests/${fern}/nodes/${enc("nodes/channels/leads")}/annotations`, { body: "Decided: L5 band is 180k" });
    expect(thread.status, JSON.stringify(thread.data)).toBe(201);
    const threadId: string = thread.data.thread?.id ?? thread.data.id;
    const promoted = await post(priya, `/nests/${fern}/threads/${threadId}/promote`, { kind: "decision", title: "L5 band" });
    expect(promoted.status, JSON.stringify(promoted.data)).toBe(201);
    expect(promoted.data.nest_id).toBe(leads);
    const id: string = promoted.data.node.id;
    expect((await get(priya, `/nests/${leads}/nodes/${id}`)).status).toBe(200);
    expect((await get(priya, `/nests/${fern}/nodes/${id}`)).status).toBe(404);
    expect((await get(vic, `/nests/${fern}/nodes/${id}`)).status).toBe(404);

    // Any other save from the thread into Fernhill is refused (remember, the agent's own proposal path).
    const remembered = await tool(priya, fern, "context_remember", { thread: threadId, kind: "decision" });
    expect(remembered.isError, remembered.text).toBe(true);
    expect(remembered.text).toMatch(/leads/);
    for (const who of [priya, vic]) {
      const fernSearch = await get(who, `/nests/${fern}/search?q=180k`);
      expect(JSON.stringify(fernSearch.data.nodes ?? [])).not.toContain(id);
    }

    // The nest agent's suggestion, approved by a member: filed as a draft in
    // the leads nest for review there; an append to a Fernhill document is refused.
    const { fileProposal } = await import("../src/agents/proposals.js");
    const card = await fileProposal({
      nestId: fern,
      nodeId: "nodes/channels/leads",
      threadId,
      channel: "leads",
      askedBy: priya.email,
      baseUrl: "http://localhost",
      pending: { kind: "create_node", target: { title: "Lead hiring plan", content: "Hire two leads in Q1." }, preview: "Hire two leads" } as any,
    });
    expect(card.status, card.reason ?? "").toBe("pending");
    expect(card.nest_id).toBe(leads);
    expect((await get(priya, `/nests/${leads}/nodes/${card.node_id}`)).status).toBe(200);
    expect((await get(priya, `/nests/${fern}/nodes/${card.node_id}`)).status).toBe(404);
    const edit = await fileProposal({
      nestId: fern,
      nodeId: "nodes/channels/leads",
      threadId,
      channel: "leads",
      askedBy: priya.email,
      baseUrl: "http://localhost",
      pending: { kind: "append", target: { node_id: "nodes/fern-handbook", append: "L5 is 180k" }, preview: "append" } as any,
    });
    expect(edit.status).toBe("failed");
    expect(edit.reason).toMatch(/own nest/);
  });

  it("EX-7: the last member leaves → the nest is sealed: nobody reads it, it is not public, an admin still sees it", async () => {
    const r = await post(alex, `/nests/${fern}/channels`, { name: "solo", private: true, own_nest: true });
    expect(r.status).toBe(201);
    const solo = r.data.channel.nest.id;
    // A last member cannot just leave (the channel would be nobody's) …
    expect((await post(alex, `/nests/${fern}/channels/solo/leave`)).status).toBe(409);
    // … but losing the parent nest takes them out.
    const list = await get(priya, `/nests/${fern}/collaborators`);
    const row = (list.data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email === alex.email)!;
    expect((await jsonRequest(app, "DELETE", `/nests/${fern}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBe(200);
    expect(await canRead(alex, solo, null)).toBe(false);
    expect(await canRead(priya, solo, null)).toBe(false);
    expect(await canRead(sup, solo, null)).toBe(false);
    const { getDb } = await import("../src/db/client.js");
    const n = (await getDb().get("SELECT visibility, user_id FROM nests WHERE id = ?", [solo])) as { visibility: string; user_id: string };
    expect(n.visibility).toBe("private");
    expect(n.user_id).toBeTruthy();
    expect(((await get(sup, "/admin/chat-nests")).data.nests as Array<{ nest_id: string }>).some((x) => x.nest_id === solo)).toBe(true);
    expect((await post(priya, `/nests/${fern}/collaborators`, { email: alex.email, permission: "write" })).status).toBe(201);
  });

  it("EX-7: the channel is deleted → the nest is sealed the same way", async () => {
    const r = await post(priya, `/nests/${fern}/channels`, { name: "gone", private: true, own_nest: true });
    const gone = r.data.channel.nest.id;
    expect(await canRead(priya, gone, null)).toBe(true);
    // The API refuses to delete a channel (archive it instead), so this is the
    // channel file removed from the vault outside the server: its index rows go.
    const del = await jsonRequest(app, "DELETE", `/nests/${fern}/nodes/${enc("nodes/channels/gone")}`, undefined, priya.apiKey);
    expect(del.status).toBe(409);
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("DELETE FROM node_tag_index WHERE nest_id = ? AND node_id = ?", [fern, "nodes/channels/gone"]);
    expect(await canRead(priya, gone, null)).toBe(false);
  });

  it("a channel with its own nest stays private (making it public is refused)", async () => {
    const r = await post(priya, `/nests/${fern}/channels/leads/private`, { private: false });
    expect(r.status).toBe(409);
    expect(String(r.data.error)).toMatch(/own nest/);
  });
});
