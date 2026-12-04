/**
 * The pure logic of the Distill page. React-free, so it has unit tests in the
 * node-only vitest setup of this repository.
 *
 * The page reads its state from the URL once, then removes it: a link from the
 * welcome screen carries the nest, and the return from GitHub carries the form
 * values too. The nest is `into`, not `nest`: the app reads `?nest=` on any
 * path as a link that opens the nest (lib/nest-url.ts).
 */

export interface DistillReturn {
  into: string | null;
  source: string | null;
  repo: string;
  ref: string;
  /** The provider that the person connected a moment ago. */
  connected: string | null;
  connectError: string | null;
  /** The query without the parameters above. */
  clean: string;
}

const PARAMS = ["into", "source", "repo", "ref", "connected", "connect_error"] as const;

export function readDistillReturn(search: string): DistillReturn {
  const p = new URLSearchParams(search);
  const out = {
    into: p.get("into"),
    source: p.get("source"),
    repo: p.get("repo") ?? "",
    ref: p.get("ref") ?? "",
    connected: p.get("connected"),
    connectError: p.get("connect_error"),
  };
  for (const name of PARAMS) p.delete(name);
  const rest = p.toString();
  return { ...out, clean: rest ? `?${rest}` : "" };
}

/** The page address that brings the form values back after a connect. */
export function distillPath(values: { into?: string | null; source?: string; repo?: string; ref?: string }): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v) p.set(k, v);
  const q = p.toString();
  return q ? `/distill?${q}` : "/distill";
}

/** `owner/repo` of the forms that the server accepts (src/distill/sources/github.ts). Other text comes back as it is, for the search. */
export function repoName(input: string): string {
  const text = input.trim();
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/|(?:www\.)?github\.com\/|git@github\.com:)([^/\s?#]+)\/([^/\s?#]+)/i.exec(text);
  return m ? `${m[1]}/${m[2]!.replace(/\.git$/, "")}` : text;
}

/** The text for each `connect_error` code of the server (src/connections/routes.ts). */
const CONNECT_ERRORS: Record<string, string> = {
  session: "Your session ended before GitHub returned. Sign in and connect again.",
  state: "That connect link expired or started in a different browser. Connect again from this page.",
  denied: "You cancelled on GitHub. Nothing was connected.",
  oauth: "GitHub did not complete the sign-in. Connect again.",
  no_installation: "GitHub shows no installation of the app for your account. If your organization must approve the app, connect again after the approval.",
  not_configured: "GitHub is not set up on this server. Ask a server admin.",
  base_url: "The public base URL of this server is not the address that you opened, or GitHub cannot return to it. Ask a server admin to correct it in Server settings.",
  rate_limited: "Too many connect attempts. Try again in an hour.",
};

export function connectErrorText(code: string): string {
  return CONNECT_ERRORS[code] ?? "The connection was not completed. Connect again.";
}

export interface WritableNest {
  id: string;
  name: string;
}

/** The nests that the person may distill into. */
export function writableNests(nests: Array<{ id: string; name: string; permission?: string; is_owner?: boolean; archived_at?: string | null }> | undefined): WritableNest[] {
  return (nests ?? [])
    .filter((n) => !n.archived_at && (n.is_owner || ["write", "admin", "owner"].includes(n.permission ?? "")))
    .map((n) => ({ id: n.id, name: n.name }));
}

/** The nest picker value for "Create a new nest". A nest id is a UUID, so it never equals this. */
export const NEW_NEST = "new";

/**
 * The chosen nest, when the person may still write to it. Else a new nest,
 * when the person may create one. Else the only nest there is.
 */
export function pickNest(chosen: string | null, nests: WritableNest[], canCreate = false): string | null {
  if (chosen && nests.some((n) => n.id === chosen)) return chosen;
  if (canCreate) return NEW_NEST;
  return nests.length === 1 ? nests[0]!.id : null;
}

/** Nest names are unique for each owner, compared as slugs (src/nests/service.ts). */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The last part of a URL path ("acme/widgets.git" → "widgets"), else the host. */
function lastUrlPart(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split("/").filter(Boolean).pop()?.replace(/\.git$/, "") || u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The name of the nest that a distill creates: the repository, the site or
 * the MCP text (the last part of a URL in it), cut at a whole word, with
 * " 2", " 3"… when a nest in `taken` has that name.
 */
export function newNestName(source: { kind: string } & Record<string, unknown>, taken: string[]): string {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  let raw = "";
  if (source.kind === "github") raw = repoName(text(source.repo)).split("/").filter(Boolean).pop() ?? "";
  else if (source.kind === "site") {
    try {
      raw = new URL(text(source.url)).hostname.replace(/^www\./, "");
    } catch {
      raw = text(source.url);
    }
  } else {
    const what = text(source.what);
    const url = /https?:\/\/[^\s"'<>)]+/.exec(what)?.[0];
    raw = url ? lastUrlPart(url) : what;
  }
  const flat = raw.replace(/\s+/g, " ").trim();
  // At most 60 characters, cut after a whole word when there is one.
  const head = flat.slice(0, 61);
  const base = (flat.length <= 60 ? flat : /\s/.test(head) ? head.replace(/\s+\S*$/, "") : flat.slice(0, 60)).trim() || "Distill";
  const used = new Set(taken.map(slug));
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!used.has(slug(name))) return name;
  }
}
