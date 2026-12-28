/**
 * Chat (/chat): one place to talk, across every nest or inside one (One chat).
 * The list on the left is drawn here; a conversation on the right is the same
 * ChatPage a nest uses, so posting, threads and access are the nest's own.
 * Stream is every readable nest's Stream in one feed (a nest's own is its
 * Stream view, the same name on purpose), Hootie its own panel drawn in place, and My
 * agents what the agents that write under my login have said.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState } from "../../../components/EmptyState";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlignLeft, AtSign, Bot, ListTodo, MessageSquare, PanelLeft, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import * as api from "../../../lib/api";
import { useAuth } from "../../../auth/AuthContext";
import { useAppNav } from "../../../lib/app-nav";
import { chatHomeLayout } from "../../../lib/chat-layout";
import { keyOfConversationId } from "../../../lib/chat-live";
import { chatRows, nestForMessage, nestsMatching, reachable, sharedNests, withConversation, type ChatPlace, type ChatRow } from "../../../lib/one-chat";
import { addableNests } from "../../../lib/register-agent";
import { keys, reads } from "../../../lib/queries";
import { useChatSummary } from "../../../components/chat/ChatEntry";
import { UnreadBadge } from "../../../components/chat/ChatSidebar";
import { ChatPage, useViewportWidth } from "../../../components/chat/ChatPage";
import { ChatSheet, SheetClose } from "../../../components/chat/ChatSheet";
import { NewConversationDialog } from "../../../components/chat/NewConversationDialog";
import { DocStream } from "../../../components/DocStream";
import { HootiePanel } from "../../../components/HootiePanel";
import { hootieAvailable } from "../../../lib/app-pins";
import { MentionRows } from "../../../components/my-work/MentionRows";
import { AddAgentDialog } from "../../../components/AddAgentDialog";
import { AgentsRoomPane } from "../../../components/chat/AgentsRoomPane";
import hootieIcon from "../../../assets/hootie.svg";
import { ChannelIcon } from "../../../components/chat/ChannelIcon";

const PLACE_KEY = "chat-place";
const SCOPE_KEY = "chat-scope";
const stored = <T,>(key: string, fallback: T): T => {
  try {
    const v = window.sessionStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const keep = (key: string, value: unknown) => {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* a private window: the choice just isn't kept */
  }
};

function Row({ icon, label, sub, count, active, onClick, testId }: { icon: ReactNode; label: string; sub?: string; count?: number; active: boolean; onClick: () => void; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      data-testid={testId}
      // po-1589: the full name (and nest) on hover; the nest shrinks before the name.
      title={sub ? `${label} · ${sub}` : label}
      className={cn(
        "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active && "bg-primary/10 font-medium text-primary hover:bg-primary/10",
        !!count && !active && "font-semibold",
      )}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
      {sub && <span className="min-w-0 shrink-[3] truncate text-xs font-normal text-muted-foreground">{sub}</span>}
      {/* What is open is being read: its count would only lag behind. */}
      <UnreadBadge count={active ? 0 : (count ?? 0)} className="ml-auto" />
    </button>
  );
}

const ICON = "h-4 w-4";
/** The buttons that open the places list and Home's rail when they are sheets. */
const BAR_BUTTON = "flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export default function ChatRoute() {
  return <ChatHome />;
}

/**
 * The chat itself. `home` is Home (PO-1628): it opens on Hootie when Hootie is
 * available (not on the place the Chat page last had), keeps its own choice
 * out of the Chat page's, and draws `rail` to the right of the conversation.
 *
 * `chatHomeLayout` says where the places list and the rail go at this width:
 * a column each when there is room, else a sheet behind a button, so the
 * conversation always starts at the top of the page. `railCount` is drawn on
 * the rail's button.
 */
export function ChatHome({ home = false, rail, railCount }: { home?: boolean; rail?: ReactNode; railCount?: ReactNode } = {}) {
  const { openReview, openPage } = useAppNav();
  const { adminStatus, hootieEnabled, hootieBrand, runnerKeyConfigured, isAdmin, docStreamEnabled, agentStreamEnabled } = useAuth();
  const qc = useQueryClient();
  const summary = useChatSummary();
  const nests = summary.data?.nests ?? [];
  const [scope, setScopeState] = useState<string>(() => stored(SCOPE_KEY, "all"));
  const setScope = (s: string) => {
    setScopeState(s);
    keep(SCOPE_KEY, s);
  };
  // Hootie's row shows whenever it is on; with no model key its panel says
  // why (#773 W-3). Home opens on it only when it can answer, or for an admin
  // who can connect a model.
  const hootie = hootieEnabled;
  const hootieFirst = hootieAvailable({ hootieEnabled, runnerKeyConfigured, isAdmin });
  const [place, setPlaceState] = useState<ChatPlace | null>(() =>
    home ? (hootieFirst ? { kind: "hootie" } : null) : stored<ChatPlace | null>(PLACE_KEY, null),
  );
  const layout = chatHomeLayout(useViewportWidth(), home);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const setPlace = (p: ChatPlace) => {
    setPlaceState(p);
    setPlacesOpen(false);
    if (!home) keep(PLACE_KEY, p);
  };
  // Home: the conversation, with the rail beside it or behind its button.
  const bleed = home ? "" : "-mx-8 -my-6";
  const railButton = layout.rail === "sheet" && (
    <button type="button" onClick={() => setRailOpen(true)} data-testid="home-open-rail" className={BAR_BUTTON}>
      <ListTodo className={ICON} aria-hidden />
      Your work
      {railCount}
    </button>
  );
  const withRail = (body: ReactNode) =>
    home ? (
      <div className="-mx-8 -my-6 flex h-[calc(100dvh-65px)] flex-col lg:flex-row" data-testid="home">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
        {layout.rail === "beside" ? (
          <aside className="w-80 shrink-0 overflow-y-auto border-l bg-background 2xl:w-[22rem]" aria-label="Your work">
            {rail}
          </aside>
        ) : (
          <ChatSheet open={railOpen} onOpenChange={setRailOpen} side="right" title="Your work" testId="home-rail-sheet">
            <div className="flex h-10 shrink-0 items-center justify-between border-b px-3">
              <span className="text-sm font-semibold">Your work</span>
              <SheetClose />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{rail}</div>
          </ChatSheet>
        )}
      </div>
    ) : (
      body
    );
  const [query, setQuery] = useState("");
  // po-1590: the nest selector's own search, cleared when it closes.
  const [nestQuery, setNestQuery] = useState("");
  const nestSearch = useRef<HTMLInputElement>(null);
  // Conversations carry the other members' names, which the summary does not.
  const convReads = useQueries({
    queries: nests.filter((n) => n.conversations.length > 0).map((n) => ({ ...reads.conversations(n.nest_id), refetchInterval: 30_000, retry: false })),
  });
  const withConvs = nests.filter((n) => n.conversations.length > 0);
  const convMap = useMemo(
    () => new Map(withConvs.map((n, i) => [n.nest_id, (convReads[i]?.data as { conversations?: api.ConversationView[] } | undefined)?.conversations ?? []])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [summary.data, convReads.map((r) => r.dataUpdatedAt).join()],
  );
  const scoped = scope !== "all" && nests.some((n) => n.nest_id === scope) ? scope : "all";
  const rows = useMemo(() => chatRows(summary.data, convMap, scoped, query), [summary.data, convMap, scoped, query]);
  const mentions = useQuery(reads.myMentions());
  const agents = useQuery({
    ...reads.myAgents(),
    enabled: agentStreamEnabled,
    // Fast while an agent works and the room is open, else as before.
    refetchInterval: (q) => (place?.kind === "agents" && (q.state.data?.room?.threads ?? []).some((t) => t.status === "working") ? 3_000 : 60_000),
  });
  const myMentions = (mentions.data?.mentions ?? []).filter((m) => scoped === "all" || m.nest_id === scoped);
  const myAgents = (agents.data?.threads ?? []).filter((t) => scoped === "all" || t.nest_id === scoped);
  const [done, setDone] = useState<string | null>(null);
  // PO-1557: add an agent from My agents, in the nests where hiring one is
  // open to this person (writers).
  const nestList = useQuery({ ...reads.nestList(), enabled: agentStreamEnabled });
  const canRegisterIn = useMemo(() => addableNests(nestList.data?.nests ?? [], agentStreamEnabled), [nestList.data, agentStreamEnabled]);
  const [registering, setRegistering] = useState(false);

  // Where to land: the channel with something new, else the first, else Hootie, else Stream.
  const current: ChatPlace | null = place && (place.kind !== "channel" || nests.some((n) => n.nest_id === place.nestId)) ? place : null;
  useEffect(() => {
    if (current || summary.isLoading) return;
    const all = nests.flatMap((n) => n.channels.map((c) => ({ n, c })));
    const pick = all.find((x) => x.c.unread > 0) ?? all[0];
    if (pick) setPlaceState({ kind: "channel", nestId: pick.n.nest_id, nestName: pick.n.nest_name, channel: pick.c.name, thread: null });
    else if (hootieFirst) setPlaceState({ kind: "hootie" });
    else if (docStreamEnabled) setPlaceState({ kind: "updates" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, summary.isLoading, summary.data]);

  const openRow = (r: ChatRow) => setPlace({ kind: "channel", nestId: r.nestId, nestName: r.nestName, channel: r.channel, thread: null });
  const openThread = (nestId: string, nestName: string, channel: string, thread: string, message?: string) => setPlace({ kind: "channel", nestId, nestName, channel, thread, message });
  const openMention = (m: api.MentionItem) => {
    const conv = m.kind === "conversation" ? keyOfConversationId(m.node_id) : null;
    if (conv ?? m.channel) openThread(m.nest_id, m.nest_name, (conv ?? m.channel)!, m.thread_id, m.comment_id);
    else openReview(m.nest_id, m.nest_name, m.node_id, { thread: m.thread_id });
  };
  const openAgentThread = (t: api.MyAgentThread) => {
    const channel = t.kind === "conversation" ? keyOfConversationId(t.node_id) : t.channel;
    if (channel) openThread(t.nest_id, t.nest_name, channel, t.thread_id);
    else openReview(t.nest_id, t.nest_name, t.node_id, { thread: t.thread_id });
  };
  const at = (kind: ChatPlace["kind"]) => current?.kind === kind;

  // PO-2182: a message to anyone we share a nest with, from any place. The
  // people are Home's @ picker's (each nest's roster, behind its own gate).
  // Without Hootie there is no such list: a channel's "+" is then its nest's own.
  const [messaging, setMessaging] = useState(false);
  const openNest = current?.kind === "channel" ? { id: current.nestId, name: current.nestName } : null;
  const everyone = useQuery({ ...reads.homePeople(), enabled: messaging && hootie, retry: false });
  const handles = useQuery({ ...reads.agentHandles(openNest?.id ?? ""), enabled: messaging && hootie && !!openNest, retry: false });
  const people = useMemo(() => reachable(everyone.data?.people ?? [], summary.data), [everyone.data, summary.data]);
  const newMessage = hootie && nests.length > 0 ? () => setMessaging(true) : null;
  const messageDialog = (
    <NewConversationDialog
      open={messaging}
      onOpenChange={setMessaging}
      people={people}
      agents={openNest ? (handles.data?.agents ?? []) : []}
      me={adminStatus?.me?.email ?? null}
      detail={(email) => sharedNests(people.find((p) => p.email === email)?.nests ?? [])}
      nestFor={(picked) => nestForMessage(picked, people, openNest, convMap)?.name ?? null}
      loading={everyone.isLoading ? "loading" : everyone.isError ? "failed" : false}
      onStart={async (members, picked) => {
        const nest = nestForMessage(picked, people, openNest, convMap);
        if (!nest) return;
        const { conversation } = await api.createConversation(nest.id, members);
        qc.setQueryData<api.ChatUnread>(keys.chatUnread(), (s) => withConversation(s, nest.id, conversation.id));
        await qc.invalidateQueries({ queryKey: keys.conversations(nest.id) });
        // The list shows one nest: it would hide a conversation in another.
        if (scoped !== "all" && scoped !== nest.id) setScope("all");
        setPlace({ kind: "channel", nestId: nest.id, nestName: nest.name, channel: keyOfConversationId(conversation.id) ?? conversation.id, thread: null });
      }}
    />
  );
  const answered = myAgents.filter((t) => t.answered).length;

  const list = (tools?: { newChannel: (() => void) | null; newMessage: (() => void) | null }) => (
    <nav className="flex h-full min-h-0 flex-col" aria-label="Chat" data-testid="one-chat-list">
      <div className="space-y-2 px-3 pt-3">
        {nests.length > 1 && (
          // po-1591: the app's dropdown, as wide as its box, not the browser's (as wide as the longest name).
          <Select
            value={scoped}
            onValueChange={setScope}
            onOpenChange={(open) => {
              setNestQuery("");
              // After the menu has focused its chosen row, so typing lands in the box.
              if (open) setTimeout(() => nestSearch.current?.focus(), 0);
            }}
          >
            <SelectTrigger aria-label="Nests shown" data-testid="one-chat-scope" className="h-8 px-2">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
              <div className="sticky top-0 z-10 bg-popover p-1">
                <input
                  ref={nestSearch}
                  value={nestQuery}
                  onChange={(e) => setNestQuery(e.target.value)}
                  // The menu's typeahead would take the keys: typing stays in the box.
                  onKeyDown={(e) => e.stopPropagation()}
                  placeholder="Search nests"
                  aria-label="Search nests"
                  data-testid="one-chat-scope-search"
                  className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm placeholder:text-muted-foreground"
                />
              </div>
              <SelectItem value="all">All nests</SelectItem>
              {nestsMatching(nests, nestQuery, scoped).map((n) => (
                // po-1759: a long name ends in "…" (full name on hover), one line per nest.
                <SelectItem key={n.nest_id} value={n.nest_id} title={n.nest_name} className="[&>span:last-child]:min-w-0 [&>span:last-child]:truncate">
                  {n.nest_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a channel or person" aria-label="Find a channel or person" data-testid="one-chat-find" className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm placeholder:text-muted-foreground" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {!query && (
          <div className="space-y-px pt-2">
            {hootie && <Row testId="one-chat-hootie" icon={<img src={hootieBrand.logo_url || hootieIcon} alt="" referrerPolicy="no-referrer" className={ICON} />} label={hootieBrand.name} active={at("hootie")} onClick={() => setPlace({ kind: "hootie" })} />}
            {docStreamEnabled && <Row testId="one-chat-updates" icon={<AlignLeft className={ICON} />} label="Stream" active={at("updates")} onClick={() => setPlace({ kind: "updates" })} />}
            <Row testId="one-chat-mentions" icon={<AtSign className={ICON} />} label="Mentions" count={myMentions.length} active={at("mentions")} onClick={() => setPlace({ kind: "mentions" })} />
            {agentStreamEnabled && <Row testId="one-chat-agents" icon={<Bot className={ICON} />} label="Agents" count={answered} active={at("agents")} onClick={() => setPlace({ kind: "agents" })} />}
          </div>
        )}
        {(rows.direct.length > 0 || newMessage || tools?.newMessage) && (
          <Section title="Direct messages" action={newMessage ? { label: "New message", run: newMessage } : tools?.newMessage ? { label: "New message", run: tools.newMessage } : null}>
            {rows.direct.map((r) => (
              <Row key={r.key} icon={<MessageSquare className={ICON} />} label={r.label} sub={scoped === "all" && nests.length > 1 ? r.nestName : undefined} count={r.unread} active={current?.kind === "channel" && current.nestId === r.nestId && current.channel === r.channel} onClick={() => openRow(r)} />
            ))}
          </Section>
        )}
        {rows.nests.map((n) => (
          <Section key={n.nestId} title={n.nestName} action={tools?.newChannel && current?.kind === "channel" && current.nestId === n.nestId ? { label: `New channel in ${n.nestName}`, run: tools.newChannel } : null}>
            {n.channels.map((r) => (
              <Row key={r.key} testId="one-chat-channel" icon={<ChannelIcon private={r.private} className={ICON} />} label={r.label} count={r.unread} active={current?.kind === "channel" && current.nestId === r.nestId && current.channel === r.channel} onClick={() => openRow(r)} />
            ))}
            {n.channels.length === 0 && !query && <EmptyState compact title="No open channel in this nest." hint="Open the nest's Chat to see its channels." testId="empty-chat-nest" />}
          </Section>
        ))}
        {summary.isError && (
          <p className="px-2 py-3 text-sm text-muted-foreground">
            Couldn&rsquo;t load your conversations.{" "}
            <button type="button" className="text-primary underline" onClick={() => void summary.refetch()}>
              Retry
            </button>
          </p>
        )}
        {rows.elsewhere > 0 && (
          <button type="button" onClick={() => setScope("all")} className="mt-3 px-2 text-xs text-muted-foreground hover:text-foreground">
            {rows.elsewhere} unread in other nests
          </button>
        )}
      </div>
    </nav>
  );

  // What is open, for the button that opens the list when it is a sheet.
  const placeLabel = at("hootie") ? hootieBrand.name : at("updates") ? "Stream" : at("mentions") ? "Mentions" : at("agents") ? "My agents" : "Chat";
  const listUnread = rows.direct.reduce((t, r) => t + r.unread, 0) + rows.nests.reduce((t, n) => t + n.channels.reduce((c, r) => c + r.unread, 0), 0);

  if (current?.kind === "channel") {
    return withRail(
      <div className={cn(bleed, "flex min-h-0 flex-1 flex-col")} data-testid="one-chat">
        {railButton && <div className="flex h-10 shrink-0 items-center justify-end border-b px-2">{railButton}</div>}
        <ChatPage
          sidebarAs={layout.places}
          key={current.nestId}
          nestId={current.nestId}
          nestName={current.nestName}
          onBack={() => {}}
          channel={current.channel}
          thread={current.thread}
          message={current.message ?? null}
          onLocation={(loc) => setPlace({ ...current, channel: loc.channel ?? current.channel, thread: loc.thread ?? null, message: null })}
          onOpenNode={(nodeId) => openReview(current.nestId, current.nestName, nodeId)}
          onOpenDocumentThread={(nodeId, thread) => openReview(current.nestId, current.nestName, nodeId, { thread })}
          sidebar={list}
        />
        {messageDialog}
      </div>,
    );
  }

  return withRail(
    <div className={cn(bleed, "flex min-h-0 flex-1", home ? "h-full" : "h-[calc(100dvh-65px)]", layout.places === "sheet" && "flex-col")} data-testid="one-chat">
      {layout.places === "inline" ? (
        <aside className="w-[16.5rem] shrink-0 border-r bg-muted/20">{list()}</aside>
      ) : (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-2">
            <button type="button" onClick={() => setPlacesOpen(true)} aria-label={`${placeLabel}. Open the list of channels and people`} title="Channels and people" data-testid="one-chat-open-list" className={BAR_BUTTON}>
              <PanelLeft className={ICON} aria-hidden />
              <span className="truncate text-foreground">{placeLabel}</span>
              <UnreadBadge count={listUnread} />
            </button>
            {railButton}
          </div>
          <ChatSheet open={placesOpen} onOpenChange={setPlacesOpen} side="left" title="Channels and people" testId="one-chat-list-sheet">
            <div className="flex h-10 shrink-0 items-center justify-between border-b px-3">
              <span className="text-sm font-semibold">Chat</span>
              <SheetClose />
            </div>
            <div className="min-h-0 flex-1">{list()}</div>
          </ChatSheet>
        </>
      )}
      <main className="min-h-0 min-w-0 flex-1">
        {at("hootie") && (
          <HootiePanel
            inline
            // All nests: Hootie asks across every nest the person can read.
            home
            page={scoped === "all" ? null : { nestId: scoped, nestName: nests.find((n) => n.nest_id === scoped)!.nest_name }}
            // A cited source opens to be read, not edited (PO-1649).
            onOpenNode={(nestId, nodeId) => openReview(nestId, nests.find((n) => n.nest_id === nestId)?.nest_name ?? "", nodeId, { read: true })}
            // No model key: an admin goes straight to Server settings → Hootie (#773 W-4).
            onOpenSettings={isAdmin && openPage ? () => openPage("settings", { section: "hootie" }) : undefined}
          />
        )}
        {at("updates") && (
          <Pane title="Stream" hint="What people and agents changed, in every nest you can read. Each nest's own is its Stream view.">
            <DocStream key={scoped} pinnedNestId={scoped === "all" ? undefined : scoped} onOpen={(item, threadId) => openReview(item.nestId, item.nestName, item.nodeId, threadId ? { thread: threadId } : undefined)} />
          </Pane>
        )}
        {at("mentions") && (
          <Pane title="Mentions" hint="Open mentions of you. The same list as My Work.">
            {myMentions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{mentions.isLoading ? "Loading…" : mentions.isError ? "Couldn't load your mentions." : "No mentions waiting on you."}</p>
            ) : (
              <MentionRows
                mentions={myMentions}
                viewer={adminStatus?.me ?? null}
                loading={false}
                busyThread={done}
                onOpen={openMention}
                onPage={() => {}}
                onDone={async (m) => {
                  setDone(m.thread_id);
                  try {
                    await api.markMentionDone(m.thread_id);
                    await qc.invalidateQueries({ queryKey: keys.myWorkAll() });
                  } catch (e: any) {
                    toast.error(e?.message || "Could not mark the mention done");
                  } finally {
                    setDone(null);
                  }
                }}
              />
            )}
          </Pane>
        )}
        {at("agents") && (
          <Pane title="Agents" hint="Agents at work with each other, in every nest you can read. Open a thread to follow it, step in, or stop an agent."
            action={
              canRegisterIn.length > 0 ? (
                <Button size="sm" variant="outline" onClick={() => setRegistering(true)} data-testid="my-agents-register">
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden />
                  Add an agent
                </Button>
              ) : null
            }
          >
            <AgentsRoomPane
              room={agents.data?.room ?? null}
              loading={agents.isLoading}
              error={agents.isError}
              onRetry={() => void agents.refetch()}
              scope={scoped}
              onOpenThread={(t) => openAgentThread({ ...t, agents: [], excerpt: "", at: t.last_at, answered: false })}
              onOpenRoom={async (nestId, nestName, make) => {
                try {
                  if (make) await api.createChannel(nestId, { name: "agents-room", purpose: "Agents room: give agents a task, watch them work together, stop or redirect them." });
                  setPlace({ kind: "channel", nestId, nestName, channel: "agents-room", thread: null });
                } catch (e: any) {
                  toast.error(e?.message || "Could not open the Agents room");
                }
              }}
            />
          </Pane>
        )}
        {messageDialog}
        <AddAgentDialog open={registering} onOpenChange={setRegistering} nests={canRegisterIn} defaultNest={scoped === "all" ? null : scoped} />
        {!current &&
          (summary.isLoading ? (
            <p className="p-8 text-sm text-muted-foreground">Loading chat…</p>
          ) : (
            <EmptyState
              icon={MessageSquare}
              title="Chat is where the people and agents of your nests talk."
              hint="Pick a channel on the left. A nest's channels show up here once someone adds you to it, or you make a nest of your own."
              testId="empty-chat-all"
            />
          ))}
      </main>
    </div>,
  );
}

function Section({ title, action, children }: { title: string; action: { label: string; run: () => void } | null; children: ReactNode }) {
  return (
    <div className="pt-4">
      <div className="flex h-6 items-center justify-between px-2">
        <h3 className="truncate text-xs font-semibold text-muted-foreground">{title}</h3>
        {action && (
          <button type="button" onClick={action.run} aria-label={action.label} title={action.label} className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
      <div className="mt-0.5 space-y-px">{children}</div>
    </div>
  );
}

function Pane({ title, hint, action, children }: { title: string; hint: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b px-6 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">{hint}</p>
        </div>
        {action}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
    </div>
  );
}
