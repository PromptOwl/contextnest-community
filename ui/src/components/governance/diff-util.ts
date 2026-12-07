/**
 * Pure unified line-diff (LCS-based), framework-free so it's unit-testable
 * without a DOM. Emits lines prefixed `+ ` / `- ` / `  ` that DiffViewer
 * colorizes.
 *
 * The unchanged lines at the start and end are matched first and only the
 * middle goes through the O(m·n) table (PO-1678): a review of a long document
 * usually changes a few lines, and a 5,000-line body used to allocate a
 * 25M-cell table and freeze the tab. A middle still too large for the table
 * falls back to "all of it removed, all of it added" — coarse, never wrong.
 */
const MAX_LCS_CELLS = 4_000_000;

export function unifiedDiff(oldText: string, newText: string): string {
  const a = (oldText ?? "").split("\n");
  const b = (newText ?? "").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: string[] = [];
  for (let k = 0; k < start; k++) out.push("  " + a[k]);
  diffMiddle(a.slice(start, endA), b.slice(start, endB), out);
  for (let k = endA; k < a.length; k++) out.push("  " + a[k]);
  return out.join("\n");
}

function diffMiddle(a: string[], b: string[], out: string[]): void {
  const m = a.length;
  const n = b.length;
  if (m * n > MAX_LCS_CELLS) {
    for (const line of a) out.push("- " + line);
    for (const line of b) out.push("+ " + line);
    return;
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push("  " + a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push("- " + a[i]);
      i++;
    } else {
      out.push("+ " + b[j]);
      j++;
    }
  }
  while (i < m) out.push("- " + a[i++]);
  while (j < n) out.push("+ " + b[j++]);
}
