/**
 * Chat in a pane of another program's window: `/chat?frame=none` and
 * `/nest/<id>/chat?frame=none`. That program has its own window and its own
 * navigation, so the page is drawn without the web app's rail, header and
 * footer, what is not chat opens in a new window, and a lost session is said
 * by one fixed address (`/signed-out`) instead of the login form.
 * `analytics=off` sends nothing to the analytics host; it works with or
 * without a pane.
 *
 * Both live in the address, so a reload keeps them. They change how the page
 * looks, never what it may do: the server does not read them.
 */
export interface PageFrame {
  frameless: boolean;
  analyticsOff: boolean;
}

export function readPageFrame(search: string): PageFrame {
  const q = new URLSearchParams(search);
  return { frameless: q.get("frame") === "none", analyticsOff: q.get("analytics") === "off" };
}

/** `to` with its query changed; every other part stays as it was written. */
function withQuery(to: string, change: (q: URLSearchParams) => void): string {
  const [, path, query, hash] = /^([^?#]*)\??([^#]*)(.*)$/s.exec(to)!;
  const q = new URLSearchParams(query);
  change(q);
  const qs = q.toString();
  return path + (qs ? `?${qs}` : "") + hash;
}

/** An in-app address for this same page: still in the pane, still without analytics. */
export function keepPageFrame(to: string, search: string): string {
  const { frameless, analyticsOff } = readPageFrame(search);
  if (!frameless && !analyticsOff) return to;
  return withQuery(to, (q) => {
    if (frameless) q.set("frame", "none");
    if (analyticsOff) q.set("analytics", "off");
  });
}

/** An in-app address for a new window: the whole web app, still without analytics. */
export function outsideAddress(to: string, search: string): string {
  return withQuery(to, (q) => {
    q.delete("frame");
    if (readPageFrame(search).analyticsOff) q.set("analytics", "off");
  });
}

/** Where a page starts over for the next person. */
export function startAddress(search: string): string {
  return keepPageFrame(readPageFrame(search).frameless ? "/chat" : "/", search);
}

/** Where the pane goes when nobody is signed in, or null to stay. */
export function signedOutAddress(s: { frameless: boolean; authMode: "open" | "key" | null; sessionKnown: boolean; signedIn: boolean }): string | null {
  return s.frameless && s.authMode === "key" && s.sessionKnown && !s.signedIn ? "/signed-out" : null;
}

/** What this page was opened with. */
export const pageFrame = readPageFrame(typeof window === "undefined" ? "" : window.location.search);

export function openOutside(to: string): void {
  window.open(outsideAddress(to, window.location.search), "_blank", "noopener");
}

/** In the pane, a link to this site (a document in a message, its card) opens outside too. */
export function openLinkOutside(e: MouseEvent): void {
  const link = e.button < 2 && e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!link?.href.startsWith(`${window.location.origin}/`)) return;
  e.preventDefault();
  openOutside(link.href);
}
