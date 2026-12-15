/**
 * The api.github.com client that carries a token. The host is a constant and
 * no function here accepts a URL: only a path. A redirect goes to
 * api.github.com or it fails, so a token never goes to a different host.
 */
import { guardedFetch, readCapped, OutboundTooLargeError } from "../../metacognition/net.js";
import type { FetchLike } from "../../distill/sources/types.js";
import { AppError } from "../../shared/errors.js";

export const GH_API = "https://api.github.com";
/** A recursive tree of a large repository is several MB of JSON. */
export const MAX_GITHUB_BYTES = 8_000_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;

/**
 * The naming rules of GitHub. A match goes into an api.github.com path: an
 * owner of ".." would point a token at a different endpoint.
 */
export const VALID_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const VALID_REPO = /^(?!\.{1,2}$)[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** A GitHub failure with a message for a person, and the HTTP status for the caller. */
export class GithubError extends AppError {
  constructor(
    message: string,
    public readonly status: number,
    public readonly rateLimited = false,
  ) {
    super(502, message);
    this.name = "GithubError";
  }
}

/**
 * GitHub reports a used-up quota as 429, or as 403 with no requests left. A
 * 403 without that header is a refusal.
 */
export function isRateLimited(res: Response): boolean {
  return res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0");
}

export function ghHeaders(token?: string, accept = "application/vnd.github+json"): Record<string, string> {
  return {
    accept,
    "x-github-api-version": "2022-11-28",
    "user-agent": "ContextNest-Distill/1.0",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

export interface GhInit {
  token: string;
  accept?: string;
  method?: "GET" | "POST";
  body?: unknown;
  fetchImpl?: FetchLike;
}

const defaultFetch = (): FetchLike => guardedFetch({ maxBytes: MAX_GITHUB_BYTES, timeoutMs: TIMEOUT_MS, allowPrivate: false }) as FetchLike;

/** One call to api.github.com. `path` starts with "/". */
export async function ghFetch(path: string, init: GhInit): Promise<Response> {
  const doFetch = init.fetchImpl ?? defaultFetch();
  let url = new URL(path, GH_API);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.origin !== GH_API) throw new GithubError("GitHub redirected to a different host. The request stopped.", 502);
    const res = await doFetch(url.toString(), {
      method: init.method ?? "GET",
      headers: { ...ghHeaders(init.token, init.accept), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      redirect: "manual",
    });
    if (res.status < 300 || res.status >= 400) return res;
    await res.body?.cancel().catch(() => {});
    const location = res.headers.get("location");
    if (!location || (init.method ?? "GET") !== "GET") throw new GithubError("GitHub sent a redirect that cannot be followed.", 502);
    url = new URL(location, url);
  }
  throw new GithubError("GitHub redirected too many times.", 502);
}

/** The error for an answer that is not 2xx. It also drops the body. */
export async function ghError(res: Response, anonymous = false): Promise<GithubError> {
  await res.body?.cancel().catch(() => {});
  if (isRateLimited(res)) {
    const why = anonymous ? " Reads with no connection share one quota on this server." : "";
    return new GithubError(`GitHub limits the number of requests.${why} Wait a few minutes and try again.`, res.status, true);
  }
  return new GithubError(`GitHub answered ${res.status}.`, res.status);
}

/** The JSON body of a 2xx answer. */
export async function ghJson<T>(res: Response): Promise<T> {
  if (!res.ok) throw await ghError(res);
  try {
    return JSON.parse(await readCapped(res, MAX_GITHUB_BYTES)) as T;
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof OutboundTooLargeError) throw new GithubError("GitHub sent an answer that is too large or not readable.", 502);
    throw err;
  }
}

export const gh = async <T>(path: string, init: GhInit): Promise<T> => ghJson<T>(await ghFetch(path, init));
