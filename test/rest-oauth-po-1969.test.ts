/**
 * PO-1969: an app signed in with ContextNest can use the REST API as the
 * person.
 *
 * An OAuth access token minted for the REST resource (`<base>`, or the
 * nest-bound `<base>/nests/<id>`) is accepted on `/nests/*` and `/index`, as
 * the person who consented, with the scopes they consented to. A token minted
 * for `/mcp` is NOT accepted on REST, and a REST token is not accepted on
 * `/mcp`, `/admin`, `/auth` or `/oauth` (RFC 8707: the audience must match).
 *
 * One `it` per approved example (EX-1..EX-23), one per red-team denial
 * (EX-R1..EX-R17), plus one per access-table row that has no example id.
 * Tokens for the REST middleware tests are minted straight into the grant
 * store (issueTokens), so a failure there is about REST accepting the token,
 * not about the authorize flow; EX-18, EX-19, EX-23, EX-R13 and EX-R14 walk the
 * real authorize → token → refresh flow.
 *
 * Access-table decision (Misha, 2026-12-19): assets stay per nest. A
 * folder-limited member's REST token fetches any asset in the nest, exactly as
 * their session does. Nothing here asserts otherwise.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash, createHmac, randomBytes } from "crypto";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
} from "./helpers.js";

const BASE = "https://nest.example.com";
const APP_ORIGIN = "https://canvas.example";
const REDIRECT = `${APP_ORIGIN}/callback`;
const SSO_SECRET = "rest-oauth-po-1969-sso-secret";
const PRM = `${BASE}/.well-known/oauth-protected-resource`;
const LIMITED = "This connection is limited to one nest.";

type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let store: typeof import("../src/auth/oauth-store.js");
let db: () => ReturnType<typeof import("../src/db/client.js").getDb>;

let misha: User; // owner of N, N2, GOV, PUB, SCRATCH
let stacey: User; // write member of N and GOV, not a steward
let reed: User; // read-only member of N
let fay: User; // folder-limited member of N (write on nodes/gtm only)
let lee: User; // not a member of anything
let root: User; // server superadmin, member of nothing
let dana: User; // owner of the sealed personal nest PN

let N = ""; // Misha's main nest
let N2 = ""; // another nest Misha owns
let GOV = ""; // governed nest for the approve example
let PUB = ""; // public nest
let PN = ""; // Dana's sealed personal nest
let SCRATCH = ""; // a nest only the delete/archive denials touch
let SPEC = ""; // document in N (root folder)
let PLAN = ""; // document in N, folder gtm
let SECRET = ""; // document in N, folder eng
let OTHER = ""; // document in N2
let PUBDOC = ""; // document in PUB
let SEALED = ""; // document in PN
let STORY = ""; // Misha's draft in GOV, submitted for review
let VIDEO = ""; // /nests/N/assets/<uuid>.webm
let SEALED_ASSET = ""; // /nests/PN/assets/<uuid>.png
let canvasClientId = ""; // a registered client, for Connected apps

const VIDEO_SIZE = 2 * 1024 * 1024;
const VIDEO_BYTES = Uint8Array.from({ length: VIDEO_SIZE }, (_, i) => i % 251);
const PNG_BYTES = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (ch) => ch.charCodeAt(0),
);

// ─── Helpers ──────────────────────────────────────────────────────────────

/** Mint a token straight into the grant store, as /oauth/token would. */
async function mint(
  user: User,
  opts: { scope?: string; resource?: string | null; clientId?: string; clientName?: string } = {},
) {
  const issued = await store.issueTokens({
    userId: user.userId,
    clientId: opts.clientId ?? "po-1969-app",
    clientName: opts.clientName ?? "Product canvas",
    scope: opts.scope ?? "nests:read nests:write",
    resource: opts.resource === undefined ? BASE : opts.resource,
    withRefresh: false,
  });
  return issued.accessToken;
}

/** A request carrying `Authorization: Bearer <token>`. */
function bearer(
  method: string,
  path: string,
  token: string,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<Response> {
  return app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...extra,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const nodePath = (nest: string, id: string) => `/nests/${nest}/nodes/${id}`;
const commentsPath = (nest: string, id: string) => `/nests/${nest}/nodes/${id}/comments`;

async function commentCount(nest: string, id: string): Promise<number> {
  const r = await jsonRequest(app, "GET", commentsPath(nest, id), undefined, misha.apiKey);
  expect(r.status).toBe(200);
  return r.data.comments.length;
}

async function contentOf(nest: string, id: string): Promise<string> {
  const r = await jsonRequest(app, "GET", nodePath(nest, id), undefined, misha.apiKey);
  expect(r.status).toBe(200);
  return r.data.node.content as string;
}

/** The nest as its owner's key sees it (name, visibility, ...). */
async function nestAsOwner(nest: string) {
  const r = await jsonRequest(app, "GET", `/nests/${nest}`, undefined, misha.apiKey);
  return r;
}

async function nestCount(user: User): Promise<number> {
  const r = await jsonRequest(app, "GET", "/nests", undefined, user.apiKey);
  expect(r.status).toBe(200);
  return r.data.nests.length;
}

function upload(nest: string, key: string, name: string, bytes: Uint8Array<ArrayBuffer>, type: string) {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type }));
  return app.request(`/nests/${nest}/assets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
}

async function createDoc(nest: string, key: string, body: Record<string, unknown>): Promise<string> {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, key);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return (r.data.node?.id ?? r.data.id) as string;
}

async function addMember(nest: string, email: string, permission: "read" | "write") {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email, permission }, misha.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
}

/** A PromptOwl MCP service ticket (HS256), as promptowl-ticket-actor.test.ts mints. */
function mcpTicket(sub: string): string {
  const b64url = (input: string | Buffer) =>
    Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64url(JSON.stringify({ sub, aud: BASE, scope: "mcp", iat: now, exp: now + 300 }));
  return `${h}.${p}.${b64url(createHmac("sha256", SSO_SECRET).update(`${h}.${p}`).digest())}`;
}

function pkce() {
  const verifier = randomBytes(32).toString("hex");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function registerClient(name: string): Promise<string> {
  const res = await app.request("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT] }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).client_id as string;
}

function authorizeUrl(clientId: string, challenge: string, scope: string, resource: string) {
  return (
    `/oauth/authorize?response_type=code&client_id=${clientId}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=${encodeURIComponent(scope)}` +
    `&state=s1969&code_challenge=${challenge}&code_challenge_method=S256` +
    `&resource=${encodeURIComponent(resource)}`
  );
}

/** The consent page's hidden inputs (name → value), HTML entities decoded. */
function hiddenFields(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))
    out[m[1]] = m[2]
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  return out;
}

/** authorize → consent (allow) → code → token, for `resource`. */
async function connectThroughConsent(user: User, clientId: string, scope: string, resource: string) {
  const { verifier, challenge } = pkce();
  const authz = await app.request(authorizeUrl(clientId, challenge, scope, resource), {
    headers: { Cookie: user.cookie },
  });
  expect(authz.status, authz.headers.get("location") ?? "").toBe(200);
  const fields = hiddenFields(await authz.text());
  const decision = await app.request("/oauth/authorize/decision", {
    method: "POST",
    headers: { Cookie: user.cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, decision: "allow" }).toString(),
  });
  expect(decision.status).toBe(302);
  const code = new URL(decision.headers.get("location")!).searchParams.get("code");
  expect(code).toBeTruthy();
  const tokenRes = await app.request("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    }).toString(),
  });
  expect(tokenRes.status).toBe(200);
  return tokenRes.json();
}

function refresh(clientId: string, refreshToken: string, extra: Record<string, string> = {}) {
  return app.request("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refreshToken,
      ...extra,
    }).toString(),
  });
}

/** POST /mcp (or a per-nest /mcp) with an initialize call. */
function mcpInitialize(path: string, token: string) {
  return app.request(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "canvas", version: "1" } },
    }),
  });
}

/** 401 invalid_token, pointing at the REST resource's metadata. */
function expectInvalidTokenChallenge(res: Response) {
  expect(res.status).toBe(401);
  const h = res.headers.get("www-authenticate") || "";
  expect(h).toContain('error="invalid_token"');
  expect(h).toContain(`resource_metadata="${PRM}"`);
}

/** An authorize request refused with invalid_target on a page, never a redirect. */
async function expectInvalidTargetShown(resource: string) {
  const clientId = await registerClient("Product canvas");
  const { challenge } = pkce();
  const res = await app.request(authorizeUrl(clientId, challenge, "nests:read", resource), {
    headers: { Cookie: misha.cookie },
  });
  expect(res.headers.get("location"), resource).toBeNull();
  expect(res.status, resource).toBe(400);
  expect(await res.text(), resource).toContain("invalid_target");
}

// ─── Fixtures ─────────────────────────────────────────────────────────────

beforeAll(async () => {
  env = setupTestEnv();
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = BASE;
  process.env.OFFICIAL_COMMUNITY_SSO_SECRET = SSO_SECRET;
  // EX-R3 streams /me/stream; EX-R10 reaches a channel route.
  process.env.EXPERIMENTAL_DOC_STREAM = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { superAdmins: ["root@po1969.test"] });
  store = await import("../src/auth/oauth-store.js");
  const dbClient = await import("../src/db/client.js");
  db = () => dbClient.getDb();

  misha = await registerUser(app, "misha@po1969.test", "Misha");
  stacey = await registerUser(app, "stacey@po1969.test", "Stacey");
  reed = await registerUser(app, "reed@po1969.test", "Reed");
  await resetAuthRateLimit();
  fay = await registerUser(app, "fay@po1969.test", "Fay");
  lee = await registerUser(app, "lee@po1969.test", "Lee");
  root = await registerUser(app, "root@po1969.test", "Root");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@po1969.test", "Dana");
  await resetAuthRateLimit();

  N = (await jsonRequest(app, "POST", "/nests", { name: "Engineering Ops" }, misha.apiKey)).data.nest.id;
  N2 = (await jsonRequest(app, "POST", "/nests", { name: "Strategy Vault" }, misha.apiKey)).data.nest.id;
  GOV = (await jsonRequest(app, "POST", "/nests", { name: "Governed Stories" }, misha.apiKey)).data.nest.id;
  PUB = (await jsonRequest(app, "POST", "/nests", { name: "Public Handbook" }, misha.apiKey)).data.nest.id;
  SCRATCH = (await jsonRequest(app, "POST", "/nests", { name: "Scratch Nest" }, misha.apiKey)).data.nest.id;
  PN = (await jsonRequest(app, "POST", "/nests", { name: "Dana (private)" }, dana.apiKey)).data.nest.id;

  SPEC = await createDoc(N, misha.apiKey, { title: "Canvas Spec", content: "# Canvas spec\n\nThe canvas body." });
  PLAN = await createDoc(N, misha.apiKey, { title: "Launch Plan", content: "# Launch plan\n\nGTM body.", folder: "gtm" });
  SECRET = await createDoc(N, misha.apiKey, { title: "Eng Secret", content: "# Eng\n\nEng-only body.", folder: "eng" });
  OTHER = await createDoc(N2, misha.apiKey, { title: "Strategy Memo", content: "# Strategy\n\nStrategy body." });
  PUBDOC = await createDoc(PUB, misha.apiKey, { title: "Public Doc", content: "# Public\n\nAnyone may read this." });

  await addMember(N, stacey.email, "write");
  await addMember(N, reed.email, "read");
  {
    const g = await jsonRequest(
      app,
      "POST",
      `/nests/${N}/grants`,
      { target_type: "folder", target: "nodes/gtm", email: fay.email, role: "write" },
      misha.apiKey,
    );
    expect(g.status, JSON.stringify(g.data)).toBeLessThan(300);
  }

  {
    const up = await upload(N, misha.apiKey, "demo.webm", VIDEO_BYTES, "video/webm");
    expect(up.status).toBe(201);
    VIDEO = (await up.json()).url;
  }

  // Governed nest: stewardship on, self-approve off, no stewards. Stacey is a
  // write member, not a steward; Misha's story is waiting for review.
  expect((await jsonRequest(app, "PATCH", `/nests/${GOV}/settings`, { stewardship_enabled: true }, misha.apiKey)).status).toBe(200);
  await addMember(GOV, stacey.email, "write");
  STORY = await createDoc(GOV, misha.apiKey, { title: "Story Canvas", content: "# Story\n\nDraft." });
  {
    const s = await jsonRequest(app, "POST", `/nests/${GOV}/nodes/${STORY}/submit-review`, { note: "please review" }, misha.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBe(201);
  }

  {
    const v = await jsonRequest(app, "PATCH", `/nests/${PUB}/visibility`, { visibility: "public", acknowledge_public: true }, misha.apiKey);
    expect(v.status, JSON.stringify(v.data)).toBe(200);
  }

  // Dana's personal nest is sealed (Surfaces): server admins get no content.
  SEALED = await createDoc(PN, dana.apiKey, { title: "Sealed note", content: "sealedmarker personal content", folder: "inbox" });
  {
    const up = await upload(PN, dana.apiKey, "private.png", PNG_BYTES, "image/png");
    expect(up.status).toBe(201);
    SEALED_ASSET = (await up.json()).url;
  }
  await db().run(
    "INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id) VALUES (?, ?, ?)",
    ["po-1969-install", dana.userId, PN],
  );

  canvasClientId = await registerClient("Product canvas");
}, 120_000);

afterAll(() => {
  delete process.env.MCP_OAUTH_ENABLED;
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.OFFICIAL_COMMUNITY_SSO_SECRET;
  delete process.env.EXPERIMENTAL_DOC_STREAM;
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

// ─── Approved examples ────────────────────────────────────────────────────

describe("PO-1969: REST accepts an OAuth token minted for the REST resource", () => {
  it("EX-1: the owner's REST token reads a document, the same as his session", async () => {
    const token = await mint(misha);
    const res = await bearer("GET", nodePath(N, SPEC), token);
    expect(res.status).toBe(200);
    const viaToken = await res.json();

    const session = await app.request(nodePath(N, SPEC), { headers: { Cookie: misha.cookie } });
    expect(session.status).toBe(200);
    const viaSession = await session.json();
    expect(viaToken.node.id).toBe(viaSession.node.id);
    expect(viaToken.node.title).toBe(viaSession.node.title);
    expect(viaToken.node.content).toBe(viaSession.node.content);
    expect(viaToken.node.content).toContain("The canvas body.");
  });

  it("EX-2: the owner's REST token posts a comment as him, and the person mentioned is notified", async () => {
    const token = await mint(misha);
    const res = await bearer("POST", commentsPath(N, SPEC), token, { body: `@${stacey.email} please check` });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.comment.author).toBe(misha.email);
    expect(data.comment.body).toBe(`@${stacey.email} please check`);

    const inbox = await jsonRequest(app, "GET", "/me/notifications", undefined, stacey.apiKey);
    expect(inbox.status).toBe(200);
    const mentions = (inbox.data.notifications as Array<{ kind: string; node_id: string | null }>).filter(
      (n) => n.kind === "mention" && n.node_id === SPEC,
    );
    expect(mentions.length).toBeGreaterThan(0);
  });

  it("EX-3: (denied) a write member's REST token is refused approve on a story she is not a steward of, with the web app's reason, and nothing changes", async () => {
    const token = await mint(stacey);
    const before = await jsonRequest(app, "GET", `/nests/${GOV}/review-queue`, undefined, misha.apiKey);
    expect(before.status).toBe(200);
    const pendingBefore = before.data.requests.find((r: any) => r.nodeId === STORY);
    expect(pendingBefore).toBeTruthy();

    const viaToken = await bearer("POST", `/nests/${GOV}/nodes/${STORY}/approve`, token, { note: "ok" });
    expect(viaToken.status).toBe(403);
    const tokenBody = await viaToken.json();

    // The same person through the web app (her session) gets the same answer.
    const viaSession = await app.request(`/nests/${GOV}/nodes/${STORY}/approve`, {
      method: "POST",
      headers: { Cookie: stacey.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ note: "ok" }),
    });
    expect(viaSession.status).toBe(403);
    expect(tokenBody.error).toBe((await viaSession.json()).error);

    const after = await jsonRequest(app, "GET", `/nests/${GOV}/review-queue`, undefined, misha.apiKey);
    expect(after.data.requests.find((r: any) => r.nodeId === STORY)).toEqual(pendingBefore);
  });

  it("EX-4: the owner's REST token fetches a byte range of a video asset (206, Content-Range)", async () => {
    const token = await mint(misha);
    const res = await bearer("GET", VIDEO, token, undefined, { Range: "bytes=0-1048575" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe("video/webm");
    expect(res.headers.get("content-range")).toBe(`bytes 0-1048575/${VIDEO_SIZE}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(1048576);
    expect(Buffer.from(bytes).equals(Buffer.from(VIDEO_BYTES.subarray(0, 1048576)))).toBe(true);
  });

  it("EX-5: the owner's REST token fetches the whole asset with no Range (200, Accept-Ranges: bytes)", async () => {
    const token = await mint(misha);
    const res = await bearer("GET", VIDEO, token);
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("video/webm");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(VIDEO_SIZE);
  });

  it("EX-6: (denied) a non-member's REST token gets 404 for a document and an asset, the same as a missing document", async () => {
    const token = await mint(lee);
    const doc = await bearer("GET", nodePath(N, SPEC), token);
    expect(doc.status).toBe(404);
    const docBody = await doc.text();
    expect(docBody).not.toContain("The canvas body.");

    const asset = await bearer("GET", VIDEO, token);
    expect(asset.status).toBe(404);

    // The same answer as for a document that does not exist.
    const missing = await bearer("GET", nodePath(N, "nodes/no-such-document"), token);
    expect(missing.status).toBe(404);
    expect(JSON.parse(docBody)).toEqual(await missing.json());
  });

  // Coordinator ruling (2026-12-19): this must hold for a REST token even
  // though PO-1895 (no content for server admins by default) is not on this
  // branch — so it is a real test, not a todo.
  it("EX-7: (denied) a non-member server admin's REST token gets metadata only — no document body, no asset bytes (404)", async () => {
    const token = await mint(root);
    // Metadata: the nest itself answers.
    const meta = await bearer("GET", `/nests/${N}`, token);
    expect(meta.status).toBe(200);
    expect(await meta.text()).not.toContain("The canvas body.");

    const doc = await bearer("GET", nodePath(N, SPEC), token);
    expect(doc.status).toBe(404);
    expect(await doc.text()).not.toContain("The canvas body.");

    const asset = await bearer("GET", VIDEO, token);
    expect(asset.status).toBe(404);
    expect((await asset.arrayBuffer()).byteLength).toBeLessThan(VIDEO_SIZE);
  });

  it("EX-8: (denied) an expired REST token gets 401 invalid_token with resource_metadata", async () => {
    const clientId = "po-1969-expired";
    const token = await mint(misha, { clientId });
    expect((await bearer("GET", nodePath(N, SPEC), token)).status).toBe(200);

    await db().run(
      `UPDATE oauth_tokens SET expires_at = '${new Date(Date.now() - 3600_000).toISOString()}' WHERE client_id = ?`,
      [clientId],
    );
    for (const [method, path, body] of [
      ["GET", nodePath(N, SPEC), undefined],
      ["GET", VIDEO, undefined],
      ["POST", commentsPath(N, SPEC), { body: "late" }],
    ] as const) {
      expectInvalidTokenChallenge(await bearer(method, path, token, body));
    }
  });

  it("EX-9: (denied) a REST token for an app revoked under Connected apps gets 401 invalid_token", async () => {
    const token = await mint(misha, { clientId: canvasClientId });
    expect((await bearer("GET", nodePath(N, SPEC), token)).status).toBe(200);

    const off = await app.request(`/oauth/connected/${canvasClientId}`, {
      method: "DELETE",
      headers: { Cookie: misha.cookie },
    });
    expect(off.status).toBe(200);
    expectInvalidTokenChallenge(await bearer("GET", nodePath(N, SPEC), token));
  });

  it("EX-10: (denied) a token issued by another server does not resolve: 401 invalid_token", async () => {
    const foreign = randomBytes(32).toString("hex"); // 64 hex, unknown here
    expectInvalidTokenChallenge(await bearer("GET", nodePath(N, SPEC), foreign));
  });

  it("EX-11: (denied) a nests:read token posting a comment gets 403 insufficient_scope naming nests:write, and nothing is written", async () => {
    const token = await mint(misha, { scope: "nests:read" });
    const before = await commentCount(N, SPEC);
    const res = await bearer("POST", commentsPath(N, SPEC), token, { body: "should not land" });
    expect(res.status).toBe(403);
    const h = res.headers.get("www-authenticate") || "";
    expect(h).toContain('error="insufficient_scope"');
    expect(h).toContain("nests:write");
    expect(await commentCount(N, SPEC)).toBe(before);
  });

  it("EX-12: a nests:read token reads a document (200)", async () => {
    const token = await mint(misha, { scope: "nests:read" });
    const res = await bearer("GET", nodePath(N, SPEC), token);
    expect(res.status).toBe(200);
    expect((await res.json()).node.content).toContain("The canvas body.");
  });

  it("EX-13: (denied) a nest-bound REST token is refused on another nest the person owns: 403 \"This connection is limited to one nest.\"", async () => {
    const token = await mint(misha, { resource: `${BASE}/nests/${N}` });
    // It works on its own nest...
    expect((await bearer("GET", nodePath(N, SPEC), token)).status).toBe(200);
    // ...and nowhere else, even where Misha is the owner.
    const res = await bearer("GET", nodePath(N2, OTHER), token);
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).toContain(LIMITED);
    expect(text).not.toContain("Strategy body.");
    const write = await bearer("POST", commentsPath(N2, OTHER), token, { body: "cross-nest" });
    expect(write.status).toBe(403);
  });

  it("EX-14: a nest-bound REST token on GET /index lists only its nest", async () => {
    const token = await mint(misha, { resource: `${BASE}/nests/${N}` });
    const res = await bearer("GET", "/index", token);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Engineering Ops");
    expect(body).not.toContain("Strategy Vault");
    expect(body).not.toContain("Governed Stories");
    expect(body).not.toContain("Public Handbook");
  });

  it("EX-15: (denied) a /mcp token on REST gets 401 invalid_token: \"This token is for /mcp. Ask for the REST resource.\"", async () => {
    const token = await mint(misha, { resource: `${BASE}/mcp` });
    const res = await bearer("GET", nodePath(N, SPEC), token);
    expectInvalidTokenChallenge(res);
    const text = await res.text();
    expect(text).toContain("This token is for /mcp. Ask for the REST resource.");
    expect(text).not.toContain("The canvas body.");
  });

  it("EX-16: (denied) a REST token on POST /mcp gets 401 invalid_token (wrong audience)", async () => {
    const token = await mint(misha);
    const res = await mcpInitialize("/mcp", token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate") || "").toContain('error="invalid_token"');
  });

  it("EX-17: (denied) a REST token never reaches admin, auth, key or grant-management routes (401)", async () => {
    // root is a superadmin: a token that leaked through would get 200 here.
    const token = await mint(root);
    expect((await bearer("GET", "/admin/settings", token)).status).toBe(401);
    expect((await bearer("POST", "/auth/keys", token, { label: "via-oauth" })).status).toBe(401);
    expect((await bearer("GET", "/oauth/connected", token)).status).toBe(401);
    // No key was minted through it.
    const keys = await jsonRequest(app, "GET", "/auth/keys", undefined, root.apiKey);
    expect(JSON.stringify(keys.data)).not.toContain("via-oauth");
  });

  it("EX-18: the consent page for resource=<base> says \"<client name> wants to use your ContextNest nests as you (read and write)\"", async () => {
    const clientId = await registerClient("Product canvas");
    const { challenge } = pkce();
    const res = await app.request(authorizeUrl(clientId, challenge, "nests:read nests:write", BASE), {
      headers: { Cookie: misha.cookie },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Product canvas wants to use your ContextNest nests as you (read and write)");
  });

  it("EX-19: (denied) resource=https://evil.example is invalid_target, shown to the person, no redirect", async () => {
    await expectInvalidTargetShown("https://evil.example");
  });

  it("EX-20: a cnst_ key, a session cookie and an MCP ticket on /nests/* are unchanged (regression)", async () => {
    // cnst_ key
    const viaKey = await jsonRequest(app, "GET", nodePath(N, SPEC), undefined, misha.apiKey);
    expect(viaKey.status).toBe(200);
    expect(viaKey.data.node.content).toContain("The canvas body.");
    const keyComment = await jsonRequest(app, "POST", commentsPath(N, SPEC), { body: "via key" }, misha.apiKey);
    expect(keyComment.status).toBe(201);
    expect(keyComment.data.comment.author).toBe(misha.email);

    // A read-only cnst_ key still reads, and is still refused writes the old way.
    const ro = await jsonRequest(app, "POST", "/auth/keys", { label: "ro", nest_id: N, capability: "read" }, misha.apiKey);
    expect(ro.status, JSON.stringify(ro.data)).toBeLessThan(300);
    expect((await jsonRequest(app, "GET", nodePath(N, SPEC), undefined, ro.data.api_key)).status).toBe(200);
    const roWrite = await jsonRequest(app, "POST", commentsPath(N, SPEC), { body: "ro" }, ro.data.api_key);
    expect(roWrite.status).toBe(403);
    expect(roWrite.data.error).toMatch(/read-only/i);

    // Session cookie
    const viaSession = await app.request(nodePath(N, SPEC), { headers: { Cookie: misha.cookie } });
    expect(viaSession.status).toBe(200);

    // MCP ticket on a ticket-eligible /nests path
    const viaTicket = await bearer("GET", `/nests/${N}/nodes`, mcpTicket(misha.email));
    expect(viaTicket.status).toBe(200);

    // No credential at all: the old answers (a private nest's read is 404, a write is 401).
    expect((await app.request(nodePath(N, SPEC))).status).toBe(404);
    const none = await app.request(commentsPath(N, SPEC), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "anon" }),
    });
    expect(none.status).toBe(401);
    expect((await none.json()).code).toBe("missing_credentials");
  });

  it("EX-21: an anonymous GET on a public nest is unchanged; an anonymous write is still refused", async () => {
    const res = await app.request(nodePath(PUB, PUBDOC));
    expect(res.status).toBe(200);
    expect((await res.json()).node.content).toContain("Anyone may read this.");
    const write = await app.request(commentsPath(PUB, PUBDOC), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "anon" }),
    });
    expect(write.status).toBe(401);
  });

  it("EX-22: (denied) a server admin's REST token on a sealed personal nest gets 404 for a document and an asset, and the refusal is audited", async () => {
    const refusals = async () =>
      Number(
        ((await db().get(
          "SELECT COALESCE(SUM(refused), 0) AS n FROM surface_sealed_access_log WHERE nest_id = ? AND user_id = ?",
          [PN, root.userId],
        )) as { n: number | string }).n,
      );
    const token = await mint(root);
    const before = await refusals();

    const doc = await bearer("GET", nodePath(PN, SEALED), token);
    expect(doc.status).toBe(404);
    expect(await doc.text()).not.toContain("sealedmarker");
    const asset = await bearer("GET", SEALED_ASSET, token);
    expect(asset.status).toBe(404);

    // Audited exactly as for the admin's other credentials (the write is fire-and-forget).
    await new Promise((r) => setTimeout(r, 50));
    expect(await refusals()).toBeGreaterThan(before);

    // The owner's own REST token still reads it.
    const own = await bearer("GET", nodePath(PN, SEALED), await mint(dana));
    expect(own.status).toBe(200);
  });

  it("EX-23: a refreshed REST token keeps its resource and scopes", async () => {
    const clientId = await registerClient("Product canvas");
    const tok = await connectThroughConsent(misha, clientId, "nests:read nests:write", BASE);
    expect(tok.scope).toBe("nests:read nests:write offline_access");
    expect((await bearer("GET", nodePath(N, SPEC), tok.access_token)).status).toBe(200);

    const r1 = await refresh(clientId, tok.refresh_token);
    expect(r1.status).toBe(200);
    const next = await r1.json();
    expect(next.scope).toBe(tok.scope);
    // Still a REST token with write: works on REST, refused on /mcp.
    expect((await bearer("GET", nodePath(N, SPEC), next.access_token)).status).toBe(200);
    expect((await bearer("POST", commentsPath(N, SPEC), next.access_token, { body: "after refresh" })).status).toBe(201);
    expect((await mcpInitialize("/mcp", next.access_token)).status).toBe(401);
    // "A refresh cannot change the resource" is EX-R14.
  });
});

// ─── Red-team denials (s2-redteam, EX-R1..EX-R17) ─────────────────────────

describe("PO-1969 red team: denials a REST token must hit", () => {
  it("EX-R1: (denied) a nest-bound token on another nest's own routes (DELETE, PATCH, GET /nests/<other>) gets 403 \"This connection is limited to one nest.\"; nothing changes", async () => {
    const token = await mint(misha, { resource: `${BASE}/nests/${N}` });
    for (const [method, body] of [
      ["GET", undefined],
      ["PATCH", { name: "Renamed by a nest-bound app" }],
      ["DELETE", undefined],
    ] as const) {
      const res = await bearer(method, `/nests/${N2}`, token, body);
      expect(res.status, method).toBe(403);
      expect(await res.text(), method).toContain(LIMITED);
    }
    const n2 = await nestAsOwner(N2);
    expect(n2.status).toBe(200);
    expect(n2.data.nest?.name ?? n2.data.name).toBe("Strategy Vault");
    expect(await contentOf(N2, OTHER)).toContain("Strategy body.");
  });

  it("EX-R2: (denied) a nest-bound token cannot create a nest (POST /nests, POST /nests/import): 403, no nest created", async () => {
    const token = await mint(misha, { resource: `${BASE}/nests/${N}` });
    const before = await nestCount(misha);
    const create = await bearer("POST", "/nests", token, { name: "Made by a nest-bound app" });
    expect(create.status).toBe(403);
    const imp = await bearer("POST", "/nests/import", token, { name: "Imported by a nest-bound app" });
    expect(imp.status).toBe(403);
    expect(await nestCount(misha)).toBe(before);
  });

  it("EX-R3: a nest-bound token on GET /nests and GET /me/stream lists or streams only its nest", async () => {
    // Something in N2 for the stream to (not) show.
    await jsonRequest(app, "PATCH", nodePath(N2, OTHER), { content: "# Strategy\n\nStrategy body. Edited for the stream." }, misha.apiKey);
    const token = await mint(misha, { resource: `${BASE}/nests/${N}` });

    const list = await bearer("GET", "/nests", token);
    expect(list.status).toBe(200);
    const ids = ((await list.json()).nests as Array<{ id: string }>).map((n) => n.id);
    expect(ids).toEqual([N]);

    const stream = await bearer("GET", "/me/stream", token);
    expect(stream.status).toBe(200);
    const text = await stream.text();
    for (const other of [N2, GOV, PUB, SCRATCH]) expect(text).not.toContain(other);
    expect(text).not.toContain("Strategy body.");
  });

  it("EX-R4: (denied) a full REST token cannot change people, keys, grants, visibility, hires or env: 403, nothing changes", async () => {
    const token = await mint(misha);
    const calls: Array<[string, string, unknown]> = [
      ["POST", `/nests/${N}/collaborators`, { email: lee.email, permission: "read" }],
      ["POST", `/nests/${N}/headless/keys`, { label: "via-oauth-headless" }],
      ["PATCH", `/nests/${N}/visibility`, { visibility: "public", acknowledge_public: true }],
      ["POST", `/nests/${N}/grants`, { target_type: "folder", target: "nodes/eng", email: lee.email, role: "read" }],
      ["POST", `/nests/${N}/hire`, { name: "Hired by an app" }],
      ["PUT", `/nests/${N}/env`, { vars: { FOO: "bar" } }],
    ];
    for (const [method, path, body] of calls) {
      const res = await bearer(method, path, token, body, { "X-Confirm-Billing": "true" });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    // No person, key, grant or visibility change.
    const leeToken = await mint(lee);
    expect((await bearer("GET", nodePath(N, SECRET), leeToken)).status).toBe(404);
    expect((await app.request(nodePath(N, SPEC))).status).toBe(404); // still private
    const keys = await jsonRequest(app, "GET", `/nests/${N}/headless/keys`, undefined, misha.apiKey);
    expect(JSON.stringify(keys.data)).not.toContain("via-oauth-headless");
  });

  it("EX-R5: (denied) a REST token cannot delete or archive a nest, or touch /nests/unsynced/*: 403", async () => {
    const token = await mint(misha);
    expect((await bearer("DELETE", `/nests/${SCRATCH}`, token)).status).toBe(403);
    expect((await bearer("POST", `/nests/${SCRATCH}/archive`, token, {})).status).toBe(403);
    expect((await bearer("GET", "/nests/unsynced/nodes", token)).status).toBe(403);
    expect((await bearer("POST", "/nests/unsynced/nodes", token, { title: "x", content: "x" })).status).toBe(403);
    const scratch = await nestAsOwner(SCRATCH);
    expect(scratch.status).toBe(200);
    expect(JSON.stringify(scratch.data)).not.toMatch(/"archived(_at)?":\s*(true|"\d)/);
  });

  it("EX-R6: (denied) a REST token on a nest's MCP transport (POST /nests/<id>/mcp initialize) gets 401 invalid_token", async () => {
    const token = await mint(misha);
    const res = await mcpInitialize(`/nests/${N}/mcp`, token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate") || "").toContain('error="invalid_token"');
  });

  it("EX-R7: a nests:read token gets 200 on HEAD of a document and on POST /nests/<id>/query", async () => {
    const token = await mint(misha, { scope: "nests:read" });
    const head = await bearer("HEAD", nodePath(N, SPEC), token);
    expect(head.status).toBe(200);
    const query = await bearer("POST", `/nests/${N}/query`, token, { query: "type:document", hops: 0 });
    expect(query.status).toBe(200);
  });

  it("EX-R8: (denied) a read-only REST token sent with the person's session cookie is still 403 insufficient_scope on a comment; the cookie does not widen it", async () => {
    const token = await mint(misha, { scope: "nests:read" });
    const before = await commentCount(N, SPEC);
    const res = await bearer("POST", commentsPath(N, SPEC), token, { body: "token plus cookie" }, { Cookie: misha.cookie });
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate") || "").toContain('error="insufficient_scope"');
    expect(await commentCount(N, SPEC)).toBe(before);
  });

  it("EX-R9: a change made with a REST token shows \"via <app>\" in the version history", async () => {
    const token = await mint(misha, { clientName: "Product canvas" });
    const edit = await bearer("PATCH", nodePath(N, PLAN), token, { content: "# Launch plan\n\nGTM body. Edited by the canvas." });
    expect(edit.status).toBeLessThan(300);
    const versions = await jsonRequest(app, "GET", `${nodePath(N, PLAN)}/versions`, undefined, misha.apiKey);
    expect(versions.status).toBe(200);
    expect(JSON.stringify(versions.data)).toContain("via Product canvas");
  });

  // Product call pending (coordinator, 2026-12-19): on disconnect, are the
  // public links the app made listed to the person, or revoked?
  it.todo("EX-R9: when the app is disconnected, the public links it created are listed at disconnect (or revoked) [product decision pending]");

  it("EX-R10: (denied) a REST token cannot turn on approve-always for a channel (needs a signed-in browser session): 403", async () => {
    const token = await mint(misha);
    const res = await bearer("PUT", `/nests/${N}/channels/x/approve-always`, token, { enabled: true });
    expect(res.status).toBe(403);
  });

  it("EX-R11: an asset of a private nest served to a REST token is Cache-Control private (not public) and Vary names Authorization", async () => {
    const token = await mint(misha);
    const res = await bearer("GET", VIDEO, token);
    expect(res.status).toBe(200);
    const cc = res.headers.get("cache-control") || "";
    expect(cc).toContain("private");
    expect(cc).not.toContain("public");
    expect((res.headers.get("vary") || "").toLowerCase()).toContain("authorization");
  });

  it("EX-R12: odd Range headers: a multi-range gets the full body (200); an absurd start and a start equal to the size get 416, the latter with Content-Range bytes */<size>", async () => {
    const token = await mint(misha);
    const multi = await bearer("GET", VIDEO, token, undefined, { Range: "bytes=0-1,5-9" });
    expect(multi.status).toBe(200);
    expect((await multi.arrayBuffer()).byteLength).toBe(VIDEO_SIZE);

    const huge = await bearer("GET", VIDEO, token, undefined, { Range: "bytes=99999999999999999999-" });
    expect(huge.status).toBe(416);

    const atEnd = await bearer("GET", VIDEO, token, undefined, { Range: `bytes=${VIDEO_SIZE}-` });
    expect(atEnd.status).toBe(416);
    expect(atEnd.headers.get("content-range")).toBe(`bytes */${VIDEO_SIZE}`);
  });

  it("EX-R13: (denied) a dot-segment resource and a look-alike host are invalid_target, shown to the person", async () => {
    await expectInvalidTargetShown(`${BASE}/mcp/../nests/${N}`);
    await expectInvalidTargetShown(`${BASE}.evil.example`);
  });

  it("EX-R14: (denied) a REST grant's refresh asking for resource=<base>/mcp is invalid_target, and the old refresh token stays usable", async () => {
    const clientId = await registerClient("Product canvas");
    const tok = await connectThroughConsent(misha, clientId, "nests:read nests:write", BASE);
    const moved = await refresh(clientId, tok.refresh_token, { resource: `${BASE}/mcp` });
    expect(moved.status).toBe(400);
    expect((await moved.json()).error).toBe("invalid_target");

    const again = await refresh(clientId, tok.refresh_token);
    expect(again.status).toBe(200);
    const next = await again.json();
    expect((await bearer("GET", nodePath(N, SPEC), next.access_token)).status).toBe(200);
  });

  it("EX-R15: (denied) a legacy MCP grant with no resource (NULL means /mcp) on REST gets 401 invalid_token", async () => {
    const legacy = await mint(misha, { resource: null });
    const res = await bearer("GET", nodePath(N, SPEC), legacy);
    expectInvalidTokenChallenge(res);
    expect(await res.text()).not.toContain("The canvas body.");
  });

  it("EX-R16: (denied) a registered app origin gets no CORS allowance for a credentialed request to /admin/settings", async () => {
    await registerClient("Product canvas"); // its redirect sits on APP_ORIGIN
    const preflight = await app.request("/admin/settings", {
      method: "OPTIONS",
      headers: {
        Origin: APP_ORIGIN,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    expect(preflight.headers.get("access-control-allow-origin")).not.toBe(APP_ORIGIN);
    expect(preflight.headers.get("access-control-allow-origin")).not.toBe("*");

    const res = await app.request("/admin/settings", { headers: { Origin: APP_ORIGIN, Cookie: root.cookie } });
    // Without a matching Allow-Origin the browser blocks the read, whatever else is sent.
    expect(res.headers.get("access-control-allow-origin")).not.toBe(APP_ORIGIN);
    expect(res.headers.get("access-control-allow-origin")).not.toBe("*");
  });

});

// ─── Access-table rows without an example id ──────────────────────────────

describe("PO-1969 access table: rows without an example id", () => {
  it("Access (member, write): a write member's REST token reads and comments as her", async () => {
    const token = await mint(stacey);
    expect((await bearer("GET", nodePath(N, SPEC), token)).status).toBe(200);
    const res = await bearer("POST", commentsPath(N, SPEC), token, { body: "from Stacey's app" });
    expect(res.status).toBe(201);
    expect((await res.json()).comment.author).toBe(stacey.email);
  });

  it("Access (member, read-only): reads, and is refused writes exactly as his session; nothing changes", async () => {
    const token = await mint(reed);
    expect((await bearer("GET", nodePath(N, SPEC), token)).status).toBe(200);

    const bodyBefore = await contentOf(N, SPEC);
    const edit = await bearer("PATCH", nodePath(N, SPEC), token, { content: "overwritten by a reader's app" });
    expect(edit.status).toBe(403);
    const editViaSession = await app.request(nodePath(N, SPEC), {
      method: "PATCH",
      headers: { Cookie: reed.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "overwritten by a reader's session" }),
    });
    expect(editViaSession.status).toBe(403);
    expect(await contentOf(N, SPEC)).toBe(bodyBefore);

    const form = new FormData();
    form.append("file", new File([PNG_BYTES], "sneaky.png", { type: "image/png" }));
    const up = await app.request(`/nests/${N}/assets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(up.status).toBe(403);

    const pub = await bearer("POST", `/nests/${N}/publications`, token, { node_id: SECRET, access_mode: "public" });
    expect(pub.status).toBe(403);
    const links = await jsonRequest(app, "GET", `/nests/${N}/publications`, undefined, misha.apiKey);
    expect(JSON.stringify(links.data)).not.toContain(SECRET);
  });

  it("Access (folder-limited member): reads and writes per folder, as her key; assets stay per nest", async () => {
    const token = await mint(fay);
    // Her folder: read and write.
    const inFolder = await bearer("GET", nodePath(N, PLAN), token);
    expect(inFolder.status).toBe(200);
    expect((await inFolder.json()).node.content).toContain("GTM body.");
    const edit = await bearer("PATCH", nodePath(N, PLAN), token, { content: "# Launch plan\n\nGTM body. Edited by Fay's app." });
    expect(edit.status).toBeLessThan(300);

    // Outside it: the same refusal her key gets, and nothing changes.
    const outside = await bearer("GET", nodePath(N, SECRET), token);
    expect(outside.status).toBe(404);
    expect(await outside.text()).not.toContain("Eng-only body.");
    const secretBefore = await contentOf(N, SECRET);
    const outsideEdit = await bearer("PATCH", nodePath(N, SECRET), token, { content: "overwritten" });
    const outsideEditViaKey = await jsonRequest(app, "PATCH", nodePath(N, SECRET), { content: "overwritten" }, fay.apiKey);
    expect(outsideEdit.status).toBeGreaterThanOrEqual(400);
    expect(outsideEdit.status).toBe(outsideEditViaKey.status);
    expect(await contentOf(N, SECRET)).toBe(secretBefore);

    // Decision 2026-12-19: assets are per nest, as for her session.
    const asset = await bearer("GET", VIDEO, token);
    const assetViaKey = await app.request(VIDEO, { headers: { Authorization: `Bearer ${fay.apiKey}` } });
    expect(asset.status).toBe(assetViaKey.status);
    expect(asset.status).toBe(200);
  });

  it("Access (shared-view visitor): the owner's REST token makes a public link; the visitor sees the link page and still cannot write", async () => {
    const token = await mint(misha);
    const made = await bearer("POST", `/nests/${N}/publications`, token, { node_id: SPEC, access_mode: "public" });
    expect(made.status).toBe(201);
    const slug = (await made.json()).publish.slug as string;

    // Public-link rules unchanged: anyone opens the page.
    expect((await app.request(`/p/${slug}`)).status).toBe(200);

    // The visitor holds no credential for the nest: the private nest stays closed.
    const before = await commentCount(N, SPEC);
    const anonRead = await app.request(nodePath(N, SPEC));
    expect(anonRead.status).toBe(404);
    expect(await anonRead.text()).not.toContain("The canvas body.");
    const write = await app.request(commentsPath(N, SPEC), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "visitor" }),
    });
    expect(write.status).toBe(401);
    expect(await commentCount(N, SPEC)).toBe(before);
  });

  it("Scope 7: the REST protected-resource metadata names <base> and advertises scopes_supported", async () => {
    const res = await app.request("/.well-known/oauth-protected-resource");
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.resource).toBe(BASE);
    expect(doc.authorization_servers[0]).toBe(BASE);
    expect(doc.scopes_supported).toEqual(expect.arrayContaining(["nests:read", "nests:write"]));
  });
});

// Last on purpose: it floods one token, so nothing runs after it.
describe("PO-1969 red team: rate limit", () => {
  it(
    "EX-R17: (denied) after 1,000 calls in a minute, the next call with the same REST token gets 429 with Retry-After",
    async () => {
      // Lee's token on a cheap route, so the limit trips nobody else's tests.
      const token = await mint(lee, { clientId: "po-1969-flood" });
      for (let i = 0; i < 1000; i += 50) {
        await Promise.all(
          Array.from({ length: 50 }, () => bearer("GET", "/nests", token).then((r) => r.arrayBuffer())),
        );
      }
      const next = await bearer("GET", "/nests", token);
      expect(next.status).toBe(429);
      expect(next.headers.get("retry-after")).toBeTruthy();
    },
    180_000,
  );
});
