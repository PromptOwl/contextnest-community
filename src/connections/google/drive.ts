/**
 * Google Drive: the OAuth web client of this server and the Drive reads of
 * the distill.
 *
 * The database holds the refresh token of each person, in a secret box. A
 * read turns it into an access token that lives for that read only. Google
 * checks the refresh token on each read, so a revoked access fails at once
 * and the connection never needs a check in the browser again.
 *
 * Every call goes to a constant Google host through the SSRF fence. No
 * function here takes a URL from a caller, so a token goes only to Google.
 */
import { config } from "../../config.js";
import { guardedFetch, readCapped } from "../../metacognition/net.js";
import { AppError, CodedError } from "../../shared/errors.js";
import type { FetchLike } from "../../distill/sources/types.js";
import type { ConnectionProvider } from "../providers.js";
import { getConnection, getConnectionSecret, markConnectionChecked, markConnectionError } from "../store.js";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const MAX_JSON_BYTES = 1_000_000;
/** One file. A larger file is left out of the run. */
export const MAX_FILE_BYTES = 2_000_000;
const TIMEOUT_MS = 10_000;

export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const DOC_MIME = "application/vnd.google-apps.document";
/** The files that a distill reads: Google Docs, plain text and Markdown. */
export const READABLE_MIMES = [DOC_MIME, "text/plain", "text/markdown"];
/** A Drive id goes into a path and a query: letters, digits, - and _ only. */
export const VALID_DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const RECONNECT = "Google Drive refused the connection. Reconnect Google Drive.";

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink?: string;
  /** False for a file that someone shared with the person, or that is in a shared drive. */
  ownedByMe?: boolean;
}

/** The feature is on when both settings are set. */
export function driveEnabled(): boolean {
  return Boolean(config.GOOGLE_DRIVE_CLIENT_ID && config.GOOGLE_DRIVE_CLIENT_SECRET);
}

export const callbackUrl = () => `${config.PUBLIC_BASE_URL}/connections/google/callback`;

export const driveFetch = (): FetchLike => guardedFetch({ maxBytes: MAX_FILE_BYTES, timeoutMs: TIMEOUT_MS, allowPrivate: false }) as FetchLike;

/** One POST to the token endpoint. The body holds a credential, so no message or log repeats it. */
async function tokenCall(params: Record<string, string>, fetchImpl: FetchLike): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: config.GOOGLE_DRIVE_CLIENT_ID ?? "", client_secret: config.GOOGLE_DRIVE_CLIENT_SECRET ?? "", ...params }).toString(),
  });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(await readCapped(res, MAX_JSON_BYTES)) as Record<string, unknown>;
  } catch {
    /* not JSON: no token */
  }
  return { ok: res.ok, body };
}

/** One GET to the Drive API. `path` starts with "/". */
async function driveGet(path: string, token: string, fetchImpl: FetchLike): Promise<Response> {
  const res = await fetchImpl(`${DRIVE_API}${path}`, { headers: { authorization: `Bearer ${token}`, "user-agent": "ContextNest-Distill/1.0" } });
  if (res.ok) return res;
  await res.body?.cancel().catch(() => {});
  if (res.status === 401) throw new CodedError(409, RECONNECT, "connection_error");
  if (res.status === 404) throw new CodedError(404, "Google Drive has no such file or folder, or your account cannot read it.", "drive_not_found");
  if (res.status === 403 || res.status === 429) throw new AppError(503, "Google Drive refused the read: a rate limit, or no access. Try again later.");
  throw new AppError(502, "Google Drive did not answer. Try again later.");
}

async function driveJson<T>(path: string, token: string, fetchImpl: FetchLike): Promise<T> {
  return JSON.parse(await readCapped(await driveGet(path, token, fetchImpl), MAX_JSON_BYTES)) as T;
}

/** An access token for one read, from the refresh token of the person. */
export async function driveAccessToken(userId: string, fetchImpl: FetchLike = driveFetch()): Promise<string> {
  if (!driveEnabled()) throw new CodedError(409, "Google Drive is not set up on this server now. Ask a server admin.", "connection_error");
  const conn = await getConnection(userId, "google");
  if (!conn) throw new CodedError(409, "Connect Google Drive first, on the Distill page.", "connection_missing");
  if (conn.status !== "active") throw new CodedError(409, conn.error ?? RECONNECT, "connection_error");
  // A secret that this server key cannot open is the same as no secret: connect again.
  const refresh = await getConnectionSecret(userId, "google").catch(() => null);
  if (!refresh) throw new CodedError(409, RECONNECT, "connection_error");
  const out = await tokenCall({ grant_type: "refresh_token", refresh_token: refresh }, fetchImpl);
  if (out.ok && typeof out.body.access_token === "string") {
    await markConnectionChecked(userId, "google");
    return out.body.access_token;
  }
  if (out.body.error === "invalid_grant") {
    await markConnectionError(userId, "google", RECONNECT);
    throw new CodedError(409, RECONNECT, "connection_error");
  }
  throw new AppError(502, "Google did not give an access token. Try again later.");
}

/** A Drive query literal: the text between single quotes. */
const literal = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** Which files a search covers. */
export type DriveScope = "owned" | "shared_with_me" | "all_drives";

/**
 * Files of the given types, the last changed first. `scope` (default
 * all_drives): owned = the person's own files; shared_with_me = files that
 * others shared with the person; all_drives = My Drive and every shared drive.
 */
export async function listDriveFiles(
  token: string,
  q: { parent?: string; nameContains?: string; mimes: string[]; pageSize: number; scope?: DriveScope },
  fetchImpl: FetchLike = driveFetch(),
): Promise<DriveFile[]> {
  const scope = q.scope ?? "all_drives";
  const parts = ["trashed = false", `(${q.mimes.map((m) => `mimeType = '${literal(m)}'`).join(" or ")})`];
  if (q.parent) parts.push(`'${literal(q.parent)}' in parents`);
  if (q.nameContains) parts.push(`name contains '${literal(q.nameContains)}'`);
  if (scope === "owned") parts.push("'me' in owners");
  if (scope === "shared_with_me") parts.push("sharedWithMe = true");
  const params = new URLSearchParams({
    q: parts.join(" and "),
    fields: "files(id,name,mimeType,modifiedTime,webViewLink,ownedByMe)",
    pageSize: String(q.pageSize),
    orderBy: "modifiedTime desc",
    corpora: scope === "all_drives" ? "allDrives" : "user",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const body = await driveJson<{ files?: DriveFile[] }>(`/files?${params}`, token, fetchImpl);
  return (body.files ?? []).filter((f) => typeof f.id === "string" && VALID_DRIVE_ID.test(f.id) && typeof f.name === "string");
}

/**
 * The folders and readable files that the person can pick: their own, the
 * ones shared with them and the ones in shared drives. Three searches, so
 * that newer shared files cannot push the person's own files out of one
 * short list. Each id once, the last changed first.
 */
export async function pickableDriveFiles(token: string, q: { nameContains?: string; mimes: string[]; each: number }, fetchImpl: FetchLike = driveFetch()): Promise<DriveFile[]> {
  const scopes: DriveScope[] = ["owned", "shared_with_me", "all_drives"];
  const lists = await Promise.all(scopes.map((scope) => listDriveFiles(token, { nameContains: q.nameContains, mimes: q.mimes, pageSize: q.each, scope }, fetchImpl)));
  const byId = new Map<string, DriveFile>();
  for (const f of lists.flat()) if (!byId.has(f.id)) byId.set(f.id, f);
  return [...byId.values()].sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""));
}

export async function getDriveFile(token: string, id: string, fetchImpl: FetchLike = driveFetch()): Promise<DriveFile> {
  return driveJson<DriveFile>(`/files/${id}?fields=id,name,mimeType,modifiedTime,webViewLink&supportsAllDrives=true`, token, fetchImpl);
}

/** The text of one file: a Google Doc as plain text, a text file as it is. */
export async function readDriveText(token: string, file: DriveFile, fetchImpl: FetchLike = driveFetch()): Promise<string> {
  const path = file.mimeType === DOC_MIME ? `/files/${file.id}/export?mimeType=text/plain` : `/files/${file.id}?alt=media&supportsAllDrives=true`;
  return readCapped(await driveGet(path, token, fetchImpl), MAX_FILE_BYTES);
}

export const googleProvider: ConnectionProvider = {
  id: "google",
  enabled: driveEnabled,
  liveCheck: true,
  authorizeUrl(state) {
    const url = new URL(AUTH_URL);
    const params: Record<string, string> = {
      client_id: config.GOOGLE_DRIVE_CLIENT_ID ?? "",
      redirect_uri: callbackUrl(),
      response_type: "code",
      scope: DRIVE_SCOPE,
      // A refresh token, given again on each connect, so a schedule can read with nobody present.
      access_type: "offline",
      prompt: "consent",
      state,
    };
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  },
  async complete(code) {
    const fetchImpl = driveFetch();
    const out = await tokenCall({ grant_type: "authorization_code", code, redirect_uri: callbackUrl() }, fetchImpl);
    const access = out.body.access_token;
    const refresh = out.body.refresh_token;
    if (!out.ok || typeof access !== "string" || typeof refresh !== "string") throw new Error("Google did not accept the sign-in.");
    // The consent screen lets a person clear the Drive box.
    if (!String(out.body.scope ?? "").split(" ").includes(DRIVE_SCOPE)) throw new Error("Google did not grant read access to Drive.");
    const about = await driveJson<{ user?: { emailAddress?: string; permissionId?: string } }>("/about?fields=user(emailAddress,permissionId)", access, fetchImpl);
    return { accountId: about.user?.permissionId ?? "", accountLabel: about.user?.emailAddress ?? "Google Drive", data: {}, secret: refresh };
  },
  manageUrl: () => "https://myaccount.google.com/connections",
};
