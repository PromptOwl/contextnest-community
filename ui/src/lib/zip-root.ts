/**
 * A path segment import never recurses into. `.versions` (engine history) and
 * `.context` (nest config) travel; `_suggestions` is a nest's own derived state.
 * `__MACOSX` is macOS Compress junk: left in, it is a second zip root, so the
 * wrapper below is not dropped and CONTEXT.md lands in a subfolder.
 */
export function isSkippedDir(name: string): boolean {
  if (name === ".versions" || name === ".context") return false;
  return name.startsWith(".") || name === "node_modules" || name === "_suggestions" || name === "__MACOSX";
}

/**
 * A zip made by compressing a folder wraps every entry in that folder's name
 * ("my-nest/CONTEXT.md"). The folder picker drops that root, so the zip path
 * must too, or CONTEXT.md lands in a subfolder and the nest has no
 * instructions. `nodes/` and `sources/` are the engine's own layout (an
 * exported bundle), never a wrapper.
 */
export function stripSharedRoot<T extends { path: string }>(files: T[]): T[] {
  const roots = new Set(files.map((f) => f.path.split("/")[0]));
  const [root] = roots;
  if (roots.size !== 1 || root === "nodes" || root === "sources") return files;
  if (files.some((f) => !f.path.includes("/"))) return files;
  return files.map((f) => ({ ...f, path: f.path.slice(root.length + 1) }));
}
