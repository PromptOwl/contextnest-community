/**
 * Back from a document opened in the Documents list returns to where the list
 * stood: its folder, search and tags (PO-1696). Nothing to keep = undefined,
 * and Back keeps its old target (the Documents tab).
 */
export type DocListPlace = { folder?: string; search?: string; tags?: string[] };

export function listPlace(folder: string | null, search: string, tags: string[]): DocListPlace | undefined {
  const place: DocListPlace = {
    ...(folder ? { folder } : {}),
    ...(search.trim() ? { search } : {}),
    ...(tags.length ? { tags: [...tags] } : {}),
  };
  return Object.keys(place).length ? place : undefined;
}

/** The nest view fields that reopen the list at that place. */
export function nestViewAt(place: DocListPlace): { tab: "documents"; initialFolder?: string; initialSearch?: string; initialTags?: string[] } {
  return {
    tab: "documents",
    ...(place.folder ? { initialFolder: place.folder } : {}),
    ...(place.search ? { initialSearch: place.search } : {}),
    ...(place.tags?.length ? { initialTags: place.tags } : {}),
  };
}
