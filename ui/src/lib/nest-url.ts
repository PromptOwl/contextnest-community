/**
 * A nest's own URL is `/nest/<id>` (CU-wdqcq024b4); its views sit one
 * segment deeper, `/nest/<id>/board`, `/nest/<id>/graph`… (the segment is a
 * nest page's `meta.path`, see nest-pages.ts). The older `?nest=<id>` and
 * `?view=<segment>` query forms are still read so existing links and
 * server-built emails keep resolving; the app only ever writes the path form.
 */
// The view segment accepts anything: an unknown or misspelt view must still
// resolve the nest — the registry decides what the segment means and falls
// back to the nest page when it means nothing.
// Setup › Memory rides one level deeper: /nest/<id>/setup/memory[/<rule>].
const NEST_PATH = /^\/nest\/([^/]+)(?:\/([^/]+)(?:\/memory(?:\/[^/]+)?)?)?\/?$/;

function decodeSegment(raw: string): string {
  // A malformed escape (a truncated paste ending in "%") throws here; keep
  // the raw segment so the probe 404s instead of the app crashing.
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function nestIdFromLocation(
  loc: { pathname: string; search: string } = window.location,
): string | null {
  const m = loc.pathname.match(NEST_PATH);
  if (m) return decodeSegment(m[1]);
  return new URLSearchParams(loc.search).get("nest");
}

/** The view segment after the nest id, or the legacy ?view= value. An old
 *  `?tab=chat` link names Chat (PO-1627): Chat is its own page, not a
 *  NestView tab, so it resolves here like `/nest/<id>/chat` and keeps that
 *  page's gate (no chat for this caller → the nest page, on Documents). */
export function nestViewFromLocation(
  loc: { pathname: string; search: string } = window.location,
): string | null {
  const m = loc.pathname.match(NEST_PATH);
  if (m?.[2]) return m[2];
  const params = new URLSearchParams(loc.search);
  return params.get("view") ?? (params.get("tab") === "chat" ? "chat" : null);
}

/**
 * The address the page was opened on, when it names a nest or a document
 * (path + query + hash), else null. Kept so the link can be opened again
 * after a sign-in: an unresolved link is dropped from the address bar.
 */
export function entryDeepLink(
  loc: { pathname: string; search: string; hash: string } = window.location,
): string | null {
  return nestIdFromLocation(loc) ? loc.pathname + loc.search + loc.hash : null;
}

/**
 * A deep link wins over Home (PO-1391). Followed while signed out, a link to
 * a private nest does not resolve and the sign-in form shows. Once the person
 * signs in, the link is opened again, so they land on the nest or document
 * they were sent and not on the nest list, the welcome screen, or a "no
 * access" page for a nest they can in fact open. Returns the link to reopen,
 * or null. `wasSignedIn` is null until the session has been read.
 */
export function deepLinkToRetryAfterSignIn(a: {
  probeStatus: string;
  entryLink: string | null;
  wasSignedIn: boolean | null;
  signedIn: boolean;
}): string | null {
  if (a.probeStatus !== "unreachable") return null;
  if (a.wasSignedIn !== false || !a.signedIn) return null;
  return a.entryLink;
}

export function nestPath(nestId: string | null | undefined, view?: string | null): string {
  if (!nestId) return "/";
  const base = `/nest/${encodeURIComponent(nestId)}`;
  return view ? `${base}/${view}` : base;
}

/** The link to one document: the nest's URL plus `?doc=<node id>`. It is only
 *  an address — opening it still goes through the server's access rules, so a
 *  person without access to the nest or the document gets nothing from it. */
export function documentLink(origin: string, nestId: string, nodeId: string): string {
  return `${origin}${nestPath(nestId)}?doc=${encodeURIComponent(nodeId)}`;
}
