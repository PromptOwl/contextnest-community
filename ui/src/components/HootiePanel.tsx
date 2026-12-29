/**
 * Hootie in the nest — the assistant side panel on every page.
 *
 * A slim tab on the right edge opens a slide-over panel beside the page (it
 * pushes the page over on wide screens, overlays it on narrow ones, and can be
 * resized from its left edge). The panel knows where you are: the
 * document you have open, or the nest, and asks about that. Answers stream in
 * and cite documents as chips that open them. The composer keeps real
 * Hootie's conventions — `@` loops a colleague in, `/` switches the nest.
 *
 * Tagging someone in a nest proposes the exchange as a comment on the
 * anchor document, on the confirm card; Confirm posts it and notifies them
 * the way a comment mention does.
 *
 * Always mounted (below the app shell) so the conversation survives closing
 * the panel and moving between pages; it resets only when the nest changes,
 * since the answers were about that nest. The launcher hides when the server
 * has the feature off, and when there is no API key — except for an admin,
 * who gets it with the "what's missing" notice and the way to fix it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "./EmptyState";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUp,
  Loader2,
  KeyRound,
  Database,
  RotateCcw,
  AlertCircle,
  FileText,
  PanelRightClose,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useAuth } from "../auth/AuthContext";
import { reads } from "@/lib/queries";
import {
  chatWithHootie,
  type HootieAnswerOnly,
  type HootieErrorDetail,
  type HootieNode,
  type HootieTurn,
  type HootieCard as HootieCardData,
  type NextStep,
} from "@/lib/api";
import { HootieCard } from "./HootieCard";
import { HomeBriefing, HomeNudges, type StepAbout } from "./HootieBriefing";
import { useSidePanel } from "@/lib/side-panel";
import { MentionTextarea } from "./MentionTextarea";
import { useChatSummary } from "./chat/ChatEntry";
import { nestChat } from "@/lib/chat-harness";
import { HootieAnswerMarkdown } from "./HootieAnswer";
import { preloadDocumentPage, useSourcePrefetch } from "@/lib/source-prefetch";
import type { MentionMember } from "./MarkdownEditor/picker-match";
import hootieIcon from "../assets/hootie.svg";
import { hootieNoKeyCopy } from "../lib/model-key-copy";
import {
  HOOTIE_PANEL_DEFAULT,
  clampPanelWidth,
  pendingLabel,
  withDelta,
  withStatus,
  hootieAccentStyle,
  hootieGreeting,
  pushesContent,
  readPanelWidth,
  savePanelWidth,
  answerReadyLine,
  answerOnlyBanner,
  HOOTIE_OPEN_EVENT,
  draftAfterOpen,
  draftOfOpenEvent,
  starterOfOpenEvent,
  hootieScopeLabel,
} from "@/lib/hootie-panel";

/** Where the page is; the panel derives its scope from it. */
export interface HootieScope {
  nestId: string;
  nestName: string;
  /** The open document, when the page is one. */
  nodeId?: string;
}

interface Message {
  id: number;
  role: "user" | "assistant";
  content: string;
  /** User only: the document a chip or Reassign was about. Shown under the
   *  message; never sent as text (PO-1706). */
  about?: string;
  /** Assistant only: documents the answer cites, in order. */
  cited?: HootieNode[];
  /** Assistant only: still streaming in. */
  pending?: boolean;
  /** Assistant only: what Hootie is doing before the answer (a search). */
  status?: string;
  /** Assistant only: the model call failed; content is the explanation. */
  failed?: boolean;
  /** Assistant only: out of PromptOwl credits, with the links this person may use. */
  credits?: HootieErrorDetail;
  /** Assistant only: answered without tools, and why. */
  answerOnly?: HootieAnswerOnly | null;
  /** Assistant only: answered on PromptOwl's gateway after the own key failed (po-1419). */
  fallbackNote?: string | null;
  /** Assistant only: cards the answer's tools handed over (the plate card). */
  cards?: HootieCardData[];
  /** Assistant only, Home: up to three follow-ups as chips (PO-1654). */
  next?: NextStep[];
}

interface NestOption {
  id: string;
  name: string;
}

export interface HootiePanelProps {
  /** What the page is showing; null on pages without a nest (the dashboard). */
  page: HootieScope | null;
  /** Open a document in the app. Hootie's citation chips route through this. */
  onOpenNode: (nestId: string, nodeId: string) => void;
  /** Where the admin turns the key on; shown only to admins. */
  onOpenSettings?: () => void;
  /** Drawn in place (the Hootie row in Chat) instead of as the side panel. */
  inline?: boolean;
  /** The side panel's way to the chat beside it, when there is one. */
  onOpenChat?: () => void;
  /** With no nest on the page or picked, ask across every nest the person
   *  can read (Home) instead of asking them to pick one. */
  home?: boolean;
  /** Home, beside one view's app (the app-with-Hootie link): every message
   *  is about that view (`ref.action: "app"`), and there is no briefing. */
  subject?: { nestId: string; nodeId: string; title: string } | null;
}

const MAX_TURNS_SENT = 20;

export function HootiePanel({ page, onOpenNode, onOpenSettings, inline = false, onOpenChat, home = false, subject = null }: HootiePanelProps) {
  const { hootieEnabled, hootieBrand, runnerKeyConfigured, modelKeyReason, isAdmin } = useAuth();
  const name = hootieBrand.name;
  const logo = hootieBrand.logo_url || hootieIcon;
  const accent = hootieAccentStyle(hootieBrand.accent_color);
  // One side panel at a time: opening the chat closes Hootie and the other
  // way round (lib/side-panel.ts, PO-1200).
  const [panelOpen, setOpen] = useSidePanel("hootie");
  // The way to chat shows only where this nest's chat would open (as HeaderChat).
  const chatSummary = useChatSummary();
  const chatHere = !!page && !!nestChat(chatSummary.data, page.nestId);
  const open = inline || panelOpen;
  const [width, setWidth] = useState<number>(() => readPanelWidth());
  const [viewport, setViewport] = useState<number>(() =>
    typeof window === "undefined" ? 1440 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Opened from elsewhere in the app (the welcome screen's Hootie tile).
  // Drawn in place: the side-panel copy (same state) closes, so only one shows.
  useEffect(() => {
    if (inline) setOpen(false);
  }, [inline, setOpen]);
  const push = !inline && open && pushesContent(viewport);
  // On wide screens the open panel sits beside the page instead of over it:
  // the app shell pads its right side by --hootie-inset (App.tsx).
  useEffect(() => {
    if (inline) return;
    const root = document.documentElement;
    if (push) root.style.setProperty("--hootie-inset", `${width}px`);
    else root.style.removeProperty("--hootie-inset");
    return () => {
      root.style.removeProperty("--hootie-inset");
    };
  }, [push, width, inline]);

  // Drag the left edge to resize; the width is remembered per browser.
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) =>
      setWidth(clampPanelWidth(window.innerWidth - ev.clientX, window.innerWidth));
    const up = (ev: PointerEvent) => {
      el.releasePointerCapture(ev.pointerId);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      setWidth((w) => {
        savePanelWidth(w);
        return w;
      });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  const nudgeWidth = (delta: number) =>
    setWidth((w) => {
      const next = clampPanelWidth(w + delta, window.innerWidth);
      savePanelWidth(next);
      return next;
    });
  // A nest picked with `/` overrides the page until the page moves to a
  // different nest — then the page wins again, so following the person
  // around the app is the default and the override is the exception.
  const [override, setOverride] = useState<NestOption | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  // Home's briefing (PO-1654): did Hootie speak first, and what it named.
  const [briefed, setBriefed] = useState<{ on: boolean | null; known: Set<string> }>({ on: null, known: new Set() });
  const [draft, setDraft] = useState("");
  // A Memory starter picked in Setup › Memory: sent once, with the next message.
  const starterRef = useRef<string | null>(null);
  // Opened from elsewhere (the welcome screen's tile, the empty Apps row);
  // a question in the event goes into the box, unsent (PO-1615).
  useEffect(() => {
    if (inline) return;
    const onOpen = (e: Event) => {
      setOpen(true);
      const q = draftOfOpenEvent(e);
      if (q) setDraft((cur) => draftAfterOpen(cur, q));
      starterRef.current = starterOfOpenEvent(e);
    };
    window.addEventListener(HOOTIE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(HOOTIE_OPEN_EVENT, onOpen);
  }, [inline, setOpen]);
  const [busy, setBusy] = useState(false);
  /** What the polite live region says: status lines and the final line only
   *  — never the streamed answer (AC-H1-09). */
  const [liveLine, setLiveLine] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const nextId = useRef(1);

  const scope: HootieScope | null = override
    ? { nestId: override.id, nestName: override.name }
    : page;
  const scopeNestId = scope?.nestId ?? null;
  /** Across every nest the person can read: Home, no nest picked. */
  const across = !scope && home;

  // The conversation is about one nest. When that changes, so does the
  // subject — start over rather than carry answers about somewhere else.
  const prevNest = useRef<string | null>(scopeNestId);
  useEffect(() => {
    if (prevNest.current !== scopeNestId) {
      prevNest.current = scopeNestId;
      abortRef.current?.abort();
      setMessages([]);
      setBusy(false);
    }
  }, [scopeNestId]);
  useEffect(() => {
    if (override && page && page.nestId !== override.id) setOverride(null);
    // Only the page moving matters; a fresh override is set with the page it
    // was chosen on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.nestId]);

  // The nests you can ask about, for `/`; loaded once the panel is open.
  const { data: nestList } = useQuery({ ...reads.nestList(), enabled: open });
  const nests: NestOption[] = useMemo(
    () =>
      ((nestList as any)?.nests ?? []).map((n: any) => ({
        id: n.id as string,
        name: (n.name as string) || n.id,
      })),
    [nestList],
  );

  // The nest's people for `@`. Read tier, same roster the comment box uses;
  // empty for someone not on it, and then the box is just a textarea.
  const { data: roster } = useQuery({
    ...reads.mentionable(scopeNestId ?? ""),
    enabled: open && !!scopeNestId,
    retry: false,
  });
  // On Home (no nest): the people this person can mention across their
  // nests, and a tag becomes part of what Hootie proposes (FU-2).
  const { data: everyone } = useQuery({ ...reads.homePeople(), enabled: open && across, retry: false });
  const members: MentionMember[] = useMemo(
    () => ((across ? everyone?.people : roster?.people) ?? []).filter((p) => !!p.email),
    [across, everyone, roster],
  );

  // The open document's title for the header. The node read is cached by
  // the page that is showing it, so this is free on the document page.
  const { data: nodeData } = useQuery({
    ...reads.node(page?.nestId ?? "", page?.nodeId ?? ""),
    enabled: open && !!page?.nestId && !!page?.nodeId && !override,
  });
  const nodeTitle: string | null =
    (nodeData as any)?.node?.frontmatter?.title ??
    (nodeData as any)?.node?.title ??
    null;

  useEffect(() => {
    if (!open) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, scopeNestId]);

  // `/` at the start of the draft is the nest switcher.
  const slash = draft.startsWith("/") ? draft.slice(1).trim().toLowerCase() : null;
  const slashMatches = useMemo(
    () =>
      slash === null
        ? []
        : nests.filter((n) => !slash || n.name.toLowerCase().includes(slash)).slice(0, 8),
    [slash, nests],
  );
  const [slashIndex, setSlashIndex] = useState(0);
  useEffect(() => setSlashIndex(0), [slash]);

  const pickNest = (n: NestOption) => {
    setOverride(page && page.nestId === n.id ? null : n);
    setDraft("");
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  // `text` sends a suggestion chip as-is; otherwise the draft goes.
  const send = useCallback(async (text?: string, about?: StepAbout) => {
    const message = (text ?? draft).trim();
    if (!message || busy || (!scope && !across)) return;
    const nestId = scope?.nestId ?? null;
    const nodeId = override ? null : (page?.nodeId ?? null);
    const history: HootieTurn[] = messages
      .filter((m) => !m.failed && !m.pending)
      .slice(-MAX_TURNS_SENT)
      .map((m) => ({ role: m.role, content: m.content }));

    const userId = nextId.current++;
    const answerId = nextId.current++;
    setMessages((prev) => [
      ...prev,
      { id: userId, role: "user", content: message, ...(about ? { about: about.title } : {}) },
      { id: answerId, role: "assistant", content: "", pending: true },
    ]);
    setDraft("");
    setBusy(true);
    const patch = (p: Partial<Message>) =>
      setMessages((prev) => prev.map((m) => (m.id === answerId ? { ...m, ...p } : m)));

    // A step's document, else the app this panel sits beside.
    const ref = about?.ref ?? (subject ? { action: "app" as const, nest_id: subject.nestId, node_id: subject.nodeId } : undefined);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const memoryStarter = nestId ? starterRef.current : null;
    starterRef.current = null;
    try {
      await chatWithHootie(
        nestId,
        { message, node_id: nodeId, history, ...(ref && !nestId ? { ref } : {}), ...(memoryStarter ? { memory_starter: memoryStarter } : {}) },
        {
          delta: (text) =>
            setMessages((prev) =>
              prev.map((m) => (m.id === answerId ? withDelta(m, text) : m)),
            ),
          card: (card) =>
            setMessages((prev) =>
              prev.map((m) => (m.id === answerId ? { ...m, cards: [...(m.cards ?? []), card] } : m)),
            ),
          status: (s) => {
            setLiveLine(s.text);
            setMessages((prev) =>
              prev.map((m) => (m.id === answerId ? withStatus(m, s.text) : m)),
            );
          },
          done: (d) => {
            setLiveLine(answerReadyLine({ actions: 0, proposals: 0, answerOnly: d.answer_only === "tools_refused" }));
            patch({
              content: d.answer,
              cited: d.cited,
              answerOnly: d.answer_only ?? null,
              fallbackNote: d.model_fallback?.note ?? null,
              next: d.next,
              pending: false,
              status: undefined,
            });
            // PO-1657: what shaped it, drawn by the card renderer, closed.
            if (d.shaped) setMessages((prev) => prev.map((m) => (m.id === answerId ? { ...m, cards: [...(m.cards ?? []), d.shaped!] } : m)));
          },
          error: (text, detail) => patch({ content: text, failed: true, pending: false, credits: detail }),
        },
        ctrl.signal,
      );
      // A stream that closed without a done or error event: keep what
      // arrived, but don't leave the bubble spinning.
      setMessages((prev) =>
        prev.map((m) => (m.id === answerId && m.pending ? { ...m, pending: false } : m)),
      );
    } catch (e: any) {
      if (ctrl.signal.aborted) {
        setMessages((prev) => prev.filter((m) => m.id !== answerId && m.id !== userId));
      } else {
        patch({
          content: e?.message || `${name} couldn't answer that.`,
          failed: true,
          pending: false,
        });
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setBusy(false);
    }
  }, [draft, busy, scope, across, override, page, messages, name, subject]);

  // On without a key, the panel says why (NoKeyNotice): an admin gets the way
  // to the setting, everyone else a line saying who can fix it (#773 W-3).
  if (!hootieEnabled) return null;

  const scopeLabel = subject ? `About ${subject.title}` : hootieScopeLabel({
    nestName: scope?.nestName ?? null,
    documentTitle: !override && page?.nodeId ? (nodeTitle ?? null) : undefined,
    across,
  });

  return (
    <>
      {/* Panel: slides in from the right edge; resizable from its left edge. */}
      {open && (
        <aside
          role="complementary"
          aria-label={name}
          data-testid="hootie-panel"
          data-pushes={push ? "true" : "false"}
          style={{ width: !inline && pushesContent(viewport) ? width : undefined }}
          className={cn(
            inline
              ? "flex h-full min-h-0 flex-col bg-background"
              : "fixed inset-y-0 right-0 z-40 flex max-w-full flex-col border-l bg-background shadow-2xl animate-in slide-in-from-right duration-200",
            !inline && !pushesContent(viewport) && "w-full sm:w-[420px]",
          )}
        >
          {!inline && pushesContent(viewport) && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={`Resize ${name}`}
              aria-valuenow={width}
              tabIndex={0}
              data-testid="hootie-resize"
              onPointerDown={startResize}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  nudgeWidth(24);
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  nudgeWidth(-24);
                }
              }}
              onDoubleClick={() => {
                setWidth(HOOTIE_PANEL_DEFAULT);
                savePanelWidth(HOOTIE_PANEL_DEFAULT);
              }}
              className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-primary/20 focus:bg-primary/30 focus:outline-none"
            />
          )}
          <header
            style={accent ?? undefined}
            className={cn(
              "flex items-center gap-3 px-4 py-3",
              !accent && "bg-primary text-primary-foreground",
            )}
          >
            <span className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-background">
              <img src={logo} alt="" referrerPolicy="no-referrer" className="h-6 w-6 object-contain" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold leading-tight" data-testid="hootie-name">
                {name}
              </div>
              <div className="truncate text-xs opacity-75" title={scopeLabel}>
                {scopeLabel}
              </div>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setMessages([]);
                }}
                aria-label="New conversation"
                title="New conversation"
                className="rounded-md p-1.5 opacity-75 hover:bg-black/10 hover:opacity-100"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
            {!inline && onOpenChat && chatHere && (
              <button type="button" onClick={onOpenChat} data-testid="hootie-to-chat" className="rounded-md px-2 py-1 text-xs opacity-90 hover:bg-black/10">
                Chat
              </button>
            )}
            {!inline && <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={`Close ${name}`}
              title="Close panel (Esc)"
              data-testid="hootie-close"
              className="rounded-md p-1.5 opacity-75 hover:bg-black/10 hover:opacity-100"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>}
          </header>

          {!runnerKeyConfigured ? (
            <NoKeyNotice name={name} isAdmin={isAdmin} reason={modelKeyReason} onOpenSettings={onOpenSettings} />
          ) : !scope && !across ? (
            <PickNest name={name} nests={nests} onPick={pickNest} />
          ) : (
            <>
              <HootieLiveRegion line={liveLine} />
              {/* The feed is deliberately not a live region: a screen reader
                  hears status lines and "Answer ready", not every token. */}
              <div ref={listRef} className="flex-1 overflow-y-auto bg-muted/30 px-4 py-4">
                {/* Home: Hootie speaks first (PO-1654); until it has, or when
                    the person turned it off, the usual welcome. */}
                {home && !scope && !subject && (
                  <div className={cn(briefed.on && "mb-4")}>
                    <HomeBriefing name={name} logo={logo} onAsk={(q, about) => void send(q, about)} onOpenNode={onOpenNode} onState={setBriefed} />
                  </div>
                )}
                {messages.length === 0 && !(home && !scope && !subject && briefed.on !== false) && (
                  <Welcome
                    name={name}
                    logo={logo}
                    greeting={hootieGreeting(hootieBrand)}
                    onDocument={!override && !!page?.nodeId}
                    across={across && !subject}
                    subject={
                      subject
                        ? subject.title
                        : !scope
                        ? "your nests"
                        : !override && page?.nodeId
                          ? nodeTitle ?? "this document"
                          : scope.nestName
                    }
                    onAsk={(q) => void send(q)}
                  />
                )}
                <ul className="space-y-4">
                  {messages.map((m) => (
                    <li key={m.id} data-testid={`hootie-${m.role}`}>
                      {m.role === "user" ? (
                        <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground shadow-sm">
                          {m.content}
                          {m.about && (
                            <span className="mt-0.5 block truncate text-[11px] opacity-80" data-testid="hootie-user-about">
                              {m.about}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-start gap-2">
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border bg-background shadow-sm">
                            <img src={logo} alt="" referrerPolicy="no-referrer" className="h-[18px] w-[18px] object-contain" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <AnswerBubble
                              name={name}
                              message={m}
                              nestId={scope?.nestId ?? ""}
                              onOpenNode={onOpenNode}
                              onAsk={busy ? undefined : (q, about) => void send(q, about)}
                            />
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {home && !scope && !subject && briefed.on && <HomeNudges known={briefed.known} onOpenNode={onOpenNode} />}
              </div>

              <div className="border-t bg-background px-3 pb-2.5 pt-3">
                <div className="relative rounded-xl border bg-background shadow-sm transition focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/15">
                  {slash !== null && slashMatches.length > 0 && (
                    <ul
                      role="listbox"
                      data-testid="hootie-nest-picker"
                      className="absolute bottom-full left-0 right-0 z-50 mb-1 max-h-56 overflow-auto rounded-md border bg-popover py-1 text-popover-foreground shadow-md"
                    >
                      {slashMatches.map((n, i) => (
                        <li key={n.id}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={i === slashIndex}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              pickNest(n);
                            }}
                            onMouseEnter={() => setSlashIndex(i)}
                            className={cn(
                              "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm",
                              i === slashIndex ? "bg-accent text-accent-foreground" : "",
                            )}
                          >
                            <Database className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate">{n.name}</span>
                            {n.id === scope?.nestId && (
                              <span className="ml-auto text-xs text-muted-foreground">current</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <MentionTextarea
                    ref={inputRef}
                    value={draft}
                    onValueChange={setDraft}
                    members={members}
                    rows={2}
                    placeholder={`Ask ${name} anything…`}
                    data-testid="hootie-input"
                    className="block w-full resize-none rounded-xl border-0 bg-transparent px-3.5 py-2.5 pr-12 text-sm placeholder:text-muted-foreground/70 focus:outline-none"
                    onKeyDown={(e) => {
                      if (slash !== null && slashMatches.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setSlashIndex((i) => (i + 1) % slashMatches.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setSlashIndex((i) => (i <= 0 ? slashMatches.length - 1 : i - 1));
                          return;
                        }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          pickNest(slashMatches[slashIndex] ?? slashMatches[0]);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setDraft("");
                          return;
                        }
                      }
                      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        // A "/" draft is a nest search, never a question —
                        // with nothing matched, Enter does nothing (the send
                        // button is disabled for the same reason).
                        if (slash === null) void send();
                      }
                      if (e.key === "Escape" && !inline) setOpen(false);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void send()}
                    disabled={busy || !draft.trim() || slash !== null}
                    aria-label="Send"
                    className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition hover:opacity-90 disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none"
                  >
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-2 text-center text-[11px] text-muted-foreground">
                  <kbd className="rounded border bg-muted px-1 font-sans">@</kbd> tag a colleague ·{" "}
                  <kbd className="rounded border bg-muted px-1 font-sans">/</kbd> switch nest · answers
                  use only what you can read
                </p>
              </div>
            </>
          )}
        </aside>
      )}
    </>
  );
}

function NoKeyNotice({
  name,
  isAdmin,
  reason,
  onOpenSettings,
}: {
  name: string;
  isAdmin: boolean;
  /** The server's sentence (PO-1633), the same one Settings and agent runs use. */
  reason: string | null;
  onOpenSettings?: () => void;
}) {
  const copy = hootieNoKeyCopy(name, isAdmin, reason);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-muted/30 px-6 text-center text-sm">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-amber-500/10 ring-8 ring-amber-500/5">
        <KeyRound className="h-6 w-6 text-amber-600 dark:text-amber-400" />
      </span>
      {copy.title && <p className="text-base font-semibold">{copy.title}</p>}
      <p className="text-muted-foreground" data-testid="hootie-no-key-reason">{copy.body}</p>
      {copy.showSettings && onOpenSettings && (
        <Button size="sm" variant="outline" onClick={onOpenSettings} data-testid="hootie-open-settings">
          {copy.settingsLabel}
        </Button>
      )}
    </div>
  );
}

function PickNest({
  name,
  nests,
  onPick,
}: {
  name: string;
  nests: NestOption[];
  onPick: (n: NestOption) => void;
}) {
  // po-1590: filter the list as you type; Enter picks the first match.
  const [q, setQ] = useState("");
  const shown = nests.filter((n) => n.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4 text-sm">
      <p className="mb-3 text-muted-foreground">
        {name} answers about one nest at a time. Which one?
      </p>
      {nests.length > 1 && (
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && shown[0]) onPick(shown[0]);
          }}
          placeholder="Find a nest"
          aria-label="Find a nest"
          autoFocus
          data-testid="hootie-nest-search"
          className="mb-2 h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm placeholder:text-muted-foreground"
        />
      )}
      {nests.length > 0 && shown.length === 0 && <p className="px-2 py-1.5 text-muted-foreground">No nest matches.</p>}
      {nests.length === 0 ? (
        // PO-1853 EX-8: Hootie's first open with no nest says what to do first.
        <EmptyState
          compact
          title="You have no nest yet."
          hint={`${name} answers from a nest's documents. Make a nest from the Nests page, or ask someone to add you to theirs.`}
          steps={[{ label: "Go to Nests", href: "/app/nests" }]}
          testId="hootie-no-nests"
        />
      ) : (
        <ul className="space-y-1" data-testid="hootie-nest-list">
          {shown.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => onPick(n)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent"
              >
                <Database className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{n.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Empty-conversation greeting with a few starter questions for the scope. */
function Welcome({
  name,
  logo,
  greeting,
  onDocument,
  across = false,
  subject,
  onAsk,
}: {
  name: string;
  logo: string;
  greeting: string;
  onDocument: boolean;
  /** Home: across every nest the person can read. */
  across?: boolean;
  subject: string;
  onAsk: (question: string) => void;
}) {
  const starters = onDocument
    ? ["Summarize this document", "What are the key points here?", "What's unclear or missing?"]
    : across
      ? ["What's on my plate?", "What's waiting on my decision?", "What changed in my nests this week?"]
      : ["What's in this nest?", "Summarize the main topics", "Where should I start?"];
  return (
    <div className="flex flex-col items-center px-2 pt-6 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 ring-8 ring-primary/5">
        <img src={logo} alt="" referrerPolicy="no-referrer" className="h-10 w-10 object-contain" />
      </span>
      <h2 className="mt-4 text-base font-semibold" data-testid="hootie-greeting" aria-label={`${greeting} (${name})`}>
        {greeting}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Ask me anything about <span className="font-medium text-foreground">{subject}</span>.
      </p>
      <div className="mt-5 flex w-full flex-col gap-2" data-testid="hootie-starters">
        {starters.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => onAsk(q)}
            className="flex items-center gap-2 rounded-xl border bg-background px-3 py-2 text-left text-sm shadow-sm transition hover:border-primary/40 hover:bg-accent"
          >
            {onDocument ? (
              <FileText className="h-3.5 w-3.5 shrink-0 text-primary" />
            ) : (
              <Database className="h-3.5 w-3.5 shrink-0 text-primary" />
            )}
            {q}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * An answer with its citations. `[[X]]` in the text becomes a chip for a
 * cited node; a wiki link the server didn't resolve becomes plain text
 * without its brackets. Images and other links never render as such — see
 * HootieAnswer.tsx: nothing in an answer is fetched or clickable unless the
 * server cited it.
 */
/** The panel's one live region (AC-H1-09): polite, off-screen, one line at
 *  a time — status lines and the final "Answer ready" line. */
export function HootieLiveRegion({ line }: { line: string }) {
  return (
    <div role="status" aria-live="polite" className="sr-only" data-testid="hootie-live">
      {line}
    </div>
  );
}

/** A chip's document: its reference, and its title from what the answer cited. */
const stepAbout = (s: NextStep, cited: HootieNode[] = []): StepAbout | undefined =>
  s.ref && { ref: s.ref, title: cited.find((n) => n.id === s.ref!.node_id && n.nest_id === s.ref!.nest_id)?.title ?? "" };

export function AnswerBubble({
  name,
  message,
  nestId,
  onOpenNode,
  onAsk,
}: {
  name: string;
  message: Message;
  nestId: string;
  onOpenNode: (nestId: string, nodeId: string) => void;
  /** Sends a next-step chip as the person's next message, with the id of
   *  the document it is about. */
  onAsk?: (text: string, about?: StepAbout) => void;
}) {
  // A row a card already shows needs no second chip under the answer.
  const inCards = new Set((message.cards ?? []).flatMap((c) => (c.kind === "plate" ? [...c.assigned.map((r) => `${r.nest_id}:${r.node_id}`), ...c.decisions.map((d) => `${d.nest_id}:${d.document_id}`)] : c.kind === "view" ? [`${c.nest_id}:${c.node_id}`] : [])));
  const cited = (message.cited ?? []).filter((n) => !inCards.has(`${n.nest_id}:${n.id}`));
  const prefetch = useSourcePrefetch();
  // An answer with sources: the document page's code loads in the background,
  // so opening one doesn't wait for it (PO-1662).
  const hasSources = !message.pending && cited.length > 0;
  useEffect(() => {
    if (hasSources) void preloadDocumentPage();
  }, [hasSources]);
  if (message.failed && message.credits) {
    // Out of credits is not a fault (PO-1865): calm, with the way out for admins.
    const c = message.credits;
    return (
      <div
        className="flex flex-col gap-2 rounded-2xl rounded-tl-md border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-200"
        data-testid="hootie-out-of-credits"
      >
        <div className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{message.content}</span>
        </div>
        {(c.top_up_url || c.auto_top_up_url) && (
          <div className="flex flex-wrap gap-2 pl-6">
            {c.top_up_url && (
              <Button size="sm" asChild>
                <a href={c.top_up_url} target="_blank" rel="noreferrer" data-testid="hootie-top-up">
                  Top up
                </a>
              </Button>
            )}
            {c.auto_top_up_url && (
              <Button size="sm" variant="outline" asChild>
                <a href={c.auto_top_up_url} target="_blank" rel="noreferrer" data-testid="hootie-auto-top-up">
                  Turn on auto top-up
                </a>
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }
  if (message.failed) {
    return (
      <div className="flex items-start gap-2 rounded-2xl rounded-tl-md border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{message.content}</span>
      </div>
    );
  }
  return (
    <div>
      {message.answerOnly === "tools_refused" && (
        <div
          className="mb-1.5 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
          data-testid="hootie-answer-only"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{answerOnlyBanner(name)}</span>
        </div>
      )}
      <div className="rounded-2xl rounded-tl-md border bg-background px-3.5 py-2.5 text-sm shadow-sm">
        {message.pending && !message.content ? (
          <span className="inline-flex items-center gap-2 text-muted-foreground" aria-label={message.status ?? `${name} is thinking`}>
            <span className="flex gap-1">
              {[0, 150, 300].map((d) => (
                <span
                  key={d}
                  className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60"
                  style={{ animationDelay: `${d}ms` }}
                />
              ))}
            </span>
            <span className="text-xs" data-testid="hootie-status">
              {pendingLabel(message)}
            </span>
          </span>
        ) : (
          <div className="prose prose-sm dark:prose-invert max-w-none [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
            <HootieAnswerMarkdown
              content={message.content}
              cited={message.cited}
              nestId={nestId}
              onOpenNode={onOpenNode}
            />
          </div>
        )}
      </div>
      {message.cards?.filter((c) => c.kind !== "shaped").map((card, i) => <HootieCard key={i} card={card} />)}
      {cited.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="hootie-cited">
          {cited.map((n) => (
            <button
              key={`${n.nest_id ?? ""}:${n.id}`}
              type="button"
              onClick={() => onOpenNode(n.nest_id ?? nestId, n.id)}
              onPointerEnter={() => prefetch.warm(n.nest_id ?? nestId)}
              onFocus={() => prefetch.warm(n.nest_id ?? nestId)}
              onPointerDown={() => prefetch.press(n.nest_id ?? nestId, n.id)}
              className="inline-flex max-w-full items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground"
              title={n.nest_name ? `${n.title} · ${n.nest_name}` : n.id}
            >
              <FileText className="h-3 w-3 shrink-0" />
              <span className="truncate">{n.title}</span>
              {/* Across nests, each source says which nest it is from. */}
              {n.nest_name && <span className="shrink-0 text-muted-foreground/70">· {n.nest_name}</span>}
            </button>
          ))}
        </div>
      )}
      {onAsk && message.next && message.next.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="hootie-next">
          {message.next.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => onAsk(s.ask, stepAbout(s, message.cited))}
              className="rounded-full border border-primary/25 bg-background px-2.5 py-0.5 text-xs text-primary hover:bg-primary/5"
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      {/* PO-1657: what shaped it — last, one quiet line until clicked. */}
      {message.cards?.filter((c) => c.kind === "shaped").map((card, i) => <HootieCard key={`shaped-${i}`} card={card} />)}
      {/* po-1419: quiet, not an error: the answer is good, it came another way. */}
      {message.fallbackNote && (
        <p className="mt-1 text-[11px] text-muted-foreground" data-testid="hootie-fallback-note">
          {message.fallbackNote}
        </p>
      )}
    </div>
  );
}

