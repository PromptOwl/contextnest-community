/**
 * The "github" source: a GitHub repository.
 *
 * Two readers. With no connection: public repositories, files from the CDN so
 * that they do not use the API quota. With the connection of the person: a
 * token for this one repository, read-only, through the API only. The token
 * goes through ghFetch, which sends it to api.github.com and nowhere else.
 * Never give a token to getFollowing: it repeats the headers on each redirect.
 */
import { GH_API, ghError, ghFetch, ghHeaders, GithubError, VALID_OWNER, VALID_REPO } from "../../connections/github/api.js";
import { githubEnabled, installationToken, renewGithubCheck, type GithubSnapshot, type SnapshotRepo } from "../../connections/github/app.js";
import { getConnection, isStale, markConnectionError } from "../../connections/store.js";
import { OutboundTooLargeError } from "../../metacognition/net.js";
import { AppError, CodedError, ValidationError } from "../../shared/errors.js";
import { redactSecrets } from "../redact.js";
import { BATCH, manifestEntries, readmeEntry, selectFilesForCorpus, walkTree, type TreeEntry } from "./github-select.js";
import { repoScan, type RepoFingerprint } from "./repo-scan.js";
import { CHUNK_CHARS, MAX_FETCH_BYTES, type DistillSource, type SourceContext, type SourceDoc, type SourceSection } from "./types.js";
import { getFollowing, isSafeRef, parseGithubRepo, textOf, validateDistillUrl } from "./web.js";

export const MAX_REPO_FILES = 30;
export const MAX_REPO_CHUNKS = 10;
const FILE_CHARS = 12_000;
/** Redaction reads this much of a text, and drops the end of a cut text: a secret that the cut split is there. */
const REDACT_CHARS = 24_000;
const REDACT_TAIL = 8_000;
/** A larger file is data or generated text. */
const MAX_FILE_BYTES = 1_000_000;
const RECONNECT = "The GitHub app is not installed for this repository now. Reconnect GitHub.";

// ─── access ──────────────────────────────────────────────────────────────────

interface Access {
  userId: string;
  installationId: number;
  repo: SnapshotRepo;
}

/**
 * How this person reads this repository: through the connection, or null for
 * an anonymous read. A private repository with a connection that cannot be
 * used now is refused, because an anonymous read of it cannot work. A check
 * older than 24 hours is renewed once with the kept token, when there is one.
 */
async function accessOf(ref: GithubRef, userId: string, renewed = false): Promise<Access | null> {
  const conn = userId ? await getConnection<GithubSnapshot>(userId, "github") : null;
  if (!conn) return null;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  for (const installation of conn.data.installations ?? []) {
    const repo = installation.repos.find((x) => same(x.owner, ref.owner) && same(x.name, ref.repo));
    if (!repo) continue;
    if (conn.status === "active" && !isStale(conn) && githubEnabled()) return { userId, installationId: installation.id, repo };
    if (!repo.private) return null;
    if (!githubEnabled()) throw new CodedError(409, "GitHub is not set up on this server now, so a private repository cannot be read. Ask a server admin.", "connection_error");
    if (conn.status !== "active") throw new CodedError(409, conn.error ?? RECONNECT, "connection_error");
    // The new snapshot decides: a person who lost the repository gets no access.
    if (!renewed && conn.renewable && (await renewGithubCheck(userId))) return accessOf(ref, userId, true);
    const fresh = renewed ? null : await getConnection(userId, "github");
    if (fresh && fresh.status !== "active") throw new CodedError(409, fresh.error ?? RECONNECT, "connection_error");
    throw new CodedError(409, "The last check of your GitHub access is too old for a private repository. Refresh the GitHub connection.", "connection_stale");
  }
  return null;
}

async function tokenFor(access: Access, ctx: SourceContext): Promise<string> {
  try {
    return await installationToken(access.installationId, access.repo.id, ctx.fetchImpl);
  } catch (err) {
    if (err instanceof GithubError) {
      if (err.status === 404) {
        await markConnectionError(access.userId, "github", RECONNECT);
        throw new CodedError(409, RECONNECT, "connection_error");
      }
      if (err.status === 422) throw new CodedError(409, "The GitHub app can no longer read this repository. Refresh the GitHub connection.", "connection_stale");
      if (err.status === 401) throw new GithubError("GitHub did not accept the GitHub App of this server. Ask a server admin.", 401);
    }
    throw err;
  }
}

// ─── readers ─────────────────────────────────────────────────────────────────

interface Reader {
  owner: string;
  repo: string;
  connected: boolean;
  maxTreeCalls: number;
  /** One GET of a path on api.github.com. */
  get(path: string, accept?: string): Promise<Response>;
  /** The text of a file, or null when it is not readable text. */
  file(entry: TreeEntry, commit: string): Promise<string | null>;
}

const repoPath = (r: Pick<Reader, "owner" | "repo">) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;

/** Text of a 2xx answer. Null for a binary file and for one past the cap. */
async function plainText(res: Response): Promise<string | null> {
  try {
    const text = await textOf(res);
    return text.includes("\u0000") ? null : text;
  } catch (err) {
    if (err instanceof OutboundTooLargeError) return null;
    throw err;
  }
}

async function blob(r: Pick<Reader, "owner" | "repo" | "get">, entry: TreeEntry, anonymous: boolean): Promise<string | null> {
  if (!/^[0-9a-f]{40,64}$/.test(entry.sha ?? "")) return null;
  const res = await r.get(`${repoPath(r)}/git/blobs/${entry.sha}`, "application/vnd.github.raw+json");
  if (res.ok) return plainText(res);
  if (res.status !== 404) throw await ghError(res, anonymous);
  await res.body?.cancel().catch(() => {});
  return null;
}

function anonymousReader(ref: GithubRef, ctx: SourceContext): Reader {
  const { owner, repo } = ref;
  const get: Reader["get"] = async (path, accept) => (await getFollowing(ctx.fetchImpl, new URL(path, GH_API), ghHeaders(undefined, accept))).res;
  return {
    owner,
    repo,
    connected: false,
    // All anonymous reads of a server share 60 API requests in one hour.
    maxTreeCalls: 20,
    get,
    async file(entry, commit) {
      const path = entry.path.split("/").map(encodeURIComponent).join("/");
      try {
        const { res } = await getFollowing(ctx.fetchImpl, new URL(`https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${path}`));
        if (res.ok) return await plainText(res);
        await res.body?.cancel().catch(() => {});
      } catch {
        /* the CDN did not answer: read it from the API */
      }
      return blob({ owner, repo, get }, entry, true);
    },
  };
}

async function connectedReader(access: Access, ctx: SourceContext): Promise<Reader> {
  // From the snapshot, not from the request, and checked again.
  const { owner, name: repo } = access.repo;
  if (!VALID_OWNER.test(owner) || !VALID_REPO.test(repo)) throw new ValidationError(NOT_A_REPO);
  const token = await tokenFor(access, ctx);
  const get: Reader["get"] = (path, accept) => ghFetch(path, { token, accept, fetchImpl: ctx.fetchImpl });
  return { owner, repo, connected: true, maxTreeCalls: 200, get, file: (entry) => blob({ owner, repo, get }, entry, false) };
}

// ─── the read ────────────────────────────────────────────────────────────────

/**
 * `tree/<a>/<b>/<c>` → the longest of `a/b/c`, `a/b`, `a` that is a branch
 * (then a tag) of the repo, with its commit. One matching-refs call per kind,
 * on the first segment. Nothing matched: the first segment (a commit id, or a
 * name GitHub will answer 404 for).
 */
async function resolveGithubRef(r: Reader, ref: string): Promise<{ name: string; sha: string | null }> {
  const segments = ref.split("/");
  if (segments.length === 1) return { name: ref, sha: null };
  for (const kind of ["heads", "tags"] as const) {
    const res = await r.get(`${repoPath(r)}/git/matching-refs/${kind}/${encodeURIComponent(segments[0]!)}`);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      continue;
    }
    let refs: Array<{ ref?: string; object?: { sha?: string; type?: string } }> = [];
    try {
      const parsed = JSON.parse(await textOf(res));
      if (Array.isArray(parsed)) refs = parsed;
    } catch {
      /* not JSON: no match */
    }
    const names = new Map<string, string | null>();
    for (const x of refs) {
      const name = typeof x.ref === "string" ? x.ref.replace(`refs/${kind}/`, "") : "";
      const sha = typeof x.object?.sha === "string" && /^[0-9a-f]{40}$/.test(x.object.sha) && x.object.type !== "tag" ? x.object.sha : null;
      if (name) names.set(name, sha);
    }
    for (let n = segments.length; n >= 1; n--) {
      const candidate = segments.slice(0, n).join("/");
      if (names.has(candidate)) return { name: candidate, sha: names.get(candidate) ?? null };
    }
  }
  return { name: segments[0]!, sha: null };
}

/** The commit of a branch, a tag or a commit name. Every later read uses it. */
async function commitOf(r: Reader, name: string): Promise<string> {
  const res = await r.get(`${repoPath(r)}/commits/${encodeURIComponent(name)}`, "application/vnd.github.sha");
  if (res.ok) {
    const sha = (await textOf(res)).trim();
    if (/^[0-9a-f]{40,64}$/.test(sha)) return sha;
    throw new GithubError("GitHub sent an answer that is not readable. Try again later.", 502);
  }
  if (res.status === 409) throw new ValidationError("That repo has nothing readable to distill.");
  if (res.status === 404 || res.status === 422) throw new ValidationError("GitHub cannot find that branch, tag or commit in the repository.");
  throw await ghError(res, !r.connected);
}

/** A JSON body from GitHub's API. A body that is not JSON says so plainly. */
async function githubJson<T>(res: Response): Promise<T> {
  try {
    return JSON.parse(await textOf(res)) as T;
  } catch (err) {
    if (err instanceof SyntaxError) throw new ValidationError("GitHub returned an answer that is not JSON. Try again later.");
    throw err;
  }
}

function scanText(fp: RepoFingerprint, incomplete: boolean): string {
  const list = (items: string[], max = 20) => items.slice(0, max).join(", ") || "none found";
  return [
    "Repository scan (from paths and manifests):",
    `Files: ${fp.fileCount}${incomplete ? " (the tree is not complete)" : ""}`,
    `Kind: ${fp.archetype} (${fp.signals.join("; ")})`,
    `Languages: ${list(fp.languages.map((l) => `${l.language} ${Math.round(l.share * 100)}%`), 6)}`,
    `Frameworks: ${list(fp.frameworks)}`,
    `Package managers: ${list(fp.packageManagers)}`,
    `Entry points: ${list(fp.entryPoints)}`,
    ...(fp.packages ? [`Packages: ${list(fp.packages, 40)}`] : []),
  ].join("\n");
}

async function fetchGithub(ref: GithubRef, ctx: SourceContext): Promise<SourceDoc> {
  const access = await accessOf(ref, ctx.userId);
  const r = access ? await connectedReader(access, ctx) : anonymousReader(ref, ctx);

  const meta = await r.get(repoPath(r));
  if (meta.status === 404) {
    await meta.body?.cancel().catch(() => {});
    throw new CodedError(
      404,
      r.connected
        ? "GitHub cannot find that repository through your connection. Refresh the GitHub connection, and check that the app has access to it."
        : "GitHub cannot find that repository, or it is private. Check the owner and the name. For a private repository, connect GitHub on the Distill page.",
      "github_repo_not_found",
    );
  }
  if (!meta.ok) throw await ghError(meta, !r.connected);
  const info = (await githubJson(meta)) as { full_name?: string; description?: string; default_branch?: string; private?: boolean };
  if (info.private && !r.connected) throw new ValidationError("Connect GitHub to distill a private repository.");

  const resolved = ref.ref ? await resolveGithubRef(r, ref.ref) : null;
  const refName = resolved?.name ?? info.default_branch ?? "HEAD";
  const commit = resolved?.sha ?? (await commitOf(r, refName));
  const name = info.full_name ?? `${r.owner}/${r.repo}`;

  const { tree, incomplete } = await walkTree(
    async (sha, recursive) => {
      const res = await r.get(`${repoPath(r)}/git/trees/${encodeURIComponent(sha)}${recursive ? "?recursive=1" : ""}`);
      if (!res.ok) throw await ghError(res, !r.connected);
      return JSON.parse(await textOf(res, MAX_FETCH_BYTES));
    },
    commit,
    r.maxTreeCalls,
  );
  const small = tree.filter((e) => (e.size ?? 0) <= MAX_FILE_BYTES);

  const sections: SourceSection[] = [];
  let chars = 0;
  const add = (locator: string, text: string | null | undefined) => {
    if (!text) return;
    const redacted = redactSecrets(text.slice(0, REDACT_CHARS));
    const clean = (text.length > REDACT_CHARS ? redacted.slice(0, -REDACT_TAIL) : redacted).slice(0, FILE_CHARS);
    sections.push({ locator, text: clean });
    chars += clean.length;
  };
  // One file that times out does not fail the distill. A refusal of GitHub (quota, access) does.
  const fileText = async (e: TreeEntry): Promise<string | null> => {
    try {
      return await r.file(e, commit);
    } catch (err) {
      if (err instanceof AppError) throw err;
      return null;
    }
  };
  const read = async (entries: TreeEntry[]): Promise<Array<{ path: string; text: string }>> => {
    const got = await Promise.all(entries.map(async (e) => ({ path: e.path, text: await fileText(e) })));
    return got.filter((x): x is { path: string; text: string } => !!x.text);
  };
  // The locator goes to the model too, and a path is untrusted text.
  const at = (path: string) => `${name}@${commit}:${redactSecrets(path)}`;

  if (info.description) add(ref.url.toString(), `# ${name}\n\n${info.description}`);

  const readme = readmeEntry(small);
  if (readme) add(at(readme.path), await fileText(readme));
  else {
    // The tree is cut or the README has an unusual place: GitHub knows where.
    // ponytail: a slash branch keeps its name here, the one read that is not
    // pinned (onboarding-distill.test.ts fixes that call). Use `commit` for
    // both when that test can change.
    const pin = resolved?.sha ? refName : commit;
    const res = await r.get(`${repoPath(r)}/readme?ref=${encodeURIComponent(pin)}`, "application/vnd.github.raw+json");
    if (res.ok) add(`${name}@${pin}:README`, await plainText(res));
    else await res.body?.cancel().catch(() => {});
  }

  const listed = tree.map((e) => e.path).filter((p) => !/(^|\/)(node_modules|vendor|dist|build|\.git)\//.test(p) && !/(\.lock|lock\.json|\.min\.js)$/.test(p));
  if (listed.length) add(at("tree"), `File tree (first 400 files):\n${listed.slice(0, 400).join("\n")}`);

  const manifests: Array<{ path: string; text: string }> = [];
  const wanted = manifestEntries(small);
  for (let i = 0; i < wanted.length; i += BATCH) manifests.push(...(await read(wanted.slice(i, i + BATCH))));
  const fingerprint = repoScan({ files: tree, manifests: manifests.map((m) => ({ path: m.path, content: m.text })) });
  if (tree.length) add(at("scan"), scanText(fingerprint, incomplete));
  for (const m of manifests.filter((x) => !x.path.includes("/")).slice(0, 3)) add(at(m.path), m.text);

  const selected = selectFilesForCorpus(readme ? small.filter((e) => e.path !== readme.path) : small, fingerprint, MAX_REPO_FILES);
  // Best files first: stop when the model input is full.
  for (let i = 0; i < selected.length && chars < MAX_REPO_CHUNKS * CHUNK_CHARS; i += BATCH) {
    for (const f of await read(selected.slice(i, i + BATCH))) add(at(f.path), f.text);
  }
  if (!sections.length) throw new ValidationError("That repo has nothing readable to distill.");
  return { title: name, kind: "github", url: ref.url.toString(), sections };
}

const NOT_A_REPO = "That is not a GitHub repository. Use owner/repo or a URL such as github.com/owner/repo.";

/**
 * The forms that a person pastes, as one https URL: `owner/repo`,
 * `git@github.com:owner/repo.git`, `github.com/owner/repo` and the full URL.
 * An explicit `ref` replaces the branch in the URL.
 */
function repoUrl(repo: unknown, ref: unknown): string {
  if (typeof repo !== "string" || !repo.trim()) throw new ValidationError(NOT_A_REPO);
  const text = repo
    .trim()
    .replace(/^git@github\.com:/i, "https://github.com/")
    .replace(/^http:\/\//i, "https://")
    .replace(/^([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)$/, "https://github.com/$1");
  if (!/^(https:\/\/)?(www\.)?github\.com\/\S+$/i.test(text)) throw new ValidationError(NOT_A_REPO);
  if (ref === undefined || ref === null || ref === "") return text;
  const name = typeof ref === "string" ? ref.trim() : "";
  if (!isSafeRef(name)) throw new ValidationError("That is not a valid branch or tag name.");
  const base = parseGithubRepo(validateDistillUrl(text));
  if (!base) throw new ValidationError(NOT_A_REPO);
  return `https://github.com/${base.owner}/${base.repo}/tree/${name}`;
}

export interface GithubRef {
  url: URL;
  owner: string;
  repo: string;
  ref: string | null;
}

export const githubSource: DistillSource<GithubRef> = {
  kind: "github",
  parse(input) {
    const url = validateDistillUrl(input.repo === undefined ? input.url : repoUrl(input.repo, input.ref));
    const parsed = parseGithubRepo(url);
    if (!parsed) throw new ValidationError(NOT_A_REPO);
    return { url, ...parsed };
  },
  locator: (ref) => ref.url.toString(),
  preflight: async (ref, userId) => ({ private: (await accessOf(ref, userId))?.repo.private ?? false }),
  fetch: fetchGithub,
  limits: { maxChunks: MAX_REPO_CHUNKS },
  // A private repository needs a kept token, so the server can renew the 24-hour check each day.
  async scheduleProblem(ref, userId) {
    if (!(await accessOf(ref, userId))?.repo.private) return null;
    if ((await getConnection(userId, "github"))?.renewable) return null;
    return "To schedule a private repository, connect GitHub again once (Refresh on the GitHub tab). Then the server can renew your GitHub access each day with nobody present.";
  },
};
