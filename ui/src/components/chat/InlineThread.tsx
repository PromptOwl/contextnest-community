/**
 * A post's thread, under the post (PO-1790), the way Teams and Slack show it:
 * its newest replies, "N more replies" that expands the whole thread in
 * place, and a Reply button that opens the reply box right there. The one
 * way to reply: there is no thread pane. Replies group like the
 * conversation (`buildConversation`).
 */
import { useMemo, useRef, type ReactNode } from "react";
import { Link2, Loader2, MessageSquare } from "lucide-react";
import type { AgentHandle, ChannelMessage, ChannelPost } from "../../lib/api";
import { authorOf } from "../../lib/channels";
import { buildConversation, dateLabel, inlineThread } from "../../lib/chat-grouping";
import { parseServerDate } from "../../lib/dates";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import type { OutgoingMessage } from "../../lib/chat-send";
import { useChatDraft, type ChatDraftPlace } from "../../lib/chat-drafts";
import { ChatComposer } from "./ChatComposer";
import { UnsentMessage } from "./UnsentMessage";
import { MessageRow, type MessageAction, type MessageRowProps } from "./MessageRow";

export interface ThreadRead {
  data: { post: ChannelPost; replies: ChannelMessage[] } | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export interface InlineThreadProps {
  post: ChannelPost;
  /** Shown in full; `read` is that thread's read. */
  expanded: boolean;
  read: ThreadRead | null;
  onToggle: () => void;
  /** The reader may reply here (may post, channel not archived). */
  canReply: boolean;
  /** The reply box is open under this post. */
  replying: boolean;
  onReplying: (open: boolean) => void;
  /** This thread, for its draft. */
  place: ChatDraftPlace;
  onReply: (body: string) => void;
  onEditLast: (replies: ChannelMessage[]) => void;
  /** Replies the list does not have yet. */
  outgoing: OutgoingMessage[];
  people: MentionMember[];
  agents: AgentHandle[];
  /** `@channel` and `@here` in the picker, where the container has them. */
  extras?: Array<{ name: string; detail: string }>;
  /** The reply a link named: flashed. */
  highlightMessage?: string | null;
  onCopyLink: (messageId: string) => void;
  onOpenNode?: (nodeId: string) => void;
  extraActions?: (m: ChannelMessage, isPost: boolean) => MessageAction[];
  renderUnder?: (m: ChannelMessage) => ReactNode;
  rowProps?: (m: ChannelMessage) => Partial<MessageRowProps>;
}

export function InlineThread(p: InlineThreadProps) {
  const [draft, setDraft] = useChatDraft(p.place);
  const replyButton = useRef<HTMLButtonElement>(null);
  const full = p.expanded ? (p.read?.data?.replies ?? null) : null;
  const { replies, hidden } = inlineThread(p.post, full);
  // Replies on the post's own day need no date line: the post is the day.
  const rows = useMemo(() => {
    const day = parseServerDate(p.post.created_at);
    const label = day ? dateLabel(day) : null;
    return buildConversation(replies).filter((r) => r.kind !== "date" || r.label !== label);
  }, [replies, p.post.created_at]);
  const loading = p.expanded && !full && !p.read?.error;
  const toggle = p.expanded || hidden > 0;
  const name = authorOf(p.post).name;
  const close = () => {
    p.onReplying(false);
    requestAnimationFrame(() => replyButton.current?.focus());
  };

  if (!toggle && replies.length === 0 && !p.canReply && !p.outgoing.length) return null;
  return (
    <div className="mb-1 ml-[3.75rem] mr-4" data-testid="inline-thread" data-thread={p.post.id}>
      {toggle && (
        <button
          type="button"
          onClick={p.onToggle}
          aria-expanded={p.expanded}
          className="inline-flex h-7 items-center gap-1.5 rounded-md text-xs font-medium text-primary hover:underline"
          data-testid="thread-more"
        >
          <MessageSquare className="h-3.5 w-3.5" aria-hidden />
          {p.expanded ? "Show fewer replies" : hidden === 1 ? "1 more reply" : `${hidden} more replies`}
        </button>
      )}
      {loading ? (
        <p className="flex h-8 items-center gap-1.5 text-xs text-muted-foreground" role="status" data-testid="thread-loading">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading replies…
        </p>
      ) : p.expanded && p.read?.error ? (
        <p className="flex min-h-8 flex-wrap items-center gap-x-2 text-xs text-muted-foreground" role="alert" data-testid="thread-error">
          <span className="font-medium text-destructive">Couldn't load the replies</span>
          <span className="[overflow-wrap:anywhere]">{p.read.error}</span>
          <button type="button" onClick={p.read.retry} className="font-medium text-primary hover:underline">
            Try again
          </button>
        </p>
      ) : (
        rows.length > 0 && (
          <div className="-ml-4 border-l" role="list" aria-label={`Replies to ${name}`}>
            {rows.map((row) =>
              row.kind === "date" ? (
                <div key={row.key} className="ml-4 mt-2 flex items-center gap-3 text-xs text-muted-foreground" role="separator" aria-label={row.label}>
                  <span>{row.label}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              ) : row.kind === "message" ? (
                <div key={row.key} role="listitem">
                  <MessageRow
                    message={row.message}
                    first={row.first}
                    last={row.last}
                    testId="chat-reply"
                    highlight={p.highlightMessage === row.message.id}
                    onOpenNode={p.onOpenNode}
                    {...(p.rowProps?.(row.message) ?? {})}
                    actions={[
                      { id: "link", label: "Copy link", icon: Link2, onSelect: () => p.onCopyLink(row.message.id) },
                      ...(p.extraActions?.(row.message, false) ?? []),
                    ]}
                  >
                    {p.renderUnder?.(row.message)}
                  </MessageRow>
                </div>
              ) : null,
            )}
          </div>
        )
      )}
      {p.outgoing.length > 0 && (
        <div className="-ml-4 border-l">
          {p.outgoing.map((m) => (
            <UnsentMessage key={m.nonce} message={m} people={p.people} />
          ))}
        </div>
      )}
      {p.canReply &&
        (p.replying ? (
          <div
            className="mt-1.5 max-w-3xl"
            data-testid="inline-reply-composer"
            onKeyDown={(e) => {
              // The mention list takes its own Escape first.
              if (e.key !== "Escape" || e.defaultPrevented) return;
              e.preventDefault();
              close();
            }}
          >
            <ChatComposer
              compact
              autoFocus
              value={draft}
              onChange={setDraft}
              onSend={p.onReply}
              onEditLast={() => p.onEditLast(replies)}
              people={p.people}
              agents={p.agents}
              extras={p.extras}
              placeholder={p.post.status === "resolved" ? "Reply (reopens this thread)…" : "Reply…"}
              ariaLabel={`Reply to ${name}`}
            />
          </div>
        ) : (
          <button
            ref={replyButton}
            type="button"
            onClick={() => p.onReplying(true)}
            className="mt-0.5 inline-flex h-7 items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            data-testid="post-reply"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden /> Reply
          </button>
        ))}
    </div>
  );
}
