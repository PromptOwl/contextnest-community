/**
 * The team chat harness (PO-1200): the nest's channels beside the open
 * conversation, each post's thread under it (PO-1790). `useChannels` owns the
 * data and the refresh, the URL (through `location`) owns which channel is
 * open and which thread shows in full, `paneLayout` says where the channel
 * list goes at this width, and each part of the screen is its own component
 * in this folder.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Hash, PanelLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth } from "../../auth/AuthContext";
import { retryChannelOpener, decideChannelCard, type ChannelPost, type ChannelSummary, type MentionItem, type MessageSearchHit, type PinnedMessage, type SavedItem } from "../../lib/api";
import { AddAgentDialog } from "../AddAgentDialog";
import * as api from "../../lib/api";
import { createChannelWithMembers, messageFeatures } from "../../lib/chat-harness";
import { keyOfConversationId } from "../../lib/chat-live";
import { channelThreadLink, readChannelDeepLink } from "../../lib/channel-deep-link";
import { channelLabel, initialChannel } from "../../lib/channels";
import { paneLayout } from "../../lib/chat-layout";
import { mentionsForNest, unreadElsewhere } from "../../lib/chat-sidebar";
import { copyTextWithToast } from "../../lib/clipboard";
import { keys, reads } from "../../lib/queries";
import { ReasonDialog } from "../governance";
import { ChannelNavProvider } from "./channel-nav";
import { ChannelMenu, MembersButton } from "./ChannelMenu";
import { ChatIntro } from "./ChatIntro";
import { DmNestBar } from "./DmNestBar";
import { MembersPanel } from "./MembersPanel";
import { NewConversationDialog } from "./NewConversationDialog";
import { ChatSheet, SheetClose } from "./ChatSheet";
import { ChatSidebar, UnreadBadge } from "./ChatSidebar";
import { Conversation } from "./Conversation";
import { NewChannelDialog } from "./NewChannelDialog";
import { PromoteDialog } from "./PromoteDialog";
import { noticeMentions, useMessageExtras } from "./MessageExtras";
import { PinsButton } from "./PinsPanel";
import { SavedPane } from "./SavedPane";
import { SearchPane } from "./SearchPane";
import { ConversationSkeleton, ErrorState, SidebarSkeleton } from "./States";
import { EmptyState } from "../EmptyState";
import { useChannels } from "./useChannels";
import { useChannelAgent } from "./NestAgent";

export interface ChannelLocation {
  channel: string | null;
  thread?: string | null;
}

interface Props {
  nestId: string;
  nestName: string;
  onBack: () => void;
  /** The selected channel and the thread shown in full, from the URL. */
  channel: string | null;
  thread: string | null;
  /** The message a link named inside that thread (a mention, a notification). */
  message?: string | null;
  /** Select a channel and/or expand a thread; `replace` adds no Back stop. */
  onLocation: (loc: ChannelLocation, opts?: { replace?: boolean }) => void;
  onOpenNode: (nodeId: string) => void;
  /** A document mention in the sidebar opens the document's thread. */
  onOpenDocumentThread?: (nodeId: string, threadId: string) => void;
  /** Chat across every nest (One chat 2): the caller draws the list, and gets
   *  the per-nest actions that list needs. */
  sidebar?: (tools: { newChannel: (() => void) | null; newMessage: (() => void) | null }) => ReactNode;
  /** Where the caller wants that list: Home keeps it behind its button up to
   *  a wider screen than a nest's chat does. Default: by the window's width. */
  sidebarAs?: "inline" | "sheet";
}

const fail = (fallback: string) => (e: unknown) => {
  toast.error((e as Error | undefined)?.message || fallback);
};

export function useViewportWidth(): number {
  const [w, setW] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

/** The page fills the window under whatever the shell draws above it (the
 *  header, and on a phone the nest's tab strip): measured, not assumed. */
function usePageTop(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(64);
  useEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      const t = Math.round(el.getBoundingClientRect().top + window.scrollY);
      setTop((cur) => (Math.abs(cur - t) > 1 ? t : cur));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return [ref, top];
}

export function ChatPage({ nestId, nestName, channel: selected, thread: openThread, message: linkedMessage, onLocation, onOpenNode, onOpenDocumentThread, sidebar: ownSidebar, sidebarAs }: Props) {
  const [pageRef, top] = usePageTop();
  const data = useChannels(nestId, selected, openThread);
  const { list, channel, timeline, actions } = data;
  const { adminStatus, agentStreamEnabled } = useAuth();
  const me = adminStatus?.me ?? null;
  const width = useViewportWidth();
  const layout = { ...paneLayout(width), ...(sidebarAs ? { sidebar: sidebarAs } : {}) };
  const mentionsQuery = useQuery(reads.myMentions());
  const mentions = useMemo(() => mentionsForNest(mentionsQuery.data?.mentions, nestId), [mentionsQuery.data, nestId]);
  // C1: who may delete whose message, and the saved count for the sidebar.
  const meta = useQuery(reads.nest(nestId));
  const permission = meta.data?.permission ?? null;
  const roles = meta.data?.roles ?? [];
  // The nest's owner or an admin makes a channel private or public (C2).
  const nestAdmin = permission === "owner" || permission === "admin" || roles.includes("owner") || roles.includes("admin");
  // PO-1557: the empty @-list offers to add an agent, to whoever may hire
  // one (writers, agent stream on).
  const nestWriter = nestAdmin || permission === "write" || roles.includes("editor");
  const [registering, setRegistering] = useState<string | null>(null);
  const onRegisterAgent = nestWriter && agentStreamEnabled ? (typed: string) => setRegistering(typed) : undefined;
  const qc = useQueryClient();
  const qcRef = useRef(qc);
  qcRef.current = qc;
  const savedQuery = useQuery(reads.mySaved());
  const extras = useMessageExtras({ channel, actions, permission, nestId });
  // What stands in the conversation's place: nothing, Saved, or a search.
  const [pane, setPane] = useState<null | { kind: "saved" } | { kind: "search"; q: string }>(null);

  // App hands a new callback each render; effects must not re-run for that.
  const go = useRef(onLocation);
  go.current = onLocation;
  const openNode = useRef(onOpenNode);
  openNode.current = onOpenNode;
  // Cold start (PO-1549): the first message's questions go into the open
  // channel's composer, unsent; "Try again" composes it again.
  const openChannel = useRef<string | null>(null);
  const nav = useMemo(
    () => ({
      nestId,
      openNode: (nodeId: string) => openNode.current(nodeId),
      ask: (text: string) => {
        const name = openChannel.current;
        if (!name) return;
        setDrafts((d) => ({ ...d, [name]: text }));
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="chat-page"] main textarea')?.focus());
      },
      retryOpener: async (messageId: string) => {
        const name = openChannel.current;
        if (!name) return;
        try {
          await retryChannelOpener(nestId, name, messageId);
          await qcRef.current.invalidateQueries({ queryKey: keys.channelTimeline(nestId, name) });
        } catch (e) {
          fail("Could not look again")(e);
        }
      },
      decideCard: async (messageId: string, decision: "approve" | "edit" | "dismiss" | "approve_always" | "undo", content?: string, confirm?: boolean) => {
        const name = openChannel.current;
        if (!name) return;
        try {
          await decideChannelCard(nestId, name, messageId, decision, content, confirm);
        } finally {
          await qcRef.current.invalidateQueries({ queryKey: keys.channelTimeline(nestId, name) });
          // Approve always (PO-1552) shows in the agent's panel too.
          if (decision === "approve_always") await qcRef.current.invalidateQueries({ queryKey: keys.approveAlways(nestId, name) });
        }
      },
    }),
    [nestId],
  );

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [promoting, setPromoting] = useState<ChannelPost | null>(null);
  const [archiving, setArchiving] = useState<ChannelSummary | null>(null);
  const [sidebarSheet, setSidebarSheet] = useState(false);
  const [startingDm, setStartingDm] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [invitingAgent, setInvitingAgent] = useState(false);
  const [leaving, setLeaving] = useState<ChannelSummary | null>(null);
  const features = messageFeatures(channel);
  // Cold start story 2 (PO-1550): who is listening, in the header.
  const agent = useChannelAgent(nestId, channel ?? null, me?.email ?? null);
  openChannel.current = channel?.name ?? selected;
  const allRows = useMemo(() => [...list.live, ...data.conversations.rows], [list.live, data.conversations.rows]);

  // Landing with no channel in the URL: the most recently active one.
  useEffect(() => {
    if (selected || !list.data) return;
    const first = initialChannel(null, list.data);
    if (first) go.current({ channel: first }, { replace: true });
  }, [selected, list.data]);

  // A thread expanded by a click is just expanded. One that arrives with the
  // URL (a My Work mention, a copied link, Back/Forward) is scrolled to and flashed.
  const clicked = useRef<string | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  useEffect(() => {
    setArrived(openThread && openThread !== clicked.current ? openThread : null);
  }, [selected, openThread]);
  // A permalink's message (C1): from the address on arrival, from a search
  // hit or a pin after; scrolled to and flashed in its expanded thread.
  const [message, setMessage] = useState(() => linkedMessage ?? (typeof window === "undefined" ? null : readChannelDeepLink(window.location.search).message));
  // An in-app jump (My Work, a notification) names it after mount.
  useEffect(() => {
    if (linkedMessage) setMessage(linkedMessage);
  }, [linkedMessage, openThread]);

  // The unread count the channel was opened with, for the "New" line.
  const unreadAtOpen = useRef<{ channel: string; unread: number } | null>(null);
  const row = (selected?.startsWith("~") ? data.conversations.rows : (list.data?.channels ?? [])).find((c) => c.name === selected) ?? null;
  const selectedLabel = channelLabel({ name: selected ?? "", private: row?.private });
  if (selected && row && unreadAtOpen.current?.channel !== selected) unreadAtOpen.current = { channel: selected, unread: row.unread };

  // A caller's own list picks a channel through the caller: close the sheet
  // that held it once the pick lands.
  useEffect(() => setSidebarSheet(false), [selected]);

  const select = (name: string) => {
    clicked.current = null;
    setSidebarSheet(false);
    go.current({ channel: name });
  };
  // Expanding a thread in place is no place to come Back to.
  const expand = (post: ChannelPost | null) => {
    clicked.current = post?.id ?? null;
    setMessage(null);
    go.current({ channel: selected, thread: post?.id ?? null }, { replace: true });
  };

  // Removed from what is open (left in another tab, or the list changed):
  // go to the most recently active channel.
  useEffect(() => {
    if (!data.live.closedKey) return;
    if (data.live.closedKey === selected) go.current({ channel: list.data ? initialChannel(null, list.data) : null }, { replace: true });
    data.live.clearClosed();
  }, [data.live, selected, list.data]);

  const notify = noticeMentions;
  const post = async (body: string, attachments: string[]) => {
    try {
      notify(await actions.post(body, attachments));
    } catch (e) {
      fail("Could not post the message")(e);
      throw e;
    }
  };
  const reply = async (to: ChannelPost, body: string, attachments: string[]) => {
    try {
      notify(await actions.reply(to, body, attachments));
    } catch (e) {
      fail("Could not post the reply")(e);
      throw e;
    }
  };
  const promote = async (p: ChannelPost, input: { kind: "decision" | "task"; title: string; summary: string }) => {
    const r = await actions.promote(p.id, { kind: input.kind, title: input.title, ...(input.summary ? { summary: input.summary } : {}) });
    const open = { label: "Open", onClick: () => onOpenNode(r.node.id) };
    if (r.existing) toast.info(`This thread is already a ${input.kind}: ${r.node.title}`, { action: open });
    else toast.success(`Promoted to a ${input.kind}: ${r.node.title}`, { action: open });
  };
  const restore = (c: ChannelSummary) =>
    actions
      .setArchived(c.name, false)
      .then(() => toast.success(`${c.title} restored`))
      .catch(fail("Could not restore the channel"));
  const archive = async (c: ChannelSummary) => {
    await actions.setArchived(c.name, true);
    const next = list.live.find((x) => x.name !== c.name)?.name ?? null;
    go.current({ channel: next });
    toast.success(`${c.title} archived`, {
      action: {
        label: "Undo",
        onClick: () =>
          void actions
            .setArchived(c.name, false)
            .then(() => go.current({ channel: c.name }))
            .catch(fail("Could not restore the channel")),
      },
    });
  };
  const leave = async (c: ChannelSummary) => {
    try {
      await actions.leave();
      await qc.invalidateQueries({ queryKey: keys.channelList(nestId) });
      await qc.invalidateQueries({ queryKey: keys.conversations(nestId) });
      if (c.private || c.conversation) {
        const next = list.live.find((x) => x.name !== c.name)?.name ?? null;
        go.current({ channel: next });
      }
      toast.success(c.conversation ? "You left the group" : `You left ${channelLabel(c)}`);
    } catch (e) {
      fail("Could not leave")(e);
    }
  };
  const copyLink = (p: ChannelPost, messageId?: string) =>
    void copyTextWithToast(`${window.location.origin}${channelThreadLink(nestId, channel?.name ?? selected ?? "", p.id, messageId)}`, "Link copied");
  const jumpTo = (channelName: string, threadId: string, messageId: string | null) => {
    setPane(null);
    clicked.current = null;
    setMessage(messageId);
    go.current({ channel: channelName, thread: threadId });
  };
  const openPin = (pin: PinnedMessage) => jumpTo(channel?.name ?? selected ?? "", pin.message.thread_id, pin.message.id);
  const openSaved = (item: SavedItem) => {
    if (item.nest_id !== nestId) {
      window.location.assign(item.message.url ?? channelThreadLink(item.nest_id, item.channel, item.thread_id, item.message.id));
      return;
    }
    jumpTo(item.channel, item.thread_id, item.message.id);
  };
  const openHit = (hit: MessageSearchHit) => jumpTo(hit.channel, hit.thread_id, hit.message_id);
  // Escape leaves Saved or a search.
  useEffect(() => {
    if (!pane) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("[role=dialog]") || t.closest("[role=menu]") || t.closest("[role=listbox]"))) return;
      setPane(null);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [pane]);
  const openMention = (m: MentionItem) => {
    setSidebarSheet(false);
    const convKey = m.kind === "conversation" ? keyOfConversationId(m.node_id) : null;
    if (convKey) {
      clicked.current = null;
      setMessage(m.comment_id);
      go.current({ channel: convKey, thread: m.thread_id });
    } else if (m.kind === "channel" && m.channel) {
      clicked.current = null;
      setMessage(m.comment_id);
      go.current({ channel: m.channel, thread: m.thread_id });
    } else if (onOpenDocumentThread) onOpenDocumentThread(m.node_id, m.thread_id);
    else onOpenNode(m.node_id);
  };

  const sidebar = ownSidebar ? (
    ownSidebar({ newChannel: list.canManage ? () => setCreating(true) : null, newMessage: data.conversations.available ? () => setStartingDm(true) : null })
  ) : list.loading ? (
    <SidebarSkeleton />
  ) : list.error ? (
    <ErrorState title="Couldn't load channels" detail={list.error} onRetry={list.retry} className="m-3" />
  ) : (
    <ChatSidebar
      nestId={nestId}
      channels={list.live}
      archived={list.archived}
      selected={selected}
      canManage={list.canManage}
      mentions={mentions}
      viewer={me}
      onSelect={select}
      onNew={() => setCreating(true)}
      onRestore={(c) => void restore(c)}
      onOpenMention={openMention}
      saved={{ available: true, count: savedQuery.data?.pagination.total ?? 0, open: pane?.kind === "saved", onOpen: () => setPane({ kind: "saved" }) }}
      dms={data.conversations.available ? { available: true, rows: data.conversations.rows, online: data.live.online, onNew: () => setStartingDm(true) } : { available: false }}
      onSearchMessages={(q) => setPane({ kind: "search", q })}
    />
  );

  const noChannels = !!list.data && list.live.length === 0 && !selected;
  const conversation = pane?.kind === "saved" ? (
    <SavedPane onOpen={openSaved} onClose={() => setPane(null)} />
  ) : pane?.kind === "search" ? (
    <SearchPane nestId={nestId} query={pane.q} channel={features.pins ? channel : null} onOpen={openHit} onClose={() => setPane(null)} />
  ) : noChannels ? (
    // Rare since every nest starts with #general (PO-1853): all its channels archived.
    <EmptyState
      icon={Hash}
      title="Channels are where this nest's people and agents talk."
      hint="Make one to start a conversation."
      readerHint="There is no open channel here right now. Someone who can edit this nest can make one."
      steps={[{ label: "New channel", onClick: () => setCreating(true), need: "write", testId: "chat-first-channel" }]}
      permission={list.canManage ? "write" : "read"}
      className="h-full"
      testId="empty-chat"
    />
  ) : timeline.error ? (
    <ErrorState
      title={timeline.notFound ? `There is no ${selectedLabel} here, or you can't open it` : `Couldn't load ${selectedLabel}`}
      detail={timeline.notFound ? null : timeline.error}
      onRetry={timeline.retry}
      className="m-4"
    >
      {list.live.some((c) => c.name !== selected) && (
        <Button size="sm" variant="ghost" onClick={() => select(initialChannel(null, list.data!) ?? list.live[0].name)}>
          Go to another channel
        </Button>
      )}
    </ErrorState>
  ) : !channel || !timeline.state ? (
    <ConversationSkeleton />
  ) : (
    <Conversation
      key={channel.name}
      channel={channel}
      state={timeline.state}
      me={me?.email ?? null}
      unreadAtOpen={unreadAtOpen.current?.channel === channel.name ? unreadAtOpen.current.unread : 0}
      canManage={list.canManage}
      people={data.roster.people}
      agents={data.roster.agents}
      expanded={openThread}
      thread={data.thread}
      highlightThread={arrived}
      highlightMessage={message}
      draft={drafts[channel.name] ?? ""}
      onDraft={(next) => setDrafts((d) => ({ ...d, [channel.name]: next }))}
      onPost={post}
      onReply={reply}
      onUpload={actions.upload}
      onExpand={expand}
      onSetResolved={(p, to) => void actions.setResolved(p.id, to).catch(fail("Could not update the thread"))}
      onPromote={setPromoting}
      onCopyLink={copyLink}
      onLoadMore={() => actions.loadMore().catch(fail("Could not load older posts"))}
      onOpenNode={onOpenNode}
      onRegisterAgent={onRegisterAgent}
      lag={list.lag}
      banner={
        <>
          {channel.conversation?.kind === "dm" && channel.conversation.members.filter((m) => m.kind === "person").length === 2 && (
            <DmNestBar nestId={nestId} conversationId={channel.conversation.id} />
          )}
          <ChatIntro me={me?.email ?? null} />
          {agent.banner}
        </>
      }
      typingLine={data.live.typingLine}
      onType={data.live.onType}
      online={data.live.online}
      extraActions={extras.extraActions}
      renderUnder={extras.renderUnder}
      rowProps={extras.rowProps}
      trailing={
        <>
          {agent.line}
          {features.pins && <PinsButton nestId={nestId} channel={channel} onOpen={openPin} />}
          {channel.conversation?.kind === "group" && <MembersButton count={channel.conversation.members.length} onClick={() => setMembersOpen(true)} />}
          {!channel.conversation && <MembersButton count={null} onClick={() => (setInvitingAgent(false), setMembersOpen(true))} />}
          {channel.conversation?.kind !== "dm" && channel.can_post && !channel.archived && (
            <button
              type="button"
              onClick={() => (setInvitingAgent(true), setMembersOpen(true))}
              aria-label="Invite agent"
              title="Invite agent"
              data-testid="chat-invite-agent"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Bot className="h-4 w-4" aria-hidden />
            </button>
          )}
          <ChannelMenu
            nestId={nestId}
            channel={channel}
            nodeId={data.nodeId}
            canManage={list.canManage}
            isAdmin={nestAdmin}
            onMembers={() => setMembersOpen(true)}
            onJoin={async () => {
              await actions.join();
              await qc.invalidateQueries({ queryKey: keys.channelList(nestId) });
            }}
            onLeave={() => (channel.private || channel.conversation ? setLeaving(channel) : void leave(channel))}
            onSetPrivate={async (to) => {
              await actions.setPrivate(to);
              await qc.invalidateQueries({ queryKey: keys.channelList(nestId) });
              await qc.invalidateQueries({ queryKey: keys.channelTimeline(nestId, channel.name) });
            }}
            onArchive={() => setArchiving(channel)}
            onRestore={() => void restore(channel)}
          />
        </>
      }
      leading={
        layout.sidebar === "sheet" ? (
          <button type="button" onClick={() => setSidebarSheet(true)} aria-label="Channels" title="Channels" data-testid="chat-open-sidebar" className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
            <PanelLeft className="h-4 w-4" aria-hidden />
            {/* Beside the icon, never on it (it covered the icon at two digits). */}
            <UnreadBadge count={unreadElsewhere(allRows, selected)} />
          </button>
        ) : undefined
      }
    />
  );

  return (
    <ChannelNavProvider value={nav}>
      <div ref={pageRef} className="flex min-h-[24rem] flex-col" style={{ height: `calc(100dvh - ${top}px)` }} data-testid="chat-page">
        <div className="flex min-h-0 flex-1">
          {layout.sidebar === "inline" ? (
            <aside className={cn("shrink-0 border-r bg-muted/20", ownSidebar ? "w-[16.5rem]" : "w-[13.5rem]")}>{sidebar}</aside>
          ) : (
            <ChatSheet open={sidebarSheet} onOpenChange={setSidebarSheet} side="left" title="Channels" testId="chat-sidebar-sheet">
              <div className="flex h-10 shrink-0 items-center justify-between border-b px-3">
                <span className="text-sm font-semibold">{nestName}</span>
                <SheetClose />
              </div>
              <div className="min-h-0 flex-1">{sidebar}</div>
            </ChatSheet>
          )}
          <main className="min-w-0 flex-1">{conversation}</main>
        </div>
      </div>

      <AddAgentDialog
        open={registering !== null}
        onOpenChange={(o) => !o && setRegistering(null)}
        nests={[{ id: nestId, name: nestName }]}
        defaultNest={nestId}
        initialName={registering ?? ""}
      />
      <NewChannelDialog
        open={creating}
        onOpenChange={setCreating}
        people={data.roster.people}
        agents={data.roster.agents}
        me={me?.email ?? null}
        onCreate={async (input) => {
          const { channel: created, notAdded } = await createChannelWithMembers(
            { create: actions.create, invite: (name, member, confirmNest) => api.inviteChannelMember(nestId, name, member, confirmNest) },
            input,
          );
          select(created.name);
          if (notAdded.length) {
            toast.error(`${channelLabel(created)} was made, but ${notAdded.length === 1 ? "one person was" : `${notAdded.length} people were`} not added`, {
              // Name, not the raw spec; "; " because the toast drops newlines.
              description: notAdded
                .map((n) => `${data.roster.people.find((p) => p.email === n.member)?.name || n.member}: ${n.reason}`)
                .join("; "),
            });
          }
        }}
      />
      <NewConversationDialog
        open={startingDm}
        onOpenChange={setStartingDm}
        people={data.roster.people}
        agents={data.roster.agents}
        me={me?.email ?? null}
        onStart={async (members) => select(await actions.startConversation(members))}
      />
      {channel && (
        <MembersPanel
          open={membersOpen}
          onOpenChange={setMembersOpen}
          nestId={nestId}
          channel={channel}
          me={me?.email ?? null}
          online={data.live.online}
          people={data.roster.people}
          agents={data.roster.agents}
          inviteAgent={invitingAgent}
          permission={permission}
          onAdd={async (member, confirmNest) => {
            await actions.addMember(member, confirmNest);
            await qc.invalidateQueries({ queryKey: channel.conversation ? keys.conversations(nestId) : keys.channelList(nestId) });
          }}
          onRemove={
            nestAdmin && !channel.conversation
              ? async (email) => {
                  await api.removeChannelMember(nestId, channel.name, email);
                  await qc.invalidateQueries({ queryKey: keys.channelList(nestId) });
                }
              : undefined
          }
        />
      )}
      <ReasonDialog
        open={!!leaving}
        onOpenChange={(open) => !open && setLeaving(null)}
        title={leaving ? (leaving.conversation ? "Leave this group?" : `Leave ${channelLabel(leaving)}?`) : ""}
        description="It is private: once you leave, you can't read it until someone in it adds you back."
        confirmLabel="Leave"
        onConfirm={async () => {
          if (leaving) await leave(leaving);
        }}
      />
      <PromoteDialog post={promoting} onClose={() => setPromoting(null)} onPromote={promote} />
      {extras.dialogs}
      <ReasonDialog
        open={!!archiving}
        onOpenChange={(open) => !open && setArchiving(null)}
        title={archiving ? `Archive ${archiving.title}?` : ""}
        description="It leaves the channel list and stops taking new messages. Everything in it stays readable, and you can restore it from Archived."
        confirmLabel="Archive channel"
        onConfirm={async () => {
          if (archiving) await archive(archiving);
        }}
      />
    </ChannelNavProvider>
  );
}
