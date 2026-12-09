/**
 * The Google Drive connection and distill source (src/connections/google/drive.ts,
 * src/distill/sources/gdrive.ts). Each example D1 … D6 is one test with the same id.
 *
 * The app is real. Google is a fake: behind guardedFetch for the routes, and
 * the `fetchImpl` of the source for a direct read.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApp, jsonRequest, registerUser, resetAuthRateLimit, setupTestEnv } from "./helpers";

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
  parent?: string;
  text?: string;
}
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
    if (!/^Bearer ya29\./.test(google.calls.at(-1)!.auth ?? "")) return json({ error: { code: 401 } }, 401);
    if (url.pathname === "/drive/v3/about") return json({ user: { emailAddress: "pat@gmail.test", permissionId: "perm-123" } });
    const meta = ({ text: _t, parent: _p, ...f }: DriveItem) => f;
    if (url.pathname === "/drive/v3/files") {
      const q = url.searchParams.get("q") ?? "";
      const mimes = [...q.matchAll(/mimeType = '([^']+)'/g)].map((m) => m[1]);
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      return json({ files: [...google.files.values()].filter((f) => mimes.includes(f.mimeType) && (!parent || f.parent === parent)).map(meta) });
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
  env = setupTestEnv();
  // A model key of the shell of the developer must not give the server a model (D6).
  for (const k of MODEL_KEYS) delete process.env[k];
  Object.assign(process.env, SETTINGS);
  app = await createTestApp("key");
});
afterAll(async () => {
  vi.doUnmock("../src/metacognition/net.js");
  for (const k of Object.keys(SETTINGS)) delete process.env[k];
  for (const [k, v] of Object.entries(shellKeys)) if (v !== undefined) process.env[k] = v;
  await env.cleanup();
});
beforeEach(() => {
  google.reset();
  Object.assign(process.env, SETTINGS);
});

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
      { id: DOC, name: "Roadmap", kind: "file", modified_at: MODIFIED },
      { id: NOTES, name: "notes.md", kind: "file", modified_at: MODIFIED },
      { id: FOLDER, name: "Team notes", kind: "folder", modified_at: MODIFIED },
    ]);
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
});
