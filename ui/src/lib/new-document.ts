/** Whether to offer "New document" in a nest (PO-1791). `null` = the nest's
 *  answer isn't in yet: no control until it says the caller may write. */
export function mayCreateDocuments(canEditDocs: boolean | null): boolean {
  return canEditDocs === true;
}
