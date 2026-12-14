/**
 * The Google Drive connection and distill source (src/connections/google/drive.ts,
 * src/distill/sources/gdrive.ts) and the Drive links of the URL entries
 * (POST /onboarding/distill, MCP context_distill). Each example D1 … D10 and
 * U1 … U4 is one test with the same id.
 *
 * The app is real. Google is a fake: behind guardedFetch for the routes and
 * the jobs, and the `fetchImpl` of the source for a direct read. The model is
 * a fake behind createTurn.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authed, createTestApp, jsonRequest, registerUser, resetAuthRateLimit, settleSeals, setupTestEnv } from "./helpers";
import { parseDriveUrl } from "../src/distill/sources/gdrive.js";
import { sourceFromUrl } from "../src/distill/sources/index.js";

// ─── the fake Google ────────────────────────────────────────────────────────

const DRIVE = "https://www.googleapis.com/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const DOC_MIME = "application/vnd.google-apps.document";

interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink?: string;
  /** As Drive: false for an item that someone else owns or that is in a shared drive. */
  ownedByMe?: boolean;
  parent?: string;
  text?: string;
  /** The searches that list the item (default: each one). */
  scopes?: Scope[];
}
type Scope = "owned" | "shared_with_me" | "all_drives";
/** The search of a list request, as Drive reads its q and corpora. */
const scopeOf = (q: string, corpora: string | null): Scope =>
  q.includes("'me' in owners") && corpora === "user" ? "owned" : q.includes("sharedWithMe = true") && corpora === "user" ? "shared_with_me" : "all_drives";
interface Call {
  method: string;
  url: string;
  auth: string | null;
  form: Record<string, string> | null;
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

const google = {
  calls: [] as Call[],
  files: new Map<string, DriveItem>(),
  /** The answer of the token endpoint for each authorization code. */
  codes: new Map<string, Record<string, unknown>>(),
  /** The refresh tokens that Google still accepts. */
  refreshTokens: new Set<string>(),
  reset() {
    this.calls = [];
    this.files.clear();
    this.codes.clear();
    this.refreshTokens.clear();
  },
  async fetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input));
    const form = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
    google.calls.push({ method: init.method ?? "GET", url: url.toString(), auth: new Headers(init.headers).get("authorization"), form });
    if (url.toString() === TOKEN_URL) {
      if (form?.grant_type === "authorization_code") return google.codes.has(form.code!) ? json(google.codes.get(form.code!)) : json({ error: "invalid_grant" }, 400);
      if (form?.grant_type === "refresh_token" && google.refreshTokens.has(form.refresh_token!)) return json({ access_token: "ya29.live", expires_in: 3599, scope: DRIVE_SCOPE });
      return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
    }
    // No other host is fake here (a GitHub read in U4 is a 404).
    if (url.host !== "www.googleapis.com") return json({ message: "Not Found" }, 404);
    if (!/^Bearer ya29\./.test(google.calls.at(-1)!.auth ?? "")) return json({ error: { code: 401 } }, 401);
    if (url.pathname === "/drive/v3/about") return json({ user: { emailAddress: "pat@gmail.test", permissionId: "perm-123" } });
    const meta = ({ text: _t, parent: _p, scopes: _s, ...f }: DriveItem) => f;
    if (url.pathname === "/drive/v3/files") {
      const q = url.searchParams.get("q") ?? "";
      const mimes = [...q.matchAll(/mimeType = '([^']+)'/g)].map((m) => m[1]);
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const scope = scopeOf(q, url.searchParams.get("corpora"));
      return json({
        files: [...google.files.values()].filter((f) => mimes.includes(f.mimeType) && (!parent || f.parent === parent) && (!f.scopes || f.scopes.includes(scope))).map(meta),
      });
    }
    const exported = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(url.pathname);
    if (exported) {
      const f = google.files.get(exported[1]!);
      return f?.mimeType === DOC_MIME && url.searchParams.get("mimeType") === "text/plain" ? new Response(f.text) : json({ error: { code: 400 } }, 400);
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    const f = one && google.files.get(one[1]!);
    if (!f) return json({ error: { code: 404 } }, 404);
    if (url.searchParams.get("alt") === "media") return f.mimeType === DOC_MIME ? json({ error: { code: 403 } }, 403) : new Response(f.text);
    return json(meta(f));
  },
};

// ─── the app ────────────────────────────────────────────────────────────────

const BASE = "https://nest.gdrive.test";
const SETTINGS = { GOOGLE_DRIVE_CLIENT_ID: "client-123.apps.googleusercontent.com", GOOGLE_DRIVE_CLIENT_SECRET: "google-secret-0123456789", PUBLIC_BASE_URL: BASE };
const MODEL_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"];
/** The server's own model gateway. Only U3 and U4 set it: D6 needs a server with no model. */
const MODEL_ENV = { ANTHROPIC_API_KEY: "sk-own-gateway", ANTHROPIC_BASE_URL: "https://llm.own.test" };
const shellKeys = Object.fromEntries(MODEL_KEYS.map((k) => [k, process.env[k]]));

const FOLDER = "folder_team_notes_01";
const DOC = "doc_roadmap_0000001";
const NOTES = "file_notes_md_000001";
const PDF = "file_scan_pdf_000001";
const MODIFIED = "2026-06-01T10:00:00.000Z";
function driveFolder() {
  google.files.set(FOLDER, { id: FOLDER, name: "Team notes", mimeType: FOLDER_MIME, modifiedTime: MODIFIED, webViewLink: `https://drive.google.com/drive/folders/${FOLDER}` });
  google.files.set(DOC, { id: DOC, name: "Roadmap", mimeType: DOC_MIME, modifiedTime: MODIFIED, parent: FOLDER, text: "Ship the widget in June.", webViewLink: `https://docs.google.com/document/d/${DOC}` });
  google.files.set(NOTES, { id: NOTES, name: "notes.md", mimeType: "text/markdown", modifiedTime: MODIFIED, parent: FOLDER, text: "Widgets are blue.\n" });
  google.files.set(PDF, { id: PDF, name: "scan.pdf", mimeType: "application/pdf", modifiedTime: MODIFIED, parent: FOLDER, text: "%PDF-1.7" });
}

type Person = Awaited<ReturnType<typeof registerUser>> & { nestId: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let people = 0;

beforeAll(async () => {
  vi.doMock("../src/metacognition/net.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/net.js")>("../src/metacognition/net.js")),
    guardedFetch: () => google.fetch,
  }));
  vi.doMock("../src/metacognition/model.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/model.js")>("../src/metacognition/model.js")),
    createTurn: async (params: any) => {
      const reply = /PASS 2 of 2/.test(params.request.system)
        ? {
            nodes: [
              { title: `Team notes overview ${++modelRuns}`, type: "overview", tags: ["notes"], body: "The widget ships in June." },
              { title: `Widgets ${modelRuns}`, type: "component", tags: ["widgets"], body: "Widgets are blue." },
            ],
          }
        : { notes: [{ type: "overview", title: "Team notes", facts: ["The widget ships in June"], source: "Roadmap" }] };
      return { content: [{ type: "text", text: JSON.stringify(reply) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    },
  }));
  env = setupTestEnv();
  Object.assign(process.env, SETTINGS);
  app = await createTestApp("key");
});
afterAll(async () => {
  await settle();
  await settleSeals();
  vi.doUnmock("../src/metacognition/net.js");
  vi.doUnmock("../src/metacognition/model.js");
  for (const k of Object.keys(SETTINGS)) delete process.env[k];
  for (const [k, v] of Object.entries(shellKeys)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await env.cleanup();
});
beforeEach(async () => {
  google.reset();
  Object.assign(process.env, SETTINGS);
  // A model key of the shell of the developer, or of U3 and U4, must not give D6 a model.
  for (const k of MODEL_KEYS) delete process.env[k];
  await resetAuthRateLimit();
});
afterEach(() => settle());

let modelRuns = 0;
async function settle() {
  const { settleDistills } = await import("../src/distill/service.js");
  await settleDistills();
}

const db = async () => (await import("../src/db/client.js")).getDb();
const all = async (sql: string, params: unknown[] = []) => (await (await db()).all(sql, params as any)) as Array<Record<string, any>>;
const connectionOf = async (p: Person) => (await all("SELECT * FROM source_connections WHERE user_id = ? AND provider = 'google'", [p.userId]))[0];

async function person(): Promise<Person> {
  await resetAuthRateLimit();
  const p = await registerUser(app, `g${++people}@gdrive.test`);
  return { ...p, nestId: (await jsonRequest(app, "POST", "/onboarding/nest", {}, p.apiKey)).data.nest.id };
}
/** A Google connection with a stored refresh token. */
async function connected(p: Person, refresh = "1//refresh-ok") {
  const { saveConnection } = await import("../src/connections/store.js");
  await saveConnection(p.userId, "google", { accountId: "perm-123", accountLabel: "pat@gmail.test", data: {}, secret: refresh });
}
const asBrowser = (p: Person) => ({ Cookie: p.cookie });
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers }) as Promise<Response>;
const googleRow = async (p: Person) => ((await jsonRequest(app, "GET", "/connections", undefined, p.apiKey)).data.providers as any[]).find((x) => x.id === "google");
async function connectWith(p: Person, code: string): Promise<Response> {
  const start = await get("/connections/google/start", asBrowser(p));
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  return get(`/connections/google/callback?${new URLSearchParams({ code, state })}`, asBrowser(p));
}
const source = async () => (await import("../src/distill/sources/gdrive.js")).gdriveSource;
/** One call of a tool on the server MCP endpoint. The answer is the JSON-RPC text. */
async function mcp(key: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(key) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return res.text();
}
const FOLDER_LINK = `https://drive.google.com/drive/folders/${FOLDER}`;

// ─── the examples ───────────────────────────────────────────────────────────

describe("Google Drive", () => {
  it("D1 GET /connections lists google, enabled only when both client settings are set, and never stale", async () => {
    const p = await person();
    const off = { id: "google", enabled: false, connected: false, account_label: null, verified_at: null, stale: false, error: null, manage_url: null };
    delete process.env.GOOGLE_DRIVE_CLIENT_ID;
    delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
    expect(await googleRow(p)).toEqual(off);
    process.env.GOOGLE_DRIVE_CLIENT_ID = SETTINGS.GOOGLE_DRIVE_CLIENT_ID;
    expect(await googleRow(p)).toEqual(off);
    delete process.env.GOOGLE_DRIVE_CLIENT_ID;
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = SETTINGS.GOOGLE_DRIVE_CLIENT_SECRET;
    expect(await googleRow(p)).toEqual(off);
    process.env.GOOGLE_DRIVE_CLIENT_ID = SETTINGS.GOOGLE_DRIVE_CLIENT_ID;
    expect(await googleRow(p)).toEqual({ ...off, enabled: true, manage_url: "https://myaccount.google.com/connections" });

    // Each read checks the access at Google, so an old check is not stale.
    await connected(p);
    await (await db()).run("UPDATE source_connections SET verified_at = ? WHERE user_id = ? AND provider = 'google'", [new Date(Date.now() - 30 * 24 * 3_600_000).toISOString(), p.userId]);
    expect(await googleRow(p)).toMatchObject({ connected: true, account_label: "pat@gmail.test", stale: false, error: null });
  });

  it("D2 GET /connections/google/start redirects to Google with offline access, consent, the drive.readonly scope and a state", async () => {
    const p = await person();
    const res = await get("/connections/google/start", asBrowser(p));
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: SETTINGS.GOOGLE_DRIVE_CLIENT_ID,
      redirect_uri: `${BASE}/connections/google/callback`,
      response_type: "code",
      scope: DRIVE_SCOPE,
      access_type: "offline",
      prompt: "consent",
    });
    expect(to.searchParams.get("state")!.length).toBeGreaterThanOrEqual(43);
    expect(await all("SELECT provider FROM oauth_states WHERE user_id = ?", [p.userId])).toEqual([{ provider: "google" }]);
    expect(google.calls).toEqual([]);
  });

  it("D3 the callback stores the connection with the refresh token encrypted", async () => {
    const p = await person();
    google.codes.set("good", { access_token: "ya29.first", refresh_token: "1//refresh-good", scope: `openid ${DRIVE_SCOPE}`, token_type: "Bearer", expires_in: 3599 });
    const res = await connectWith(p, "good");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/distill?connected=google");
    const token = google.calls.find((c) => c.url === TOKEN_URL)!;
    expect(token.form).toMatchObject({ grant_type: "authorization_code", code: "good", redirect_uri: `${BASE}/connections/google/callback`, client_id: SETTINGS.GOOGLE_DRIVE_CLIENT_ID });

    const row = await connectionOf(p);
    expect(row).toMatchObject({ provider: "google", account_id: "perm-123", account_label: "pat@gmail.test", status: "active", error: null });
    expect(row!.secret_enc).toEqual(expect.any(String));
    expect(row!.secret_enc).not.toContain("1//refresh-good");
    expect(JSON.stringify(row)).not.toContain("ya29.first");
    const { getConnectionSecret } = await import("../src/connections/store.js");
    expect(await getConnectionSecret(p.userId, "google")).toBe("1//refresh-good");
  });

  it("A3 the kept Google refresh token and its secret_enc text are in no answer of the callback, /connections or /connections/google/files", async () => {
    const p = await person();
    const REFRESH = "1//refresh-kept-A3";
    google.codes.set("a3", { access_token: "ya29.first-A3", refresh_token: REFRESH, scope: DRIVE_SCOPE, token_type: "Bearer", expires_in: 3599 });
    google.refreshTokens.add(REFRESH);
    driveFolder();
    const text = async (res: Response) => `${res.status} ${JSON.stringify([...res.headers])} ${await res.text()}`;
    const out = [await text(await connectWith(p, "a3"))];
    const secret = (await connectionOf(p))!.secret_enc as string;
    expect(secret).toEqual(expect.any(String));
    for (const path of ["/connections", "/connections/google/files", "/connections/google/files?q=notes"]) {
      for (const headers of [asBrowser(p), authed(p.apiKey)]) {
        const res = await get(path, headers);
        expect(res.status, path).toBe(200);
        out.push(await text(res));
      }
    }
    for (const t of out) for (const s of [REFRESH, secret, "ya29."]) expect(t.includes(s), `${s} in: ${t.slice(0, 200)}`).toBe(false);
  });

  it("A4 GET /connections/google/files refuses a nest-scoped key (read and write) and a read-only personal key with 403, and calls no Google", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    const files = (key: string) => jsonRequest(app, "GET", "/connections/google/files", undefined, key);
    for (const capability of ["read", "write"]) {
      const k = await jsonRequest(app, "POST", "/auth/keys", { label: `k-${capability}`, nest_id: p.nestId, capability }, p.apiKey);
      const r = await files(k.data.api_key ?? k.data.key);
      expect(r.status, capability).toBe(403);
      expect(JSON.stringify(r.data)).not.toContain("Team notes");
    }
    // The key route makes no read-only personal key now. A row in the database can hold one.
    const ro = await jsonRequest(app, "POST", "/auth/keys", { label: "ro" }, p.apiKey);
    await (await db()).run("UPDATE api_keys SET capability = 'read' WHERE id = ?", [ro.data.id]);
    const r = await files(ro.data.api_key);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.data)).not.toContain("Team notes");
    expect(google.calls).toEqual([]);
    // The personal read-write key still lists.
    expect((await files(p.apiKey)).status).toBe(200);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no refresh_token", { access_token: "ya29.first", scope: DRIVE_SCOPE, token_type: "Bearer" }],
    ["no drive.readonly scope", { access_token: "ya29.first", refresh_token: "1//refresh-good", scope: "openid https://www.googleapis.com/auth/drive.file", token_type: "Bearer" }],
  ])("D3 a token answer with %s stores nothing and redirects with connect_error=oauth", async (_name, answer) => {
    const p = await person();
    google.codes.set("code", answer);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await connectWith(p, "code");
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/distill?connect_error=oauth");
    } finally {
      vi.restoreAllMocks();
    }
    expect(await connectionOf(p)).toBeUndefined();
  });

  it("D4 a folder gives one section per readable file; a Google Doc is read with the export endpoint as text/plain", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    const doc = await (await source()).fetch({ id: FOLDER, name: "Team notes" }, { userId: p.userId, fetchImpl: google.fetch });
    expect(doc).toMatchObject({ title: "Team notes", kind: "gdrive", url: `https://drive.google.com/drive/folders/${FOLDER}` });
    expect(doc.sections.map((s) => s.text).sort()).toEqual(["# Roadmap\n\nShip the widget in June.", "# notes.md\n\nWidgets are blue."]);
    expect(doc.sections.find((s) => s.text.startsWith("# Roadmap"))!.locator).toBe(`https://docs.google.com/document/d/${DOC}`);
    expect(doc.sections.find((s) => s.text.startsWith("# notes.md"))!.locator).toBe(`https://drive.google.com/open?id=${NOTES}`);
    const urls = google.calls.map((c) => c.url);
    expect(urls).toContain(`${DRIVE}/files/${DOC}/export?mimeType=text/plain`);
    expect(urls.filter((u) => u.includes(PDF))).toEqual([]);
    // The token goes to Google only.
    expect(google.calls.every((c) => c.url.startsWith("https://www.googleapis.com/") || c.url === TOKEN_URL)).toBe(true);
  });

  it("D4 a single file gives one section", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    const doc = await (await source()).fetch({ id: NOTES, name: "notes.md" }, { userId: p.userId, fetchImpl: google.fetch });
    expect(doc.title).toBe("notes.md");
    expect(doc.sections).toEqual([{ locator: `https://drive.google.com/open?id=${NOTES}`, text: "# notes.md\n\nWidgets are blue." }]);
    expect(google.calls.map((c) => c.url)).toContain(`${DRIVE}/files/${NOTES}?alt=media&supportsAllDrives=true`);
  });

  it("D4 an unreadable MIME type is refused with a clear message", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    await expect((await source()).fetch({ id: PDF, name: "scan.pdf" }, { userId: p.userId, fetchImpl: google.fetch })).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/This file type cannot be distilled/),
    });
    expect(google.calls.filter((c) => c.url.includes("alt=media"))).toEqual([]);
  });

  it("D4 a refresh answer invalid_grant marks the connection in error and throws code connection_error", async () => {
    const p = await person();
    await connected(p, "1//revoked");
    driveFolder();
    await expect((await source()).fetch({ id: FOLDER, name: "Team notes" }, { userId: p.userId, fetchImpl: google.fetch })).rejects.toMatchObject({
      statusCode: 409,
      code: "connection_error",
      message: expect.stringMatching(/Reconnect Google Drive/),
    });
    expect(await connectionOf(p)).toMatchObject({ status: "error", error: expect.stringMatching(/Reconnect Google Drive/) });
    expect(await googleRow(p)).toMatchObject({ connected: true, error: expect.stringMatching(/Reconnect Google Drive/) });
    // No Drive read after the refusal.
    expect(google.calls.map((c) => c.url)).toEqual([TOKEN_URL]);
  });

  it("D5 GET /connections/google/files?q=it's escapes the quote in the Drive query and returns {id, name, kind, modified_at}", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    const r = await jsonRequest(app, "GET", `/connections/google/files?q=${encodeURIComponent("it's")}`, undefined, p.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const list = google.calls.find((c) => new URL(c.url).pathname === "/drive/v3/files")!;
    const q = new URL(list.url).searchParams.get("q")!;
    expect(q).toContain("name contains 'it\\'s'");
    expect(q).not.toContain("'it's'");
    // The fake filters by type only, not by name: the rows show the mapping of each kind.
    expect(r.data.files.sort((a: any, b: any) => a.id.localeCompare(b.id))).toEqual([
      { id: DOC, name: "Roadmap", kind: "file", modified_at: MODIFIED, shared: false },
      { id: NOTES, name: "notes.md", kind: "file", modified_at: MODIFIED, shared: false },
      { id: FOLDER, name: "Team notes", kind: "folder", modified_at: MODIFIED, shared: false },
    ]);
  });

  it("D7 the Drive picker runs three searches (own files, shared with me, all drives), each with the name filter and ownedByMe", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    expect((await jsonRequest(app, "GET", `/connections/google/files?q=${encodeURIComponent("it's")}`, undefined, p.apiKey)).status).toBe(200);
    const lists = google.calls.filter((c) => new URL(c.url).pathname === "/drive/v3/files").map((c) => new URL(c.url).searchParams);
    expect(lists).toHaveLength(3);
    const find = (scope: Scope) => lists.filter((l) => scopeOf(l.get("q")!, l.get("corpora")) === scope);
    for (const scope of ["owned", "shared_with_me", "all_drives"] as const) expect(find(scope), scope).toHaveLength(1);
    expect(find("owned")[0]!.get("q")).toContain("'me' in owners");
    expect(find("owned")[0]!.get("corpora")).toBe("user");
    expect(find("shared_with_me")[0]!.get("q")).toContain("sharedWithMe = true");
    expect(find("shared_with_me")[0]!.get("corpora")).toBe("user");
    expect(find("all_drives")[0]!.get("corpora")).toBe("allDrives");
    expect(find("all_drives")[0]!.get("q")).not.toMatch(/'me' in owners|sharedWithMe/);
    for (const l of lists) {
      expect({ pageSize: l.get("pageSize"), supportsAllDrives: l.get("supportsAllDrives"), includeItemsFromAllDrives: l.get("includeItemsFromAllDrives") }).toEqual({
        pageSize: "50",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      expect(l.get("fields")).toMatch(/^files\(.*\bownedByMe\b.*\)$/);
      expect(l.get("q")).toContain("name contains 'it\\'s'");
    }
  });

  it("D8 shared is true for ownedByMe false, false for ownedByMe true or missing; a folder of someone else is a shared folder", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    const item = (id: string, mimeType: string, ownedByMe?: boolean): DriveItem => ({ id, name: id, mimeType, modifiedTime: MODIFIED, ...(ownedByMe === undefined ? {} : { ownedByMe }) });
    for (const f of [
      item("doc_shared_with_me_01", DOC_MIME, false),
      item("doc_my_own_doc_00001", DOC_MIME, true),
      item("doc_no_owner_field_1", "text/plain"),
      item("folder_of_a_teammate", FOLDER_MIME, false),
    ]) google.files.set(f.id, f);
    const r = await jsonRequest(app, "GET", "/connections/google/files", undefined, p.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const byId = Object.fromEntries((r.data.files as any[]).map((f) => [f.id, f]));
    expect(byId.doc_shared_with_me_01).toMatchObject({ kind: "file", shared: true });
    expect(byId.doc_my_own_doc_00001).toMatchObject({ kind: "file", shared: false });
    expect(byId.doc_no_owner_field_1).toMatchObject({ kind: "file", shared: false });
    expect(byId.folder_of_a_teammate).toEqual({ id: "folder_of_a_teammate", name: "folder_of_a_teammate", kind: "folder", modified_at: MODIFIED, shared: true });
    // The answer carries shared, not the Drive field.
    expect(JSON.stringify(r.data)).not.toContain("ownedByMe");
  });

  it("D9 the three searches merge: each id once, the newest first, and shared marks the files of others", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    const item = (id: string, modifiedTime: string, scopes: Scope[], ownedByMe: boolean): DriveItem => ({ id, name: id, mimeType: DOC_MIME, modifiedTime, scopes, ownedByMe });
    for (const f of [
      item("doc_only_my_own_0001", "2026-06-01T10:00:00.000Z", ["owned"], true),
      item("doc_only_shared_0001", "2026-06-03T10:00:00.000Z", ["shared_with_me"], false),
      item("doc_in_two_searches", "2026-06-02T10:00:00.000Z", ["owned", "all_drives"], true),
    ]) google.files.set(f.id, f);
    const r = await jsonRequest(app, "GET", "/connections/google/files", undefined, p.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.files).toEqual([
      { id: "doc_only_shared_0001", name: "doc_only_shared_0001", kind: "file", modified_at: "2026-06-03T10:00:00.000Z", shared: true },
      { id: "doc_in_two_searches", name: "doc_in_two_searches", kind: "file", modified_at: "2026-06-02T10:00:00.000Z", shared: false },
      { id: "doc_only_my_own_0001", name: "doc_only_my_own_0001", kind: "file", modified_at: "2026-06-01T10:00:00.000Z", shared: false },
    ]);
  });

  it("D10 the folder read of the gdrive source is one search of all drives, with no owner filter", async () => {
    const p = await person();
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    await (await source()).fetch({ id: FOLDER, name: "Team notes" }, { userId: p.userId, fetchImpl: google.fetch });
    const lists = google.calls.filter((c) => new URL(c.url).pathname === "/drive/v3/files").map((c) => new URL(c.url).searchParams);
    expect(lists).toHaveLength(1);
    expect(lists[0]!.get("q")).toContain(`'${FOLDER}' in parents`);
    expect(lists[0]!.get("corpora")).toBe("allDrives");
    expect(lists[0]!.get("q")).not.toMatch(/'me' in owners|sharedWithMe/);
  });

  it("D6 without a model key, POST /distill/jobs with a gdrive source is 409 with code private_needs_server_model", async () => {
    const p = await person();
    await connected(p);
    const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: p.nestId, source: { kind: "gdrive", id: FOLDER, name: "Team notes" } }, p.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(409);
    expect(r.data.code).toBe("private_needs_server_model");
    expect(await all("SELECT id FROM distill_jobs WHERE user_id = ?", [p.userId])).toEqual([]);
    expect(google.calls).toEqual([]);
  });

  // ─── the Drive links of the URL entries ──────────────────────────────────

  it("U1 parseDriveUrl reads the id of each Drive link form, and gives null for other addresses", () => {
    const id = "1AbC-dEf_GhIjKlMnOp";
    for (const link of [
      `https://drive.google.com/drive/folders/${id}`,
      `https://drive.google.com/drive/folders/${id}?usp=sharing`,
      `https://drive.google.com/drive/u/0/folders/${id}`,
      `https://drive.google.com/file/d/${id}/view?usp=drive_link`,
      `https://drive.google.com/open?id=${id}`,
      `https://docs.google.com/document/d/${id}/edit`,
    ]) {
      expect(parseDriveUrl(new URL(link)), link).toBe(id);
    }
    for (const link of [
      "https://drive.google.com/drive/my-drive",
      `https://example.com/drive/folders/${id}`,
      `https://drive.google.com.example.com/drive/folders/${id}`,
      `https://github.com/acme/widgets/file/d/${id}`,
      // An id that is too short for Drive.
      "https://drive.google.com/drive/folders/abc",
      "https://drive.google.com/open?id=a%27b%27cdefghijk",
    ]) {
      expect(parseDriveUrl(new URL(link)), link).toBeNull();
    }
  });

  it("U2 sourceFromUrl gives gdrive for a Drive link, github for a GitHub repository and site for another address", () => {
    const drive = sourceFromUrl(FOLDER_LINK);
    expect(drive.source.kind).toBe("gdrive");
    expect(drive.ref).toEqual({ id: FOLDER, name: FOLDER_LINK });
    expect(drive.source.locator(drive.ref)).toBe(`Google Drive: ${FOLDER_LINK}`);
    expect(sourceFromUrl(`https://docs.google.com/document/d/${DOC}/edit`).ref).toMatchObject({ id: DOC });
    expect(sourceFromUrl("https://github.com/acme/widgets").source.kind).toBe("github");
    expect(sourceFromUrl("https://acme.test/docs").source.kind).toBe("site");
    expect(() => sourceFromUrl("http://drive.google.com/drive/folders/folder_team_notes_01")).toThrow(/Only https/);
  });

  it("U3 POST /onboarding/distill with a Drive link: 409 connection_missing with no connection; with a connection and a model key, a gdrive job", async () => {
    const p = await person();
    Object.assign(process.env, MODEL_ENV);
    const none = await jsonRequest(app, "POST", "/onboarding/distill", { nest_id: p.nestId, url: FOLDER_LINK }, p.apiKey);
    expect(none.status, JSON.stringify(none.data)).toBe(409);
    expect(none.data.code).toBe("connection_missing");
    expect(none.data.error).toMatch(/Connect Google Drive first/);
    expect(await all("SELECT id FROM distill_jobs WHERE user_id = ?", [p.userId])).toEqual([]);
    expect(google.calls).toEqual([]);

    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    const started = await jsonRequest(app, "POST", "/onboarding/distill", { nest_id: p.nestId, url: FOLDER_LINK }, p.apiKey);
    expect(started.status, JSON.stringify(started.data)).toBe(202);
    expect(started.data).toMatchObject({ mode: "server", job: { source_kind: "gdrive", url: `Google Drive: ${FOLDER_LINK}`, nest_id: p.nestId } });
    await settle();
    const job = (await jsonRequest(app, "GET", `/distill/jobs/${started.data.job.id}`, undefined, p.apiKey)).data.job;
    expect(job.status, job.error).toBe("done");
    expect(job.nodes).toHaveLength(2);
    expect(google.calls.map((c) => c.url)).toContain(`${DRIVE}/files/${DOC}/export?mimeType=text/plain`);
  });

  it("U4 MCP context_distill with a personal read-write key: a GitHub URL starts a github job in GET /distill/jobs; a Drive link with no connection gives the connect hint", async () => {
    const p = await person();
    Object.assign(process.env, MODEL_ENV);
    const text = await mcp(p.apiKey, "context_distill", { nest: p.nestId, url: "https://github.com/acme/widgets" });
    expect(text).toMatch(/Distill started \(job [0-9a-f-]{36}\)/);
    const id = /job ([0-9a-f-]{36})/.exec(text)![1];
    await settle();
    const jobs = (await jsonRequest(app, "GET", "/distill/jobs", undefined, p.apiKey)).data.jobs as any[];
    expect(jobs.find((j) => j.id === id)).toMatchObject({ source_kind: "github", url: "https://github.com/acme/widgets", nest_id: p.nestId });

    const drive = await mcp(p.apiKey, "context_distill", { nest: p.nestId, url: FOLDER_LINK });
    expect(drive).toContain("Connect Google Drive first");
    expect(drive).toContain(`${BASE}/distill in a browser to connect or refresh GitHub or Google Drive.`);
    expect(drive).not.toMatch(/Distill started/);
    expect((await jsonRequest(app, "GET", "/distill/jobs", undefined, p.apiKey)).data.jobs).toHaveLength(1);
  });

  it("EX-7 MCP context_distill with a Drive link and a connection starts a gdrive job, listed in GET /distill/jobs with its drafts", async () => {
    const p = await person();
    Object.assign(process.env, MODEL_ENV);
    await connected(p);
    google.refreshTokens.add("1//refresh-ok");
    driveFolder();
    const text = await mcp(p.apiKey, "context_distill", { nest: p.nestId, url: FOLDER_LINK });
    expect(text).toMatch(/Distill started \(job [0-9a-f-]{36}\)/);
    const id = /job ([0-9a-f-]{36})/.exec(text)![1];
    await settle();
    const jobs = (await jsonRequest(app, "GET", "/distill/jobs", undefined, p.apiKey)).data.jobs as any[];
    expect(jobs.find((j) => j.id === id)).toMatchObject({ source_kind: "gdrive", url: `Google Drive: ${FOLDER_LINK}`, nest_id: p.nestId, status: "done" });
    expect(jobs.find((j) => j.id === id).nodes).toHaveLength(2);
  });
});
