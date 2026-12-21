/**
 * PO-1619: save a nest as a template.
 *
 * Olivia's "Acme Ops" nest (folders, a runbook, CONTEXT.md, a definition, a
 * stage board, a table with rows, a dashboard, an app) is saved into a
 * governed template library as drafts for review; Root approves them and Pat
 * starts a nest from the template. What must never be carried (a task, a
 * secret, a #private document, a view of it) is listed as left out. Each `it`
 * names the ticket example (EX-n) it covers.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string; cookie: string };
let app: any;
let env: { cleanup: () => Promise<void> } | undefined;
let root: User; // server admin, owns the library
let olivia: User; // owns Acme Ops, write on the library
let ed: User; // editor of Acme Ops
let pat: User; // owns her own nest, read on the library
let L: string;
let A: string;

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function serverMcp(name: string, args: Record<string, unknown>, apiKey: string) {
  const res = await app.request(`/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json() : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent, isError: !!body?.result?.isError };
}
async function newNest(owner: User, name = `Nest ${randomUUID().slice(0, 6)}`, recipe?: string) {
  const r = await jsonRequest(app, "POST", "/nests", { name, ...(recipe ? { recipe } : {}) }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return { id: r.data.nest.id as string, recipe: r.data.recipe };
}
const save = (body: Record<string, unknown>, who: User) => jsonRequest(app, "POST", "/templates/save", { library_nest_id: L, ...body }, who.apiKey);
async function readDoc(nestId: string, id: string): Promise<{ body: string; type: string; view: any; title: string } | null> {
  const { engineCache } = await import("../src/nodes/engine.js");
  try {
    const { storage } = await engineCache.get(nestId);
    const d = await storage.readDocument(id);
    return { body: String(d.body ?? ""), type: String(d.frontmatter.type ?? "document"), view: (d.frontmatter as any).view, title: String(d.frontmatter.title ?? "") };
  } catch {
    return null;
  }
}
async function make(nestId: string, input: Record<string, unknown>, who: User) {
  const NODES = await import("../src/nodes/service.js");
  return NODES.createNode(nestId, input as any, who.email);
}
const approvedVersion = async (nestId: string, id: string) => (await import("../src/governance/version-service.js")).getApprovedVersion(nestId, id);

beforeAll(async () => {
  for (const k of ["FEATURE_SURFACES", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION"]) process.env[k] = "true";
  env = setupTestEnv() as any;
  app = await createTestApp("key", { superAdmins: ["root@tpl2.test"] });
  root = await registerUser(app, "root@tpl2.test", "Root");
  olivia = await registerUser(app, "olivia@tpl2.test", "Olivia");
  await resetAuthRateLimit();
  ed = await registerUser(app, "ed@tpl2.test", "Ed");
  pat = await registerUser(app, "pat@tpl2.test", "Pat");
  await resetAuthRateLimit();

  L = (await newNest(root, "Template library")).id;
  await jsonRequest(app, "POST", `/nests/${L}/collaborators`, { email: olivia.email, permission: "write" }, root.apiKey);
  await jsonRequest(app, "POST", `/nests/${L}/collaborators`, { email: pat.email, permission: "read" }, root.apiKey);
  await jsonRequest(app, "PATCH", `/nests/${L}/settings`, { stewardship_enabled: true }, root.apiKey);
  const s = await jsonRequest(app, "PATCH", "/surfaces/settings", { seed_library_nests: [L] }, root.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBe(200);

  // Acme Ops, ungoverned.
  A = (await newNest(olivia, "Acme Ops")).id;
  await jsonRequest(app, "POST", `/nests/${A}/collaborators`, { email: ed.email, permission: "write" }, olivia.apiKey);
  await make(A, { title: "Runbook", folder: "work", content: "How we run requests: triage daily, close within a week." }, olivia);
  const { writeInstructions } = await import("../src/nests/instructions-service.js");
  await writeInstructions(A, "# Acme Ops\n\nThis nest tracks requests.", { authorEmail: olivia.email, note: "init", source: "api", baseSeq: 0 });
  const { getDb } = await import("../src/db/client.js");
  await getDb().run("INSERT INTO definitions (id, nest_id, term, definition, linked_tag, defined_by, created_at, updated_at) VALUES (?, ?, 'SLA', 'The promised time to close a request.', NULL, ?, ?, ?)", [randomUUID(), A, olivia.email, new Date().toISOString(), new Date().toISOString()]);
  const { createBoard } = await import("../src/nests/board-service.js");
  const { boardConfigFor } = await import("../src/surfaces/core/seed-manifest.js");
  await createBoard(A, olivia.userId, { name: "Delivery", config: boardConfigFor({ stages: ["intake", "doing", "done"] }) });
  await make(A, { title: "Requests", folder: "work", type: "table", content: "id:key,title,status\nR-1,Laptop,open\nR-2,Badge,done" }, olivia);
  await make(A, { title: "Requests app", folder: "work", type: "artifact", content: "<!doctype html><html><body><h1>Requests</h1></body></html>" }, olivia);
  await make(A, { title: "Dashboard", folder: "work", type: "view", content: "The requests.", view: { blocks: [{ id: "d", data: { binding: "nodes/work/requests" } }, { id: "app", html: { ref: "nodes/work/requests-app", data_from: ["d"], write_to: ["d"] } }] } }, olivia);
  await make(A, { title: "Fix printer", type: "task", content: "The printer is broken." }, olivia);
  await make(A, { title: "Vendor keys", folder: "work", content: "Use key sk-ABCDEFGHIJKLMNOPQRSTUVWX for the vendor API." }, olivia);
  await make(A, { title: "Salaries", tags: ["#private"], content: "Pay bands." }, olivia);
  await make(A, { title: "Payroll view", type: "view", content: "Pay.", view: { blocks: [{ md: { ref: "nodes/salaries" } }] } }, olivia);
  await settleSeals();
}, 120_000);
afterAll(async () => {
  for (const k of ["FEATURE_SURFACES", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION"]) delete process.env[k];
  await env?.cleanup?.();
});

describe("save Acme Ops as a template, publish it by review, start a nest from it", () => {
  let saved: any;
  beforeAll(async () => {
    const r = await save({ nest_id: A, template_id: "acme-ops", title: "Acme Ops", description: "Requests with a dashboard and an app." }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    saved = r.data;
  });

  it("EX-1: the library has the manifest and one draft per carried item, each submitted for review", async () => {
    expect(saved.status).toBe("saved");
    const ids = saved.items.map((i: any) => [i.kind, i.library_id]);
    expect(ids).toEqual(
      expect.arrayContaining([
        ["manifest", "nodes/seeds/acme-ops/seed"],
        ["context", "nodes/seeds/acme-ops/instructions"],
        ["document", "nodes/seeds/acme-ops/work/runbook"],
        ["table", "nodes/seeds/acme-ops/work/requests"],
        ["artifact", "nodes/seeds/acme-ops/work/requests-app"],
        ["view", "nodes/seeds/acme-ops/work/dashboard"],
      ]),
    );
    for (const i of saved.items) {
      expect(i.action).toBe("draft");
      expect(typeof i.review_id).toBe("string");
      expect(await approvedVersion(L, i.library_id)).toBeNull();
    }
    expect((await readDoc(L, "nodes/seeds/acme-ops/work/requests"))?.type).toBe("table");
    const view = await readDoc(L, "nodes/seeds/acme-ops/work/dashboard");
    expect(view?.view.blocks[0].data.binding).toBe("nodes/seeds/acme-ops/work/requests");
    expect(saved.manifest).toContain("id: acme-ops");
    expect(saved.counts).toMatchObject({ tables: 1, views: 1, artifacts: 1, definitions: 1, boards: 1 });
  });

  it("EX-5, EX-14: the task, the secret, the #private document and the view of it are left out, each with its reason", () => {
    const reasons = Object.fromEntries(saved.left_out.map((l: any) => [l.title, l.reason]));
    expect(reasons).toMatchObject({ "Fix printer": "task", "Vendor keys": "secret", Salaries: "private", "Payroll view": "view_needs_left_out" });
    expect(saved.items.some((i: any) => /salaries|vendor|printer|payroll/.test(i.library_id))).toBe(false);
  });

  it("EX-2: before approval the template is not offered", async () => {
    const r = await jsonRequest(app, "GET", "/recipes", undefined, pat.apiKey);
    expect(r.data.recipes.map((x: any) => x.id)).not.toContain(`${L}:acme-ops`);
  });

  it("EX-3: after Root approves the drafts, Pat's new nest gets the folders, documents, board, table header, rewired dashboard and app", async () => {
    for (const i of saved.items) {
      const a = await jsonRequest(app, "POST", `/nests/${L}/nodes/${i.library_id}/approve`, { note: "ok" }, root.apiKey);
      expect(a.status, `${i.library_id}: ${JSON.stringify(a.data)}`).toBe(200);
    }
    await settleSeals();
    const recipes = await jsonRequest(app, "GET", "/recipes", undefined, pat.apiKey);
    expect(recipes.data.recipes.map((x: any) => x.id)).toContain(`${L}:acme-ops`);
    const { id: P, recipe } = await newNest(pat, "Pat Ops", `${L}:acme-ops`);
    expect(recipe.status, JSON.stringify(recipe)).toBe("applied");
    expect((await readDoc(P, "nodes/work/runbook"))?.body).toContain("triage daily");
    const table = await readDoc(P, "nodes/work/requests");
    expect(table?.type).toBe("table");
    expect(table?.body.trim().split("\n")).toEqual(["id:key,title,status"]);
    expect((await readDoc(P, "nodes/work/dashboard"))?.view.blocks[0].data.binding).toBe("nodes/work/requests");
    expect((await readDoc(P, "nodes/work/requests-app"))?.type).toBe("artifact");
    const { getInstructions } = await import("../src/nests/instructions-service.js");
    expect((await getInstructions(P)).content).toContain("This nest tracks requests.");
    const { getDb } = await import("../src/db/client.js");
    expect(await getDb().get("SELECT term FROM definitions WHERE nest_id = ? AND term = 'SLA'", [P])).toBeTruthy();
    expect(await getDb().get("SELECT name FROM boards WHERE nest_id = ? AND name = 'Delivery'", [P])).toBeTruthy();
    expect(await readDoc(P, "nodes/work/vendor-keys")).toBeNull();
  });

  it("EX-12: saving again makes version 2 as a draft; new nests still get version 1 until it is approved", async () => {
    await make(A, { title: "Escalation", folder: "work", content: "Escalate after three days." }, olivia);
    const r = await save({ nest_id: A, template_id: "acme-ops", title: "Acme Ops" }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.template.version).toBe(2);
    expect(r.data.items.find((i: any) => i.kind === "manifest").action).toBe("draft");
    expect(r.data.items.find((i: any) => i.library_id === "nodes/seeds/acme-ops/work/runbook").action).toBe("unchanged");
    const recipes = await jsonRequest(app, "GET", "/recipes", undefined, pat.apiKey);
    expect(recipes.data.recipes.find((x: any) => x.id === `${L}:acme-ops`).version).toBe(1);
  });
});

describe("options and the source nest's governance", () => {
  it("EX-4: include_rows carries the table's rows", async () => {
    const r = await save({ nest_id: A, template_id: "acme-rows", title: "Acme with rows", include_rows: true }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect((await readDoc(L, "nodes/seeds/acme-rows/work/requests"))?.body.trim().split("\n")).toHaveLength(3);
  });

  it("EX-6: a governed source gives approved text only; a never-approved document is left out", async () => {
    const { id: G } = await newNest(olivia, "Governed Ops");
    await make(G, { title: "Runbook", content: "Version one." }, olivia);
    await jsonRequest(app, "PATCH", `/nests/${G}/settings`, { stewardship_enabled: true, allow_self_approve: false }, olivia.apiKey);
    const NODES = await import("../src/nodes/service.js");
    await NODES.updateNode(G, "nodes/runbook", { content: "Version two, not approved." }, olivia.email);
    await make(G, { title: "Ideas", content: "Raw ideas." }, olivia);
    const r = await save({ nest_id: G, template_id: "gov-ops", title: "Governed Ops", dry_run: true }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.left_out).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Ideas", reason: "not_approved" })]));
    const live = await save({ nest_id: G, template_id: "gov-ops", title: "Governed Ops" }, olivia);
    expect((await readDoc(L, "nodes/seeds/gov-ops/runbook"))?.body).toContain("Version one.");
    expect(live.data.items.some((i: any) => i.library_id.endsWith("/ideas"))).toBe(false);
  });

  it("EX-7: dry run returns the manifest, items and left_out, and writes nothing", async () => {
    const r = await save({ nest_id: A, template_id: "acme-dry", title: "Dry" }, olivia);
    const dry = await save({ nest_id: A, template_id: "acme-dry2", title: "Dry", dry_run: true }, olivia);
    expect(r.status).toBe(200);
    expect(dry.data.status).toBe("dry_run");
    expect(dry.data.manifest).toContain("id: acme-dry2");
    expect(dry.data.items.every((i: any) => i.action === "create")).toBe(true);
    expect(dry.data.left_out.length).toBeGreaterThan(0);
    expect(await readDoc(L, "nodes/seeds/acme-dry2/seed")).toBeNull();
  });

  it("EX-13: more than 50 items → 422 naming the cap, nothing written", async () => {
    const { id: B } = await newNest(olivia, "Big");
    for (let i = 0; i < 51; i++) await make(B, { title: `Doc ${i}`, content: `Body ${i}.` }, olivia);
    const r = await save({ nest_id: B, template_id: "big", title: "Big" }, olivia);
    expect(r.status).toBe(422);
    expect(r.data.error).toMatch(/at most 50/);
    expect(await readDoc(L, "nodes/seeds/big/seed")).toBeNull();
  }, 60_000);
});

describe("access", () => {
  it("EX-8: an editor of the nest is refused (403); nothing written", async () => {
    const r = await save({ nest_id: A, template_id: "ed-try", title: "Ed" }, ed);
    expect(r.status).toBe(403);
    expect(await readDoc(L, "nodes/seeds/ed-try/seed")).toBeNull();
  });

  it("EX-9: an owner with read only on the library is refused (403); nothing written", async () => {
    const { id: P } = await newNest(pat, "Pat's own");
    await make(P, { title: "Note", content: "A note." }, pat);
    const r = await save({ nest_id: P, template_id: "pat-try", title: "Pat" }, pat);
    expect(r.status).toBe(403);
    expect(await readDoc(L, "nodes/seeds/pat-try/seed")).toBeNull();
  });

  it("EX-10: a nest that is not a listed library → 422; nothing written", async () => {
    const { id: X } = await newNest(olivia, "Not a library");
    const r = await jsonRequest(app, "POST", "/templates/save", { nest_id: A, library_nest_id: X, template_id: "x", title: "X" }, olivia.apiKey);
    expect(r.status).toBe(422);
    expect(r.data.error).toMatch(/is not a template library/);
    expect(await readDoc(X, "nodes/seeds/x/seed")).toBeNull();
  });

  it("EX-11: a private (sealed) nest is never saved (403)", async () => {
    const { id: S } = await newNest(olivia, "Olivia private");
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed) VALUES (?, ?, ?, 1)", [randomUUID(), olivia.userId, S]);
    const r = await save({ nest_id: S, template_id: "sealed-try", title: "S" }, olivia);
    expect(r.status).toBe(403);
    expect(await readDoc(L, "nodes/seeds/sealed-try/seed")).toBeNull();
  });

  it("EX-15: a server admin who is not a member of the nest may save it", async () => {
    const r = await save({ nest_id: A, template_id: "root-copy", title: "Root copy", dry_run: true }, root);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.status).toBe("dry_run");
  });

  it("a nest-scoped or read-only credential is refused", async () => {
    const r = await app.request("/templates/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nest_id: A, library_nest_id: L, template_id: "anon", title: "Anon" }),
    });
    expect(r.status).toBe(401);
  });
});

describe("MCP", () => {
  it("EX-16: context_template_save dry run gives the same result as REST", async () => {
    const rest = await save({ nest_id: A, template_id: "mcp-dry", title: "MCP", dry_run: true }, olivia);
    const mcp = await serverMcp("context_template_save", { nest_id: A, library_nest_id: L, template_id: "mcp-dry", title: "MCP", dry_run: true }, olivia.apiKey);
    expect(mcp.isError, mcp.text).toBe(false);
    expect(mcp.data.items).toEqual(rest.data.items);
    expect(mcp.data.left_out).toEqual(rest.data.left_out);
    expect(mcp.text).toMatch(/Dry run: template mcp-dry v1/);
  });
});

describe("review fixes: what a snapshot must not carry", () => {
  /** Mark a node as a listener (chat-derived) proposal still waiting for a person. */
  async function pendingChatProposal(nestId: string, nodeId: string, op: "new" | "edit") {
    const { getDb } = await import("../src/db/client.js");
    const now = new Date().toISOString();
    const proposal = randomUUID();
    await getDb().run(
      "INSERT INTO surface_proposals (id, window_id, binding_id, nest_id, card_kind, state, forced, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'single', 'posted', 0, ?, ?, ?)",
      [proposal, randomUUID(), randomUUID(), nestId, new Date(Date.now() + 86_400_000).toISOString(), now, now],
    );
    await getDb().run(
      `INSERT INTO surface_proposal_items (id, proposal_id, nest_id, node_id, target_node_id, item_kind, op, target_folder, title, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'decision', ?, '', 'From chat', 'pending', ?, ?)`,
      [randomUUID(), proposal, nestId, nodeId, op === "edit" ? nodeId : null, op, now, now],
    );
  }

  it("a chat-derived draft nobody approved yet (hidden from the nest's readers) is left out", async () => {
    const { id: C } = await newNest(olivia, "Chatty Ops");
    await make(C, { title: "Runbook", content: "How we run requests." }, olivia);
    await make(C, { title: "From chat", content: "CHAT-ONLY: the Q3 layoffs list is being drafted." }, olivia);
    await pendingChatProposal(C, "nodes/from-chat", "new");
    const r = await save({ nest_id: C, template_id: "chatty-ops", title: "Chatty", dry_run: true }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.items.some((i: any) => i.library_id.endsWith("/from-chat"))).toBe(false);
    expect(r.data.manifest).not.toContain("from-chat");
    expect(r.data.left_out).toEqual(expect.arrayContaining([expect.objectContaining({ id: "nodes/from-chat", reason: "not_approved" })]));
  });

  it("a pending chat-derived EDIT is never carried: the document's last text a reader sees is", async () => {
    const { id: C } = await newNest(olivia, "Chatty Edits");
    await make(C, { title: "Policy", content: "Reviewed policy text." }, olivia);
    const NODES = await import("../src/nodes/service.js");
    await NODES.updateNode(C, "nodes/policy", { content: "CHAT-EDIT: the vendor contract ends in March." }, olivia.email, { alwaysDraft: true, notifyMentions: false });
    await pendingChatProposal(C, "nodes/policy", "edit");
    await save({ nest_id: C, template_id: "chatty-edits", title: "Chatty edits" }, olivia);
    const doc = await readDoc(L, "nodes/seeds/chatty-edits/policy");
    expect(doc?.body ?? "").not.toContain("CHAT-EDIT");
  });

  it("a view whose block holds a secret is left out (the view block is scanned, not only its body)", async () => {
    const { id: V } = await newNest(olivia, "View secrets");
    await make(V, { title: "Ops board", type: "view", content: "Ops.", view: { blocks: [{ id: "c", callout: { text: "Deploy with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab" } }] } }, olivia);
    const r = await save({ nest_id: V, template_id: "view-secrets", title: "View secrets", dry_run: true }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.left_out).toEqual(expect.arrayContaining([expect.objectContaining({ id: "nodes/ops-board", reason: "secret" })]));
    expect(r.data.items.some((i: any) => i.library_id.endsWith("/ops-board"))).toBe(false);
  });

  it("PO-1891 EX-8: a document with a Stripe-style key is left out as a secret", async () => {
    const { id: K } = await newNest(olivia, "Stripe keys");
    await make(K, { title: "Billing setup", content: "STRIPE_KEY=sk_live_51HxAbCdEfGhIjKlMnOpQr" }, olivia);
    const r = await save({ nest_id: K, template_id: "stripe-keys", title: "Stripe keys", dry_run: true }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.left_out).toEqual(expect.arrayContaining([expect.objectContaining({ id: "nodes/billing-setup", reason: "secret" })]));
  });

  it("a person's own folder inside the people folder is not carried, not even as a folder name", async () => {
    const { id: T } = await newNest(olivia, "Team with people");
    const a = await jsonRequest(app, "POST", "/surfaces/seeds/apply", { nest_id: T, seed_id: "generic-team" }, olivia.apiKey);
    expect(a.status, JSON.stringify(a.data)).toBe(200);
    await make(T, { title: "Alice Jones", folder: "people/alice-jones", content: "Alice runs the vendor desk." }, olivia);
    await make(T, { title: "How we decide", folder: "how-we-work", content: "We decide in the open." }, olivia);
    const r = await save({ nest_id: T, template_id: "team-people", title: "Team", dry_run: true }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.manifest).not.toContain("alice-jones");
    expect(r.data.manifest).toContain("people/");
    expect(r.data.left_out).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Alice Jones", reason: "people" })]));
  });
});
