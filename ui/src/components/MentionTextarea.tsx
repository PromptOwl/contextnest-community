/**
 * MentionTextarea — a comment box with the editor's `@` picker.
 *
 * The rich editor decorates and completes `@name` through ProseMirror; a
 * comment is a plain textarea, so the same behaviour is assembled here from
 * the shared pure helpers (picker-match's trigger detection + matching,
 * comment-mentions' insert). Nothing about what an `@` means, or which names
 * resolve, is re-decided here.
 *
 * The list is anchored to the box rather than the caret: a textarea gives no
 * caret rect without mirroring its content into a hidden div, and a comment
 * box is a few lines tall. The list opens under the box when it fits; when
 * the box sits at the bottom of the window or of a scrolling panel and there
 * is more room above, it opens upward (PO-1632, mention-list-side.ts).
 */
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mentionListSide, visibleArea, type MentionListSide } from "../lib/mention-list-side";
import {
  detectTrigger,
  matchAgents,
  matchMembers,
  type MentionAgent,
  type MentionMember,
} from "./MarkdownEditor/picker-match";
import { applyMentionPick, mentionHandle, mentionSegments, type MentionRef } from "../lib/comment-mentions";
import { applyFormat, continueList, compactLists, mentionsToLinks, type CommentFormat } from "../lib/comment-format";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Bold, Bot, Heading, List, ListOrdered } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "../auth/AuthContext";
import { useQuery } from "@tanstack/react-query";
import { reads } from "../lib/queries";
import { pickerState } from "../lib/register-agent";
import { COARSE_POINTER, enterAddsLine, enterSends } from "../lib/composer-keys";
import { linkWikilinks, type MessageWikilink } from "../lib/message-wikilinks";
import { useMediaQuery } from "../lib/use-media-query";
import type { ArtifactCard } from "../lib/api";

export interface MentionTextareaProps
  extends Omit<
    React.TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "onChange"
  > {
  value: string;
  onValueChange: (next: string) => void;
  /** The nest's people. Empty (or still loading) → the box is a plain
   *  textarea, never a popup with nothing in it. */
  members: MentionMember[];
  /** Agent handles to offer after the people (channels). Each is marked as an
   *  agent; one a mention can't wake says so quietly. */
  agents?: MentionAgent[];
  /** Rows offered last, by name (channels: `@channel` and `@here`). */
  extras?: Array<{ name: string; detail: string }>;
  /** Comment boxes: a markdown toolbar, and formatted paste kept as markdown. */
  formatting?: boolean;
  /**
   * Chat boxes (channels): Enter calls this instead of adding a line.
   * Shift+Enter still adds one, Enter in the open `@` list still picks, and on
   * a touch device Enter adds a line (the caller's button sends). Leave unset
   * for the document comment box, where Enter adds a line.
   */
  onEnterSend?: () => void;
  /** Chat boxes, for a writer of the nest (PO-1557): when nothing matches
   *  what was typed after @, the list offers to add an agent by that name
   *  instead of closing. Unset: nothing shows, as before. */
  onRegisterAgent?: (typed: string) => void;
  /** Chat boxes (po-1801): also offer people from the server directory, when
   *  the server lets a sent `@name` reach them. */
  directory?: boolean;
}

/** One row of the `@` list: a person (inserted by address) or an agent
 *  (inserted by handle). */
interface PickerItem {
  key: string;
  insert: string;
  title: string;
  detail: string;
  agent: boolean;
}

const FORMATS: Array<{ kind: CommentFormat; label: string; Icon: typeof Bold }> = [
  { kind: "bold", label: "Bold", Icon: Bold },
  { kind: "heading", label: "Heading", Icon: Heading },
  { kind: "bullet", label: "Bulleted list", Icon: List },
  { kind: "numbered", label: "Numbered list", Icon: ListOrdered },
];

export const MentionTextarea = forwardRef<
  HTMLTextAreaElement,
  MentionTextareaProps
>(function MentionTextarea(
  { value, onValueChange, members, agents, extras, className, onKeyDown, formatting, onEnterSend, onRegisterAgent, directory, ...rest },
  forwardedRef,
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const coarsePointer = useMediaQuery(COARSE_POINTER);
  const [caret, setCaret] = useState(0);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const [side, setSide] = useState<MentionListSide>("below");

  const setRefs = (el: HTMLTextAreaElement | null) => {
    innerRef.current = el;
    if (typeof forwardedRef === "function") forwardedRef(el);
    else if (forwardedRef) forwardedRef.current = el;
  };

  // The trigger is derived from the text before the caret, so it re-resolves
  // on every keystroke and cursor move without any state of its own.
  const trigger = useMemo(() => {
    if (!open) return null;
    const t = detectTrigger(value.slice(0, caret));
    return t?.kind === "mention" ? t : null;
  }, [open, value, caret]);

  // Never offer the author to themselves — the server skips a self-mention,
  // so picking it would only look delivered. `members` stays whole: someone
  // else's mention of the author still has to render as resolved.
  const me = useAuth().adminStatus?.me?.email?.toLowerCase();
  const typed = trigger?.query ?? "";
  const dir = useQuery({ ...reads.mentionDirectory(typed), enabled: !!directory && typed.length >= 2 }).data?.people;
  const results = useMemo<PickerItem[]>(() => {
    if (!trigger) return [];
    const agentHandles = (agents ?? []).map((a) => a.handle);
    const people = matchMembers(
      members.filter((m) => m.email.toLowerCase() !== me),
      trigger.query,
    ).map((m) => ({
      key: m.email,
      // The short form that names exactly them, so the box reads like the
      // posted message ("@sam", not "@sam@fernhill.test"; PO-1650), and never
      // a reserved word or an agent's handle.
      insert: mentionHandle(m, members, agentHandles),
      title: m.name || m.email.split("@")[0],
      detail: m.email,
      agent: false,
    }));
    const handles = matchAgents(agents ?? [], trigger.query, 6).map((a) => ({
      key: `agent:${a.handle}`,
      insert: a.handle,
      title: a.handle,
      detail: a.wakeable ? "Agent" : "Agent · not woken by a mention, sees it on its next check",
      agent: true,
    }));
    const q = trigger.query.toLowerCase();
    const more = (extras ?? [])
      .filter((x) => x.name.toLowerCase().startsWith(q))
      .map((x) => ({ key: `extra:${x.name}`, insert: x.name, title: `@${x.name}`, detail: x.detail, agent: false }));
    // Off-nest people last, by address: that is what the send resolves (po-1801).
    const known = new Set(members.map((m) => m.email.toLowerCase()));
    const outside = (dir ?? [])
      .filter((p) => !known.has(p.email.toLowerCase()) && p.email.toLowerCase() !== me)
      .slice(0, 6)
      .map((p) => ({ key: `dir:${p.email}`, insert: p.email, title: p.name || p.email.split("@")[0], detail: `${p.email} · not in this nest`, agent: false }));
    return [...people, ...outside, ...handles, ...more];
  }, [trigger, members, agents, extras, me, dir]);

  useEffect(() => setHighlight(0), [trigger?.query, results.length]);

  // Where the caret goes once React has written a picked name into the box.
  // Set in a layout effect — synchronously after the DOM update, before the
  // browser can take another key. Waiting a frame let a key typed right after
  // the pick land first, and the late move then put the caret in front of it
  // ("@fernhill-agent ho …?w", PO-1650).
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    const el = innerRef.current;
    if (at === null || !el) return;
    pendingCaret.current = null;
    el.focus();
    el.setSelectionRange(at, at);
    setCaret(at);
  }, [value]);

  const pick = (name: string) => {
    const next = applyMentionPick(value, caret, name);
    if (!next) return;
    pendingCaret.current = next.caret;
    onValueChange(next.value);
    setOpen(false);
  };

  const state = pickerState(trigger ? trigger.query : null, results.length, !!onRegisterAgent);
  const registerRef = useRef<HTMLButtonElement | null>(null);
  const showList = state === "list";
  const offerRegister = () => {
    const typed = trigger?.query ?? "";
    setOpen(false);
    onRegisterAgent?.(typed);
  };

  // Replace the selection with `next`, then restore the caret/selection a frame later.
  const commit = (next: { value: string; start: number; end: number }) => {
    const el = innerRef.current;
    onValueChange(next.value);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.start, next.end);
      setCaret(next.end);
    });
  };

  const format = (kind: CommentFormat) => {
    const el = innerRef.current;
    if (!el) return;
    commit(applyFormat(value, el.selectionStart ?? value.length, el.selectionEnd ?? value.length, kind));
  };

  // Measured before paint, so the list never flashes off screen first.
  useLayoutEffect(() => {
    if (!showList) return;
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return;
    setSide(mentionListSide(box, visibleArea(boxRef.current), listRef.current?.offsetHeight));
  }, [showList, results.length]);

  return (
    <div className="relative" ref={boxRef}>
      {formatting && !rest.readOnly && (
        <div className="mb-1 flex gap-0.5" role="toolbar" aria-label="Formatting">
          {FORMATS.map(({ kind, label, Icon }) => (
            <button
              key={kind}
              type="button"
              title={label}
              aria-label={label}
              // Mouse-down: keep the textarea's focus and selection.
              onMouseDown={(e) => {
                e.preventDefault();
                format(kind);
              }}
              // A finger-sized target on a phone, the compact one beside a pointer.
              className="rounded p-[9px] text-muted-foreground hover:bg-muted hover:text-foreground sm:p-1"
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
      )}
      <textarea
        {...rest}
        ref={setRefs}
        value={value}
        className={className}
        onChange={(e) => {
          onValueChange(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setOpen(true);
        }}
        onKeyUp={(e) =>
          setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)
        }
        // A paste moves the caret without a keystroke, so `@name` pasted at
        // the end would be read against a stale position until the next key or
        // click. Deferred a frame: on paste the value hasn't been applied yet.
        onPaste={(e) => {
          const el = e.currentTarget;
          const html = formatting ? e.clipboardData.getData("text/html") : "";
          if (html) {
            // Formatted paste → markdown, so headings/bold/lists survive.
            e.preventDefault();
            const plain = e.clipboardData.getData("text/plain");
            const start = el.selectionStart ?? el.value.length;
            const end = el.selectionEnd ?? start;
            void import("../lib/html-to-markdown")
              .then(({ htmlToMarkdown }) => htmlToMarkdown(html))
              .catch(() => "")
              .then((md) => {
                const text = md || plain;
                const at = start + text.length;
                commit({ value: el.value.slice(0, start) + text + el.value.slice(end), start: at, end: at });
              });
            return;
          }
          requestAnimationFrame(() => setCaret(el.selectionStart ?? 0));
        }}
        onClick={(e) =>
          setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)
        }
        // Tab onto the register offer keeps it open, so it works by keyboard.
        onBlur={(e) => e.relatedTarget !== registerRef.current && setOpen(false)}
        onKeyDown={(e) => {
          if (state === "register" && e.key === "Escape") {
            e.stopPropagation();
            setOpen(false);
            return;
          }
          if (showList) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHighlight((i) => (i + 1) % results.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setHighlight((i) => (i <= 0 ? results.length - 1 : i - 1));
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              // Enter picks the highlighted person instead of adding a newline
              // — the same trade the editor's picker makes. Indexed
              // defensively: the reset effect runs after the render that
              // shrank `results`, so for one commit the index can point past
              // the end.
              e.preventDefault();
              const chosen = results[highlight] ?? results[0];
              if (chosen) pick(chosen.insert);
              return;
            }
            if (e.key === "Escape") {
              // Dismiss the list without closing the dialog/panel around it.
              e.stopPropagation();
              setOpen(false);
              return;
            }
          }
          // Comment box only: Enter on a list line continues the list (po-1582).
          if (formatting && !onEnterSend && e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
            const el = e.currentTarget;
            const next = continueList(value, el.selectionStart, el.selectionEnd);
            if (next) {
              e.preventDefault();
              commit(next);
              return;
            }
          }
          if (enterAddsLine({ key: e.key, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
            e.preventDefault();
            const el = e.currentTarget;
            const at = el.selectionStart;
            onValueChange(`${value.slice(0, at)}\n${value.slice(el.selectionEnd)}`);
            requestAnimationFrame(() => el.setSelectionRange(at + 1, at + 1));
            return;
          }
          if (
            onEnterSend &&
            enterSends(
              { key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode },
              { coarsePointer },
            )
          ) {
            e.preventDefault();
            onEnterSend();
            return;
          }
          onKeyDown?.(e);
        }}
      />

      {state === "register" && (
        <div
          className="absolute bottom-full left-0 right-0 z-50 mb-1 rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
          data-testid="mention-picker-register"
        >
          <p className="truncate text-muted-foreground">No one here matches &ldquo;@{trigger?.query}&rdquo;.</p>
          {/* PO-1853 EX-9: a person outside the nest is one address away; the post offers to add them. */}
          <p className="text-xs text-muted-foreground" data-testid="mention-picker-email-hint">To bring in someone new, type their full email, like @sal@company.com.</p>
          <button
            ref={registerRef}
            type="button"
            // Mouse-down keeps the textarea's focus; click (mouse or keyboard) acts.
            onMouseDown={(e) => e.preventDefault()}
            onClick={offerRegister}
            onBlur={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              setOpen(false);
              innerRef.current?.focus();
            }}
            className="mt-1 inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
            data-testid="mention-picker-register-agent"
          >
            <Bot className="h-3.5 w-3.5" aria-hidden />
            Add an agent
          </button>
        </div>
      )}
      {showList && (
        <ul
          ref={listRef}
          role="listbox"
          className={cn(
            "absolute left-0 right-0 z-50 max-h-48 overflow-auto rounded-md border bg-popover py-1 text-popover-foreground shadow-md",
            side === "above" ? "bottom-full mb-1" : "top-full mt-1",
          )}
          data-side={side}
          data-testid="mention-picker"
        >
          {results.map((m, i) => (
            <li key={m.key}>
              <button
                type="button"
                role="option"
                aria-selected={i === highlight}
                // Mouse-down: the textarea's blur would close the list first.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(m.insert);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={cn(
                  "flex w-full flex-col items-start px-3 py-1.5 text-left text-sm",
                  i === highlight ? "bg-accent text-accent-foreground" : "",
                )}
              >
                <span className="flex max-w-full items-center gap-1.5 truncate font-medium">
                  {m.agent && <Bot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                  <span className="truncate">{m.title}</span>
                </span>
                <span className="max-w-full truncate text-xs text-muted-foreground">
                  {m.detail}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

/**
 * A stored comment body with its mentions styled — resolved ones as a live
 * reference, a name that matches nobody marked as such, so a typo can't pass
 * for a delivered mention (the server won't have notified anyone).
 */
export function CommentBody({
  body,
  members,
  mentions,
  cards,
  onOpenLink,
  nestId,
  className,
}: {
  body: string;
  members: MentionMember[];
  /** A channel message's own mention list: each name takes the server's
   *  verdict (a person by display name, an agent, or nobody) instead of the
   *  roster's. */
  mentions?: MentionRef[];
  /** A channel message's artifact cards. When given, each `[[wikilink]]` in
   *  the text becomes a link titled from its card; without a card it shows
   *  the id's last segment. Document comments leave this unset. */
  cards?: ArtifactCard[];
  /** Open a wikilink in the app. Returning false lets the address load. */
  onOpenLink?: (link: MessageWikilink) => boolean;
  /** The nest the message is in, for a link that has only a node id. */
  nestId?: string;
  className?: string;
}) {
  const segments = useMemo(
    () => mentionSegments(compactLists(body), members, mentions),
    [body, members, mentions],
  );
  // Mentions become `#mention-<i>` links (i = the segment), and, for a channel
  // message, wikilinks in the text runs become `#wikilink-<k>` links.
  const { markdown, wikilinks } = useMemo(() => {
    if (!cards) return { markdown: mentionsToLinks(segments), wikilinks: [] as MessageWikilink[] };
    const found: MessageWikilink[] = [];
    const text = segments
      .map((s, i) => {
        if (s.kind === "mention") return `[${s.text.replace(/[[\]\\]/g, "\\$&")}](#mention-${i})`;
        const linked = linkWikilinks(s.text, cards, found.length);
        found.push(...linked.links);
        return linked.markdown;
      })
      .join("");
    return { markdown: text, wikilinks: found };
  }, [segments, cards]);
  return (
    // Markdown, like a document. `anywhere`, not `break-word`: it also lowers
    // the min-content width, so a long URL can't widen the panel. Paragraphs
    // keep single line breaks, so plain-text comments read as they were typed.
    <div
      className={cn(
        "prose prose-sm dark:prose-invert max-w-none [overflow-wrap:anywhere] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:whitespace-pre-wrap [&_li]:whitespace-pre-wrap",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            const w = /^#wikilink-(\d+)$/.exec(href ?? "")?.[1];
            const link = w === undefined ? undefined : wikilinks[Number(w)];
            if (link) {
              const to =
                link.href ?? (link.nodeId && nestId ? `/nest/${encodeURIComponent(nestId)}?doc=${encodeURIComponent(link.nodeId)}` : null);
              if (!link.available || !to) {
                return (
                  <span
                    className="text-muted-foreground"
                    data-wikilink="text"
                    title={link.available ? undefined : "Not available to you"}
                  >
                    {children}
                  </span>
                );
              }
              return (
                <a
                  href={to}
                  data-wikilink="link"
                  className="font-medium text-primary no-underline hover:underline"
                  onClick={(e) => {
                    // A plain click opens in the app; a modified one (new tab) is the browser's.
                    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    if (onOpenLink?.(link)) e.preventDefault();
                  }}
                >
                  {children}
                </a>
              );
            }
            const i = /^#mention-(\d+)$/.exec(href ?? "")?.[1];
            const seg = i === undefined ? undefined : segments[Number(i)];
            if (seg?.kind !== "mention") {
              return (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              );
            }
            const ref = seg.ref;
            return (
              <span
                className={
                  seg.resolved
                    ? "rounded bg-primary/10 px-0.5 font-medium text-primary"
                    : ref?.kind === "nobody"
                      ? // A channel message: the name reached nobody. Muted and
                        // dotted, not struck through, which reads as deleted.
                        "text-muted-foreground underline decoration-dotted underline-offset-2"
                      : "rounded bg-muted px-0.5 text-muted-foreground line-through decoration-dotted"
                }
                data-mention={ref?.kind ?? (seg.resolved ? "resolved" : "nobody")}
                title={
                  !seg.resolved
                    ? ref?.kind === "nobody"
                      ? "Matched nobody in this nest"
                      : `No member named "${seg.name}" in this nest`
                    : ref?.kind === "agent"
                      ? ref.wakeable
                        ? "Agent"
                        : "Agent. A mention does not wake it; it sees this on its next check."
                      : seg.name
                }
              >
                {/* A person reads by display name, never by address. */}
                {ref?.kind === "person" ? `@${ref.display_name}` : seg.text}
              </span>
            );
          },
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
