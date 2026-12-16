/**
 * The rule page's link, /nest/:id/setup/memory/:ruleId. The app's URL sync
 * rewrites a nest link to /nest/:id?tab=setup&section=memory once the nest
 * resolves, so the rule id is read once from the path that opened the app
 * and handed to the Memory screen that mounts next.
 */
const MEMORY_PATH = /^\/nest\/([^/]+)\/setup\/memory(?:\/([^/?#]+))?\/?$/;

let pending: { nestId: string; ruleId: string } | null = null;

/** Called when the app opens on a path: remembers a rule link, if it is one. Returns true for any Memory path. */
export function noteMemoryPath(pathname: string): boolean {
  const m = pathname.match(MEMORY_PATH);
  if (!m) return false;
  pending = m[2] ? { nestId: decodeURIComponent(m[1]), ruleId: decodeURIComponent(m[2]) } : null;
  return true;
}

/** The rule a link opened, once, for this nest's Memory screen. */
export function takeMemoryRuleLink(nestId: string): string | null {
  if (!pending || pending.nestId !== nestId) return null;
  const { ruleId } = pending;
  pending = null;
  return ruleId;
}
