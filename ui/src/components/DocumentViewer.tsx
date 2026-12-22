/**
 * DocumentViewer — read-only markdown renderer.
 *
 * The product invariant per CU-86ahmvmex: nodes are immutable markdown.
 * Editing is a separate, explicit action. This component renders the
 * source markdown to formatted HTML for *reading*; it does NOT serialize
 * back to a different format. The string you pass in is byte-for-byte
 * what's on disk.
 *
 * WikiLinks: `[[Title]]` and `[[Title|Display]]` are turned into
 * clickable elements via a small remark plugin. Click handling is the
 * caller's job — pass `onWikiLinkClick(title)` and route navigation
 * however you want.
 *
 * GFM: tables, task lists, strikethrough, footnotes, and autolinks come
 * from `remark-gfm`.
 *
 * Mentions: `@user@example.com` and `@(Name With Spaces)` render as an
 * `@name` chip via `remarkMentions`, instead of the raw address `remark-gfm`
 * would otherwise autolink.
 *
 * Math: `$…$` / `$$…$$` parse via `remark-math` and typeset with KaTeX.
 * Invalid TeX renders in red instead of throwing. Dollar amounts stay text:
 * `remarkMathNoCurrency` applies the pandoc rule to single-dollar spans.
 *
 * Text color: the editor's color swatches persist as a raw
 * `<span style="color: …">` (valid CommonMark inline HTML — see
 * MarkdownEditor's TextStyle/Color import comment). `remarkColorSpans`
 * below recognizes that exact shape and renders it as a real colored span;
 * any other raw HTML is stripped to plain text by `remarkStripHtml`.
 */
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { remarkMathNoCurrency } from "@/lib/markdown-math";
import { remarkMentions } from "@/lib/markdown-mentions";
import { stripKnownHtmlTags } from "@/lib/html-tag-allowlist";
import type { Plugin } from "unified";
import type { Root, Text } from "mdast";
import { visit } from "unist-util-visit";
import { cn } from "@/lib/utils";
import {
  ASSET_VIDEO_RE,
  classifyVideoParagraph,
  type VideoProvider,
} from "@/lib/video-embed";
import { CONTEXT_URI_PREFIX, CONTEXT_URI_RE, contextUriDocPath, contextUriLabel } from "@/lib/context-uri";
import { wikiLinkIsBroken } from "@/lib/wiki-preview";

// `[[target]]`, `[[target|Display]]`, or a bare `contextnest://nodes/…` URI.
const wikiLinkRegex = new RegExp(
  `\\[\\[([^\\]|\\n]+)(?:\\|([^\\]\\n]+))?\\]\\]|(${CONTEXT_URI_RE.source})`,
  "g",
);

// `[[Title]]` / `[[Title|Display]]` / `contextnest://…` → synthetic `wikilink` hast element.
// Custom hName sidesteps react-markdown's urlTransform allowlist (no `wiki:` scheme to sanitize).
const remarkWikiLinks: Plugin<[], Root> = () => (tree) => {
  visit(tree, "text", (node: Text, index, parent) => {
    if (!parent || index === null || index === undefined) return;
    const text = node.value;
    wikiLinkRegex.lastIndex = 0;
    if (!wikiLinkRegex.test(text)) return;

    wikiLinkRegex.lastIndex = 0;
    const newChildren: any[] = [];
    let lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = wikiLinkRegex.exec(text)) !== null) {
      if (m.index > lastIndex) {
        newChildren.push({ type: "text", value: text.slice(lastIndex, m.index) });
      }
      let target: string;
      let display: string;
      if (m[3]) {
        // A URI that names no document (tag/, search/, a folder) stays text.
        const path = contextUriDocPath(m[3]);
        if (!path) {
          newChildren.push({ type: "text", value: m[3] });
          lastIndex = wikiLinkRegex.lastIndex;
          continue;
        }
        target = path;
        display = contextUriLabel(path);
      } else {
        target = m[1].trim();
        display = (m[2] ?? m[1]).trim();
      }
      newChildren.push(wikiLinkNode(target, display));
      lastIndex = wikiLinkRegex.lastIndex;
    }
    if (lastIndex < text.length) {
      newChildren.push({ type: "text", value: text.slice(lastIndex) });
    }
    parent.children.splice(index, 1, ...newChildren);
    return index + newChildren.length;
  });
  // `[label](contextnest://nodes/…)` — a real markdown link whose scheme
  // react-markdown would otherwise strip; it is the same wiki link with the
  // label as its display.
  visit(tree, "link", (node: any, index, parent) => {
    if (!parent || index === null || index === undefined) return;
    if (typeof node.url !== "string" || !node.url.startsWith(CONTEXT_URI_PREFIX)) return;
    const path = contextUriDocPath(node.url);
    if (!path) return;
    const label = (node.children ?? [])
      .map((c: any) => (c.type === "text" ? c.value : ""))
      .join("")
      .trim();
    parent.children.splice(index, 1, wikiLinkNode(path, label || contextUriLabel(path)));
  });
};

function wikiLinkNode(target: string, display: string) {
  return {
    type: "wikiLink",
    data: {
      hName: "wikilink",
      hProperties: {
        "data-wiki-target": target,
        "data-wiki-display": display,
      },
      // «Title» is Hootie's wiki-link convention — the guillemets read as
      // "this points at another document" without relying on link colour
      // alone. The target and the hover preview use the bare title.
      hChildren: [{ type: "text", value: `«${display}»` }],
    },
  };
}

// `<span style="color: #rrggbb">…</span>` — the one raw-HTML shape the
// editor itself writes (its text-color swatches). remark tokenizes raw HTML
// as plain sibling `html` nodes rather than a single element, so this scans
// each container's children for that exact open/close pair and swaps the
// run for a real hast `span` carrying the color style. Only a plain-text
// run in between is handled (the common case for this feature); anything
// else in between is left alone and falls through to remarkStripHtml below.
const COLOR_SPAN_OPEN =
  /^<span style=["']color:\s*(#[0-9a-fA-F]{3,8})["']>$/;
const COLOR_SPAN_CLOSE = /^<\/span>$/;

const remarkColorSpans: Plugin<[], Root> = () => (tree) => {
  visit(tree, "html", (node: any, index, parent) => {
    if (!parent || index === null || index === undefined) return;
    const m = COLOR_SPAN_OPEN.exec((node.value ?? "").trim());
    if (!m) return;

    const siblings = parent.children as any[];
    let closeIndex = -1;
    for (let j = index + 1; j < siblings.length; j++) {
      const candidate = siblings[j];
      if (candidate.type !== "html") continue;
      const text = (candidate.value ?? "").trim();
      // Editor never nests color spans — bail on another open tag rather
      // than risk pairing with the wrong close tag.
      if (COLOR_SPAN_OPEN.test(text)) break;
      if (COLOR_SPAN_CLOSE.test(text)) {
        closeIndex = j;
      }
      break;
    }
    if (closeIndex === -1) return;

    const inner = siblings.slice(index + 1, closeIndex);
    if (!inner.every((n) => n.type === "text")) return;
    const value = inner.map((n) => n.value).join("");

    siblings.splice(index, closeIndex - index + 1, {
      type: "colorSpan",
      data: {
        hName: "span",
        hProperties: { style: `color: ${m[1]}` },
        hChildren: [{ type: "text", value }],
      },
    });
    return index;
  });
};

// Stored docs are markdown-only, but legacy content can carry stray inline
// HTML (e.g. an unmatched color <span> from an old save, or hand-authored
// HTML). react-markdown renders raw HTML as literal text — turn html nodes
// into plain text with real tags stripped so only the inner text shows.
// Fenced code is a `code` node, never `html`, so code samples are untouched.
//
// remark's raw-HTML tokenizer treats ANY `<word>` as a tag per CommonMark,
// so generic-type prose like "Array<string>" tokenizes as an `html` node
// too, with no separate text for "string" to fall back to — stripping it
// unconditionally used to erase it. Only strip tags this app actually
// treats as markup (see html-tag-allowlist.ts); anything else stays as the
// literal text it is.
const remarkStripHtml: Plugin<[], Root> = () => (tree) => {
  visit(tree, "html", (node: any) => {
    node.type = "text";
    node.value = stripKnownHtmlTags(node.value || "");
  });
};

// Which URLs become a player (same-origin asset videos, allowlisted
// YouTube/Vimeo links) lives in lib/video-embed.ts, shared with the editor's
// VideoPreview decoration. Other external URLs stay plain links.

// stopPropagation: block parent click-to-edit when using the controls.
const AssetVideo = ({ src }: { src: string }) => (
  <video
    controls
    preload="metadata"
    className="max-w-full"
    src={src}
    onClick={(e) => e.stopPropagation()}
  />
);

// YouTube / Vimeo player for a paragraph that is only a bare provider URL.
// `embedUrl` comes from toEmbedUrl — always youtube-nocookie.com/embed or
// player.vimeo.com/video, never the author's raw URL. Sandboxed: the player
// needs scripts + its own origin to run, presentation for fullscreen, and
// popups for "Watch on YouTube"; no top-navigation, no forms.
// allow-scripts + allow-same-origin together would let a framed document
// lift its own sandbox — that's only acceptable because the frame is
// cross-origin to us and its src is pinned to those two provider origins by
// toEmbedUrl's exact host allowlist. It's the standard trade-off every
// YouTube/Vimeo embed makes (the player's JS and postMessage API need both).
// Never reuse this sandbox string for an author-controlled URL.
// stopPropagation: block parent click-to-edit around the player.
const EmbedVideo = ({
  embedUrl,
  provider,
}: {
  embedUrl: string;
  provider: VideoProvider;
}) => (
  <div
    className="not-prose my-4 aspect-video w-full max-w-3xl"
    onClick={(e) => e.stopPropagation()}
  >
    <iframe
      src={embedUrl}
      title={provider === "youtube" ? "YouTube video" : "Vimeo video"}
      className="h-full w-full rounded-md border-0"
      loading="lazy"
      allow="fullscreen; picture-in-picture; encrypted-media"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
    />
  </div>
);

export interface DocumentViewerProps {
  /** The raw markdown source to render. Should NOT be HTML; use a
   *  read-only TipTap surface for HTML-stored legacy docs. */
  content: string;
  /** Called when the user clicks a `[[WikiLink]]`. `title` is the raw
   *  target (post-trim) — for aliased links this is the internal node id,
   *  not what the reader sees. `displayText` is the human-readable alias,
   *  so callers building a "create this document" fallback can use a
   *  readable title instead of the internal id. */
  onWikiLinkClick?: (title: string, displayText?: string) => void;
  /** Hover-preview lookup for a wiki-link target; return null for no
   *  preview (unknown target). Synchronous — caller caches the list. */
  previewFor?: (target: string) => { title: string; snippet: string } | null;
  className?: string;
  /** Render `[[wikilinks]]` as ordinary links (no «guillemets»). The
   *  guillemets mark "points at another document" for authors; a public
   *  docs reader expects links that read like links. */
  plainLinks?: boolean;
}

export function DocumentViewer({
  content,
  onWikiLinkClick,
  previewFor,
  className,
  plainLinks = false,
}: DocumentViewerProps) {
  // One hover-preview at a time; opens after a short debounce so quick
  // mouse passes don't flash popovers. Fixed-positioned at the cursor.
  const [preview, setPreview] = useState<{
    title: string;
    snippet: string;
    x: number;
    y: number;
  } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showPreview = (target: string, x: number, y: number) => {
    if (!previewFor) return;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      const p = previewFor(target);
      if (p) setPreview({ ...p, x, y });
    }, 250);
  };
  const hidePreview = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setPreview(null);
  };
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);
  // Sequential ids on rendered h1–h3, in document order, matching
  // lib/toc.extractHeadings — the outline's i-th entry targets `doc-h-<i>`.
  // Reset per render; react-markdown emits one tree per pass.
  let headingIndex = 0;
  const heading =
    (Tag: "h1" | "h2" | "h3") =>
    ({ children, ...props }: any) => (
      <Tag id={`doc-h-${headingIndex++}`} {...props}>
        {children}
      </Tag>
    );
  return (
    <div
      className={cn(
        // Match editor's prose + fixed height/scroll for parity.
        "prose prose-sm dark:prose-invert max-w-none px-6 py-4",
        "min-h-[60vh] max-h-[60vh] overflow-y-auto",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[
          remarkGfm,
          remarkMentions,
          remarkMath,
          remarkMathNoCurrency,
          remarkColorSpans,
          remarkStripHtml,
          remarkWikiLinks,
        ]}
        rehypePlugins={[rehypeKatex]}
        // Cast: Components type keyed on HTML names; `wikilink` not in union.
        components={
          {
            h1: heading("h1"),
            h2: heading("h2"),
            h3: heading("h3"),
            // `@user` mention chip — see remarkMentions above. Plain span,
            // not a link: nothing to navigate to in the read-only viewer,
            // and the full email stays out of the visible text.
            mention: ({ children }: any) => (
              <span className="mention mention-user">{children}</span>
            ),
            wikilink: ({ children, ...props }: any) => {
              const target = (props["data-wiki-target"] ?? "") as string;
              const display = (props["data-wiki-display"] ?? target) as string;
              const exists = !wikiLinkIsBroken(target, previewFor);
              return (
                <button
                  type="button"
                  className={
                    plainLinks
                      ? "bg-transparent border-0 p-0 m-0 cursor-pointer text-primary underline underline-offset-2 decoration-primary/40 hover:decoration-primary font-normal"
                      : `wiki-link ${exists ? "wiki-link-exists" : "wiki-link-broken"} bg-transparent border-0 p-0 m-0 cursor-pointer`
                  }
                  title={
                    !previewFor
                      ? `Open "${target}"`
                      : exists
                        ? undefined
                        : `"${display}" not found in this nest`
                  }
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    hidePreview();
                    onWikiLinkClick?.(target, display);
                  }}
                  onMouseEnter={(e) =>
                    showPreview(target, e.clientX, e.clientY)
                  }
                  onMouseLeave={hidePreview}
                >
                  {plainLinks ? display : children}
                </button>
              );
            },
            // The editor inserts uploaded videos as the bare asset URL on
            // its own line — a paragraph whose sole content is a same-origin
            // asset video URL renders as the <video> player. A paragraph that
            // is only a bare (gfm-autolinked) YouTube/Vimeo URL renders as
            // the provider's player; titled links and links in prose don't.
            p: ({ node, children, ...props }: any) => {
              const video = classifyVideoParagraph(node?.children);
              if (video?.kind === "asset") return <AssetVideo src={video.src} />;
              if (video?.kind === "embed") {
                return (
                  <EmbedVideo
                    embedUrl={video.embedUrl}
                    provider={video.provider}
                  />
                );
              }
              return <p {...props}>{children}</p>;
            },
            // Image syntax pointing at a video asset also gets the player;
            // real images keep react-markdown's default <img> rendering.
            img: ({ src, ...props }: any) =>
              typeof src === "string" && ASSET_VIDEO_RE.test(src) ? (
                <AssetVideo src={src} />
              ) : (
                // Lazy and async (PO-2022): a long document with many
                // screenshots opens at once; pictures load as they scroll in.
                <img src={src} loading="lazy" decoding="async" {...props} />
              ),
            // stopPropagation: block parent click-to-edit on link click.
            // Same-origin asset video links render as the player instead.
            a: ({ href, children, ...props }: any) =>
              typeof href === "string" && ASSET_VIDEO_RE.test(href) ? (
                <AssetVideo src={href} />
              ) : (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer noopener"
                  onClick={(e) => e.stopPropagation()}
                  {...props}
                >
                  {children}
                </a>
              ),
          } as any
        }
      >
        {content}
      </ReactMarkdown>

      {preview && (
        <div
          className="fixed z-50 max-w-xs rounded-md border bg-popover text-popover-foreground shadow-md p-3 pointer-events-none"
          style={{
            left: Math.min(preview.x + 12, window.innerWidth - 320),
            top: preview.y + 16,
          }}
        >
          <div className="text-sm font-semibold mb-1">{preview.title}</div>
          <div className="text-xs text-muted-foreground leading-relaxed">
            {preview.snippet || "(empty document)"}
          </div>
        </div>
      )}
    </div>
  );
}
