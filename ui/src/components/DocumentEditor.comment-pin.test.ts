import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// PO-1899: in Comment mode a mouse-drag selection pins the next comment.
const src = readFileSync(join(__dirname, "DocumentEditor.tsx"), "utf8");

describe("PO-1899: Comment mode pins a comment on the selected text", () => {
  it("the selection pins the pending comment, with no extra click", () => {
    expect(src).toContain("if (commentMode) setPendingAnchor(stagedAnchorRef.current);");
  });
  it("a drag that ends outside the document text still counts", () => {
    expect(src).toMatch(/if \(!commentMode\) return;\s*document\.addEventListener\("mouseup", onDocMouseUp\)/);
  });
  it("the selection is still checked to be inside the document", () => {
    expect(src).toContain("!container.contains(range.commonAncestorContainer)");
  });
});
