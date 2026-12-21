/**
 * PO-1788: naming someone on a document who cannot edit it offers to add them
 * to the document or to the nest.
 *
 * A write that names people (an @mention in a document body or comment, or a
 * task assignee) answers with one report:
 *   needs_access: [{ name, email, display_name, in_nest, can_add: ("document"|"nest")[] }]
 *   node_id, nest_level: "write" (document) | "read" (channel)
 * It replaces PO-1625's not_in_nest / invite_action. The naming itself grants
 * nothing; the popup's choices are the ordinary share routes, run here as the
 * named principal.
 *
 * Example ids are the ticket's (EX-1 … EX-16). Fernhill seed: Priya owner,
 * Alex editor (write), Dana viewer (read), Vic viewer (read), Sal and Sam
 * accounts with no access, Ada a system account reading Fernhill.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const enc = encodeURIComponent;
type User = { apiKey: string; userId: string; email: string };
type Need = { name: string; email: string; display_name: string; in_nest: boolean; can_add: string[] };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User, sal: User, sam: User, visitor: User;
let ada: { email: string; id: string };
let nestId: string;
let serviceLine: string;
let pricing: string;
const BUILDS = "nodes/channels/builds";

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);
const patch = (u: User, path: string, body: unknown) => jsonRequest(app, "PATCH", path, body, u.apiKey);

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function tool(u: User, name: string, args: Record<string, unknown>, nest = nestId): Promise<any> {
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
}
const textOf = (r: any) => ((r?.content ?? []) as Array<{ text?: string }>).map((p) => p?.text ?? "").join("\n");

const emails = (n: Need[] | undefined) => (n ?? []).map((o) => o.email.toLowerCase()).sort();
const entry = (n: Need[] | undefined, email: string) => (n ?? []).find((o) => o.email.toLowerCase() === email);
const sorted = (a: string[] | undefined) => [...(a ?? [])].sort();

let docSeq = 0;
/** A fresh document owned by Priya, so one example's grants never leak into another. */
async function newDoc(title: string, nest = nestId): Promise<string> {
  const r = await post(priya, `/nests/${nest}/nodes`, { title: `${title} ${++docSeq}`, content: `# ${title}` });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}

/** Save a document body that names people; the response is the report. */
async function save(u: User, node: string, content: string, nest = nestId) {
  const r = await patch(u, `/nests/${nest}/nodes/${enc(node)}`, { content });
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data as { needs_access?: Need[]; node_id?: string; nest_level?: string; [k: string]: unknown };
}

async function comment(u: User, node: string, body: string, nest = nestId) {
  const r = await post(u, `/nests/${nest}/nodes/${enc(node)}/annotations`, { body });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data as { needs_access?: Need[]; node_id?: string; nest_level?: string; [k: string]: unknown };
}

/** "Can edit" = a content PATCH by that user: 200 vs 403. */
const editStatus = async (u: User, node: string) =>
  (await patch(u, `/nests/${nestId}/nodes/${enc(node)}`, { content: `edited by ${u.email} ${Date.now()}` })).status;

async function collabRows(nest = nestId) {
  const r = await get(priya, `/nests/${nest}/collaborators`);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.collaborators as Array<{ id: string; email: string; permission: string }>;
}
const collabOf = async (email: string) => (await collabRows()).find((c) => c.email.toLowerCase() === email);

async function grantsFor(email: string) {
  const r = await get(priya, `/nests/${nestId}/grants`);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return (r.data.grants as Array<{ id: string; target_type: string; target: string; email: string | null; role: string }>).filter(
    (g) => (g.email ?? "").toLowerCase() === email,
  );
}

async function requestsFor(email: string) {
  const r = await get(priya, `/nests/${nestId}/access-requests?status=all`);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return (
    r.data.requests as Array<{
      id: string;
      requested_by: string;
      invited_by?: string | null;
      target_type: string;
      target_id: string | null;
      level: string;
      status: string;
    }>
  ).filter((x) => x.requested_by.toLowerCase() === email);
}

async function inbox(u: User) {
  const r = await get(u, "/me/notifications");
  return (r.data.notifications ?? []) as Array<{ kind: string; message?: string; nest_id?: string }>;
}

async function removeCollaborator(email: string) {
  const row = await collabOf(email);
  if (row) expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBe(200);
}

async function removeGrants(email: string) {
  for (const g of await grantsFor(email)) {
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/grants/${g.id}`, undefined, priya.apiKey)).status).toBe(200);
  }
}

/** The report for a document names this person as EX-1 describes Dana for an owner. */
function expectOwnerOfferForReader(r: { needs_access?: Need[]; node_id?: string; nest_level?: string }, node: string) {
  const d = entry(r.needs_access, dana.email);
  expect(d, JSON.stringify(r.needs_access)).toBeTruthy();
  expect(d!.in_nest).toBe(true);
  expect(d!.display_name).toBe("Dana Viewer");
  expect(sorted(d!.can_add)).toEqual(["document", "nest"]);
  expect(r.node_id).toBe(node);
  expect(r.nest_level).toBe("write");
}

beforeAll(async () => {
  process.env.PEOPLE_SUGGEST_ALL_USERS = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana Viewer");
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
    [dana, "read"],
    [vic, "read"],
  ] as const) {
    const r = await post(priya, `/nests/${nestId}/collaborators`, { email: u.email, permission });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  expect((await post(priya, `/nests/${nestId}/channels`, { name: "builds", purpose: "Builds" })).status).toBeLessThan(300);
  const sl = await post(priya, `/nests/${nestId}/nodes`, { title: "Service Line", content: "# Service Line" });
  expect(sl.status, JSON.stringify(sl.data)).toBe(201);
  serviceLine = sl.data.node.id;
  const pr = await post(priya, `/nests/${nestId}/nodes`, { title: "Pricing", content: "# Pricing" });
  expect(pr.status, JSON.stringify(pr.data)).toBe(201);
  pricing = pr.data.node.id;

  // Ada: a system (service) account reading Fernhill.
  const sys = await post(priya, "/systems", { name: "Ada", capability: "read", nest_ids: [nestId] });
  expect(sys.status, JSON.stringify(sys.data)).toBe(201);
  ada = { email: String(sys.data.email).toLowerCase(), id: sys.data.id };
});

afterAll(() => {
  delete process.env.PEOPLE_SUGGEST_ALL_USERS;
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1788: naming someone who cannot edit a document offers to add them", () => {
  it("EX-1 an owner names a reader: Dana is listed with both add choices; nothing is granted", async () => {
    expect(await editStatus(dana, serviceLine)).toBe(403);
    const r = await save(priya, serviceLine, `# Service Line\n\nNext step: @${dana.email}`);
    expect(emails(r.needs_access)).toEqual([dana.email]);
    expectOwnerOfferForReader(r, serviceLine);
    // The PO-1625 keys only ever listed people outside the nest: none for a reader.
    expect(r).not.toHaveProperty("not_in_nest");
    expect(r).not.toHaveProperty("invite_action");
    expect(await editStatus(dana, serviceLine)).toBe(403);
  });

  it("EX-1 creating a document that names Dana reports her too, with the new document's id", async () => {
    const made = await post(priya, `/nests/${nestId}/nodes`, { title: "Kickoff notes", content: `Owner: @${dana.email}` });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    expectOwnerOfferForReader(made.data, made.data.node.id);
  });

  it("EX-13 after the EX-1 save, with nobody clicking: no grant, row unchanged, no request, Dana still cannot edit", async () => {
    // A save reports only newly named people, so name Dana on a document that did not name her.
    const node = await newDoc("Service Line EX-13");
    const r = await save(priya, node, `# Service Line\n\nNext step: @${dana.email}`);
    expect(emails(r.needs_access)).toEqual([dana.email]);
    expect(await grantsFor(dana.email)).toEqual([]);
    expect((await collabOf(dana.email))?.permission).toBe("read");
    expect(await requestsFor(dana.email)).toEqual([]);
    expect(await editStatus(dana, node)).toBe(403);
  });

  it("EX-2 add to this document lets Dana edit Service Line only", async () => {
    // Service Line already names Dana (EX-1); drop the name so this save names her anew.
    await save(priya, serviceLine, "# Service Line");
    const r = await save(priya, serviceLine, `# Service Line\n\n@${dana.email} please take this`);
    expect(entry(r.needs_access, dana.email)?.can_add ?? [], JSON.stringify(r.needs_access)).toContain("document");
    const g = await post(priya, `/nests/${nestId}/grants`, { target_type: "document", target: r.node_id, email: dana.email, role: "write" });
    expect(g.status, JSON.stringify(g.data)).toBe(201);
    expect(await editStatus(dana, serviceLine)).toBe(200);
    expect(await editStatus(dana, pricing)).toBe(403);
    expect((await collabOf(dana.email))?.permission).toBe("read");
    // Now she can edit it, so naming her again lists nobody.
    await save(priya, serviceLine, "# Service Line");
    const again = await save(priya, serviceLine, `# Service Line\n\n@${dana.email} thanks`);
    expect(again.needs_access).toBeUndefined();
  });

  it("EX-3 an owner comments Sal and adds him to the nest: write collaborator through the share route, normal invite", async () => {
    const node = await newDoc("Service Line EX-3");
    const r = await comment(priya, node, `@${sal.email} can you review?`);
    const s = entry(r.needs_access, sal.email);
    expect(s, JSON.stringify(r)).toBeTruthy();
    expect(s!.in_nest).toBe(false);
    expect(s!.can_add).toContain("nest");
    expect(r.node_id).toBe(node);
    expect(r.nest_level).toBe("write");
    expect(await collabOf(sal.email)).toBeUndefined();

    const add = await post(priya, `/nests/${nestId}/collaborators`, { email: sal.email, permission: "write" });
    expect(add.status, JSON.stringify(add.data)).toBe(201);
    expect((await collabOf(sal.email))?.permission).toBe("write");
    expect((await inbox(sal)).some((n) => n.kind === "nest_invite" && n.nest_id === nestId)).toBe(true);
    expect(await editStatus(sal, node)).toBe(200);
    await removeCollaborator(sal.email);
  });

  it("EX-4 Not now on Sam: Sam is listed, and after Not now there is no collaborator row, grant or request", async () => {
    const node = await newDoc("Service Line EX-4");
    const r = await save(priya, node, `cc @${sam.email}`);
    const s = entry(r.needs_access, sam.email);
    expect(s, JSON.stringify(r)).toBeTruthy();
    expect(s!.in_nest).toBe(false);
    // Not now sends nothing to the server.
    expect(await collabOf(sam.email)).toBeUndefined();
    expect(await grantsFor(sam.email)).toEqual([]);
    expect(await requestsFor(sam.email)).toEqual([]);
    expect((await get(sam, `/nests/${nestId}`)).status).toBe(404);
  });

  it("EX-5 an editor names Sal and Dana: Sal may be added to the nest only, Dana only asked for", async () => {
    const node = await newDoc("Service Line EX-5");
    const r = await save(alex, node, `# Service Line\n\n@${sal.email} and @${dana.email}`);
    expect(emails(r.needs_access)).toEqual([dana.email, sal.email].sort());
    const s = entry(r.needs_access, sal.email)!;
    expect(s.in_nest).toBe(false);
    expect(s.can_add).toEqual(["nest"]);
    const d = entry(r.needs_access, dana.email)!;
    expect(d.in_nest).toBe(true);
    expect(d.can_add).toEqual([]);
    expect(r.node_id).toBe(node);
    expect(r.nest_level).toBe("write");
  });

  it("EX-5 Ask an owner for Dana files a write request for the document; Priya approves; Dana can edit it", async () => {
    const node = await newDoc("Service Line EX-5 ask");
    const r = await save(alex, node, `@${dana.email} over to you`);
    expect(entry(r.needs_access, dana.email)?.can_add).toEqual([]);

    const ask = await post(alex, `/nests/${nestId}/access-requests`, { invite_email: dana.email, node_id: node });
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    expect(ask.data.request.status).toBe("pending");
    expect(ask.data.request.target_type).toBe("node");
    expect(ask.data.request.target_id).toBe(node);
    expect(ask.data.request.level).toBe("write");
    expect(ask.data.request.requested_by).toBe(dana.email);
    expect(ask.data.request.invited_by).toBe(alex.email);
    // Same receipt shape as the PO-1625 invite ask: no request id, no user id.
    expect(ask.data.request).not.toHaveProperty("id");
    expect(ask.data.request).not.toHaveProperty("requester_id");
    expect(await editStatus(dana, node)).toBe(403);

    const filed = (await requestsFor(dana.email)).find((x) => x.target_id === node && x.status === "pending");
    expect(filed, "a pending write request for the document").toBeTruthy();
    expect(filed!.target_type).toBe("node");
    expect(filed!.level).toBe("write");
    expect(filed!.invited_by).toBe(alex.email);
    const ok = await post(priya, `/nests/${nestId}/access-requests/${filed!.id}/approve`, {});
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(await editStatus(dana, node)).toBe(200);
    expect(await editStatus(dana, pricing)).toBe(403);
    expect((await collabOf(dana.email))?.permission).toBe("read");
  });

  it("EX-5 MCP context_request_access { invite, id } files the same write request for someone in the nest", async () => {
    const node = await newDoc("Service Line EX-5 mcp");
    const r = await tool(alex, "context_request_access", { invite: dana.email, id: node, note: "MCP ask" });
    expect(r.isError ?? false, textOf(r)).toBe(false);
    expect(r.structuredContent?.requested_by).toBe(dana.email);
    expect(r.structuredContent?.invited_by).toBe(alex.email);
    const filed = (await requestsFor(dana.email)).find((x) => x.target_id === node && x.status === "pending");
    expect(filed, "a pending write request for the document").toBeTruthy();
    expect(filed!.target_type).toBe("node");
    expect(filed!.level).toBe("write");
  });

  it("access: Alex (editor) is refused Add to this document and a reader's level change", async () => {
    const node = await newDoc("Service Line access-alex");
    const r = await save(alex, node, `@${dana.email}`);
    expect(entry(r.needs_access, dana.email)?.can_add).toEqual([]);
    expect(
      (await post(alex, `/nests/${nestId}/grants`, { target_type: "document", target: node, email: dana.email, role: "write" })).status,
    ).toBe(403);
    const row = (await collabOf(dana.email))!;
    expect((await patch(alex, `/nests/${nestId}/collaborators/${row.id}`, { permission: "write" })).status).toBe(403);
    expect((await collabOf(dana.email))?.permission).toBe("read");
    expect(await grantsFor(dana.email).then((g) => g.filter((x) => x.target === node))).toEqual([]);
  });

  it("EX-6 a viewer names Sal: only Ask an owner; direct share and grant are refused", async () => {
    const r = await comment(vic, serviceLine, `@${sal.email} should see this`);
    const s = entry(r.needs_access, sal.email);
    expect(s, JSON.stringify(r)).toBeTruthy();
    expect(s!.in_nest).toBe(false);
    expect(s!.can_add).toEqual([]);
    expect(r.node_id).toBe(serviceLine);
    expect((await post(vic, `/nests/${nestId}/collaborators`, { email: sal.email, permission: "write" })).status).toBe(403);
    expect(
      (await post(vic, `/nests/${nestId}/grants`, { target_type: "document", target: serviceLine, email: sal.email, role: "write" })).status,
    ).toBe(403);
    expect(await collabOf(sal.email)).toBeUndefined();
    expect(await grantsFor(sal.email)).toEqual([]);
  });

  it("access: Vic (viewer) asking an owner for Sal is the PO-1625 nest-read invite ask", async () => {
    const r = await comment(vic, serviceLine, `@${sam.email} too`);
    expect(entry(r.needs_access, sam.email)?.can_add).toEqual([]);
    const ask = await post(vic, `/nests/${nestId}/access-requests`, { invite_email: sam.email });
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    expect(ask.data.request.target_type).toBe("nest");
    expect(ask.data.request.level).toBe("read");
    const pending = (await requestsFor(sam.email)).filter((x) => x.status === "pending");
    for (const p of pending) await post(priya, `/nests/${nestId}/access-requests/${p.id}/deny`, {});
  });

  it("EX-7 one save names Dana and Sal; Apply to all = Add to this document gives both a grant and nothing else", async () => {
    const node = await newDoc("Service Line EX-7");
    const r = await save(priya, node, `@${dana.email} and @${sal.email}`);
    expect(emails(r.needs_access)).toEqual([dana.email, sal.email].sort());
    for (const p of r.needs_access!) expect(p.can_add).toContain("document");
    for (const p of r.needs_access!) {
      const g = await post(priya, `/nests/${nestId}/grants`, { target_type: "document", target: r.node_id, email: p.email, role: "write" });
      expect(g.status, JSON.stringify(g.data)).toBe(201);
    }
    expect((await grantsFor(dana.email)).filter((g) => g.target === node).map((g) => g.role)).toEqual(["write"]);
    expect((await grantsFor(sal.email)).filter((g) => g.target === node).map((g) => g.role)).toEqual(["write"]);
    expect(await collabOf(sal.email)).toBeUndefined();
    expect((await collabOf(dana.email))?.permission).toBe("read");
    expect(await editStatus(dana, node)).toBe(200);
    expect(await editStatus(dana, pricing)).toBe(403);
    await removeGrants(sal.email);
  });

  it("EX-8 setting a task's assignee to Dana reports her as in EX-1", async () => {
    const t = await post(priya, `/nests/${nestId}/nodes`, { title: "Fix login", type: "task", content: "Login is broken" });
    expect(t.status, JSON.stringify(t.data)).toBe(201);
    const taskId = t.data.node.id as string;
    const r = await patch(priya, `/nests/${nestId}/nodes/${enc(taskId)}`, { assignee: dana.email });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(emails(r.data.needs_access)).toEqual([dana.email]);
    expectOwnerOfferForReader(r.data, taskId);
    expect(await editStatus(dana, taskId)).toBe(403);
  });

  it("EX-9 someone who can already edit is never listed: Priya names Alex and Dana, Alex names Priya and Dana", async () => {
    const a = await save(priya, await newDoc("Service Line EX-9a"), `@${alex.email} @${dana.email}`);
    expect(emails(a.needs_access)).toEqual([dana.email]);
    const b = await save(alex, await newDoc("Service Line EX-9b"), `@${priya.email} @${dana.email}`);
    expect(emails(b.needs_access)).toEqual([dana.email]);
    // Only people who can edit: nothing to report, so the keys are absent.
    const c = await save(priya, await newDoc("Service Line EX-9c"), `@${alex.email}`);
    expect(c.needs_access).toBeUndefined();
    expect(c).not.toHaveProperty("nest_level");
    // The writer naming themselves is never listed.
    const d = await save(alex, await newDoc("Service Line EX-9d"), `@${alex.email} @${dana.email}`);
    expect(emails(d.needs_access)).toEqual([dana.email]);
  });

  it("EX-10 MCP: context_update and context_comment carry needs_access; the text names the follow-up tool", async () => {
    const node = await newDoc("Service Line EX-10");
    const u = await tool(priya, "context_update", { id: node, content: `# Service Line\n\n@${dana.email} over MCP` });
    expect(u.isError ?? false, textOf(u)).toBe(false);
    expect(emails(u.structuredContent?.needs_access)).toEqual([dana.email]);
    expectOwnerOfferForReader(u.structuredContent ?? {}, node);
    expect(textOf(u)).toContain("context_grant");
    expect(textOf(u)).toContain("context_share_nest");
    expect(u.structuredContent).not.toHaveProperty("not_in_nest");

    const v = await tool(vic, "context_comment", { id: node, body: `@${sal.email} over MCP` });
    expect(v.isError ?? false, textOf(v)).toBe(false);
    const s = entry(v.structuredContent?.needs_access, sal.email);
    expect(s, JSON.stringify(v.structuredContent)).toBeTruthy();
    expect(s!.in_nest).toBe(false);
    expect(s!.can_add).toEqual([]);
    expect(textOf(v)).toContain("context_request_access");
    expect(textOf(v)).not.toContain("context_grant");
  });

  it("EX-10 MCP: context_create carries the same report", async () => {
    const c = await tool(priya, "context_create", { title: "Handover EX-10", content: `Hand over to @${dana.email}` });
    expect(c.isError ?? false, textOf(c)).toBe(false);
    expect(emails(c.structuredContent?.needs_access)).toEqual([dana.email]);
    expect(entry(c.structuredContent?.needs_access, dana.email)?.can_add.slice().sort()).toEqual(["document", "nest"]);
    expect(c.structuredContent?.nest_level).toBe("write");
    expect(typeof c.structuredContent?.node_id).toBe("string");
  });

  it("EX-11 a visitor on a public nest, not on its roster, is told nothing and may not add or ask", async () => {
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
    expect((await post(visitor, `/nests/${pub}/collaborators`, { email: sal.email, permission: "write" })).status).toBeGreaterThanOrEqual(400);
    expect(
      (await post(visitor, `/nests/${pub}/grants`, { target_type: "document", target: page.data.node.id, email: sal.email, role: "write" })).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await post(visitor, `/nests/${pub}/access-requests`, { invite_email: sal.email })).status).toBeGreaterThanOrEqual(400);
    expect(
      (await post(visitor, `/nests/${pub}/access-requests`, { invite_email: sal.email, node_id: page.data.node.id })).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it("EX-12 a chat container nest offers nothing for Sal or Dana", async () => {
    const box = (await post(priya, "/nests", { name: "leads" })).data.nest.id as string;
    expect((await post(priya, `/nests/${box}/collaborators`, { email: dana.email, permission: "read" })).status).toBe(201);
    const page = await post(priya, `/nests/${box}/nodes`, { title: "Leads", content: "leads" });
    expect(page.status).toBe(201);
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    // As in PO-1625 EX-9: a container nest follows a PRIVATE channel's members.
    const LEADS = "nodes/channels/leads-private";
    const now = new Date().toISOString();
    await db.run("INSERT INTO node_tag_index (nest_id, node_id, tag_name) VALUES (?, ?, 'private')", [nestId, LEADS]);
    for (const u of [priya, dana]) {
      await db.run(
        "INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at) VALUES (?, ?, 'document', ?, ?, 'read', ?, ?, ?)",
        [`g-box-${u.userId}`, nestId, LEADS, u.userId, priya.userId, now, now],
      );
    }
    await db.run(
      "INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at) VALUES (?, ?, ?, 'channel', ?, ?)",
      [box, nestId, LEADS, priya.userId, now],
    );
    const c = await comment(priya, page.data.node.id, `@${sal.email} @${dana.email}`, box);
    expect(c.needs_access).toBeUndefined();
    const s = await save(priya, page.data.node.id, `leads for @${sal.email} and @${dana.email}`, box);
    expect(s.needs_access).toBeUndefined();
    expect(s).not.toHaveProperty("nest_level");
    // Nor does it take an ask.
    expect((await post(priya, `/nests/${box}/access-requests`, { invite_email: sal.email })).status).toBe(409);
    // Clean up the private-channel grant rows we wrote into Fernhill.
    await db.run("DELETE FROM grants WHERE id LIKE 'g-box-%'");
  });

  it("EX-14 a system account is never listed, even beside a reader who is", async () => {
    const node = await newDoc("Service Line EX-14");
    const r = await save(priya, node, `@${ada.email} and @${dana.email}`);
    expect(emails(r.needs_access)).toEqual([dana.email]);
    expect(entry(r.needs_access, ada.email)).toBeUndefined();
  });

  // PO-1853 EX-9: a typed full address is offered with the directory off too,
  // exactly as a made-up one would be, so the answer confirms no account.
  it("EX-15 / PO-1853 EX-9: with the people directory off, Sal's typed address is offered like any address, and Dana (on the roster) is listed", async () => {
    const node = await newDoc("Service Line EX-15");
    process.env.PEOPLE_SUGGEST_ALL_USERS = "false";
    try {
      const r = await save(priya, node, `@${sal.email} and @${dana.email}`);
      expect(emails(r.needs_access).sort()).toEqual([dana.email, sal.email].sort());
      expect(entry(r.needs_access, sal.email)).toMatchObject({ in_nest: false });
      expectOwnerOfferForReader(r, node);
    } finally {
      process.env.PEOPLE_SUGGEST_ALL_USERS = "true";
    }
  });

  // Rollup 4 red team, F2: with the directory off, the only choice the popup
  // offers an editor for a roster member (Ask an owner) answered 400.
  it("EX-15 with the people directory off, Ask an owner still works for someone on the roster; an outsider ask is still refused", async () => {
    const node = await newDoc("Service Line EX-15 ask");
    process.env.PEOPLE_SUGGEST_ALL_USERS = "false";
    try {
      const r = await save(alex, node, `@${dana.email} over to you`);
      expect(entry(r.needs_access, dana.email)?.can_add).toEqual([]);
      const ask = await post(alex, `/nests/${nestId}/access-requests`, { invite_email: dana.email, node_id: node });
      expect(ask.status, JSON.stringify(ask.data)).toBe(201);
      expect(ask.data.request.target_type).toBe("node");
      expect(ask.data.request.level).toBe("write");
      const outsider = await post(alex, `/nests/${nestId}/access-requests`, { invite_email: sal.email, node_id: node });
      const nobody = await post(alex, `/nests/${nestId}/access-requests`, { invite_email: "nobody@nowhere.test", node_id: node });
      expect(outsider.status).toBe(400);
      expect(outsider.data).toEqual(nobody.data);
    } finally {
      process.env.PEOPLE_SUGGEST_ALL_USERS = "true";
    }
  });

  it("EX-16 a channel post keeps the nest offer at read level and never a document choice", async () => {
    const r = await comment(alex, BUILDS, `Build is red, @${sal.email} and @${dana.email}`);
    // Dana is in the nest and can read the channel: only Sal.
    expect(emails(r.needs_access)).toEqual([sal.email]);
    expect(entry(r.needs_access, sal.email)!.in_nest).toBe(false);
    expect(entry(r.needs_access, sal.email)!.can_add).toEqual(["nest"]);
    expect(r.nest_level).toBe("read");
    expect(r.node_id).toBe(BUILDS);
    // Even the owner gets no document choice in a channel.
    const o = await comment(priya, BUILDS, `@${sal.email} ping`);
    expect(entry(o.needs_access, sal.email)!.can_add).toEqual(["nest"]);
    expect(o.nest_level).toBe("read");
    // The add is the PO-1625 share at read level.
    const add = await post(alex, `/nests/${nestId}/collaborators`, { email: sal.email, permission: "read" });
    expect(add.status, JSON.stringify(add.data)).toBe(201);
    expect((await collabOf(sal.email))?.permission).toBe("read");
    await removeCollaborator(sal.email);
  });

  it("access: for an owner, Add to the nest for a reader is the level change; Dana can then edit every document", async () => {
    const node = await newDoc("Service Line level");
    const r = await save(priya, node, `@${dana.email}`);
    expect(entry(r.needs_access, dana.email)?.can_add ?? [], JSON.stringify(r.needs_access)).toContain("nest");
    const row = (await collabOf(dana.email))!;
    try {
      const up = await patch(priya, `/nests/${nestId}/collaborators/${row.id}`, { permission: "write" });
      expect(up.status, JSON.stringify(up.data)).toBe(200);
      expect(await editStatus(dana, node)).toBe(200);
      expect(await editStatus(dana, pricing)).toBe(200);
    } finally {
      await patch(priya, `/nests/${nestId}/collaborators/${row.id}`, { permission: "read" });
    }
  });

  it("PO-1597 still holds: no naming, by anyone, added Sal, Sam or Ada's access", async () => {
    expect(await collabOf(sal.email)).toBeUndefined();
    expect(await collabOf(sam.email)).toBeUndefined();
    expect((await get(sam, `/nests/${nestId}`)).status).toBe(404);
  });
});
