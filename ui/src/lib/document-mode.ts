/**
 * Whether a document drops straight into the editor (the "always-editable
 * surface"): anyone who can edit, once it has loaded, unless the session is
 * read-only (view-only, locked, reviewer-only, commenting, a PDF) — or the
 * document was opened to be READ, e.g. a source Hootie cited (PO-1649). Then
 * it stays in the rendered view until the person presses Edit.
 */
export function opensInEditor(s: {
  loading: boolean;
  mode: "view" | "edit";
  commentMode: boolean;
  isPdfNode: boolean;
  isViewOnly: boolean;
  isLocked: boolean;
  isReviewerOnly: boolean;
  readFirst: boolean;
}): boolean {
  if (s.loading || s.mode === "edit" || s.commentMode || s.isPdfNode) return false;
  if (s.readFirst) return false;
  return !s.isViewOnly && !s.isLocked && !s.isReviewerOnly;
}
