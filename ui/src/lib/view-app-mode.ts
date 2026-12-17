/**
 * Which way a §1.12 view opens: the full Page (title, intro, blocks, the app
 * and its data sources) or just its App, edge to edge. The reader's own choice
 * is remembered per user, nest and view and beats the author's default, which
 * is the `#view:app` tag on the view node.
 */

export type ViewMode = "page" | "app";

type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };

/** The tag an author puts on a view to make App the default. */
export const VIEW_APP_TAG = "view:app";

export function viewModeKey(email: string | null | undefined, nestId: string, nodeId: string): string {
  return `cn:view-mode:${(email ?? "").toLowerCase()}:${nestId}:${nodeId}`;
}

export function readViewMode(store: Store | null | undefined, key: string): ViewMode | null {
  try {
    const v = store?.getItem(key) ?? null;
    return v === "page" || v === "app" ? v : null;
  } catch {
    return null;
  }
}

export function saveViewMode(store: Store | null | undefined, key: string, mode: ViewMode): void {
  try {
    store?.setItem(key, mode);
  } catch {
    /* a blocked store: the choice lasts this visit only */
  }
}

export function initialViewMode(r: { available: boolean; authorDefault: boolean; saved: ViewMode | null }): ViewMode {
  if (!r.available) return "page";
  if (r.saved) return r.saved;
  return r.authorDefault ? "app" : "page";
}

/** How a link opens a view's app full screen: alone (`app=1`), or with
 *  Hootie beside it (`app=hootie`). */
export type AppLink = "app" | "hootie";

/** The `app` parameter of a query string, if it opens the app full screen. */
export function appParam(search: string): AppLink | null {
  const v = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("app");
  return v === "1" ? "app" : v === "hootie" ? "hootie" : null;
}

/** `app=1` or `app=hootie` in a query string: open the view's app full screen. */
export function appParamOn(search: string): boolean {
  return appParam(search) !== null;
}

/** The same URL with `app=1` (true or "app"), `app=hootie`, or neither (false), everything else kept. */
export function withAppParam(url: string, on: boolean | AppLink): string {
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const rest = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const qAt = rest.indexOf("?");
  const path = qAt >= 0 ? rest.slice(0, qAt) : rest;
  const query = qAt >= 0 ? rest.slice(qAt + 1) : "";
  const parts = query ? query.split("&").filter((p) => p !== "" && !/^app=/.test(p)) : [];
  if (on) parts.push(on === "hootie" ? "app=hootie" : "app=1");
  return `${path}${parts.length ? `?${parts.join("&")}` : ""}${hash}`;
}

const isAppTag = (t: string) => t.replace(/^#+/, "").toLowerCase() === VIEW_APP_TAG;

export function hasAppDefaultTag(tags: readonly string[]): boolean {
  return tags.some(isAppTag);
}

/** Add or remove the author-default tag, leaving every other tag as it is. */
export function toggleAppDefaultTag(tags: readonly string[], on: boolean): string[] {
  if (on) return hasAppDefaultTag(tags) ? [...tags] : [...tags, VIEW_APP_TAG];
  return tags.filter((t) => !isAppTag(t));
}

/** `window.localStorage`, or null where reading it throws. */
export function browserViewStore(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
