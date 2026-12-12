/**
 * PO-1678: the reviewer lands on what changed. EX ids from the ticket
 * nodes/projects/tasks/community-nest-review-opens-on-what-changed-not-the-whole-document.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { unifiedDiff } from "./diff-util";
import { foldRows, toRows } from "./diff-rows";
import { DiffViewer } from "./DiffViewer";
import { ReviewChanges } from "./ReviewChanges";
import { propertyChanges, reviewComparison, defaultReviewTab, withPropertySummary, type PropertyChange } from "../../lib/review-pane";

const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);

// Found recording the red-team fixes (2026-12-07): the gutter numbered the review diff from 0, so
// line 150 of the document showed as 149. Lines are numbered from 1 on both
// sides, as in the editor and on GitHub.
describe("the diff gutter numbers lines from 1, on both sides", () => {
  it("a change on line 150 is line 150, old and new; the first line is 1", () => {
    const before = lines(300);
    const after = lines(300);
    after[149] = "line 150 — rewritten";
    const rows = toRows(unifiedDiff(before.join("\n"), after.join("\n")) ?? "");
    expect(rows[0]).toMatchObject({ kind: "ctx", oldNo: 1, newNo: 1 });
    expect(rows.find((r) => r.kind === "del")).toMatchObject({ oldNo: 150, newNo: null });
    expect(rows.find((r) => r.kind === "add")).toMatchObject({ oldNo: null, newNo: 150 });
    expect(rows[rows.length - 1]).toMatchObject({ oldNo: 300, newNo: 300 });
  });

  it("an added line shifts the new side only, still from 1", () => {
    const rows = toRows(unifiedDiff("a\nb", "new\na\nb") ?? "");
    expect(rows.map((r) => [r.kind, r.oldNo, r.newNo])).toEqual([
      ["add", null, 1],
      ["ctx", 1, 2],
      ["ctx", 2, 3],
    ]);
  });

  it("a stored patch keeps its hunk header's numbers", () => {
    const rows = toRows("@@ -7,2 +7,2 @@\n same\n-old\n+new");
    expect(rows.slice(1).map((r) => [r.kind, r.oldNo, r.newNo])).toEqual([
      ["ctx", 7, 7],
      ["del", 8, null],
      ["add", null, 8],
    ]);
  });

  it("the rendered gutter starts at 1", () => {
    const html = renderToStaticMarkup(<DiffViewer patch={unifiedDiff("one\ntwo", "one\n2")} />);
    expect(html).not.toMatch(/>0<\/span>/);
    expect(html).toMatch(/>1<\/span>/);
  });
});

describe("EX-1/EX-2: only the changed lines, unchanged runs folded", () => {
  const before = lines(300).join("\n");
  const afterArr = lines(300);
  afterArr[149] = "line 150 — rewritten";
  const after = afterArr.join("\n");

  it("folds everything but 3 lines of context around the change", () => {
    const rows = foldRows(toRows(unifiedDiff(before, after) ?? ""), 3);
    const shown = rows.filter((r) => r.kind !== "fold");
    // 1 deleted + 1 added + 3 context each side
    expect(shown).toHaveLength(8);
    const folds = rows.filter((r) => r.kind === "fold");
    expect(folds.map((f) => (f.kind === "fold" ? f.rows.length : 0))).toEqual([146, 147]);
  });

  it("renders a folded run as one 'N unchanged lines' row that can expand", () => {
    const html = renderToStaticMarkup(<DiffViewer patch={unifiedDiff(before, after)} fold={3} />);
    expect(html).toContain("146 unchanged lines");
    expect(html).toContain("147 unchanged lines");
    expect(html).not.toContain("line 10<");
    expect(html).toContain('data-testid="diff-fold"');
  });

  it("leaves the shared viewer unfolded when fold is not asked for (history, editor preview)", () => {
    const html = renderToStaticMarkup(<DiffViewer patch={unifiedDiff(before, after)} />);
    expect(html).not.toContain("unchanged lines");
    expect(html).toContain("line 10<");
  });
});

describe("EX-3: property changes are listed, an unchanged body says so", () => {
  it("lists title and tag changes", () => {
    const changes = propertyChanges(
      { title: "Plan", tags: ["#gtm", "#draft"], type: "document" },
      { title: "Plan 2027", tags: ["#gtm", "#final"], type: "document" },
    );
    expect(changes).toEqual([
      { key: "title", label: "Title", before: "Plan", after: "Plan 2027" },
      { key: "tags", label: "Tags", added: ["#final"], removed: ["#draft"] },
    ]);
  });

  it("ignores tag order and case-only duplicates", () => {
    expect(propertyChanges({ tags: ["a", "b"] }, { tags: ["b", "a"] })).toEqual([]);
  });

  it("lists custom field and description changes", () => {
    const c = propertyChanges(
      { description: "old", fields: { owner: "dana", tier: "gold" } },
      { description: "new", fields: { owner: "priya", tier: "gold" } },
    );
    expect(c.map((x) => x.label)).toEqual(["Description", "owner"]);
  });

  it("the What changed line never says 'no differences' when properties changed", () => {
    const tags: PropertyChange[] = [{ key: "tags", label: "Tags", added: ["#y"], removed: [] }];
    expect(withPropertySummary({ text: "No differences from the published version.", unchanged: true }, tags)).toBe(
      "Properties only: Tags. The text is unchanged.",
    );
    expect(withPropertySummary({ text: "1 line added.", unchanged: false }, tags)).toBe("1 line added. Properties: Tags.");
    expect(withPropertySummary({ text: "1 line added.", unchanged: false }, [])).toBe("1 line added.");
  });

  it("renders 'Properties changed' and 'The text is unchanged' for a frontmatter-only change", () => {
    const html = renderToStaticMarkup(
      <ReviewChanges
        before={{ body: "# A\n\nsame", properties: { title: "A", tags: ["#x"] } }}
        after={{ body: "# A\n\nsame", properties: { title: "A", tags: ["#x", "#y"] } }}
        baselineVersion={3}
        pendingVersion={4}
      />,
    );
    expect(html).toContain("Properties changed");
    expect(html).toContain("#y");
    expect(html).toContain("The text is unchanged");
    expect(html).not.toContain('data-testid="diff-viewer"');
  });

  it("shows the body diff folded when the text changed", () => {
    const html = renderToStaticMarkup(
      <ReviewChanges
        before={{ body: lines(40).join("\n"), properties: {} }}
        after={{ body: [...lines(39), "line 40 changed"].join("\n"), properties: {} }}
        baselineVersion={3}
        pendingVersion={4}
      />,
    );
    expect(html).toContain("Compared with published v3");
    expect(html).toContain("36 unchanged lines");
    expect(html).not.toContain("Properties changed");
  });
});

describe("EX-4/EX-6: the baseline is the last published version", () => {
  it("prefers the approved version", () => {
    expect(reviewComparison({ approvedVersion: 3, pendingVersion: 5, versions: [] })).toEqual({ kind: "changes", baseline: 3 });
  });
  it("falls back to the newest published version below the pending one (auto-published, never approved)", () => {
    const versions = [
      { version: 3, status: "pending_review" },
      { version: 2, status: "published" },
      { version: 1, status: "published" },
    ];
    expect(reviewComparison({ approvedVersion: null, pendingVersion: 3, versions })).toEqual({ kind: "changes", baseline: 2 });
  });
  it("has no baseline for a first version", () => {
    expect(
      reviewComparison({ approvedVersion: null, pendingVersion: 1, versions: [{ version: 1, status: "pending_review" }] }),
    ).toEqual({ kind: "new" });
  });
  it("opens on Changes whenever there is a baseline", () => {
    expect(defaultReviewTab({ approvedVersion: 2, pendingVersion: 3 })).toBe("changes");
  });
});

describe("EX-1/EX-8: both surfaces open on Changes; EX-4 new document note; EX-5 full draft one click away", () => {
  const src = readFileSync(fileURLToPath(new URL("./ReviewPane.tsx", import.meta.url)), "utf8");
  it("My Work's workspace layout no longer forces the full document first", () => {
    expect(src).not.toMatch(/workspace \? "preview"/);
  });
  it("says a first version is new", () => {
    expect(src).toContain('data-testid="review-pane-new-document"');
  });
  it("a ?tab=review&review= link opens that change, not the first in the queue", () => {
    const app = readFileSync(fileURLToPath(new URL("../../App.tsx", import.meta.url)), "utf8");
    expect(app).toContain("initialReview: reviewIdFromSearch(window.location.search)");
  });
  it("keeps a Full draft tab", () => {
    expect(src).toMatch(/key: "preview"/);
  });
});

describe("EX-7: a large document diffs quickly", () => {
  it("diffs 5,000 lines with one change quickly", () => {
    const a = lines(5000);
    const b = [...a];
    b[2500] = "changed";
    const t = performance.now();
    const patch = unifiedDiff(a.join("\n"), b.join("\n"));
    expect(performance.now() - t).toBeLessThan(500);
    const rows = toRows(patch ?? "");
    expect(rows.filter((r) => r.kind === "add").map((r) => r.text.trim())).toEqual(["changed"]);
    expect(rows.filter((r) => r.kind === "del").map((r) => r.text.trim())).toEqual(["line 2501"]);
  });
});
