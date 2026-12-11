/**
 * The nest agent in a channel (epic cold-start-in-channels).
 *
 * Story 1 (PO-1549): `OpenerCard`, a new channel's first message. It lists
 * what the server named for THIS reader (only documents every member can
 * read), what is open about each, and up to two questions. A question goes
 * into the composer, unsent, so the person can change it (EX-2). It says it
 * will suggest things only while the channel's watch is active (EX-8).
 *
 * Story 2 (PO-1550): `AgentLine`, the header button that always says who is
 * listening, by name, in words (EX-1, EX-6, EX-7, EX-11); `AgentPanel`, its
 * name, what it does, who pays, turn off / on (EX-2, EX-3, EX-14, EX-15);
 * `AgentOffNotice`, who turned it off and when (EX-2); `AgentReadsNotice`,
 * told once before you write that an agent reads the channel (EX-8).
 *
 * Story 3 (PO-1551): `SuggestionCard`, the nest agent's card for a draft it
 * filed: Approve / Edit first / Not worth saving, an edit as minus and plus
 * lines, who approved, Retry when the save failed. All text is plain text
 * (EX-14); the buttons wrap on a phone (EX-21).
 *
 * Story 4 (PO-1552): "Approve always here" on the card (only for a person who
 * may approve, EX-7), explained before it is on; a card it saved says so and
 * offers Undo (EX-1, EX-9); Undo after someone changed it shows what would be
 * lost and asks again (EX-10); `ApproveAlwaysRow` in the agent's panel shows
 * it and turns it off (EX-11); `ApproveAlwaysList` in nest settings (EX-14).
 */
import { useEffect, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  getApproveAlways,
  getChannelWatch,
  getNode,
  renameNestAgent,
  setApproveAlways,
  setChannelWatchEnabled,
  type ApproveAlwaysView,
  type ChannelOpener,
  type ChannelOpenerDoc,
  type ChannelSuggestion,
  type ChannelSummary,
  type ChannelWatchState,
  type ChannelTurnChecks,
} from "../../lib/api";
import { keys } from "../../lib/queries";
import { channelLabel } from "../../lib/channels";
import { useChannelNav } from "./channel-nav";

const COUNT = ["No documents", "One document", "Two documents", "Three documents"];

function docState(d: ChannelOpenerDoc): string {
  if (d.status === "in_review") return "in review";
  return d.owner ? `approved, owner ${d.owner}` : "no owner named";
}

/** The three ways to start an empty channel (EX-3): each goes into the composer. */
export const EMPTY_STARTS: Array<{ label: string; text: string }> = [
  { label: "Start from a document", text: "[[" },
  { label: "Share a link", text: "https://" },
  { label: "Ask a question", text: "What do we already know about " },
];

export function OpenerCard({ opener, messageId }: { opener: ChannelOpener; messageId: string }) {
  const nav = useChannelNav();
  const [retrying, setRetrying] = useState(false);
  const ask = (text: string) => nav?.ask?.(text);
  const n = opener.docs.length;

  return (
    <div className="mt-1 max-w-[40rem] rounded-lg border bg-background p-4 text-sm leading-6" data-testid="channel-opener">
      {opener.state === "error" ? (
        <>
          <p className="font-medium">I could not look through {opener.nest} just now.</p>
          <p className="text-muted-foreground">The channel works as usual. Try again to see what {opener.nest} already knows about {channelLabel({ name: opener.channel, private: opener.private })}.</p>
          {nav?.retryOpener && (
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void nav.retryOpener!(messageId).finally(() => setRetrying(false));
              }}
              data-testid="opener-retry"
            >
              {retrying ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
              Try again
            </Button>
          )}
        </>
      ) : n === 0 ? (
        <>
          <p className="font-medium">Nothing in {opener.nest} matches {channelLabel({ name: opener.channel, private: opener.private })} yet.</p>
          <p className="text-muted-foreground">Start from a document, a link or a question.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {EMPTY_STARTS.map((s) => (
              <Button key={s.label} variant="outline" size="sm" onClick={() => ask(s.text)} data-testid="opener-start">
                {s.label}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="font-medium">This channel starts with what {opener.nest} already knows</p>
          <p className="mt-1">
            {COUNT[n] ?? `${n} documents`} {n === 1 ? "looks" : "look"} related to {opener.channel}:
          </p>
          <ul className="mt-1 list-disc pl-5" data-testid="opener-docs">
            {opener.docs.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="text-primary underline underline-offset-2 hover:no-underline"
                  onClick={() => nav?.openNode(d.id)}
                  data-testid="opener-doc"
                >
                  {d.title}
                </button>
                <span>, {docState(d)}</span>
              </li>
            ))}
          </ul>
          {opener.questions.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {opener.questions.map((q) => (
                <Button key={q.text} variant="outline" size="sm" onClick={() => ask(q.text)} data-testid="opener-question">
                  {q.text}
                </Button>
              ))}
            </div>
          )}
        </>
      )}
      {/* Every state, the same as the server's text (EX-8: only while the watch is active). */}
      {opener.listening && (
        <p className="mt-2" data-testid="opener-listening">
          When you settle something worth keeping, I will suggest it here. I save nothing until one of you approves.
        </p>
      )}
    </div>
  );
}

// ─── Story 2 (PO-1550): you can always see that an agent is listening ────

export type AgentLineState = "listening" | "off" | "cannot_run";

/** What the header says, in words (never only a color, EX-1, EX-11). */
export function agentLineText(name: string, state: AgentLineState): string {
  if (state === "listening") return `${name} is listening`;
  if (state === "cannot_run") return `${name} cannot run`;
  return `${name} is off`;
}

/** The header's state from the server's answer; null = no line (direct messages, EX-9). */
export function agentLineState(s: ChannelWatchState): { name: string; state: AgentLineState } {
  return { name: s.watch?.agent.name ?? s.agent_name, state: s.watch?.state ?? "off" };
}

/** "9:30", the reader's clock. */
export function clockTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The header line as a button: dot + words, read out by a screen reader (EX-11). */
export function AgentLine({ name, state, onOpen }: { name: string; state: AgentLineState; onOpen: () => void }) {
  const text = agentLineText(name, state);
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-8 max-w-[14rem] shrink-0 gap-2 px-2.5 text-xs sm:text-sm"
      onClick={onOpen}
      aria-label={`${text}. Open the agent's settings for this channel.`}
      data-testid="agent-line"
      data-state={state}
    >
      <span
        aria-hidden
        className={cn("h-2 w-2 shrink-0 rounded-full", state === "listening" ? "bg-green-600" : state === "cannot_run" ? "bg-amber-500" : "bg-muted-foreground/60")}
      />
      <span className="truncate">{text}</span>
    </Button>
  );
}

/** Under the header while it is off: who turned it off and when (EX-2, mock 5). */
export function AgentOffNotice({ name, channel, offBy, offAt }: { name: string; channel: string; offBy: string | null; offAt: string | null }) {
  return (
    <p className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground" role="status" data-testid="agent-off-notice">
      {name} is off in {channel}.{offBy ? ` ${offBy} turned it off${offAt ? ` at ${clockTime(offAt)}` : ""}.` : ""} It is not reading this channel.
    </p>
  );
}

/** Story 5 (PO-1553, EX-5): checks paused for the day, and when they start again. */
export function checksPausedText(name: string, perDay: number, resetsAt: string): string {
  return `${name} has used today's ${perDay} checks in this nest, so it is not checking as you talk. It starts again at ${clockTime(resetsAt)}. Asking it to remember still works.`;
}

export function AgentChecksPausedNotice({ name, perDay, resetsAt }: { name: string; perDay: number; resetsAt: string }) {
  return (
    <p className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground" role="status" data-testid="agent-checks-paused">
      {checksPausedText(name, perDay, resetsAt)}
    </p>
  );
}

/** Story 5: the panel's line about the cheap check, counts only (cost for owners and admins). */
export function checksLine(c: ChannelTurnChecks | undefined): string | null {
  if (!c?.on) return null;
  const t = c.today;
  const cost = c.cost_usd_today !== null ? ` About $${c.cost_usd_today.toFixed(2)} today.` : "";
  return `Checks every ${c.every} messages. Today here: ${t.checks} ${t.checks === 1 ? "check" : "checks"}, ${t.yes} said yes, ${t.proposals} ${t.proposals === 1 ? "suggestion" : "suggestions"}.${cost}`;
}

/** Told once, before writing, that an agent reads this channel (EX-8). */
export function AgentReadsNotice({ name, channel, onDismiss }: { name: string; channel: string; onDismiss: () => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 text-sm" role="note" data-testid="agent-reads-notice">
      <span className="min-w-0 flex-1">
        {name} reads messages in {channel}. It suggests documents here and saves nothing without a person. Anyone here can turn it off from the header.
      </span>
      <Button size="sm" variant="outline" onClick={onDismiss}>
        Got it
      </Button>
    </div>
  );
}

const seenKey = (nestId: string, channel: string, me: string | null) => `cnst.agent-notice.${me ?? ""}.${nestId}.${channel}`;

function seenNotice(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** The panel (mock "name"): name, what it does, last check, who pays, turn off / on. */
export function AgentPanel({
  channel,
  state,
  open,
  onOpenChange,
  onRename,
  onSetEnabled,
  approveAlways,
  onSetApproveAlways,
}: {
  channel: string;
  state: ChannelWatchState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRename: (name: string) => Promise<void>;
  onSetEnabled: (enabled: boolean) => Promise<void>;
  /** Story 4 (PO-1552): Approve always in this channel, when the server answers. */
  approveAlways?: ApproveAlwaysView | null;
  onSetApproveAlways?: (enabled: boolean) => Promise<void>;
}) {
  const { name } = agentLineState(state);
  const w = state.watch;
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // However it opens (header line or dialog), it starts from the current name.
  useEffect(() => {
    if (!open) return;
    setDraft(name);
    setError(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error)?.message || "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const lastCheck = w?.last_run ? `Last check ${clockTime(w.last_run.at)}. ${w.last_run.proposals === 1 ? "1 suggestion" : `${w.last_run.proposals} suggestions`}.` : "It has not checked yet.";
  const pays = w?.pays === "promptowl" ? "Runs on PromptOwl credits." : w?.pays === "own" ? "Runs on the nest's model." : "No model key is set up, so it cannot run.";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="agent-panel">
        <DialogHeader>
          <DialogTitle>
            {name} in {channel}
          </DialogTitle>
          <DialogDescription>{agentLineText(name, agentLineState(state).state)}.</DialogDescription>
        </DialogHeader>
        {state.permissions.can_rename && (
          <div className="space-y-1.5">
            <Label htmlFor="agent-name">Name</Label>
            <Input id="agent-name" value={draft} maxLength={40} onChange={(e) => setDraft(e.target.value)} data-testid="agent-name-input" />
            <p className="text-xs text-muted-foreground">Everyone in this nest sees this name. It is always marked as an agent.</p>
          </div>
        )}
        <p className="text-sm">Reads messages here. Suggests documents. Saves nothing without a person.</p>
        {w?.state === "cannot_run" && w.inactive_reason && (
          <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="agent-cannot-run">
            It cannot run: {w.inactive_reason}
          </p>
        )}
        {w?.state === "off" && w.off_by && (
          <p className="text-sm text-muted-foreground">
            {w.off_by} turned it off{w.off_at ? ` at ${clockTime(w.off_at)}` : ""}.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {lastCheck} {pays}
        </p>
        {checksLine(w?.checks) && (
          <p className="text-sm text-muted-foreground" data-testid="agent-checks-line">
            {checksLine(w?.checks)}
          </p>
        )}
        {approveAlways && (
          <ApproveAlwaysRow
            view={approveAlways}
            busy={busy}
            onSet={(on) => void run(async () => {
              await onSetApproveAlways?.(on);
            })}
          />
        )}
        {!state.permissions.can_turn_off && !state.permissions.can_turn_on && !w?.enabled && (
          <p className="text-xs text-muted-foreground">Only the nest's owner or an admin can turn it on.</p>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert" data-testid="agent-panel-error">
            {error}
          </p>
        )}
        <DialogFooter className="flex-wrap gap-2 sm:justify-start">
          {state.permissions.can_rename && (
            <Button disabled={busy || !draft.trim() || draft.trim() === name} onClick={() => void run(() => onRename(draft.trim()))} data-testid="agent-save-name">
              Save name
            </Button>
          )}
          {state.permissions.can_turn_off && (
            <Button variant="outline" disabled={busy} onClick={() => void run(() => onSetEnabled(false))} data-testid="agent-turn-off">
              Turn off here
            </Button>
          )}
          {state.permissions.can_turn_on && (
            <Button variant="outline" disabled={busy} onClick={() => void run(() => onSetEnabled(true))} data-testid="agent-turn-on">
              Turn on here
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Mar 3": a short date in the reader's locale. */
function shortDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Story 4 (PO-1552): Approve always in this channel, in the agent's panel. */
export function ApproveAlwaysRow({ view, busy, onSet }: { view: ApproveAlwaysView; busy: boolean; onSet: (on: boolean) => void }) {
  return (
    <div className="rounded border p-3 text-sm" data-testid="approve-always-row" data-on={view.on ? "true" : "false"}>
      <p className="font-medium">Approve always</p>
      {view.on ? (
        <p className="text-muted-foreground">
          {view.mine ? "On for you" : `On for ${view.holder_name}`} since {shortDate(view.since)}. Ends {shortDate(view.expires_at)}. New documents only; never edits or governed documents.{" "}
          {view.saved_last_hour} of {view.limit_per_hour} saves used this hour.
        </p>
      ) : (
        <p className="text-muted-foreground">Off. Each suggestion waits for a person.{view.refusal && !view.can_turn_on ? ` ${view.refusal}` : ""}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {view.can_turn_off && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onSet(false)} data-testid="approve-always-off">
            Turn off Approve always
          </Button>
        )}
        {view.can_turn_on && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onSet(true)} data-testid="approve-always-on">
            Approve always here
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * The channel's agent, wired: the header line, the panel, the notices. No
 * line in a direct or group message (EX-9), and none where the server has
 * no channel agent (the read answers 404).
 */
export function useChannelAgent(nestId: string, channel: ChannelSummary | null, me: string | null) {
  const qc = useQueryClient();
  const name0 = channel?.name ?? "";
  const dm = !channel || !!channel.conversation;
  const q = useQuery({
    queryKey: keys.channelWatch(nestId, name0),
    queryFn: () => getChannelWatch(nestId, name0),
    enabled: !dm,
    retry: false,
    staleTime: 15_000,
    // No live event for the watch state yet: other people see a change within 15 seconds.
    refetchInterval: 15_000,
  });
  const [open, setOpen] = useState(false);
  const key = seenKey(nestId, name0, me);
  const [, setTick] = useState(0);
  const seen = seenNotice(key);
  const refresh = () => qc.invalidateQueries({ queryKey: keys.channelWatch(nestId, name0) });
  // A first watch starts in asks mode; turning an existing one back on keeps its mode.
  const toggle = useMutation({ mutationFn: (on: boolean) => setChannelWatchEnabled(nestId, name0, on, !q.data?.watch), onSuccess: refresh });
  // Story 4 (PO-1552): Approve always here (absent on servers without it: no row).
  const aa = useQuery({
    queryKey: keys.approveAlways(nestId, name0),
    queryFn: () => getApproveAlways(nestId, name0),
    enabled: !dm && open,
    retry: false,
  });
  if (dm || !channel || !q.data) return { line: null, banner: null };
  const s = q.data;
  const { name, state } = agentLineState(s);
  return {
    line: (
      <>
        <AgentLine name={name} state={state} onOpen={() => setOpen(true)} />
        <AgentPanel
          channel={channelLabel(channel)}
          state={s}
          open={open}
          onOpenChange={setOpen}
          onSetEnabled={async (on) => {
            await toggle.mutateAsync(on);
          }}
          approveAlways={aa.data?.approve_always ?? null}
          onSetApproveAlways={async (on) => {
            await setApproveAlways(nestId, name0, on);
            await qc.invalidateQueries({ queryKey: keys.approveAlways(nestId, name0) });
          }}
          onRename={async (next) => {
            await renameNestAgent(nestId, next);
            await qc.invalidateQueries({ queryKey: keys.channels(nestId) });
          }}
        />
      </>
    ),
    banner:
      state === "off" && s.watch?.off_by ? (
        <AgentOffNotice name={name} channel={channelLabel(channel)} offBy={s.watch.off_by} offAt={s.watch.off_at} />
      ) : state === "listening" && s.watch?.checks?.limit_reached ? (
        <AgentChecksPausedNotice name={name} perDay={s.watch.checks.per_day} resetsAt={s.watch.checks.resets_at} />
      ) : state === "listening" && !seen ? (
        <AgentReadsNotice
          name={name}
          channel={channelLabel(channel)}
          onDismiss={() => {
            try {
              localStorage.setItem(key, "1");
            } catch {
              /* private mode: shown again next time */
            }
            setTick((n) => n + 1);
          }}
        />
      ) : null,
  };
}

// ─── Story 3 (PO-1551): it suggests in the channel and a person decides ───

const FOLDER_LABEL = (f: string | undefined) => (f ? f.replace(/(^|[-/])(\w)/g, (_m, a: string, b: string) => `${a === "/" ? " / " : a === "-" ? " " : ""}${b.toUpperCase()}`) : "the nest");

/** "From what Priya Shah and Alex Rivera said, 9:41 to 9:42." */
export function sourcesLine(card: ChannelSuggestion, agentName: string): string {
  const a = card.sources?.authors ?? [];
  const who = a.length <= 1 ? (a[0] ?? "the channel") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`;
  const from = clockTime(card.sources?.from ?? null);
  const to = clockTime(card.sources?.to ?? null);
  const when = from && to && from !== to ? `, ${from} to ${to}` : from ? `, ${from}` : "";
  return `From what ${who} said${when}. Suggested by ${agentName}.`;
}

/** What the card says about its state, or null while it waits for a decision. */
export function cardStateLine(card: ChannelSuggestion): { text: string; tone: "ok" | "muted" | "error" } | null {
  if (card.withdrawn === "dismissed") return { text: "Not worth saving. It will not be suggested again.", tone: "muted" };
  if (card.withdrawn === "source_deleted") return { text: "Withdrawn: a message it came from was deleted.", tone: "muted" };
  // Story 4 (PO-1552): undone, or saved by Approve always.
  if (card.undone) return { text: "Undone. The document is archived; its history is kept.", tone: "muted" };
  if (card.status === "approved" && card.auto)
    return { text: `Saved by Approve always for ${card.auto_by_name ?? "a reviewer"}${card.auto.at ? `, ${clockTime(card.auto.at)}` : ""}.`, tone: "ok" };
  if (card.status === "approved") return { text: `Approved by ${card.decided_by_name ?? "a reviewer"}${card.decided_at ? `, ${clockTime(card.decided_at)}` : ""}`, tone: "ok" };
  if (card.status === "rejected") return { text: `Turned down by ${card.decided_by_name ?? "a reviewer"}.`, tone: "muted" };
  if (card.status !== "pending") return { text: "No longer waiting for anyone.", tone: "muted" };
  if (card.error) return { text: card.error, tone: "error" };
  if (card.asked_by_name) return { text: `Waiting for a reviewer. ${card.asked_by_name} sent it to the nest's Stream.`, tone: "muted" };
  return null;
}

export function SuggestionCard({ card, messageId, agentName }: { card: ChannelSuggestion; messageId: string; agentName?: string }) {
  const nav = useChannelNav();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const state = cardStateLine(card);
  const open = card.status === "pending" && !card.withdrawn;
  const canDecide = open && card.can_decide !== false && !!nav?.decideCard;
  const isEdit = card.kind === "edit";
  // Story 4 (PO-1552): Approve always is explained before it is turned on; Undo asks again when someone changed it since.
  const [askAlways, setAskAlways] = useState(false);
  const [lost, setLost] = useState<string[] | null>(null);
  const run = async (decision: "approve" | "edit" | "dismiss" | "approve_always" | "undo", content?: string, confirm?: boolean) => {
    if (!nav?.decideCard) return;
    setBusy(decision);
    setError(null);
    try {
      await nav.decideCard(messageId, decision, content, confirm);
      setEditing(false);
      setAskAlways(false);
      setLost(null);
    } catch (err) {
      const body = (err as { body?: { needs_confirm?: boolean; lost?: Array<{ text: string }> } }).body;
      if (decision === "undo" && body?.needs_confirm) setLost((body.lost ?? []).map((d) => d.text));
      else setError((err as Error)?.message || "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  // Edit first starts from the draft's full text: the card's preview is cut short,
  // and "Save and approve" sends the whole document.
  const startEdit = async () => {
    if (!nav) return;
    setBusy("load");
    setError(null);
    try {
      setDraft(String((await getNode(nav.nestId, card.node_id)).node?.content ?? ""));
      setEditing(true);
    } catch (err) {
      setError((err as Error)?.message || "Could not open the full text. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-1 max-w-[40rem] text-sm leading-6" data-testid="suggestion-card" data-status={card.status}>
      <p>{isEdit ? `That changes ${card.title}. Update it?` : "This sounds settled. Save it?"}</p>
      <div className="mt-1 rounded-lg border border-l-4 border-l-primary bg-background p-4">
        <p className="font-medium">{card.title}</p>
        <p className="text-xs text-muted-foreground">
          {isEdit ? `Edit${card.base_version ? ` to version ${card.base_version}` : ""}` : `New document in ${FOLDER_LABEL(card.folder)}`}
        </p>
        {isEdit && card.diff && card.diff.length > 0 ? (
          <div className="mt-2 overflow-hidden rounded border font-mono text-xs" data-testid="suggestion-diff">
            {card.diff.map((d, i) => (
              <div key={i} className={cn("whitespace-pre-wrap break-words px-2 py-0.5", d.op === "-" ? "bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200" : "bg-green-50 text-green-900 dark:bg-green-950/40 dark:text-green-200")}>
                {d.op} {d.text}
              </div>
            ))}
          </div>
        ) : (
          card.preview && <p className="mt-1 whitespace-pre-wrap break-words">{card.preview}</p>
        )}
        {card.tags && card.tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {card.tags.map((t) => (
              <span key={t} className="rounded border px-1.5 text-xs text-muted-foreground">
                {t}
              </span>
            ))}
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          {sourcesLine(card, agentName ?? "the nest agent")}
          {isEdit ? " An edit always needs a person." : ""}
        </p>
        {editing && (
          <div className="mt-2 space-y-2">
            <Label htmlFor={`card-edit-${messageId}`} className="sr-only">
              Edit before approving
            </Label>
            <textarea
              id={`card-edit-${messageId}`}
              className="min-h-32 w-full rounded border bg-background p-2 font-mono text-xs"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              data-testid="suggestion-edit-text"
            />
          </div>
        )}
        {state && (
          <p
            className={cn("mt-2 text-sm", state.tone === "ok" ? "text-green-700 dark:text-green-400" : state.tone === "error" ? "text-destructive" : "text-muted-foreground")}
            role={state.tone === "error" ? "alert" : undefined}
            data-testid="suggestion-state"
          >
            {state.text}
          </p>
        )}
        {open && card.auto_note && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="suggestion-auto-note">
            {card.auto_note}
          </p>
        )}
        {error && (
          <p className="mt-2 text-sm text-destructive" role="alert" data-testid="suggestion-error">
            {error}
          </p>
        )}
        {askAlways && (
          <div className="mt-2 rounded border bg-muted/40 p-3 text-sm" data-testid="approve-always-explain">
            <p>
              Approve always: from now on, {agentName ?? "the nest agent"}&apos;s new documents in this channel, from talk you take part in, are saved under your name, without asking you. When you did not speak, a person who can approve decides. Never edits. Never
              governed documents. At most a few an hour. Each one is posted here with Undo. You can turn it off at any time; it ends by itself after 90 days.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" disabled={!!busy} onClick={() => void run("approve_always")} data-testid="approve-always-confirm">
                {busy === "approve_always" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
                Approve this and always here
              </Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setAskAlways(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {lost && (
          <div className="mt-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40" role="alert" data-testid="undo-confirm">
            <p>Someone changed it after it was saved. Undo archives it with these changes:</p>
            <ul className="mt-1 list-disc pl-5 text-xs">
              {(lost.length ? lost : ["(changes not shown)"]).map((l, i) => (
                <li key={i} className="whitespace-pre-wrap break-words">
                  {l}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="destructive" disabled={!!busy} onClick={() => void run("undo", undefined, true)} data-testid="undo-confirm-button">
                Undo anyway
              </Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setLost(null)}>
                Keep it
              </Button>
            </div>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {card.can_undo && !lost && (
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void run("undo")} data-testid="suggestion-undo">
              {busy === "undo" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
              Undo
            </Button>
          )}
          {card.status === "approved" && !card.undone && (
            <Button variant="ghost" size="sm" onClick={() => nav?.openNode(card.node_id)} data-testid="suggestion-open">
              Open document
            </Button>
          )}
          {canDecide && !editing && (
            <>
              <Button size="sm" disabled={!!busy} onClick={() => void run("approve")} data-testid="suggestion-approve">
                {busy === "approve" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
                {card.error ? "Retry" : isEdit ? "Approve edit" : "Approve"}
              </Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void startEdit()} data-testid="suggestion-edit">
                {busy === "load" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
                Edit first
              </Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void run("dismiss")} data-testid="suggestion-dismiss">
                {isEdit ? "Not right" : "Not worth saving"}
              </Button>
              {card.can_approve_always && !card.error && !askAlways && (
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setAskAlways(true)} data-testid="suggestion-approve-always">
                  Approve always here
                </Button>
              )}
            </>
          )}
          {canDecide && editing && (
            <>
              <Button size="sm" disabled={!!busy || !draft.trim()} onClick={() => void run("edit", draft)} data-testid="suggestion-save-edit">
                Save and approve
              </Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
