/**
 * Hootie's answer text as markdown — a whitelist renderer.
 *
 * The answer is model-written, and any document the asker can read can try
 * to steer the model. So nothing in an answer is fetched by the browser or
 * made clickable unless the server resolved it: an image is its alt text
 * (an auto-loading `<img src="https://…?d=<nest text>">` would exfiltrate
 * with no click); a link, autolink or raw URL is its text; and a `#cite:`
 * link is a chip only for an id in `cited` — the nodes the server resolved
 * from what it retrieved for this caller. `[[X]]` links that resolve against
 * `cited` become those `#cite:` links (see linkCitations).
 */
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { linkCitations, type CitableNode } from "@/lib/hootie-panel";
import { settlePartialMarkdown } from "../../../src/hootie/partial-markdown";
import { useSourcePrefetch } from "@/lib/source-prefetch";

/** The cited id a `#cite:` href names, or null (not a cite, malformed). */
function citeId(href: string | undefined): string | null {
  if (!href?.startsWith("#cite:")) return null;
  try {
    return decodeURIComponent(href.slice(6));
  } catch {
    return null;
  }
}

export function HootieAnswerMarkdown({
  content,
  cited,
  nestId,
  onOpenNode,
}: {
  content: string;
  /** The server's citations; undefined while the answer streams. */
  cited: readonly CitableNode[] | undefined;
  /** The nest asked about; on Home each cited node names its own. */
  nestId: string;
  onOpenNode: (nestId: string, nodeId: string) => void;
}) {
  // While it streams (no citations yet), an unfinished `**` or `[[` is
  // settled instead of flashing as raw characters (PO-1661).
  const source = linkCitations(cited === undefined ? settlePartialMarkdown(content) : content, cited);
  // Resting on a source warms what opening it needs (PO-1662).
  const prefetch = useSourcePrefetch();
  const citedIds = new Set((cited ?? []).map((n) => n.id));
  // A source opens in its own nest: on Home an answer cites several (PO-1643).
  const nestOf = (id: string) => cited?.find((n) => n.id === id)?.nest_id ?? nestId;
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        // Never fetched: the alt text stands in for the image.
        img: ({ alt }) => <>{alt ?? ""}</>,
        a: ({ href, children }: { href?: string; children?: ReactNode }) => {
          const id = citeId(href);
          if (id === null || !citedIds.has(id)) return <>{children}</>;
          return (
            <button
              type="button"
              onClick={() => onOpenNode(nestOf(id), id)}
              onPointerEnter={() => prefetch.warm(nestOf(id))}
              onFocus={() => prefetch.warm(nestOf(id))}
              onPointerDown={() => prefetch.press(nestOf(id), id)}
              className="inline-flex items-center rounded-md border border-primary/20 bg-primary/5 px-1.5 py-0.5 align-baseline text-xs font-medium text-primary no-underline hover:bg-primary/10"
              data-testid="hootie-citation"
            >
              {children}
            </button>
          );
        },
      }}
    >
      {source}
    </ReactMarkdown>
  );
}
