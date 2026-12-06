/**
 * PO-1649: a source Hootie cites opens in the read view.
 *
 * DocumentEditor drops anyone who can edit straight into the editor (the
 * "always-editable surface"). A document opened to be READ — a source from
 * Hootie's answer — stays in the rendered view until the person presses Edit.
 */
import { describe, it, expect } from "vitest";
import { opensInEditor } from "./document-mode";

const base = { loading: false, mode: "view" as const, commentMode: false, isPdfNode: false, isViewOnly: false, isLocked: false, isReviewerOnly: false, readFirst: false };

describe("which documents drop straight into the editor (PO-1649)", () => {
  it("EX-4: Given an editor opening a document any other way, Then it opens in the editor, as today", () => {
    expect(opensInEditor(base)).toBe(true);
  });
  it("EX-1 / EX-2: Given a source opened from Hootie (readFirst), Then it stays in the read view", () => {
    expect(opensInEditor({ ...base, readFirst: true })).toBe(false);
  });
  it("Given a read-only session, Then it never opens in the editor, read view asked or not", () => {
    for (const k of ["isViewOnly", "isLocked", "isReviewerOnly", "commentMode", "isPdfNode", "loading"] as const) {
      expect(opensInEditor({ ...base, [k]: true })).toBe(false);
    }
  });
  it("EX-3: Given the editor already open (the person pressed Edit), Then nothing switches it back", () => {
    expect(opensInEditor({ ...base, mode: "edit", readFirst: true })).toBe(false);
  });
});
