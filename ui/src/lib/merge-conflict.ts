/**
 * Conservative 3-way paragraph merge for concurrent document saves (po-2148).
 *
 * Only auto-merges when base, mine, and theirs have the same paragraph structure
 * and no single paragraph was changed differently by both people. Anything
 * overlapping or structural returns `{ merged: null }` so the editor asks the
 * user instead of silently overwriting a colleague's work.
 */

export interface MergeResult {
  merged: string | null;
}

// The captured blank lines are kept as items, so joining gives back the exact text.
const splitParagraphs = (text: string): string[] =>
  text.replace(/\r\n/g, "\n").split(/(\n{2,})/);

export function mergeDisjointParagraphs(base: string, mine: string, theirs: string): MergeResult {
  if (mine === theirs) return { merged: mine };
  if (theirs === base) return { merged: mine };
  if (mine === base) return { merged: theirs };

  const b = splitParagraphs(base);
  const m = splitParagraphs(mine);
  const t = splitParagraphs(theirs);

  // Structural add/remove of paragraphs: ask the user rather than guessing.
  if (b.length !== m.length || b.length !== t.length) {
    return { merged: null };
  }

  const out: string[] = [];
  for (let i = 0; i < b.length; i++) {
    if (m[i] === b[i]) out.push(t[i]);
    else if (t[i] === b[i]) out.push(m[i]);
    else if (m[i] === t[i]) out.push(m[i]);
    else return { merged: null };
  }
  return { merged: out.join("") };
}

/** The fields the editor saves together. */
export interface MergeDoc {
  title: string;
  content: string;
  tags: string[];
  schedule: string;
}

/**
 * Three-way merge of a whole document. `clashes` names what both people changed
 * differently; `doc` holds mine for those and both people's changes for the rest.
 */
export function mergeDocument(
  base: MergeDoc,
  mine: MergeDoc,
  theirs: MergeDoc,
): { doc: MergeDoc; clashes: string[] } {
  const clashes: string[] = [];
  const pick = <T>(name: string, b: T, m: T, t: T): T => {
    const same = (x: T, y: T) => JSON.stringify(x) === JSON.stringify(y);
    if (same(m, b)) return t;
    if (!same(t, b) && !same(m, t)) clashes.push(name);
    return m;
  };
  const { merged } = mergeDisjointParagraphs(base.content, mine.content, theirs.content);
  if (merged === null) clashes.push("text");
  return {
    doc: {
      title: pick("title", base.title.trim(), mine.title.trim(), theirs.title.trim()),
      content: merged ?? mine.content,
      tags: pick("tags", base.tags, mine.tags, theirs.tags),
      schedule: pick("schedule", base.schedule.trim(), mine.schedule.trim(), theirs.schedule.trim()),
    },
    clashes,
  };
}
