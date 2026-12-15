/**
 * PO-1625: mentioning someone outside the nest offers to invite them.
 *
 * PO-1597 made a mention of someone off the nest reach nobody. This puts back
 * an explicit invite (Misha, 2026-12-04): the writer is told who is not in the
 * nest, and either shares the nest through the ordinary share route or, when
 * they cannot share, asks an owner with an access request. Nothing is granted
 * by the mention itself.
 *
 * Example ids are the ones on the ticket (EX-1 … EX-13). Fernhill seed: Priya
 * owner, Alex editor (+ reviewer steward), Dana editor, Vic viewer, Sal no access.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };
type Off = { name: string; email: string; display_name: string; in_nest: boolean; can_add: string[] };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User, sal: User, sam: User, visitor: User;
let nestId: string;
let docId: string;
const BUILDS = "nodes/channels/builds";

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function tool(u: User, name: string, args: Record<string, unknown>): Promise<any> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse(((await res.text()).split("\n").find((l: string) => l.startsWith("data: ")) ?? "data: {}").slice(6));
  return body.result ?? body;
}
const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");

async function collaborators(): Promise<string[]> {
  const r = await get(priya, `/nests/${nestId}/collaborators`);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return (r.data.collaborators as Array<{ email: string }>).map((c) => c.email.toLowerCase());
}

async function inbox(u: User): Promise<Array<{ kind: string; message?: string; nest_id?: string }>> {
  const r = await get(u, "/me/notifications");
  return (r.data.notifications ?? []) as Array<{ kind: string; message?: string; nest_id?: string }>;
}

const emails = (off: Off[] | undefined) => (off ?? []).map((o) => o.email.toLowerCase());
// PO-1788 replaced not_in_nest / invite_action with needs_access: "share" is an outsider's
// can_add holding "nest", "ask" is an empty can_add. Everyone listed here is outside the nest.
const outsiders = (r: { needs_access?: Off[] } | undefined) => (r?.needs_access ?? []).filter((o) => o.in_nest === false);
const canShare = (r: { needs_access?: Off[] } | undefined, email: string) => {
  const p = (r?.needs_access ?? []).find((o) => o.email.toLowerCase() === email);
  expect(p, JSON.stringify(r?.needs_access)).toBeTruthy();
  expect(p!.in_nest).toBe(false);
  return p!.can_add.includes("nest");
};
const mustAsk = (r: { needs_access?: Off[] } | undefined, email: string) => {
  const p = (r?.needs_access ?? []).find((o) => o.email.toLowerCase() === email);
  expect(p, JSON.stringify(r?.needs_access)).toBeTruthy();
  expect(p!.can_add).toEqual([]);
};

async function postInBuilds(u: User, body: string) {
  const r = await post(u, `/nests/${nestId}/nodes/${enc(BUILDS)}/annotations`, { body });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data as { needs_access?: Off[]; node_id?: string; nest_level?: string; mentions?: unknown[] };
}

async function commentOnDoc(u: User, body: string, nest = nestId, node = docId) {
  const r = await post(u, `/nests/${nest}/nodes/${enc(node)}/annotations`, { body });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data as { needs_access?: Off[]; node_id?: string; nest_level?: string };
}

async function removeCollaborator(email: string) {
  const r = await get(priya, `/nests/${nestId}/collaborators`);
  const row = (r.data.collaborators as Array<{ id: string; email: string }>).find((c) => c.email.toLowerCase() === email);
  if (row) expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBe(200);
}

beforeAll(async () => {
  process.env.PEOPLE_SUGGEST_ALL_USERS = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana Editor");
  vic = await registerUser(app, "vic@fernhill.test", "Vic Viewer");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal@fernhill.test", "Sal Outsider");
  sam = await registerUser(app, "sam@fernhill.test", "Sam Outsider");
  await resetAuthRateLimit();
  visitor = await registerUser(app, "visitor@elsewhere.test", "Pat Visitor");
  await resetAuthRateLimit();

  nestId = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  for (const [u, permission] of [
    [alex, "write"],
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await post(priya, `/nests/${nestId}/collaborators`, { email: u.email, permission });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  expect((await post(priya, `/nests/${nestId}/channels`, { name: "builds", purpose: "Builds" })).status).toBeLessThan(300);
  const doc = await post(priya, `/nests/${nestId}/nodes`, { title: "Service Line", content: "# Service Line" });
  expect(doc.status).toBe(201);
  docId = doc.data.node.id;
});

afterAll(() => {
  delete process.env.PEOPLE_SUGGEST_ALL_USERS;
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1625: a mention of someone outside the nest offers an explicit invite", () => {
  it("EX-1: an editor mentions Sal in a channel: told Sal is not in the nest, may share; nothing granted", async () => {
    const r = await postInBuilds(alex, `Can you look at the build, @${sal.email}?`);
    expect(emails(r.needs_access)).toEqual([sal.email]);
    expect(r.needs_access![0].display_name).toBe("Sal Outsider");
    expect(canShare(r, sal.email)).toBe(true);
    expect(r.nest_level).toBe("read");
    // The pre-PO-1788 fields stay for outside clients, and agree with needs_access.
    expect((r as any).not_in_nest.map((p: Off) => p.email)).toEqual([sal.email]);
    expect((r as any).invite_action).toBe("share");
    expect(await collaborators()).not.toContain(sal.email);
    expect((await get(sal, `/nests/${nestId}`)).status).toBe(404);
  });

  it("EX-12: a member who is mentioned is not listed (control)", async () => {
    const r = await postInBuilds(alex, `@${dana.email} and @${sal.email}`);
    expect(emails(r.needs_access)).toEqual([sal.email]);
  });

  it("EX-2: the editor invites through the share route: Sal is a reader and gets the normal invite", async () => {
    const r = await post(alex, `/nests/${nestId}/collaborators`, { email: sal.email, permission: "read" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(await collaborators()).toContain(sal.email);
    expect((await get(sal, `/nests/${nestId}`)).status).toBe(200);
    expect((await inbox(sal)).some((n) => n.kind === "nest_invite" && n.nest_id === nestId)).toBe(true);
    // Once in, a new mention does not list them.
    const again = await postInBuilds(alex, `@${sal.email} welcome`);
    expect(emails(again.needs_access)).toEqual([]);
    await removeCollaborator(sal.email);
  });

  it("EX-3: a viewer mentions Sal and asks an owner: one pending request, owner told, Sal not told", async () => {
    const r = await commentOnDoc(vic, `@${sal.email} should see this`);
    expect(emails(outsiders(r))).toEqual([sal.email]);
    mustAsk(r, sal.email);
    // A viewer cannot share directly.
    expect((await post(vic, `/nests/${nestId}/collaborators`, { email: sal.email, permission: "read" })).status).toBe(403);

    const before = (await inbox(sal)).length;
    const ask = await post(vic, `/nests/${nestId}/access-requests`, { invite_email: sal.email, note: "for the build review" });
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    expect(ask.data.request.status).toBe("pending");
    expect(ask.data.request.level).toBe("read");
    expect(ask.data.request.target_type).toBe("nest");
    expect(ask.data.request.requested_by).toBe(sal.email);
    expect(ask.data.request.invited_by).toBe(vic.email);
    // The receipt names nobody's account: no request id, no user id (PO-1625 follow-up).
    expect(ask.data.request).not.toHaveProperty("id");
    expect(ask.data.request).not.toHaveProperty("requester_id");
    const owner = (await inbox(priya)).find((n) => n.kind === "access_requested" && n.nest_id === nestId);
    expect(owner?.message).toContain(vic.email);
    expect(owner?.message).toContain(sal.email);
    expect(owner?.message).toMatch(/invite/);
    expect(await collaborators()).not.toContain(sal.email);
    expect((await get(sal, `/nests/${nestId}`)).status).toBe(404);
    expect((await inbox(sal)).length).toBe(before);
    // The asker sees it among their own requests.
    const mine = await get(vic, `/nests/${nestId}/access-requests`);
    expect(
      (mine.data.requests as Array<{ requested_by: string; invited_by?: string }>).some(
        (x) => x.requested_by === sal.email && x.invited_by === vic.email,
      ),
    ).toBe(true);
  });

  it("EX-8: asking again files nothing new and answers like the first ask", async () => {
    const again = await post(vic, `/nests/${nestId}/access-requests`, { invite_email: sal.email });
    expect(again.status, JSON.stringify(again.data)).toBe(201);
    expect(again.data).not.toHaveProperty("created");
    const pending = (await get(priya, `/nests/${nestId}/access-requests`)).data.requests as Array<{ requested_by: string }>;
    expect(pending.filter((p) => p.requested_by === sal.email)).toHaveLength(1);
  });

  it("EX-10: an editor or viewer cannot approve; Sal cannot ask or invite into a nest they cannot see", async () => {
    const pending = (await get(priya, `/nests/${nestId}/access-requests`)).data.requests as Array<{ id: string; requested_by: string }>;
    const req = pending.find((p) => p.requested_by === sal.email)!;
    expect((await post(dana, `/nests/${nestId}/access-requests/${req.id}/approve`, {})).status).toBe(403);
    expect((await post(vic, `/nests/${nestId}/access-requests/${req.id}/approve`, {})).status).toBe(403);
    expect((await post(sal, `/nests/${nestId}/collaborators`, { email: sam.email, permission: "read" })).status).toBe(404);
    expect((await post(sal, `/nests/${nestId}/access-requests`, { invite_email: sam.email })).status).toBe(404);
    expect((await post(sal, `/nests/${nestId}/access-requests`, { invite_email: sal.email })).status).toBe(404);
  });

  it("EX-4: the owner approves: Sal is added through the share path, gets the invite, Vic is told", async () => {
    const pending = (await get(priya, `/nests/${nestId}/access-requests`)).data.requests as Array<{ id: string; requested_by: string }>;
    const req = pending.find((p) => p.requested_by === sal.email)!;
    const ok = await post(priya, `/nests/${nestId}/access-requests/${req.id}/approve`, {});
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(await collaborators()).toContain(sal.email);
    expect((await get(sal, `/nests/${nestId}`)).status).toBe(200);
    expect((await inbox(sal)).some((n) => n.kind === "nest_invite" && n.nest_id === nestId)).toBe(true);
    // Sal never asked, so Sal gets no "your request was approved".
    expect((await inbox(sal)).some((n) => n.kind === "access_approved")).toBe(false);
    const told = (await inbox(vic)).find((n) => n.kind === "access_approved" && n.nest_id === nestId);
    expect(told?.message).toContain(sal.email);
    await removeCollaborator(sal.email);
  });

  it("EX-5 and EX-8: the owner denies: Sal gets nothing, Vic is told, and asking again soon is refused", async () => {
    const ask = await post(vic, `/nests/${nestId}/access-requests`, { invite_email: sam.email });
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    const before = (await inbox(sam)).length;
    const samAsk = ((await get(priya, `/nests/${nestId}/access-requests`)).data.requests as Array<{ id: string; requested_by: string }>).find(
      (p) => p.requested_by === sam.email,
    )!;
    const no = await post(priya, `/nests/${nestId}/access-requests/${samAsk.id}/deny`, { note: "not this one" });
    expect(no.status).toBe(200);
    expect(await collaborators()).not.toContain(sam.email);
    expect((await inbox(sam)).length).toBe(before);
    expect((await inbox(vic)).some((n) => n.kind === "access_denied" && (n.message ?? "").includes(sam.email))).toBe(true);
    // Asking again within the hold files nothing and tells the owners nothing,
    // but answers like any ask: a 429 here would say Sam has an account.
    const ownerInbox = (await inbox(priya)).length;
    const soon = await post(vic, `/nests/${nestId}/access-requests`, { invite_email: sam.email });
    expect(soon.status).toBe(201);
    const pending = (await get(priya, `/nests/${nestId}/access-requests`)).data.requests as Array<{ requested_by: string }>;
    expect(pending.some((p) => p.requested_by === sam.email)).toBe(false);
    expect((await inbox(priya)).length).toBe(ownerInbox);
  });

  it("EX-6: a document comment and a document body mention report Sal too", async () => {
    const c = await commentOnDoc(alex, `cc @${sal.email}`);
    expect(emails(outsiders(c))).toEqual([sal.email]);
    expect(canShare(c, sal.email)).toBe(true);

    const saved = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${docId}`,
      { content: `# Service Line\n\nOwner of the next step: @${sal.email}` },
      alex.apiKey,
    );
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    expect(emails(outsiders(saved.data))).toEqual([sal.email]);
    expect(canShare(saved.data, sal.email)).toBe(true);

    const made = await post(alex, `/nests/${nestId}/nodes`, { title: "Handover", content: `Hand over to @${sal.email}` });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    expect(emails(outsiders(made.data))).toEqual([sal.email]);
    expect(await collaborators()).not.toContain(sal.email);
  });

  it("EX-6: an edit that adds a mention of Sal to a channel message reports Sal", async () => {
    const r = await post(alex, `/nests/${nestId}/nodes/${enc(BUILDS)}/annotations`, { body: "Build is green" });
    expect(r.status).toBe(201);
    const id = r.data.comment_id as string;
    const edited = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/channels/builds/messages/${enc(id)}`,
      { body: `Build is green, @${sal.email}` },
      alex.apiKey,
    );
    expect(edited.status, JSON.stringify(edited.data)).toBe(200);
    expect(emails(edited.data.needs_access)).toEqual([sal.email]);
    expect(canShare(edited.data, sal.email)).toBe(true);
    expect(edited.data.nest_level).toBe("read");
    expect(await collaborators()).not.toContain(sal.email);
  });

  it("EX-7: MCP reports needs_access and files the invite ask", async () => {
    const c = await tool(alex, "context_comment", { id: docId, body: `@${sal.email} over MCP` });
    expect(emails(outsiders(c.structuredContent))).toEqual([sal.email]);
    expect(canShare(c.structuredContent, sal.email)).toBe(true);
    expect(textOf(c)).toContain("context_share_nest");

    const v = await tool(vic, "context_comment", { id: docId, body: `@${sal.email} over MCP` });
    mustAsk(v.structuredContent, sal.email);
    expect(textOf(v)).toContain("context_request_access");

    const ask = await tool(vic, "context_request_access", { invite: sal.email, note: "MCP ask" });
    expect(textOf(ask)).toMatch(/invite/i);
    expect(ask.structuredContent?.invited_by).toBe(vic.email);
    expect(ask.structuredContent?.requested_by).toBe(sal.email);
    expect(await collaborators()).not.toContain(sal.email);
  });

  it("EX-10: a visitor who reaches a public nest without being on its roster is told nothing", async () => {
    const pub = (await post(priya, "/nests", { name: "Fernhill Public" })).data.nest.id as string;
    expect(
      (await jsonRequest(app, "PATCH", `/nests/${pub}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey)).status,
    ).toBe(200);
    const page = await post(priya, `/nests/${pub}/nodes`, { title: "Public page", content: "hello" });
    expect(page.status).toBe(201);
    const r = await post(visitor, `/nests/${pub}/nodes/${enc(page.data.node.id)}/annotations`, { body: `@${sal.email} look` });
    if (r.status === 201) {
      expect(r.data.needs_access).toBeUndefined();
      expect(r.data).not.toHaveProperty("nest_level");
    } else {
      expect(r.status).toBeGreaterThanOrEqual(400);
    }
    // Not on the roster: may not ask to invite, nor invite directly.
    expect((await post(visitor, `/nests/${pub}/access-requests`, { invite_email: sal.email })).status).toBeGreaterThanOrEqual(400);
    expect((await post(visitor, `/nests/${pub}/collaborators`, { email: sal.email, permission: "read" })).status).toBeGreaterThanOrEqual(400);
  });

  it("EX-9: a chat container nest (PO-1555 container_nests) offers no invite and takes no invite ask", async () => {
    const box = (await post(priya, "/nests", { name: "leads" })).data.nest.id as string;
    expect((await post(priya, `/nests/${box}/collaborators`, { email: vic.email, permission: "read" })).status).toBe(201);
    const page = await post(priya, `/nests/${box}/nodes`, { title: "Leads", content: "leads" });
    // Filed while the nest still took invites; approving after it became a container is refused.
    expect((await post(vic, `/nests/${box}/access-requests`, { invite_email: sal.email })).status).toBe(201);
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    // container_nests is development's table since #672 (migration 107_container_nests).
    // A container nest follows a PRIVATE channel's members, so make one: the
    // channel carries the private tag and Priya and Vic hold its member grants.
    const LEADS = "nodes/channels/leads-private";
    const now = new Date().toISOString();
    await db.run("INSERT INTO node_tag_index (nest_id, node_id, tag_name) VALUES (?, ?, 'private')", [nestId, LEADS]);
    for (const u of [priya, vic]) {
      await db.run(
        "INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at) VALUES (?, ?, 'document', ?, ?, 'read', ?, ?, ?)",
        [`g-${u.userId}`, nestId, LEADS, u.userId, priya.userId, now, now],
      );
    }
    await db.run(
      "INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at) VALUES (?, ?, ?, 'channel', ?, ?)",
      [box, nestId, LEADS, priya.userId, now],
    );
    const r = await commentOnDoc(priya, `@${sal.email}`, box, page.data.node.id);
    expect(r.needs_access).toBeUndefined();
    expect(r).not.toHaveProperty("nest_level");
    const ask = await post(vic, `/nests/${box}/access-requests`, { invite_email: sal.email });
    expect(ask.status).toBe(409);
    const early = ((await get(priya, `/nests/${box}/access-requests`)).data.requests as Array<{ id: string; requested_by: string }>).find(
      (p) => p.requested_by === sal.email,
    )!;
    expect((await post(priya, `/nests/${box}/access-requests/${early.id}/approve`, {})).status).toBe(409);
    expect((await get(sal, `/nests/${box}`)).status).toBe(404);
  });

  // PO-1853 EX-9 (friction audit FR-3) changed this: a typed full address is
  // offered "add them" with the directory off too, and the offer is the same
  // whether or not an account exists, so it still confirms nothing.
  it("EX-11 / PO-1853 EX-9: with the people directory off, a typed address confirms nothing (a real and a made-up one read alike)", async () => {
    process.env.PEOPLE_SUGGEST_ALL_USERS = "false";
    try {
      const made = "nobody-at-all@fernhill.test";
      const r = await postInBuilds(alex, `@${sal.email} and @${made} ping`);
      const strip = (o: Off | undefined) => (o ? { ...o, email: "", name: "", display_name: "" } : o);
      const real = r.needs_access?.find((o) => o.email === sal.email);
      const fake = r.needs_access?.find((o) => o.email === made);
      expect(real).toBeDefined();
      expect(strip(real)).toEqual(strip(fake));
    } finally {
      process.env.PEOPLE_SUGGEST_ALL_USERS = "true";
    }
  });

  it("EX-8: one person can have at most 10 invite asks waiting in a nest", async () => {
    const pendingOf = async () =>
      ((await get(vic, `/nests/${nestId}/access-requests`)).data.requests as Array<{ status: string; invited_by?: string }>).filter(
        (r) => r.status === "pending" && r.invited_by === vic.email,
      ).length;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      await resetAuthRateLimit();
      const u = await registerUser(app, `flood${i}@elsewhere.test`, `Flood ${i}`);
      const s = (await post(vic, `/nests/${nestId}/access-requests`, { invite_email: u.email })).status;
      statuses.push(s);
      if (s === 429) break;
      expect(s, `ask ${i}`).toBe(201);
    }
    expect(statuses.at(-1)).toBe(429);
    expect(await pendingOf()).toBe(10);
    // The cap is about the asker, so it answers the same for an address with no account.
    expect((await post(vic, `/nests/${nestId}/access-requests`, { invite_email: "nobody-at-cap@nowhere.test" })).status).toBe(429);
    await resetAuthRateLimit();
  });

  it("PO-1597 still holds: no mention, by anyone, added Sal", async () => {
    expect(await collaborators()).not.toContain(sal.email);
  });
});

/**
 * PO-1625 follow-up (tenancy audit 2026-12-05): on a server that hosts several
 * organizations, asking an owner to invite someone must not tell the asker
 * whether that address has an account. Carol owns Globex; Gil is a viewer
 * there. alice@acme.test has an account (Acme); nobody@nowhere.test has none.
 */
describe("PO-1625 follow-up: an invite ask reveals nothing about another organization's people", () => {
  let carol: User, gil: User, alice: User;
  let globex: string;
  const NOBODY = "nobody@nowhere.test";
  const blank = (text: string, email: string) => text.split(email).join("<email>");
  const raw = async (u: User, path: string, body: unknown) => {
    const res = await app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${u.apiKey}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };
  const toolIn = async (u: User, nest: string, name: string, args: Record<string, unknown>) => {
    const res = await app.request(`/nests/${nest}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${u.apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json")
      ? await res.json()
      : JSON.parse(((await res.text()).split("\n").find((l: string) => l.startsWith("data: ")) ?? "data: {}").slice(6));
    return body.result ?? body;
  };

  beforeAll(async () => {
    await resetAuthRateLimit();
    carol = await registerUser(app, "carol@globex.test", "Carol Globex");
    gil = await registerUser(app, "gil@globex.test", "Gil Globex");
    alice = await registerUser(app, "alice@acme.test", "Alice Acme");
    await resetAuthRateLimit();
    globex = (await post(carol, "/nests", { name: "Globex" })).data.nest.id;
    expect((await post(carol, `/nests/${globex}/collaborators`, { email: gil.email, permission: "read" })).status).toBe(201);
  });

  it("EX-13: REST answers byte for byte the same for an account and an address with none, first ask and again", async () => {
    for (let round = 0; round < 2; round++) {
      const existing = await raw(gil, `/nests/${globex}/access-requests`, { invite_email: alice.email });
      const missing = await raw(gil, `/nests/${globex}/access-requests`, { invite_email: NOBODY });
      expect(existing.status, existing.text).toBe(201);
      expect(missing.status, missing.text).toBe(201);
      expect(blank(existing.text, alice.email)).toBe(blank(missing.text, NOBODY));
      expect(existing.text).not.toContain(alice.userId);
    }
    // The legitimate ask still reaches the owner; the one for no account files nothing.
    const pending = (await get(carol, `/nests/${globex}/access-requests`)).data.requests as Array<{ requested_by: string }>;
    expect(pending.map((p) => p.requested_by).sort()).toEqual([alice.email]);
  });

  it("EX-13: the owner asking answers the same too, and a malformed address is refused the same way for all", async () => {
    const a = await raw(carol, `/nests/${globex}/access-requests`, { invite_email: "someone@acme.test" });
    const b = await raw(carol, `/nests/${globex}/access-requests`, { invite_email: "noone@nowhere.test" });
    expect(a.status).toBe(201);
    expect(blank(a.text, "someone@acme.test")).toBe(blank(b.text, "noone@nowhere.test"));
    expect((await raw(gil, `/nests/${globex}/access-requests`, { invite_email: "not-an-address" })).status).toBe(400);
  });

  it("the owner's own invite ask is filed but does not notify that owner", async () => {
    const asked = async () => (await inbox(carol)).filter((n) => n.kind === "access_requested" && n.nest_id === globex).length;
    const before = await asked();
    expect((await post(carol, `/nests/${globex}/access-requests`, { invite_email: visitor.email })).status).toBe(201);
    const pending = (await get(carol, `/nests/${globex}/access-requests`)).data.requests as Array<{ requested_by: string }>;
    expect(pending.map((p) => p.requested_by)).toContain(visitor.email);
    expect(await asked()).toBe(before);
  });

  it("EX-13: MCP context_request_access answers the same for both", async () => {
    const existing = await toolIn(gil, globex, "context_request_access", { invite: alice.email });
    const missing = await toolIn(gil, globex, "context_request_access", { invite: NOBODY });
    expect(existing.isError ?? false).toBe(false);
    expect(blank(JSON.stringify(existing), alice.email)).toBe(blank(JSON.stringify(missing), NOBODY));
    expect(JSON.stringify(existing)).not.toContain(alice.userId);
  });

  it("EX-13: an account that can already open a public nest answers like an unknown address", async () => {
    const pub = (await post(carol, "/nests", { name: "Globex Public" })).data.nest.id as string;
    expect(
      (await jsonRequest(app, "PATCH", `/nests/${pub}/visibility`, { visibility: "public", acknowledge_public: true }, carol.apiKey)).status,
    ).toBe(200);
    expect((await post(carol, `/nests/${pub}/collaborators`, { email: gil.email, permission: "read" })).status).toBe(201);
    const existing = await raw(gil, `/nests/${pub}/access-requests`, { invite_email: alice.email });
    const missing = await raw(gil, `/nests/${pub}/access-requests`, { invite_email: NOBODY });
    expect(existing.status).toBe(201);
    expect(blank(existing.text, alice.email)).toBe(blank(missing.text, NOBODY));
    // Someone on the roster is a different answer, but the asker can see the roster anyway.
    expect((await raw(gil, `/nests/${pub}/access-requests`, { invite_email: carol.email })).status).toBe(400);
  });
});
