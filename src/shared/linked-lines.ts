/**
 * Checklist lines that link a node (PO-1854 makes them, PO-1855 opens them):
 * the words and patterns the server, the MCP tools and the UI share.
 * Dependency-free, so the UI imports it as is.
 */

/** "1 item you can't open": a linked item the reader may not open, never named. */
export const CANT_OPEN_ONE = "1 item you can't open";

/** "1 item you can't open" / "2 items you can't open". */
export const cantOpenProse = (n: number) => (n === 1 ? CANT_OPEN_ONE : `${n} items you can't open`);

/** Text that is only one `[[target]]` or `[[target|label]]`; group 1 is the raw target. */
export const LINK_ONLY = /^\s*\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]\s*$/;

/** Every checklist line that is only a link, for `String.replace`: group 1 the
 *  `- [ ] ` prefix, group 2 what is inside `[[ ]]`. A fresh global regex per
 *  call, so no shared `lastIndex` can make a `.test` or `.exec` skip a line. */
export const checklistLinkLines = () => /^(\s*[-*+]\s+\[[ xX]\]\s+)\[\[([^\]\n]+)\]\]\s*$/gm;

/** The node a link target names: no `|label`, no `#heading`. */
export function linkNodeId(target: string): string {
  return target.split(/\\?\|/)[0].split("#")[0].trim();
}
