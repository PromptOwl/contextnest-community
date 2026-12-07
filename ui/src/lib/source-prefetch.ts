/**
 * A source Hootie cites opens at once (PO-1662).
 *
 * Opening a source used to start from nothing on click: the document page's
 * code chunk, then the document, then the nest census the page reads for its
 * folders and links — a "Loading…" page for about a second. Now:
 *
 *   - once an answer cites anything, the document page's code is fetched in
 *     the background (code only, no data);
 *   - when the pointer rests on a source, or it gets focus, the page's code
 *     and the nest census are fetched. NOT the document: GET /nodes/:id
 *     records a read in the nest's access log, and that log must only say
 *     what someone opened. The census is the nest's listing; it logs nothing;
 *   - when a source is PRESSED, the document is fetched through the same read
 *     the page makes, as the person, a moment before the click that opens it;
 *   - the page, opened to be read, takes a document fetched in the last
 *     PREFETCH_FRESH_MS instead of asking again (one read, one log row).
 */
import { useContext, useMemo } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { reads } from "./queries";

/** How old a prefetched document may be for the read view to use it as is. */
export const PREFETCH_FRESH_MS = 15_000;

let pagePreload: Promise<unknown> | null = null;
/** Fetch the document page's code once per page load. */
export function preloadDocumentPage(): Promise<unknown> {
  pagePreload ??= import("../components/DocumentEditor").catch(() => {
    pagePreload = null; // a failed fetch is tried again on the next ask
  });
  return pagePreload;
}

/** The node query a source prefetch fills, fresh enough for the read view. */
export function prefetchedNode(nestId: string, nodeId: string) {
  return { ...reads.node(nestId, nodeId), staleTime: PREFETCH_FRESH_MS };
}

/** On rest or focus: the page's code and the nest census. The census is the
 *  nest's listing (the page reads it for folders and links) and records
 *  nothing in the access log. Never the document. */
export function warmSource(qc: Pick<QueryClient, "prefetchQuery"> | undefined, nestId: string): void {
  void preloadDocumentPage();
  if (qc) void qc.prefetchQuery(reads.census(nestId));
}

/** On press: the above, and the document itself, through the read the page
 *  makes. This is the read the access log records, once. */
export function prefetchSource(qc: Pick<QueryClient, "prefetchQuery"> | undefined, nestId: string, nodeId: string): void {
  warmSource(qc, nestId);
  if (qc) void qc.prefetchQuery(prefetchedNode(nestId, nodeId));
}

/** warmSource and prefetchSource bound to this tree's query client. Safe
 *  without one (static renders in tests): then only the code is fetched. */
export function useSourcePrefetch(): { warm: (nestId: string) => void; press: (nestId: string, nodeId: string) => void } {
  const qc = useContext(QueryClientContext);
  return useMemo(
    () => ({
      warm: (nestId: string) => warmSource(qc, nestId),
      press: (nestId: string, nodeId: string) => prefetchSource(qc, nestId, nodeId),
    }),
    [qc],
  );
}
