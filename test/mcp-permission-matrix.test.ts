/**
 * Per-nest MCP permission matrix — every role class against the transport
 * and the tool-level gates.
 *
 * The transport (POST /nests/:id/mcp) is read-tier: MCP is always POST, so
 * the middleware admits anyone with nest read; mutating tools enforce their
 * own permission inside runTool. Denials at the middleware come back as
 * JSON-RPC error envelopes so MCP clients show the reason instead of a
 * generic "no tools found".
 *
 * Roles covered:
 *   owner / admin / write / read  — collaborator tiers
 *   read + reviewer steward       — can approve, cannot create
 *   read + editor steward (nest)  — can create, cannot approve
 *   stranger (no access)          — 404 JSON-RPC
 *   nest-scoped key, wrong nest   — 403 JSON-RPC
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
} from "./helpers";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let nestId: string;
let sideNestId: string;

let owner: User;
let admin: User;
let writer: User;
let reader: User;
let reviewer: User; // read collab + nest-scope reviewer steward
let editorStew: User; // read collab + nest-scope editor steward
let stranger: User;
let scopedKey: string; // owner-2's key, scoped to sideNest

async function mcpCall(
  apiKey: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
  targetNest: string = nestId,
): Promise<{ status: number; body: any }> {
  const res = await app.request(`/nests/${targetNest}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json"))
    return { status: res.status, body: await res.json() };
  const text = await res.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
  return {
    status: res.status,
    body: dataLine ? JSON.parse(dataLine.slice("data: ".length)) : text,
  };
}

async function callTool(
  apiKey: string,
  name: string,
  args: Record<string, unknown>,
  id = 100,
): Promise<string> {
  const { status, body } = await mcpCall(
    apiKey,
    "tools/call",
    { name, arguments: args },
    id,
  );
  expect(status).toBe(200);
  expect(body.error).toBeUndefined();
  return body.result.content.map((c: any) => c.text).join("");
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");

  // 8 registrations from one test IP — clear the 3/hr register limit between
  // batches (see REGISTER_LIMIT in src/auth/routes.ts).
  owner = await registerUser(app, "owner@acme.com", "Owner");
  admin = await registerUser(app, "admin@acme.com", "Admin");
  writer = await registerUser(app, "writer@acme.com", "Writer");
  await resetAuthRateLimit();
  reader = await registerUser(app, "reader@acme.com", "Reader");
  reviewer = await registerUser(app, "reviewer@acme.com", "Reviewer");
  editorStew = await registerUser(app, "editor-steward@acme.com", "EditorStew");
  await resetAuthRateLimit();
  stranger = await registerUser(app, "stranger@acme.com", "Stranger");

  const nest = await jsonRequest(
    app,
    "POST",
    "/nests",
    { name: "Matrix Nest" },
    owner.apiKey,
  );
  nestId = nest.data.nest.id;

  await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title: "Runbook", content: "# Runbook\n\nSteps.", tags: ["ops"] },
    owner.apiKey,
  );

  for (const [user, permission] of [
    [admin, "admin"],
    [writer, "write"],
    [reader, "read"],
    [reviewer, "read"],
    [editorStew, "read"],
  ] as const) {
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/collaborators`,
      { email: user.email, permission },
      owner.apiKey,
    );
  }

  await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/stewards`,
    {
      scope: "nest",
      users: [
        { email: reviewer.email, role: "reviewer" },
        { email: editorStew.email, role: "editor" },
      ],
    },
    owner.apiKey,
  );

  // Pending review for the approve cases.
  await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title: "Draft Doc", content: "# Draft\n\nNeeds review." },
    owner.apiKey,
  );
  await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes/${encodeURIComponent("nodes/draft-doc")}/submit-review`,
    {},
    owner.apiKey,
  );

  // Second owner with a key scoped to their OWN nest — used against Matrix
  // Nest to exercise the wrong-scope denial.
  const owner2 = await registerUser(app, "owner2@acme.com", "Owner2");
  const side = await jsonRequest(
    app,
    "POST",
    "/nests",
    { name: "Side Nest" },
    owner2.apiKey,
  );
  sideNestId = side.data.nest.id;
  const rotate = await app.request("/auth/keys/rotate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner2.apiKey}`,
    },
    body: JSON.stringify({ nest_id: sideNestId }),
  });
  scopedKey = (await rotate.json()).api_key;
});

afterAll(() => env.cleanup());

describe("MCP transport access — tools/list per role", () => {
  it.each([
    ["owner", () => owner],
    ["admin collaborator", () => admin],
    ["write collaborator", () => writer],
    ["read collaborator", () => reader],
    ["reviewer steward (read collab)", () => reviewer],
    ["editor steward (read collab)", () => editorStew],
  ])("%s can list tools", async (_label, who) => {
    const { status, body } = await mcpCall(who().apiKey, "tools/list", {});
    expect(status).toBe(200);
    const names = body.result.tools.map((t: any) => t.name);
    expect(names).toContain("context_get");
    expect(names).toContain("context_create");
  });

  it.each([
    ["owner", () => owner],
    ["admin collaborator", () => admin],
    ["write collaborator", () => writer],
    ["read collaborator", () => reader],
    ["reviewer steward (read collab)", () => reviewer],
    ["editor steward (read collab)", () => editorStew],
  ])("%s can call a read tool", async (_label, who) => {
    const text = await callTool(who().apiKey, "context_get", {
      title: "Runbook",
    });
    expect(text).toContain("Runbook");
  });
});

describe("context_create — write gate per role", () => {
  it.each([
    ["owner", () => owner, "By Owner"],
    ["admin collaborator", () => admin, "By Admin"],
    ["write collaborator", () => writer, "By Writer"],
    ["editor steward (read collab)", () => editorStew, "By Editor Steward"],
  ])("%s can create", async (_label, who, title) => {
    const text = await callTool(who().apiKey, "context_create", {
      title,
      content: "created via MCP",
    });
    expect(text).toContain("Created node");
  });

  it.each([
    ["read collaborator", () => reader],
    ["reviewer steward (read collab)", () => reviewer],
  ])("%s is denied with a clear message", async (_label, who) => {
    const text = await callTool(who().apiKey, "context_create", {
      title: "Sneak",
      content: "nope",
    });
    expect(text).toMatch(/don't have permission to create/i);
  });

  // A denial used to be a bare prose sentence with isError unset — to a
  // machine caller indistinguishable from a successful empty result. The
  // refusal sentence leads unchanged; isError and the {code, message} payload
  // are the machine-readable half. Since CU-wdqcq041jn the prose goes on to
  // say how to ask for the access, and the payload carries the same
  // can_request_access / target / level fields the REST 403 does.
  it("the denial is machine-detectable and says how to ask for access", async () => {
    const denied = "You don't have permission to create documents in this nest.";
    const { body } = await mcpCall(
      reader.apiKey,
      "tools/call",
      { name: "context_create", arguments: { title: "Sneak Two", content: "nope" } },
      101,
    );
    expect(body.error).toBeUndefined();
    const text = body.result.content.map((c: { text: string }) => c.text).join("");
    expect(text.startsWith(`${denied}\n\n`)).toBe(true);
    expect(text).toMatch(/context_request_access/);
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent).toMatchObject({
      code: "UNAUTHORIZED_ACTION",
      message: text,
      can_request_access: true,
      target: { type: "nest" },
      level: "write",
    });
  });
});

describe("context_delete — write gate per role", () => {
  // Denials first: they must not consume the node the allowed case deletes.
  it.each([
    ["read collaborator", () => reader],
    ["reviewer steward (read collab)", () => reviewer],
  ])("%s is denied with a clear message", async (_label, who) => {
    // PO-1568: a published doc, so the reader sees it and the write gate answers.
    const text = await callTool(who().apiKey, "context_delete", {
      title: "Runbook",
    });
    expect(text).toMatch(/don't have permission to delete/i);
    // po-1761: a viewer can't request a deletion either, so no pointer to it.
    expect(text).not.toContain("context_request_deletion");
  });

  it("write collaborator can delete, and the node is gone", async () => {
    const text = await callTool(writer.apiKey, "context_delete", {
      title: "By Owner",
    });
    expect(text).toContain("Deleted node");
    const gone = await callTool(writer.apiKey, "context_delete", {
      title: "By Owner",
    });
    expect(gone).toMatch(/Node not found/i);
  });

  // The stewardship lock lives in shared service code that both REST and MCP
  // call. REST's 423 is covered in review-lock.test.ts; this asserts the same
  // refusal reaches an MCP caller as a readable reason rather than a bare 500.
  // Must leave "Draft Doc" intact — the approve cases below still need it.
  it("a node awaiting review cannot be deleted, permission notwithstanding", async () => {
    const { body } = await mcpCall(
      writer.apiKey,
      "tools/call",
      { name: "context_delete", arguments: { title: "Draft Doc" } },
      42,
    );
    const text = body.error
      ? body.error.message
      : (body.result?.content || []).map((c: any) => c.text).join("");
    expect(text).toMatch(/awaiting steward review|locked/i);
  });
});

describe("context_move — write gate per role", () => {
  it.each([
    ["read collaborator", () => reader],
    ["reviewer steward (read collab)", () => reviewer],
  ])("%s is denied with a clear message", async (_label, who) => {
    // PO-1568: a published doc, so the reader sees it and the write gate answers.
    const text = await callTool(who().apiKey, "context_move", {
      title: "Runbook",
      folder: "archive",
    });
    expect(text).toMatch(/don't have permission to move/i);
  });

  it("write collaborator can move, and the node answers at its new id", async () => {
    const text = await callTool(writer.apiKey, "context_move", {
      title: "By Admin",
      folder: "archive",
    });
    expect(text).toContain("Moved");
    expect(text).toContain("nodes/archive/by-admin");

    const again = await callTool(writer.apiKey, "context_move", {
      id: "nodes/archive/by-admin",
      folder: "archive",
    });
    expect(again).toMatch(/already at/i);
  });
});

describe("context_approve — governance gate per role", () => {
  // Order matters: denied attempts run BEFORE the reviewer resolves the
  // single pending review.
  it("editor steward cannot approve", async () => {
    const text = await callTool(editorStew.apiKey, "context_approve", {
      title: "Draft Doc",
    });
    expect(text).toMatch(/^Cannot approve:/);
  });

  it("PO-1568 read collaborator (non-steward) cannot approve: the draft in review answers as missing", async () => {
    const text = await callTool(reader.apiKey, "context_approve", {
      title: "Draft Doc",
    });
    expect(text).toMatch(/^Node not found: Draft Doc/);
  });

  it("reviewer steward can approve", async () => {
    const text = await callTool(reviewer.apiKey, "context_approve", {
      title: "Draft Doc",
    });
    expect(text).toContain("Approved");
  });
});

describe("MCP transport denials — JSON-RPC envelope with reason", () => {
  it("stranger (no collaborator row) gets 404 + explanation", async () => {
    const { status, body } = await mcpCall(
      stranger.apiKey,
      "tools/list",
      {},
      7,
    );
    expect(status).toBe(404);
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(7);
    expect(body.error.code).toBe(-32000);
    expect(body.error.message).toMatch(/Nest not found — .*share the nest/i);
  });

  it("nest-scoped key against another nest gets 403 + scope explanation", async () => {
    const { status, body } = await mcpCall(scopedKey, "tools/list", {}, 8);
    expect(status).toBe(403);
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(8);
    expect(body.error.message).toMatch(/scoped to nest/i);
    expect(body.error.message).toContain(sideNestId);
  });

  it("same scoped key works on its own nest", async () => {
    const { status, body } = await mcpCall(
      scopedKey,
      "tools/list",
      {},
      9,
      sideNestId,
    );
    expect(status).toBe(200);
    expect(body.result.tools.length).toBeGreaterThan(0);
  });

  // Regression for the ConnectModal key-scope trap: rotating with
  // nest_id: null must CLEAR the per-nest scope (omitting the field keeps
  // it), so a key minted by an older scoped build can be un-scoped. The
  // un-scoping has to come from the owner's session — a nest-scoped key may
  // neither create nests nor rotate keys (it would be minting itself a
  // whole-account key).
  it("rotate with nest_id: null clears the scope (from a session)", async () => {
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner2@acme.com", password: "testpass" }),
    });
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];

    // The scoped key itself can't un-scope or create a nest.
    const selfRotate = await jsonRequest(
      app, "POST", "/auth/keys/rotate", { nest_id: null }, scopedKey,
    );
    expect(selfRotate.status).toBe(403);
    expect(selfRotate.data.code).toBe("nest_scoped_key");
    const escape = await jsonRequest(app, "POST", "/nests", { name: "Escape" }, scopedKey);
    expect(escape.status).toBe(403);

    // owner2's second nest — the scoped key can't reach it (403)...
    const secondRes = await app.request("/nests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Side Nest 2" }),
    });
    expect(secondRes.status).toBe(201);
    const secondId = (await secondRes.json()).nest.id;
    const blocked = await mcpCall(scopedKey, "tools/list", {}, 10, secondId);
    expect(blocked.status).toBe(403);

    // ...rotate to user-level, and the fresh key reaches both nests.
    const rotate = await app.request("/auth/keys/rotate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ nest_id: null }),
    });
    expect(rotate.status).toBe(200);
    const userKey = (await rotate.json()).api_key;
    for (const target of [sideNestId, secondId]) {
      const { status } = await mcpCall(userKey, "tools/list", {}, 11, target);
      expect(status).toBe(200);
    }
  });
});
