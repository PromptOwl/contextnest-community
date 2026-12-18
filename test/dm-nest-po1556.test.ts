/**
 * PO-1556: a one-on-one keeps a shared nest only when both people say yes.
 *
 * Written from the ticket's example rows (EX-1 … EX-9) before the code. The
 * rule under test: no nest until the second yes; only the two of them read
 * it; only a signed-in person asks, answers or stops; stopped or one person
 * gone → read-only for whoever remains; nothing said before the yes is saved.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const SUPER = "sully.super@fernhill.test";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User, ada: User, sup: User;
let fern: string;
let dm: string; // Alex ↔ Dana, nodes/conversations/<uuid>
let shared: string; // their shared nest, once both said yes
let preThread: string; // a thread from before the yes

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown = {}) => jsonRequest(app, "POST", path, body, u.apiKey);
const cid = (id: string) => id.split("/").pop()!;

/** As the person, signed in to the app (a browser session, no key). */
async function asSession(u: User, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: u.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const nestAction = (u: User, conv: string, body: Record<string, unknown>) => asSession(u, "POST", `/nests/${fern}/conversations/${cid(conv)}/nest`, body);

async function tool(u: User, nest: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const line = (await res.text()).split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice(6)) : {};
  }
  return {
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""),
    isError: body?.result?.isError === true || !!body?.error || res.status >= 400,
  };
}

/** REST nest, REST node list and MCP agree on whether `u` reads `nest`. */
async function canRead(u: User, nest: string): Promise<boolean> {
  const mcp = await tool(u, nest, "context_list", {});
  const results = [(await get(u, `/nests/${nest}`)).status === 200, (await get(u, `/nests/${nest}/nodes`)).status === 200, !mcp.isError];
  expect(new Set(results).size, `surfaces disagree for ${u.email}: ${results} (${mcp.text.slice(0, 120)})`).toBe(1);
  return results[0];
}
async function canWrite(u: User, nest: string, title: string): Promise<boolean> {
  const r = await post(u, `/nests/${nest}/nodes`, { title, content: `# ${title}` });
  return r.status === 201;
}
async function inbox(u: User): Promise<string[]> {
  const r = await get(u, "/me/notifications");
  return ((r.data.notifications ?? []) as Array<{ message: string }>).map((n) => n.message);
}
async function say(u: User, conv: string, body: string): Promise<string> {
  const r = await post(u, `/nests/${fern}/nodes/${enc(conv)}/annotations`, { body });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.thread?.id ?? r.data.id;
}
async function nestIds(u: User): Promise<string[]> {
  return ((await get(u, "/nests")).data.nests as Array<{ id: string }>).map((n) => n.id);
}

beforeAll(async () => {
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: [SUPER] });
  priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  alex = (await registerUser(app, "alex@fernhill.test", "Alex")) as User;
  await resetAuthRateLimit();
  dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  vic = (await registerUser(app, "vic@fernhill.test", "Vic")) as User;
  await resetAuthRateLimit();
  ada = (await registerUser(app, "ada@fernhill.test", "Ada Admin")) as User;
  sup = (await registerUser(app, SUPER, "Sully Super")) as User;
  await resetAuthRateLimit();
  fern = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const [u, permission] of [
    [alex, "write"],
    [dana, "write"],
    [vic, "read"],
    [ada, "admin"],
  ] as const) {
    const r = await post(priya, `/nests/${fern}/collaborators`, { email: u.email, permission });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const c = await post(alex, `/nests/${fern}/conversations`, { members: [dana.email] });
  expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
  dm = c.data.conversation.id;
  preThread = await say(alex, dm, "Before any nest: my number is 42k");
});

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1556: a one-on-one keeps a nest only when both say yes", () => {
  it("EX-1: Alex asks, Dana has not answered → no nest; nothing is read", async () => {
    const before = await nestIds(alex);
    const r = await nestAction(alex, dm, { action: "ask" });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.status).toBe("asked");
    expect(r.data.nest).toBeNull();
    expect(r.data.rule).toMatch(/Nothing said before you both agree/);
    expect(r.data.rule).toMatch(/the other is told/);
    expect(await nestIds(alex)).toEqual(before);
    const { getDb } = await import("../src/db/client.js");
    expect(((await getDb().get("SELECT COUNT(*) AS n FROM container_nests WHERE kind = 'dm'")) as { n: number }).n).toBe(0);
    const d = await get(dana, `/nests/${fern}/conversations/${cid(dm)}/nest`);
    expect(d.data.waiting_on_you).toBe(true);
    expect((await inbox(dana)).some((m) => /asked to keep a shared nest/.test(m))).toBe(true);
  });

  it("EX-6 (denied): an API key or an agent answers yes for Dana → refused: a signed-in person only", async () => {
    const byKey = await post(dana, `/nests/${fern}/conversations/${cid(dm)}/nest`, { action: "answer", yes: true });
    expect(byKey.status).toBe(403);
    expect(byKey.data.error).toMatch(/signed-in person/);
    const byMcp = await tool(dana, fern, "context_conversations", { action: "nest_answer", conversation: dm, yes: true });
    expect(byMcp.isError).toBe(true);
    expect(byMcp.text).toMatch(/signed-in person/);
    expect((await post(alex, `/nests/${fern}/conversations/${cid(dm)}/nest`, { action: "stop" })).status).toBe(403);
    // The one who asked cannot answer for the other.
    expect((await nestAction(alex, dm, { action: "answer", yes: true })).status).toBe(403);
    expect((await get(dana, `/nests/${fern}/conversations/${cid(dm)}/nest`)).data.status).toBe("asked");
  });

  it("EX-2: Dana says yes → a nest only they read; the state says it is on and who agreed", async () => {
    const r = await nestAction(dana, dm, { action: "answer", yes: true });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.status).toBe("on");
    expect(r.data.agreed_by).toEqual([alex.email, dana.email].sort());
    shared = r.data.nest.id;
    expect(r.data.nest.name).toMatch(/Alex and Dana/);
    expect(await canRead(alex, shared)).toBe(true);
    expect(await canRead(dana, shared)).toBe(true);
    expect(await canWrite(alex, shared, "One on one notes")).toBe(true);
    const mcp = await tool(alex, fern, "context_conversations", { action: "nest", conversation: dm });
    expect(mcp.text).toMatch(/agreed by/);
  });

  it("EX-8: messages from before the yes are not read, not searchable, not saved", async () => {
    // Nothing was copied in.
    const s = await get(alex, `/nests/${shared}/search?q=42k`);
    expect(JSON.stringify(s.data.nodes ?? s.data.results ?? [])).not.toContain("42k");
    const m = await tool(alex, shared, "context_search", { query: "42k" });
    expect(m.text).toMatch(/No nodes matched/);
    // The old thread cannot be promoted in.
    const old = await post(alex, `/nests/${fern}/threads/${preThread}/promote`, { kind: "task", title: "Old" });
    expect(old.status, JSON.stringify(old.data)).toBe(409);
    expect(old.data.error).toMatch(/before you both agreed/);
    // A thread after the yes is saved there, and only there.
    const t = await say(alex, dm, "Agreed: review my goals in January");
    const p = await post(alex, `/nests/${fern}/threads/${t}/promote`, { kind: "task", title: "Review goals" });
    expect(p.status, JSON.stringify(p.data)).toBe(201);
    expect(p.data.nest_id).toBe(shared);
    expect((await get(priya, `/nests/${fern}/nodes/${p.data.node.id}`)).status).toBe(404);
  });

  it("EX-5 (hidden): the owner, an admin, a server admin and any other key find nothing", async () => {
    for (const u of [priya, ada, sup, vic]) {
      expect(await canRead(u, shared), u.email).toBe(false);
      expect(await nestIds(u)).not.toContain(shared);
      const s = await get(u, `/search?q=${enc("One on one")}`);
      expect(JSON.stringify(s.data)).not.toContain(shared);
      expect((await get(u, `/nests/${fern}/conversations/${cid(dm)}/nest`)).status).toBe(404);
    }
    // An agent key the parent owner mints reads nothing, and cannot be scoped to the shared nest.
    const agentKey = (await post(priya, "/auth/keys", { label: "ops-agent", nest_id: fern })).data.api_key as string;
    expect(await canRead({ ...priya, apiKey: agentKey }, shared)).toBe(false);
    expect((await post(priya, "/auth/keys", { label: "ops-agent-shared", nest_id: shared })).status).toBe(404);
    const adminList = await get(sup, "/admin/chat-nests");
    expect(adminList.status).toBe(200);
    expect(JSON.stringify(adminList.data)).not.toContain(shared);
    // Nobody adds a third reader.
    const share = await post(alex, `/nests/${shared}/collaborators`, { email: vic.email, permission: "read" });
    expect(share.status).toBe(403);
    expect(share.data.error).toMatch(/one-on-one/);
  });

  it("EX-5 (review R1): the parent owner cannot share the conversation with themselves over MCP and so read the shared nest", async () => {
    const g = await tool(priya, fern, "context_grant", { target_type: "document", target: dm, email: priya.email, role: "read" });
    expect(g.text).not.toMatch(/^Shared /);
    // Any change to Fernhill's people runs the container nests' sync.
    const ref = await get(priya, `/nests/${fern}/collaborators`);
    const vicRow = (ref.data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email === vic.email)!;
    expect((await jsonRequest(app, "PATCH", `/nests/${fern}/collaborators/${vicRow.id}`, { permission: "read" }, priya.apiKey)).status).toBeLessThan(300);
    expect(await canRead(priya, shared)).toBe(false);
    expect((await get(priya, `/nests/${fern}/conversations/${cid(dm)}/nest`)).status).toBe(404);
  });

  it("EX-9: one deletes a saved note → the other is told", async () => {
    const del = await jsonRequest(app, "DELETE", `/nests/${shared}/nodes/nodes/one-on-one-notes`, undefined, dana.apiKey);
    expect(del.status, JSON.stringify(del.data)).toBeLessThan(300);
    expect((await inbox(alex)).some((m) => /deleted "One on one notes"/.test(m))).toBe(true);
    expect((await inbox(dana)).some((m) => /deleted "One on one notes"/.test(m))).toBe(false);
  });

  it("EX-4: Dana stops it → nothing new is saved; both keep reading what was saved", async () => {
    const r = await nestAction(dana, dm, { action: "stop" });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.status).toBe("stopped");
    for (const u of [alex, dana]) {
      expect(await canRead(u, shared)).toBe(true);
      expect(await canWrite(u, shared, `After stop ${u.email}`)).toBe(false);
    }
    // po-1774: the nest says it is a stopped one-on-one and who reads it.
    const meta = await get(alex, `/nests/${shared}`);
    expect(meta.data.one_on_one.stopped).toBe(true);
    expect(meta.data.one_on_one.people.map((p: { email: string }) => p.email).sort()).toEqual([alex.email, dana.email].sort());
    expect((await get(alex, `/nests/${fern}`)).data.one_on_one).toBeUndefined();
    // po-1774 access (deny): someone not in the DM is refused, and the two people's addresses don't leak.
    const outsider = await get(vic, `/nests/${shared}`);
    expect([403, 404]).toContain(outsider.status);
    expect(JSON.stringify(outsider.data)).not.toContain(dana.email);
    const t = await say(alex, dm, "After the stop");
    expect((await post(alex, `/nests/${fern}/threads/${t}/promote`, { kind: "task", title: "Nope" })).status).toBe(409);
    expect((await inbox(alex)).some((m) => /stopped your shared nest/.test(m))).toBe(true);
    // Asked again and agreed again: writable again, same nest.
    const reask = await nestAction(alex, dm, { action: "ask" });
    expect(reask.status).toBe(200);
    // A new ask is not an agreement yet, but the saved nest is still shown.
    expect(reask.data.agreed_by).toEqual([]);
    expect(reask.data.agreed_at).toBeNull();
    expect(reask.data.nest.id).toBe(shared);
    const again = await nestAction(dana, dm, { action: "answer", yes: true });
    expect(again.data.nest.id).toBe(shared);
    expect(await canWrite(alex, shared, "Back on")).toBe(true);
  });

  it("EX-3: Vic says no → Alex is told and cannot ask again for 30 days; Vic still may", async () => {
    const c = await post(alex, `/nests/${fern}/conversations`, { members: [vic.email] });
    const withVic: string = c.data.conversation.id;
    expect((await nestAction(alex, withVic, { action: "ask" })).status).toBe(200);
    const no = await nestAction(vic, withVic, { action: "answer", yes: false });
    expect(no.status, JSON.stringify(no.data)).toBe(200);
    expect(no.data.status).toBe("declined");
    expect(no.data.nest).toBeNull();
    expect((await inbox(alex)).some((m) => /said no to a shared nest/.test(m))).toBe(true);
    const state = await get(alex, `/nests/${fern}/conversations/${cid(withVic)}/nest`);
    const after = new Date(state.data.can_ask_after).getTime();
    expect(after - Date.now()).toBeGreaterThan(29 * 86_400_000);
    const again = await nestAction(alex, withVic, { action: "ask" });
    expect(again.status).toBe(409);
    expect(again.data.error).toMatch(/ask again after/);
    expect((await nestAction(vic, withVic, { action: "ask" })).status).toBe(200);
  });

  it("EX-7: Alex leaves the company → Dana keeps read access, nothing new is saved; Alex reads nothing", async () => {
    const list = await get(priya, `/nests/${fern}/collaborators`);
    const row = (list.data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email === alex.email)!;
    expect((await jsonRequest(app, "DELETE", `/nests/${fern}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBe(200);
    expect(await canRead(alex, shared)).toBe(false);
    expect(await canRead(dana, shared)).toBe(true);
    expect(await canWrite(dana, shared, "Alone")).toBe(false);
    // A delete note carries a title: it goes only to someone who still reads the nest.
    const { dmNestLink, notifyDmNestDelete } = await import("../src/chat/dm-nests.js");
    await notifyDmNestDelete((await dmNestLink(shared))!, "Leaver must not see this", dana.email);
    expect((await inbox(alex)).some((m) => /Leaver must not see this/.test(m))).toBe(false);
  });

  it("a group conversation cannot keep a shared nest (out of scope)", async () => {
    const g = await post(dana, `/nests/${fern}/conversations`, { members: [vic.email, ada.email] });
    const r = await nestAction(dana, g.data.conversation.id, { action: "ask" });
    expect(r.status).toBe(409);
  });
});
