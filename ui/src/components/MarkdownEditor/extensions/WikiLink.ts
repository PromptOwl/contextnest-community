import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/**
 * Open a link in place (PO-1855): the page tells the plugin which links get a
 * + and which are open, and mounts the embed into the element the plugin
 * puts under the line (MarkdownEditor portals WikiEmbed into it).
 */
export interface EmbedHost {
  /** Does a link to this node get a +? */
  canEmbed: (id: string) => boolean;
  isOpen: (id: string) => boolean;
  /** The + (or −) beside a link was pressed. */
  toggle: (id: string) => void;
  /** The + itself, drawn the same as the read view's (WikiEmbed.toggleElement). */
  toggleElement: (id: string, open: boolean) => HTMLElement;
  mount: (id: string, el: HTMLElement) => void;
  unmount: (id: string, el: HTMLElement) => void;
}

/** The meta that redraws the links (an existence check came back, an embed opened). */
export const WIKI_LINK_REDRAW = "wikiLinkRedraw";

export interface WikiLinkOptions {
  /** `title` is the link's raw target (its internal node id for aliased
   *  links, e.g. `nodes/<id>`). `displayText` is the human-readable alias
   *  shown to the reader — pass it through so a broken link's create/blocked
   *  fallback can use the readable title instead of the internal id. */
  onWikiLinkClick?: (
    title: string,
    id: string | null,
    displayText?: string | null,
  ) => void;
  /**
   * Resolve a title to a document id so the decoration can advertise
   * whether the link is broken (purple/italic) or live (blue/solid).
   * Caller wires this to `api.searchNodes(nestId, title)` and picks the
   * exact-title match. Optional — without it every link styles as
   * "exists" (the parent's click handler still gets to decide whether
   * navigation succeeds).
   */
  checkExists?: (title: string) => Promise<{ exists: boolean; id?: string }>;
  /**
   * Nest the document lives in. Scopes the existence cache so the same
   * `[[Title]]` resolved in nest A never leaks its id/exists state into
   * nest B (the two nests can hold different docs under the same title).
   */
  nestId?: string;
  embeds?: EmbedHost;
}

// `[[Title]]` or `[[Title|Display text]]`. Greedy until ]] to allow
// titles with spaces; the | alias form mirrors common wiki conventions.
const wikiLinkRegex = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

// Process-wide cache so re-renders don't re-fire the existence check for
// every keystroke. Keyed on `${nestId}::${lowercased title}` — the nest
// scope keeps cross-nest lookups from colliding (case-insensitive title
// matches feel less brittle to users).
const existsCache = new Map<string, { exists: boolean; id?: string }>();

function cacheKey(nestId: string | undefined, target: string): string {
  return `${nestId ?? ""}::${target.toLowerCase()}`;
}

/** Drop cached existence results — all of them, or just one nest's. Call
 *  on nest switch / after create/delete so stale "exists" can't linger. */
export function clearWikiExistsCache(nestId?: string): void {
  if (nestId === undefined) {
    existsCache.clear();
    return;
  }
  const prefix = `${nestId}::`;
  for (const key of existsCache.keys()) {
    if (key.startsWith(prefix)) existsCache.delete(key);
  }
}

/**
 * One `[[…]]` occurrence as absolute doc positions:
 *   start ──[[── labelStart ──visible label── labelEnd ──]]── end
 * The `[[target|` prefix and trailing `]]` are the hidden (zero-width)
 * spans; the label between them is what the reader sees.
 */
export interface WikiLinkRange {
  start: number;
  labelStart: number;
  labelEnd: number;
  end: number;
  target: string;
  displayText: string;
  hasAlias: boolean;
}

/**
 * Find every `[[…]]` in the doc as absolute-position ranges. Shared by
 * the decoration builder and the caret-snap plugin so both agree on
 * exactly where the hidden brackets sit. Exported for unit tests.
 */
export function collectWikiLinkRanges(doc: ProseMirrorNode): WikiLinkRange[] {
  const ranges: WikiLinkRange[] = [];
  doc.descendants((node, pos, parent) => {
    if (!node.isText || !node.text) return;
    // W3: never treat code as wiki links — `[[ ]]` inside a code block or an
    // inline `code` mark is literal source, not a link.
    if (parent?.type.name === "codeBlock") return;
    if (node.marks.some((m) => m.type.name === "code")) return;

    const text = node.text;
    let match;
    wikiLinkRegex.lastIndex = 0;
    while ((match = wikiLinkRegex.exec(text)) !== null) {
      const fullMatch = match[0];
      const target = match[1].trim();
      const hasAlias = match[2] !== undefined;
      const displayText = match[2]?.trim() || target;
      const start = pos + match.index;
      const end = start + fullMatch.length;
      // Show alias only; hide `[[target|` + `]]`.
      const labelStart = hasAlias
        ? start + fullMatch.lastIndexOf("|") + 1
        : start + 2;
      const labelEnd = end - 2;
      ranges.push({ start, labelStart, labelEnd, end, target, displayText, hasAlias });
    }
  });
  return ranges;
}

/**
 * Build wiki-link decorations for a whole document, with absolute doc
 * positions. Exported so the behavior is unit-testable against a real
 * ProseMirror doc without a DOM (the model layer needs no browser).
 */
export function collectWikiLinkDecorations(
  doc: ProseMirrorNode,
  checkExists?: WikiLinkOptions["checkExists"],
  nestId?: string,
  embeds?: EmbedHost,
  redraw?: () => void,
): Decoration[] {
  const decorations: Decoration[] = [];
  const opened = new Set<string>();

  for (const range of collectWikiLinkRanges(doc)) {
    const { start, labelStart, labelEnd, end, target, displayText } = range;
    {
      const key = cacheKey(nestId, target);
      const cached = existsCache.get(key);
      const exists = cached?.exists ?? !checkExists;
      const docId = cached?.id;

      const linkClass = exists ? "wiki-link-exists" : "wiki-link-broken";
      // Existing links get the rich hover-preview popover, so omit the native
      // `title` tooltip to avoid two overlapping affordances. Broken links have
      // no preview — keep the "not found" tooltip there.
      const attrs: Record<string, string> = {
        class: `wiki-link ${linkClass}`,
        "data-wiki-title": target,
        "data-wiki-id": docId || "",
        "data-wiki-display": displayText,
      };
      if (!exists) {
        attrs.title = `"${displayText}" not found in this nest`;
      }

      decorations.push(
        Decoration.inline(start, labelStart, { class: "wiki-bracket-hidden" }),
      );
      decorations.push(Decoration.inline(labelStart, labelEnd, attrs));
      decorations.push(
        Decoration.inline(labelEnd, end, { class: "wiki-bracket-hidden" }),
      );

      if (embeds && exists && docId && embeds.canEmbed(docId)) {
        const open = embeds.isOpen(docId);
        decorations.push(
          Decoration.widget(end, () => embeds.toggleElement(docId, open), {
            key: `wiki-toggle:${docId}:${open ? 1 : 0}`,
            side: 1,
            stopEvent: () => true,
            ignoreSelection: true,
          }),
        );
        if (open && !opened.has(docId)) {
          // Under the line: after the block that holds the link.
          opened.add(docId);
          const $end = doc.resolve(end);
          decorations.push(
            Decoration.widget(
              $end.depth > 0 ? $end.after($end.depth) : end,
              () => {
                const el = document.createElement("div");
                el.contentEditable = "false";
                el.className = "wiki-embed-host";
                embeds.mount(docId, el);
                return el;
              },
              {
                key: `wiki-embed:${docId}`,
                side: 1,
                stopEvent: () => true,
                ignoreSelection: true,
                destroy: (el) => embeds.unmount(docId, el as HTMLElement),
              },
            ),
          );
        }
      }

      if (checkExists && !existsCache.has(key)) {
        // Seed a tentative entry so we don't fire the same request again
        // while the first one is in flight.
        existsCache.set(key, { exists: false });
        checkExists(target)
          .then((result) => {
            existsCache.set(key, result);
            redraw?.();
          })
          .catch(() => {
            /* keep the tentative miss on failure */
          });
      }
    }
  }

  return decorations;
}

/**
 * Snap a collapsed caret out of the hidden `[[ ]]` bracket spans. font-size:0
 * makes those chars zero-width, so a click or arrow can land "inside" a bracket
 * where there's no glyph. We snap OUTWARD — landing in the leading `[[target|`
 * span jumps to before the link (start), landing in the trailing `]]` span jumps
 * to after it (end). This keeps typing next to a link from inserting text inside
 * the brackets and corrupting the `[[…]]` markup.
 */
function snapCaretOutOfBrackets(
  ranges: WikiLinkRange[],
  pos: number,
): number | null {
  for (const r of ranges) {
    if (pos > r.start && pos < r.labelStart) return r.start;
    if (pos > r.labelEnd && pos < r.end) return r.end;
  }
  return null;
}

export const WikiLink = Extension.create<WikiLinkOptions>({
  name: "wikiLink",

  addOptions() {
    return {
      onWikiLinkClick: undefined,
      checkExists: undefined,
      nestId: undefined,
      embeds: undefined,
    };
  },

  addProseMirrorPlugins() {
    const { onWikiLinkClick, checkExists, nestId, embeds } = this.options;
    // Redraw once an existence check comes back, so a link's state (and its
    // +) shows without waiting for the next keystroke.
    let liveView: EditorView | null = null;
    const redraw = () => {
      try {
        if (liveView && !liveView.isDestroyed) liveView.dispatch(liveView.state.tr.setMeta(WIKI_LINK_REDRAW, true));
      } catch {
        /* the view went away meanwhile */
      }
    };

    return [
      new Plugin({
        key: new PluginKey("wikiLink"),
        view(view) {
          liveView = view;
          return { destroy: () => (liveView = null) };
        },
        // Caret-snap: after any selection/doc change, push a collapsed
        // cursor sitting inside a hidden bracket span onto the label edge.
        appendTransaction(transactions, oldState, newState) {
          const sel = newState.selection;
          if (!sel.empty) return null;
          const selChanged = !oldState.selection.eq(sel);
          const docChanged = transactions.some((t) => t.docChanged);
          if (!selChanged && !docChanged) return null;
          const ranges = collectWikiLinkRanges(newState.doc);
          const snapped = snapCaretOutOfBrackets(ranges, sel.from);
          if (snapped === null) return null;
          return newState.tr.setSelection(
            TextSelection.create(newState.doc, snapped),
          );
        },
        props: {
          decorations(state) {
            return DecorationSet.create(
              state.doc,
              collectWikiLinkDecorations(state.doc, checkExists, nestId, embeds, redraw),
            );
          },
          handleClick(_view, _pos, event) {
            const target = event.target as HTMLElement;
            if (!target.classList.contains("wiki-link")) return false;
            const title = target.getAttribute("data-wiki-title");
            const id = target.getAttribute("data-wiki-id") || null;
            const displayText = target.getAttribute("data-wiki-display");
            if (title && onWikiLinkClick) {
              onWikiLinkClick(title, id, displayText);
              return true;
            }
            return false;
          },
          // Wiki links are plain `[[target|label]]` text with the brackets
          // hidden by decorations. A naive Backspace deletes the trailing `]]`
          // one char at a time, exposing the raw `[[target|label` path. Instead,
          // when a Backspace/Delete touches a link, UNWRAP it to an editable
          // `[[label` (visible label only, hidden path dropped) with one char
          // removed — this drops the closing brackets so the `[[` autocomplete
          // reopens, letting the user retype or pick a different document.
          handleKeyDown(view, event) {
            if (event.key !== "Backspace" && event.key !== "Delete") {
              return false;
            }
            const { state } = view;
            const sel = state.selection;
            if (!sel.empty) return false;
            const pos = sel.from;
            const ranges = collectWikiLinkRanges(state.doc);

            for (const r of ranges) {
              const label = r.displayText;
              // Backspace: caret within the link or just after it (not before).
              // Delete: caret within the link or just before it (not after).
              const hit =
                event.key === "Backspace"
                  ? pos > r.start && pos <= r.end
                  : pos >= r.start && pos < r.end;
              if (!hit) continue;

              // Drop one char in the direction of the keystroke, then leave an
              // open `[[query` so the autocomplete picks it up.
              const trimmed =
                event.key === "Backspace" ? label.slice(0, -1) : label.slice(1);
              const next = `[[${trimmed}`;
              const tr = state.tr.insertText(next, r.start, r.end);
              const caret = r.start + next.length;
              tr.setSelection(TextSelection.create(tr.doc, caret));
              view.dispatch(tr.scrollIntoView());
              return true;
            }
            return false;
          },
        },
      }),
    ];
  },
});

export default WikiLink;
