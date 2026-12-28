/**
 * The rule page's link, /nest/:id/setup/memory/:ruleId. The app's URL sync
 * rewrites a nest link to /nest/:id?tab=setup&section=memory once the nest
 * resolves, so the rule id is read once from the path that opened the app
 * and handed to the Memory screen that mounts next.
 */
const MEMORY_PATH = /^\/nest\/([^/]+)\/setup\/memory(?:\/([^/?#]+))?\/?$/;

let pending: { nestId: string; ruleId: string } | null = null;
/** The nest a Memory link opened, until a viewer without Setup is told it isn't there (EX-1.16). */
let opened: string | null = null;

/** Called when the app opens on a path: remembers a rule link, if it is one. Returns true for any Memory path. */
export function noteMemoryPath(pathname: string): boolean {
  const m = pathname.match(MEMORY_PATH);
  if (!m) return false;
  opened = decodeURIComponent(m[1]);
  pending = m[2] ? { nestId: opened, ruleId: decodeURIComponent(m[2]) } : null;
  return true;
}

/** The rule a link opened, once, for this nest's Memory screen. */
export function takeMemoryRuleLink(nestId: string): string | null {
  if (!pending || pending.nestId !== nestId) return null;
  const { ruleId } = pending;
  pending = null;
  return ruleId;
}

/** Did a Memory link open this nest? Once: true the first time it is asked, for that nest. */
export function takeMemoryLinkOpened(nestId: string): boolean {
  if (opened !== nestId) return false;
  opened = null;
  return true;
}

/** A note's address in the web app (opens the document). */
export const docHref = (nestId: string, nodeId: string) => `/nest/${encodeURIComponent(nestId)}?doc=${encodeURIComponent(nodeId)}`;
