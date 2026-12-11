/**
 * App mode for §1.12 views: a view whose layout holds an html block can be
 * opened as just that app. The author makes App the default with the
 * `#view:app` tag — a tag, not a layout property, so the view block stays the
 * engine's §1.12 schema and REST, MCP and the UI set it with the tags they
 * already have.
 */

/** The tag that makes App the default way a view opens. */
export const VIEW_APP_TAG = "view:app";

/** The tag that hands a view's app frames the signed-in viewer (PO-1770).
 *  Read from the served view version, so it changes only through an
 *  approved version, like `write_to`. */
export const VIEW_VIEWER_TAG = "view:viewer";

/** Whether `tags` carries `tag` (any `#` prefix, any case). */
export function hasViewTag(tags: unknown, tag: string): boolean {
  if (!Array.isArray(tags)) return false;
  return tags.some((t) => typeof t === "string" && t.replace(/^#+/, "").toLowerCase() === tag);
}

export function hasViewAppTag(tags: unknown): boolean {
  return hasViewTag(tags, VIEW_APP_TAG);
}

/** Whether a stored layout has an html block. Shape-only; resolves nothing. */
export function layoutHasApp(view: unknown): boolean {
  const blocks = (view as { blocks?: unknown } | null | undefined)?.blocks;
  if (!Array.isArray(blocks)) return false;
  return blocks.some((b) => !!b && typeof b === "object" && "html" in (b as Record<string, unknown>));
}

/** The two booleans every reader of a view gets (never a ref). */
export function viewAppInfo(view: unknown, tags: unknown): { available: boolean; default: boolean } {
  return { available: layoutHasApp(view), default: hasViewAppTag(tags) };
}

/** The MCP read's prose line for a view's app mode. */
export function viewAppLine(info: { available: boolean; default: boolean }): string {
  if (!info.available) return "**App:** none (this view has no html block).";
  return info.default
    ? "**App:** opens as the app by default (tag view:app). People can switch to the full page."
    : "**App:** has an app; opens as the full page by default. Add the tag view:app to open it as the app.";
}
