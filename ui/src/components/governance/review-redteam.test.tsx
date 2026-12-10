/**
 * PO-1678 fixes: the red-team review's six proofs against the diff-first
 * review pane, kept as tests (RT-1 … RT-6).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MAX_CHANGED_LINES, sameText, unifiedDiff } from "./diff-util";
import { toRows } from "./diff-rows";
import { DiffViewer } from "./DiffViewer";
import { ReviewChanges } from "./ReviewChanges";
import { summarizeChange } from "./change-summary";
import { propertyChanges, reviewComparison } from "../../lib/review-pane";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);
const changed = (patch: string | null) => toRows(patch ?? "").filter((r) => r.kind !== "ctx");

describe("RT-1: a computed field (time in status) is never a change", () => {
  const pane = read("./ReviewPane.tsx");
  it("both sides are read the same way: each version's stored properties", () => {
    // The live node read adds computed values (time_in_status) to `fields`;
    // a version read never does. Comparing one of each showed a change on
    // every review.
    expect(pane).not.toMatch(/fields: \(node as/);
    expect(pane).toMatch(/getNodeVersionContent\(nestId, nodeId, pendingVersion\)/);
  });
  it("identical stored properties compare as no change", () => {
    const stored = { title: "Ship it", type: "task", tags: ["#q4"], fields: { estimate: 3 } };
    expect(propertyChanges(stored, { ...stored, fields: { estimate: 3 } })).toEqual([]);
  });
});

describe("RT-2: a long document edited near both ends shows only those edits", () => {
  it("6,000 lines, one edit near the top and one near the bottom", () => {
    const a = lines(6000);
    const b = [...a];
    b[3] = "top edit";
    b[5990] = "bottom edit";
    const t = performance.now();
    const patch = unifiedDiff(a.join("\n"), b.join("\n"));
    expect(performance.now() - t).toBeLessThan(500);
    const rows = changed(patch);
    expect(rows.filter((r) => r.kind === "add").map((r) => r.text.trim())).toEqual(["top edit", "bottom edit"]);
    expect(rows.filter((r) => r.kind === "del").map((r) => r.text.trim())).toEqual(["line 4", "line 5991"]);
  });

  it("a rewrite past the bound is not drawn as a diff: it says so and offers the full document", () => {
    const n = MAX_CHANGED_LINES; // n removed + n added = twice the bound
    const before = lines(n, "a").join("\n");
    const after = lines(n, "b").join("\n");
    expect(unifiedDiff(before, after)).toBeNull();
    const html = renderToStaticMarkup(<DiffViewer patch={null} onOpenFull={() => {}} />);
    expect(html).toContain('data-testid="diff-too-large"');
    expect(html).toContain("too many lines changed");
    expect(html).toContain('data-testid="diff-open-full"');
    expect(summarizeChange(before, after)).toMatchObject({ unchanged: false, text: expect.stringContaining("Too many lines changed") });
  });

  it("the review pane hands the too-large state a way to the full draft", () => {
    expect(read("./ReviewPane.tsx")).toMatch(/onOpenFull=\{\(\) => setTab\("preview"\)\}/);
  });

  it("a whole-document rewrite under the bound is still an exact diff", () => {
    const rows = changed(unifiedDiff(lines(400, "a").join("\n"), lines(400, "b").join("\n")));
    expect(rows.filter((r) => r.kind === "del")).toHaveLength(400);
    expect(rows.filter((r) => r.kind === "add")).toHaveLength(400);
  });
});

describe("RT-3: a re-submitted published document is not 'New document'", () => {
  it("the approved version under review again is 'already published'", () => {
    expect(reviewComparison({ approvedVersion: 4, pendingVersion: 4, versions: [] })).toEqual({ kind: "republished", version: 4 });
  });
  it("with an earlier published version below it, that is the baseline (a task edit that went live, then sent for review)", () => {
    expect(
      reviewComparison({
        approvedVersion: 2,
        pendingVersion: 2,
        versions: [{ version: 2, status: "pending_review" }, { version: 1, status: "published" }],
      }),
    ).toEqual({ kind: "changes", baseline: 1 });
  });
  it("an auto-published version (no approval row) under review is 'already published'", () => {
    expect(
      reviewComparison({ approvedVersion: null, pendingVersion: 1, versions: [{ version: 1, status: "published" }] }),
    ).toEqual({ kind: "republished", version: 1 });
  });
  it("only a document with nothing published is new", () => {
    expect(
      reviewComparison({ approvedVersion: null, pendingVersion: 1, versions: [{ version: 1, status: "pending_review" }] }),
    ).toEqual({ kind: "new" });
  });
  it("a different published version is the baseline", () => {
    expect(reviewComparison({ approvedVersion: 3, pendingVersion: 5, versions: [] })).toEqual({ kind: "changes", baseline: 3 });
    expect(
      reviewComparison({
        approvedVersion: null,
        pendingVersion: 3,
        versions: [{ version: 3, status: "pending_review" }, { version: 2, status: "published" }, { version: 1, status: "published" }],
      }),
    ).toEqual({ kind: "changes", baseline: 2 });
  });
  it("the pane has a note for each: new, and already published", () => {
    const pane = read("./ReviewPane.tsx");
    expect(pane).toContain('data-testid="review-pane-new-document"');
    expect(pane).toContain('data-testid="review-pane-already-published"');
    // The header line says the same: "first version" only for a new document.
    expect(pane).toContain('comparison?.kind === "republished" ? "already published" : "first version"');
    expect(pane).not.toContain('approvedVersion == null ? "first version"');
  });
});

describe("RT-4: opened folds belong to one document", () => {
  it("the diff is keyed by the document, so the next one starts folded", () => {
    expect(read("./ReviewChanges.tsx")).toMatch(/<DiffViewer\s+key=\{docKey\}/);
    expect(read("./ReviewPane.tsx")).toMatch(/docKey=\{nodeId\}/);
  });
  // Review finding on #743: the same viewer can get a new patch without a
  // remount (a refetch while the reviewer reads); fold indexes then belong to
  // the old text, so opened folds are kept per patch.
  it("opened folds are kept for one patch only", () => {
    expect(read("./DiffViewer.tsx")).toMatch(/openedFor\.patch === patch \? openedFor\.opened : new Set/);
  });
});

describe("RT-5: any other frontmatter change is listed, never 'unchanged'", () => {
  it("lists a changed key outside title, type, tags, description and fields", () => {
    const c = propertyChanges(
      { title: "Brief", other: { always_include: false, priority: "low" } },
      { title: "Brief", other: { always_include: true, priority: "low", schedule: "0 9 * * 1" } },
    );
    expect(c).toEqual([
      { key: "other:always_include", label: "Always include", before: "false", after: "true" },
      { key: "other:schedule", label: "Schedule", before: "", after: "0 9 * * 1" },
    ]);
  });
  it("the pane shows it instead of 'The text is unchanged.' alone", () => {
    const html = renderToStaticMarkup(
      <ReviewChanges
        before={{ body: "same", properties: { other: { priority: "low" } } }}
        after={{ body: "same", properties: { other: { priority: "urgent" } } }}
        baselineVersion={1}
        pendingVersion={2}
      />,
    );
    expect(html).toContain("Properties changed");
    expect(html).toContain("Priority");
    expect(html).toContain("urgent");
    expect(html).toContain("Only the properties above changed");
  });
});

describe("RT-6: CRLF and LF are the same line ending", () => {
  const crlf = "# Title\r\n\r\nline one\r\nline two\r\n";
  const lf = "# Title\n\nline one\nline two\n";
  it("a line-ending-only difference is no change", () => {
    expect(sameText(crlf, lf)).toBe(true);
    expect(changed(unifiedDiff(crlf, lf))).toEqual([]);
    expect(summarizeChange(crlf, lf).unchanged).toBe(true);
  });
  it("a real edit in a CRLF document shows as that one line", () => {
    const rows = changed(unifiedDiff(crlf, lf.replace("line two", "line 2")));
    expect(rows.map((r) => `${r.kind}:${r.text.trim()}`)).toEqual(["del:line two", "add:line 2"]);
  });
  it("the pane says the text is unchanged", () => {
    const html = renderToStaticMarkup(
      <ReviewChanges before={{ body: crlf, properties: {} }} after={{ body: lf, properties: {} }} baselineVersion={1} pendingVersion={2} />,
    );
    expect(html).toContain("The text is unchanged");
    expect(html).not.toContain('data-testid="diff-viewer"');
  });
});
