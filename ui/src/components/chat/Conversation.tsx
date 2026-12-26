/**
 * The conversation pane (PO-1200, AC-C3-03, AC-C3-04, AC-C3-09): the
 * channel's header, its posts oldest first with date lines and the "New"
 * line, each post with its thread under it (`InlineThread`: newest replies,
 * "N more replies", Reply in place; PO-1790), "Load older" at the top, a
 * "Jump to latest" pill while scrolled up, and the composer pinned under the
 * list. The list keeps its place: new messages scroll it only when it was
 * already at the end.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Loader2, Lock, MessagesSquare, WifiOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentHandle, ChannelMessage, ChannelPost, ChannelSummary } from "../../lib/api";
import { channelLabel, holdsMessage, isOwnMessage, type TimelineState } from "../../lib/channels";
import { useAnnouncements } from "../../lib/chat-announce";
import { useChatDraft } from "../../lib/chat-drafts";
import { sendMessage, useOnScreen, useOutgoing } from "../../lib/chat-send";
import { buildConversation, newLineAnchor, sortChronological } from "../../lib/chat-grouping";
import { messageFeatures } from "../../lib/chat-harness";
import { jumpPill } from "../../lib/chat-layout";
import { relTime } from "../../lib/dates";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { COARSE_POINTER } from "../../lib/composer-keys";
import { useMediaQuery } from "../../lib/use-media-query";
import { ChatComposer, MENTION_EXTRAS, PostRefusal } from "./ChatComposer";
import { noticeMentions } from "./MessageExtras";
import { MessageRow, messageActions, type MessageAction, type MessageRowProps } from "./MessageRow";
import { ConversationIcon } from "./Presence";
import { InlineThread, type ThreadRead } from "./InlineThread";
import { UnsentMessage } from "./UnsentMessage";

const NO_ONE: ReadonlySet<string> = new Set();
import { EmptyState } from "../EmptyState";
import { ChannelIcon } from "./ChannelIcon";

export interface ConversationProps {
  nestId: string;
  channel: ChannelSummary;
  state: TimelineState;
  /** The state was read since the conversation was opened. */
  read?: boolean;
  /** The signed-in person, for the "New" line. */
  me: string | null;
  /** Unread when the channel was opened: where the "New" line goes. */
  unreadAtOpen: number;
  canManage: boolean;
  people: MentionMember[];
  agents: AgentHandle[];
  /** The thread shown in full under its post (the address's `thread`). */
  expanded: string | null;
  /** That thread's read. */
  thread: ThreadRead;
  /** A thread (or message) arrived at by link: scroll to it and flash it. */
  highlightThread: string | null;
  /** The reply a link named: scrolled to and flashed once its thread shows. */
  highlightMessage?: string | null;
  /** Show a thread in full where it is; null shows it collapsed again. */
  onExpand: (post: ChannelPost | null) => void;
  onSetResolved: (post: ChannelPost, resolved: boolean) => void;
  onPromote: (post: ChannelPost) => void;
  onCopyLink: (post: ChannelPost, messageId?: string) => void;
  onLoadMore: () => Promise<void>;
  onOpenNode: (nodeId: string) => void;
  /** An owner or admin: the empty @-list offers to register an agent (PO-1557). */
  onRegisterAgent?: (typed: string) => void;
  /** The list read has failed since it last succeeded (AC-C3-09). */
  lag: { stale: boolean; lastSuccessAt: number | null };
  /** The slide-over: a smaller header, no purpose line. */
  compact?: boolean;
  /** Left of the title: the phone's channel-list button. */
  leading?: ReactNode;
  /** Right of the title: pins, members, the channel menu. */
  trailing?: ReactNode;
  /** Under the header (the first-run explainer). */
  banner?: ReactNode;
  /** "Walt is typing…" (C2), under the composer. */
  typingLine?: string | null;
  /** The composer's text changed (C2: the typing signal out). */
  onType?: () => void;
  /** Who is around now, by lowercased login (C2), for a dm's header. */
  online?: ReadonlySet<string>;
  /** Extra per-message actions (C1: react, edit, delete, pin, save). */
  extraActions?: (m: ChannelMessage | ChannelPost, isPost: boolean) => MessageAction[];
  /** Rendered under a message's body (C1: reactions). */
  renderUnder?: (m: ChannelMessage | ChannelPost) => ReactNode;
  /** Per-row state the page owns (C1: editing in place). */
  rowProps?: (m: ChannelMessage | ChannelPost) => Partial<MessageRowProps>;
}

export function Conversation(p: ConversationProps) {
  const { channel, state } = p;
  const conv = channel.conversation;
  // A conversation is named by its members; a channel by its name.
  const label = conv ? channel.title : channel.name;
  const features = messageFeatures(channel);
  const touch = useMediaQuery(COARSE_POINTER);
  const listRef = useRef<HTMLDivElement>(null);
  const [distance, setDistance] = useState(0);
  const [arrived, setArrived] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  // The "New" line is placed once, from the unread count the channel was
  // opened with, and stays put while the person reads.
  const anchor = useMemo(() => newLineAnchor(sortChronological(state.posts), p.unreadAtOpen, p.me), [state.posts, p.unreadAtOpen, p.me]);
  const newBefore = useRef<string | null>(null);
  if (newBefore.current === null && anchor) newBefore.current = anchor;
  // A linked thread older than the loaded page still shows, in its place.
  const linked = p.thread.data?.post;
  const posts = useMemo(
    () => (linked && linked.id === p.expanded && !state.posts.some((x) => x.id === linked.id) ? [...state.posts, linked] : state.posts),
    [state.posts, linked, p.expanded],
  );
  // Every post heads itself: its thread and its Reply sit under it.
  const rows = useMemo(
    () => buildConversation(posts, { newBefore: newBefore.current }).map((r) => (r.kind === "message" ? { ...r, first: true, last: true } : r)),
    [posts],
  );
  const canReply = channel.can_post && !channel.archived;
  // What is written here, and what was sent and is not in the list yet.
  const place = { me: p.me ?? "", nestId: p.nestId, container: channel.name };
  const [draft, setDraft] = useChatDraft(place);
  useOnScreen(place);
  const sending = useOutgoing(place);
  const outgoing = sending.filter((m) => !m.id || !holdsMessage(m.id, posts, p.thread.data?.replies));
  // A reply stands under its post; when that post is not on screen, at the end.
  const atTheEnd = outgoing.filter((m) => !m.thread || !posts.some((x) => x.id === m.thread));
  const messages = useMemo(() => [...posts.flatMap((x) => [x, ...(x.latest_replies ?? [])]), ...(p.thread.data?.replies ?? [])], [posts, p.thread.data]);
  const announced = useAnnouncements(messages, p.me, p.read !== false);
  const edit = (m: ChannelMessage | undefined) => m && p.extraActions?.(m, false).find((a) => a.id === "edit")?.onSelect();
  // Up right after sending: that message, once it is there (its nonce).
  const editNext = useRef<string | null>(null);
  /** Edit the newest of these that the person wrote, as its own Edit does. */
  const editLast = (among: ChannelMessage[], thread?: string) => {
    const going = outgoing.filter((m) => (m.thread ?? undefined) === thread).pop();
    if (going) editNext.current = going.state === "waiting" || going.state === "sent" ? going.nonce : null;
    else edit(among.filter((m) => !m.deleted && isOwnMessage(m, p.me)).sort((a, b) => a.created_at.localeCompare(b.created_at)).pop());
  };
  useEffect(() => {
    const m = sending.find((x) => x.nonce === editNext.current);
    if (m && (m.state === "waiting" || (m.state === "sent" && outgoing.includes(m)))) return;
    editNext.current = null;
    // Not over words typed meanwhile.
    if (m?.state === "sent" && !(document.activeElement as HTMLTextAreaElement | null)?.value) edit(messages.find((x) => x.id === m.id));
  });
  // One reply box open at a time.
  const [replying, setReplying] = useState<string | null>(null);
  const startReply = (post: ChannelPost) => {
    setReplying(post.id);
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-thread="${CSS.escape(post.id)}"] [data-testid="inline-reply-composer"]`)?.scrollIntoView({ block: "nearest" }),
    );
  };

  const measure = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setDistance(el.scrollHeight - el.scrollTop - el.clientHeight);
  }, []);
  const toEnd = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setArrived(0);
    setDistance(0);
  }, []);

  // First paint: the deep-linked thread, else the "New" line, else the end.
  const settled = useRef(false);
  useLayoutEffect(() => {
    if (settled.current) return;
    settled.current = true;
    const el = listRef.current;
    if (!el) return;
    const target = p.highlightThread
      ? el.querySelector<HTMLElement>(`[data-message="${CSS.escape(p.highlightThread)}"]`)
      : el.querySelector<HTMLElement>('[data-testid="new-line"]');
    if (target) target.scrollIntoView({ block: "center" });
    else el.scrollTop = el.scrollHeight;
    measure();
  }, [p.highlightThread, measure]);

  // Later arrivals: follow when at the end, count when not.
  const count = state.posts.length;
  const lastCount = useRef(count);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const added = count - lastCount.current;
    lastCount.current = count;
    if (added <= 0) return;
    if (atEnd.current) toEnd();
    else setArrived((n) => n + added);
  }, [count, toEnd]);
  // A reply grows its post in place, and so does a message on its way: stay
  // at the end when already there.
  const replyTotal = state.posts.reduce((n, x) => n + x.reply_count, outgoing.length);
  const lastReplies = useRef(replyTotal);
  useLayoutEffect(() => {
    const grew = replyTotal > lastReplies.current;
    lastReplies.current = replyTotal;
    if (grew && atEnd.current) toEnd();
  }, [replyTotal, toEnd]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const d = el.scrollHeight - el.scrollTop - el.clientHeight;
    atEnd.current = d <= 80;
    setDistance(d);
    if (atEnd.current) setArrived(0);
  };

  // Load older: keep what is on screen where it is.
  const loadMore = async () => {
    const el = listRef.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    setLoadingMore(true);
    try {
      await p.onLoadMore();
    } finally {
      setLoadingMore(false);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - before;
      });
    }
  };

  // A thread opened by link: scroll to it when it is on screen.
  useEffect(() => {
    if (!p.highlightThread || !settled.current) return;
    listRef.current?.querySelector<HTMLElement>(`[data-message="${CSS.escape(p.highlightThread)}"]`)?.scrollIntoView({ block: "center" });
  }, [p.highlightThread]);

  // A reply named by a link: scroll to it once its expanded thread has drawn it.
  const shownReply = useRef<string | null>(null);
  const expandedLoaded = !!p.thread.data;
  useEffect(() => {
    const id = p.highlightMessage;
    if (!id || shownReply.current === id || !expandedLoaded) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-testid="chat-reply"][data-message="${CSS.escape(id)}"]`);
    if (!el) return;
    shownReply.current = id;
    el.scrollIntoView({ block: "center" });
  }, [p.highlightMessage, expandedLoaded]);

  const pill = jumpPill(distance, arrived);

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={channel.title} data-testid="chat-conversation">
      {!p.compact && (
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        {p.leading}
        <div className="flex min-w-0 flex-1 items-baseline gap-2 px-1">
          <h2 className={cn("flex min-w-0 items-center gap-1.5 truncate text-base font-semibold leading-6", conv ? "shrink" : "shrink-0")} data-testid="chat-title">
            {conv ? (
              <ConversationIcon conversation={conv} me={p.me} online={p.online ?? NO_ONE} />
            ) : (
              <ChannelIcon private={channel.private} className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{label}</span>
          </h2>
          {channel.archived && <Badge variant="neutral">Archived</Badge>}
          {channel.nest && (
            <a
              href={`/nest/${channel.nest.id}`}
              className="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              title="What this channel saves lives in its own nest. Only its members read it."
              data-testid="chat-own-nest"
            >
              <Lock className="h-3 w-3" aria-hidden /> Own nest: {channel.nest.name}
            </a>
          )}
          {!p.compact && channel.purpose && (
            <p className="hidden min-w-0 truncate text-sm text-muted-foreground lg:block" title={channel.purpose}>
              {channel.purpose}
            </p>
          )}
        </div>
        {p.trailing}
      </header>
      )}

      {p.banner}

      {/* Both regions stand here before there is anything to say: a screen
          reader is told what changes inside them. */}
      <div role="status" className="shrink-0">
        {p.lag.stale && (
          <div className="flex items-center gap-2 border-b bg-muted/60 px-4 py-1.5 text-xs text-muted-foreground" data-testid="chat-lag">
            <WifiOff className="h-3.5 w-3.5" aria-hidden />
            No connection to the server. Reconnecting…
            <span aria-live="off">{p.lag.lastSuccessAt ? `Last updated ${relTime(new Date(p.lag.lastSuccessAt).toISOString())}` : "Nothing updated yet"}</span>
          </div>
        )}
      </div>
      <div role="log" aria-label="New messages" className="sr-only">
        {announced.map((a) => (
          <p key={a.id}>{a.text}</p>
        ))}
      </div>

      <div className="relative min-h-0 flex-1">
        <div ref={listRef} onScroll={onScroll} className="h-full overflow-y-auto pb-3" data-testid="chat-list">
          {state.has_more && (
            <div className="flex items-center justify-center gap-3 px-4 pt-3">
              <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore()} data-testid="channel-load-more">
                {loadingMore && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Load older
              </Button>
              <span className="text-xs text-muted-foreground">
                {state.posts.length} of {state.total}
              </span>
            </div>
          )}
          {rows.length === 0 && !outgoing.length ? (
            <EmptyState
              icon={MessagesSquare}
              title="No messages yet"
              hint={
                conv
                  ? `This is the start of your ${conv.kind === "dm" ? "conversation" : "group"} with ${channel.title}. Only the people in it can read it.`
                  : channel.can_post
                    ? "Write the first one below. Type @ to bring in a teammate or an agent."
                    : "Nothing has been posted in this channel."
              }
              className="h-full"
              testId="empty-messages"
            />
          ) : (
            rows.map((row) =>
              row.kind === "date" ? (
                <div key={row.key} className="mx-4 mt-4 flex items-center gap-3" role="separator" aria-label={row.label} data-testid="date-line">
                  <span className="h-px flex-1 bg-border" />
                  <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium text-muted-foreground">{row.label}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              ) : row.kind === "new" ? (
                <div key={row.key} className="mx-4 mt-3 flex items-center gap-2" role="separator" aria-label="New messages" data-testid="new-line">
                  <span className="h-px flex-1 bg-primary/70" />
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-primary">New</span>
                </div>
              ) : (
                <div key={row.key}>
                  <MessageRow
                    message={row.message}
                    first={row.first}
                    last={row.last}
                    testId="chat-post"
                    highlight={p.highlightThread === row.message.id}
                    onOpenNode={p.onOpenNode}
                    {...(p.rowProps?.(row.message) ?? {})}
                    actions={[
                      ...messageActions({
                        canPost: channel.can_post,
                        canManage: p.canManage,
                        archived: channel.archived,
                        post: row.message,
                        onReply: canReply ? () => startReply(row.message) : undefined,
                        onPromote: () => p.onPromote(row.message),
                        onCopyLink: () => p.onCopyLink(row.message),
                        onSetResolved: (to) => p.onSetResolved(row.message, to),
                      }),
                      ...(p.extraActions?.(row.message, true) ?? []),
                    ]}
                  >
                    {p.renderUnder?.(row.message)}
                  </MessageRow>
                  <InlineThread
                    post={row.message}
                    expanded={p.expanded === row.message.id}
                    read={p.expanded === row.message.id ? p.thread : null}
                    onToggle={() => p.onExpand(p.expanded === row.message.id ? null : row.message)}
                    canReply={canReply}
                    replying={replying === row.message.id}
                    onReplying={(open) => (open ? startReply(row.message) : setReplying(null))}
                    place={{ ...place, thread: row.message.id }}
                    onReply={(body) => sendMessage({ ...place, thread: row.message.id }, body, noticeMentions)}
                    onEditLast={(replies) => editLast(replies, row.message.id)}
                    outgoing={outgoing.filter((m) => m.thread === row.message.id)}
                    people={p.people}
                    agents={p.agents}
                    extras={features.broadcast ? MENTION_EXTRAS : undefined}
                    highlightMessage={p.highlightMessage}
                    onCopyLink={(messageId) => p.onCopyLink(row.message, messageId)}
                    onOpenNode={p.onOpenNode}
                    extraActions={p.extraActions}
                    renderUnder={p.renderUnder}
                    rowProps={p.rowProps}
                  />
                </div>
              ),
            )
          )}
          {atTheEnd.map((m) => (
            <UnsentMessage key={m.nonce} message={m} people={p.people} />
          ))}
        </div>
        {pill.shown && (
          <button
            type="button"
            onClick={toEnd}
            className="absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border bg-background px-3 text-xs font-medium shadow-md animate-in fade-in-0 duration-150 hover:bg-muted motion-reduce:animate-none"
            data-testid="jump-latest"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
            {pill.label}
          </button>
        )}
      </div>

      <div className={cn("shrink-0 px-4 pb-3", p.compact ? "pt-2" : "pt-1")}>
        {channel.can_post ? (
          <ChatComposer
            key={channel.name}
            compact={p.compact}
            value={draft}
            onChange={(next) => {
              setDraft(next);
              if (next) p.onType?.();
            }}
            onSend={(body) => {
              atEnd.current = true;
              sendMessage(place, body, noticeMentions);
            }}
            onEditLast={() => editLast(posts)}
            people={p.people}
            agents={p.agents}
            extras={features.broadcast ? MENTION_EXTRAS : undefined}
            onRegisterAgent={p.onRegisterAgent}
            status={p.typingLine}
            placeholder={`Message ${conv ? channel.title : channelLabel(channel)}`}
            ariaLabel={`Message ${conv ? channel.title : channelLabel(channel)}`}
            // Opening a channel puts the cursor in its composer (PO-1853 EX-1, walk
            // W-10); not on a touch screen, where it would pop the keyboard up.
            autoFocus={!touch}
          />
        ) : (
          <PostRefusal channel={channel} />
        )}
      </div>
    </section>
  );
}

