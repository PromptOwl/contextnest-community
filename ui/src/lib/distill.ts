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

/** The chosen nest, when the person may still write to it. Else the only one there is. */
export function pickNest(chosen: string | null, nests: WritableNest[]): string | null {
  if (chosen && nests.some((n) => n.id === chosen)) return chosen;
  return nests.length === 1 ? nests[0]!.id : null;
}
