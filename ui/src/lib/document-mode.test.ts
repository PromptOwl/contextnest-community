/**
 * PO-1649: a source Hootie cites opens in the read view.
 *
 * DocumentEditor drops anyone who can edit straight into the editor (the
 * "always-editable surface"). A document opened to be READ — a source from
 * Hootie's answer — stays in the rendered view until the person presses Edit.
 */
import { describe, it, expect } from "vitest";
import { opensInEditor, showsEditingControls } from "./document-mode";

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

describe("what a document opened to be read leaves out (PO-1649)", () => {
  it("EX-1: Given the read view of a source, Then the type picker and the prime / always-include switches are not shown", () => {
    expect(showsEditingControls({ readFirst: true, mode: "view" })).toBe(false);
  });
  it("EX-3: Given the person pressed Edit, Then the editing controls come back", () => {
    expect(showsEditingControls({ readFirst: true, mode: "edit" })).toBe(true);
  });
  it("EX-4: Given a document opened any other way, Then nothing changes", () => {
    expect(showsEditingControls({ readFirst: false, mode: "view" })).toBe(true);
    expect(showsEditingControls({ readFirst: false, mode: "edit" })).toBe(true);
  });
});
