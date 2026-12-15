/** URL checks and the fenced GET that the sources share. */
import { isIP } from "node:net";
import { guardedFetch, readCapped } from "../../metacognition/net.js";
import { isForbiddenConnectorHost } from "../../notify/dispatch.js";
import { ValidationError } from "../../shared/errors.js";
import { FETCH_TIMEOUT_MS, MAX_FETCH_BYTES, MAX_PAGE_BYTES, type FetchLike } from "./types.js";

export const MAX_REDIRECTS = 3;

// ─── URL checks ──────────────────────────────────────────────────────────────

/**
 * The URL a person typed, checked before anything is fetched. Returns the
 * normalized URL or throws a ValidationError naming the problem.
 */
export function validateDistillUrl(raw: unknown): URL {
  if (typeof raw !== "string" || !raw.trim()) throw new ValidationError("Give a URL to distill.");
  const text = raw.trim();
  if (text.length > 2048) throw new ValidationError("That URL is too long.");
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    throw new ValidationError("That is not a valid URL.");
  }
  if (url.protocol !== "https:") throw new ValidationError("Only https:// addresses can be distilled.");
  if (url.username || url.password) throw new ValidationError("A URL with a user name or password cannot be distilled.");
  if (url.port && url.port !== "443") throw new ValidationError("Only the standard https port (443) can be distilled.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isForbiddenConnectorHost(host) || (!host.includes(".") && !isIP(host))) {
    throw new ValidationError("That address is private or local. Only public sites can be distilled.");
  }
  url.hash = "";
  parseGithubRepo(url); // refuses an unsafe branch or tag before anything runs
  return url;
}

/**
 * One segment of a branch or tag name, by git's ref rules narrowed to a safe
 * set: no `.`/`..` (or `..` anywhere), no leading dot, no `.lock` suffix, no
 * trailing dot, no encoded characters. Every segment is used in a GitHub path,
 * so this is what keeps a ref from walking to another path.
 */
const REF_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
function refSegmentOk(s: string): boolean {
  return REF_SEGMENT.test(s) && !s.includes("..") && !s.endsWith(".") && !s.endsWith(".lock");
}
const MAX_REF_SEGMENTS = 8;

/** A complete branch, tag or commit name that is safe in a GitHub path. */
export function isSafeRef(ref: string): boolean {
  const segments = ref.split("/");
  return segments.length <= MAX_REF_SEGMENTS && segments.every(refSegmentOk);
}

/**
 * github.com/<owner>/<repo>[/tree/<ref>[/<path>…]] → its parts; anything else
 * null. A branch may contain slashes (`feature/x`), and GitHub's own URL does
 * not say where the branch ends and the path begins, so `ref` carries every
 * segment after `tree/` (up to 8) and fetchGithub resolves the longest one
 * that is a real branch or tag. A segment that is not a safe ref segment is
 * refused (ValidationError) — the first one outright, a later one ends the ref.
 */
export function parseGithubRepo(url: URL): { owner: string; repo: string; ref: string | null } | null {
  if (url.hostname.toLowerCase() !== "github.com" && url.hostname.toLowerCase() !== "www.github.com") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const ok = (s: string) => /^[A-Za-z0-9_.-]{1,100}$/.test(s);
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/, "");
  if (!ok(owner) || !ok(repo)) return null;
  if (parts[2] !== "tree" || !parts[3]) return { owner, repo, ref: null };
  const segments: string[] = [];
  for (const seg of parts.slice(3, 3 + MAX_REF_SEGMENTS)) {
    if (!refSegmentOk(seg)) {
      if (!segments.length) throw new ValidationError("That GitHub URL does not name a valid branch or tag.");
      break;
    }
    segments.push(seg);
  }
  return { owner, repo, ref: segments.join("/") };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k]!;
    if (k.startsWith("#x")) {
      const n = parseInt(k.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    if (k.startsWith("#")) {
      const n = parseInt(k.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return m;
  });
}

/** The fenced fetch. Tests pass their own. */
export function defaultFetch(): FetchLike {
  return guardedFetch({ maxBytes: MAX_FETCH_BYTES, timeoutMs: FETCH_TIMEOUT_MS, allowPrivate: false }) as FetchLike;
}

/** GET with redirects followed by hand: every hop re-validated, at most 3. */
export async function getFollowing(fetchImpl: FetchLike, start: URL, headers: Record<string, string> = {}): Promise<{ url: URL; res: Response }> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchImpl(url.toString(), { method: "GET", headers: { "user-agent": "ContextNest-Distill/1.0", ...headers } });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc) throw new ValidationError("The site redirected without saying where to.");
      url = validateDistillUrl(new URL(loc, url).toString());
      continue;
    }
    return { url, res };
  }
  throw new ValidationError("The site redirected too many times.");
}

export async function textOf(res: Response, maxBytes = MAX_PAGE_BYTES): Promise<string> {
  return readCapped(res, maxBytes);
}
