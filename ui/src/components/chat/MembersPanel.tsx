/**
 * The members panel (PO-1200, AC-C3-16): who is in this channel or
 * conversation, who of them is around now, and "Add people" for those who
 * may invite. A public channel is open to everyone on the nest; its list is
 * who joined, then who else can read it. Opens as a sheet from the right at every width.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, Loader2, Lock, UserMinus, UserPlus } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import * as api from "../../lib/api";
import { memberRows, memberSpec, membersSummary, type MemberRow } from "../../lib/chat-harness";
import { reads } from "../../lib/queries";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { ChatSheet, SheetClose } from "./ChatSheet";
import { MemberAvatar, PeoplePicker, pickKey, type Candidate } from "./Presence";
import { ErrorState } from "./States";
import { channelLabel } from "../../lib/channels";
import { roleAtLeast } from "../../lib/empty-state";
import { claimInviteOffers, mentionInviteFrom, shortName } from "../../lib/mention-invite";
import { InviteOfferCard, offerRows, type OfferRow } from "../MentionInviteHost";

function MemberList({ rows, testId, onRemove }: { rows: MemberRow[]; testId: string; onRemove?: (r: MemberRow) => void }) {
  return (
    <ul data-testid={testId}>
      {rows.map((r) => (
        <li key={r.key} className="flex h-11 items-center gap-2.5 rounded-md px-2" data-testid="member-row">
          <MemberAvatar kind={r.kind} label={r.label} email={r.email} online={r.online} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">
              {r.label}
              {r.you && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{r.kind === "agent" ? "Agent" : r.online ? "Around now" : r.email}</span>
          </span>
          {onRemove && r.kind === "person" && !r.you && r.email && (
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => onRemove(r)} aria-label={`Remove ${r.label}`} data-testid="member-remove">
              <UserMinus className="h-3.5 w-3.5" aria-hidden />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * "Add people" for this person (walk W-9). Someone who may share the nest
 * (an editor or more) may also type an address from outside it (EX-9). A
 * reader adds only people already in the nest, so once they are all here
 * there is nothing to add and no button.
 */
export function addPeopleFor(
  permission: string | null | undefined,
  people: readonly MentionMember[],
  inList: ReadonlySet<string>,
  me: string | null,
): { show: boolean; outsiders: boolean } {
  const outsiders = roleAtLeast(permission, "write");
  const mine = (me ?? "").toLowerCase();
  const left = people.some((p) => p.email.toLowerCase() !== mine && !inList.has(pickKey({ kind: "person", email: p.email, name: p.name || p.email })));
  return { show: outsiders || left, outsiders };
}

export function MembersPanel({
  open,
  onOpenChange,
  nestId,
  channel,
  me,
  online,
  people,
  agents,
  onAdd,
  onRemove,
  inviteAgent = false,
  permission,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nestId: string;
  channel: api.ChannelSummary;
  me: string | null;
  online: ReadonlySet<string>;
  people: MentionMember[];
  agents: api.AgentHandle[];
  /** Rejects with the server's message. `confirmNest`: the people were told the
   *  channel keeps its own nest (PO-1555). */
  onAdd: (member: string, confirmNest?: boolean) => Promise<void>;
  /** Set for a nest owner or admin on a channel (PO-1555 EX-2). Rejects with the server's message. */
  onRemove?: (email: string) => Promise<void>;
  /** Open on "Invite agent" (the header button) rather than the member list. */
  inviteAgent?: boolean;
  /** The caller's nest role (GET /nests/:id `permission`): what "Add people" offers (W-9). */
  permission: string | null;
}) {
  const conv = channel.conversation;
  const members = useQuery({
    ...reads.containerMembers(nestId, channel.name, async () => (conv ? { members: conv.members } : api.listChannelMembers(nestId, channel.name))),
    enabled: open,
  });
  const rows = useMemo(() => memberRows(members.data?.members ?? [], online, me), [members.data, online, me]);
  const others = useMemo(
    () => memberRows((members.data?.audience ?? []).map((p) => ({ kind: "person", ...p, added_at: "" })), online, me),
    [members.data, online, me],
  );
  const [adding, setAdding] = useState(false);
  const [invitingAgent, setInvitingAgent] = useState(inviteAgent);
  useEffect(() => {
    if (open) setInvitingAgent(inviteAgent);
  }, [open, inviteAgent]);
  const [picked, setPicked] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const inList = useMemo(() => new Set(rows.map((r) => r.key)), [rows]);
  // A dm is two people by definition; the server refuses to grow one.
  const canAdd = !channel.archived && channel.can_post && conv?.kind !== "dm";
  const adds = addPeopleFor(permission, people, inList, me);

  // PO-1853 EX-9, walk W-1: someone typed who is not in the nest. The
  // add-to-the-nest card opens here, in the sheet (a card at page level would
  // sit behind it), so this channel's offers are claimed while it is open.
  const [offer, setOffer] = useState<OfferRow[]>([]);
  useEffect(() => {
    if (!open || conv) return;
    return claimInviteOffers(nestId, channel.id);
  }, [open, conv, nestId, channel.id]);
  const settleOffer = (gone: OfferRow[]) => setOffer((cur) => cur.filter((r) => !gone.includes(r)));

  // PO-1555 EX-3: a channel that keeps its own nest says so, and what the
  // person will read, before anyone is added. The server's text is shown.
  const [notice, setNotice] = useState<string | null>(null);
  const add = async (confirmNest = false) => {
    if (!picked.length) return;
    setBusy(true);
    try {
      for (const c of picked) await onAdd(memberSpec(c), confirmNest);
      toast.success(picked.length === 1 ? "Added" : `Added ${picked.length}`);
      setPicked([]);
      setAdding(false);
      setNotice(null);
      await members.refetch();
    } catch (e) {
      const err = e as (Error & { status?: number; body?: { code?: string } }) | undefined;
      if (err?.status === 409 && err.body?.code === "nest_notice") setNotice(err.message);
      // Not in the nest (PO-1853 EX-9): the add-to-the-nest card, in this
      // sheet; it adds them to the nest and to this channel in one step.
      else if (err?.status === 409 && err.body?.code === "not_in_nest") {
        const made = mentionInviteFrom(`/nests/${nestId}`, "POST", err.body);
        setOffer(made ? offerRows(made) : []);
        setPicked([]);
        setAdding(false);
      } else toast.error(err?.message || "Could not add them");
    } finally {
      setBusy(false);
    }
  };

  const title = conv ? (conv.kind === "dm" ? "In this conversation" : "In this group") : `Members of ${channelLabel(channel)}`;

  return (
    <ChatSheet
      open={open}
      onOpenChange={(o) => {
        if (!o) setOffer([]);
        onOpenChange(o);
      }}
      side="right"
      title={title}
      width="min(100vw, 24rem)"
      testId="chat-members"
      // Escape with the offer open cancels the offer (the card says so), not the sheet.
      onEscapeKeyDown={(e) => offer.length > 0 && e.preventDefault()}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        <SheetClose />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {!conv && (
          <p className="flex items-start gap-2 px-2 pb-3 text-xs text-muted-foreground">
            {channel.private ? (
              <>
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> Private: only the people below can find and read it.
              </>
            ) : (
              <>Everyone added to this nest can read and post here, whether or not they joined. Posting does not join. If the channel is made private, only the people who joined keep access.</>
            )}
          </p>
        )}
        {channel.nest && (
          <p className="px-2 pb-3 text-xs text-muted-foreground" data-testid="members-nest-note">
            This channel keeps its own nest, <a className="underline" href={`/nest/${channel.nest.id}`}>{channel.nest.name}</a>. Its readers are the people below.
            Someone you add can read all of it, including what was saved before they joined.
          </p>
        )}
        {members.isError ? (
          <ErrorState title="Couldn't load the members" detail={(members.error as Error)?.message ?? null} onRetry={() => void members.refetch()} className="m-2" />
        ) : members.isLoading ? (
          <div className="space-y-2 px-2" aria-busy>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-2.5">
                <span className="h-8 w-8 animate-pulse rounded-md bg-muted" />
                <span className="h-3 w-32 animate-pulse rounded bg-muted" />
              </div>
            ))}
          </div>
        ) : (
          <>
            <p className="px-2 pb-1 text-xs font-semibold text-muted-foreground">
              {membersSummary(rows, others)}
            </p>
            <MemberList
              rows={rows}
              testId="member-list"
              onRemove={
                onRemove &&
                ((r) =>
                  void onRemove(r.email!).then(
                    () => (toast.success(`Removed ${r.label}`), members.refetch()),
                    (e) => toast.error(e?.message || "Could not remove them"),
                  ))
              }
            />
            {others.length > 0 && (
              <>
                <p className="px-2 pb-1 pt-3 text-xs font-semibold text-muted-foreground">Also have access ({others.length})</p>
                <MemberList rows={others} testId="member-audience" />
              </>
            )}
          </>
        )}

        {canAdd && invitingAgent && (
          <InviteAgent agents={agents} inList={inList} onInvite={async (h) => {
            try {
              await onAdd(`@${h}`);
              toast.success(`Invited @${h}`);
              await members.refetch();
            } catch (e) {
              toast.error((e as Error | undefined)?.message || "Could not invite it");
            }
          }} />
        )}
        {offer.length > 0 && (
          <InviteOfferCard
            rows={offer}
            className="mx-2 mt-3"
            onDone={(done) => {
              settleOffer(done);
              if (done.length) void members.refetch();
            }}
            onNotNow={(which) => {
              settleOffer(which);
              toast.message(which.length === 1 ? `${shortName(which[0].person)} was not added` : `${which.length} people were not added`);
            }}
          />
        )}
        {canAdd && !invitingAgent && offer.length === 0 && (
          <div className="mt-3 border-t px-2 pt-3">
            {adding ? (
              <div className="space-y-3">
                <PeoplePicker people={people} agents={agents} me={me} exclude={inList} picked={picked} onToggle={(c) => setPicked((cur) => (cur.some((x) => pickKey(x) === pickKey(c)) ? cur.filter((x) => pickKey(x) !== pickKey(c)) : [...cur, c]))} autoFocus testId="member-add-picker" outsiders={!conv && adds.outsiders} />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => (setAdding(false), setPicked([]))} disabled={busy}>
                    Cancel
                  </Button>
                  <Button size="sm" onClick={() => void add()} disabled={busy || picked.length === 0} data-testid="member-add-confirm">
                    {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                    Add {picked.length > 1 ? picked.length : ""}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                {adds.show && (
                  <Button size="sm" variant="outline" onClick={() => setAdding(true)} data-testid="member-add">
                    <UserPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Add people
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setInvitingAgent(true)} data-testid="member-invite-agent">
                  <Bot className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Invite agent
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      <AlertDialog open={!!notice} onOpenChange={(o) => !o && setNotice(null)}>
        <AlertDialogContent data-testid="nest-notice">
          <AlertDialogHeader>
            <AlertDialogTitle>This channel keeps its own nest</AlertDialogTitle>
            <AlertDialogDescription>{notice} They are told the same when they are added.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void add(true)} data-testid="nest-notice-confirm">
              Add them
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ChatSheet>
  );
}

/** What an agent can read, in one sentence (Agents room, PO-1655). */
export function agentReads(a: { kind?: string; wakeable: boolean } | "hootie"): string {
  if (a === "hootie") return "Reads only what the person who tags it can read. Changes wait for review.";
  if (a.kind === "nest") return "A nest agent: runs as whoever tags it, with only what they can read. Changes wait for review.";
  return a.wakeable ? "Uses its own key: reads what that key allows here. Tagging it wakes it." : "Uses its own key: reads what that key allows here. It finds mentions in its queue.";
}

/** "Invite agent": Hootie (always here), the nest's agents, and outside agents, each with what it can read. */
function InviteAgent({ agents, inList, onInvite }: { agents: api.AgentHandle[]; inList: ReadonlySet<string>; onInvite: (handle: string) => Promise<void> }) {
  const { hootieEnabled, hootieBrand } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const row = (key: string, name: string, reads: string, action: React.ReactNode) => (
    <li key={key} className="flex items-start gap-2.5 rounded-md px-2 py-2" data-testid="invite-agent-row">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted">
        <Bot className="h-3.5 w-3.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{name}</span>
        <span className="block text-xs text-muted-foreground">{reads}</span>
      </span>
      {action}
    </li>
  );
  return (
    <div className="mt-3 border-t px-2 pt-3" data-testid="invite-agent">
      <p className="px-2 pb-1 text-xs font-semibold text-muted-foreground">Invite agent</p>
      <ul>
        {hootieEnabled && row("hootie", hootieBrand.name, agentReads("hootie"), <span className="shrink-0 pt-1 text-xs text-muted-foreground">Always here</span>)}
        {agents.map((a) =>
          row(
            a.handle,
            `@${a.handle}`,
            agentReads(a),
            inList.has(`agent:${a.handle}`) ? (
              <span className="shrink-0 pt-1 text-xs text-muted-foreground">Added</span>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy === a.handle} onClick={async () => {
                setBusy(a.handle);
                await onInvite(a.handle);
                setBusy(null);
              }}>
                Invite
              </Button>
            ),
          ),
        )}
      </ul>
      {agents.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No other agents here yet. Publish an agent document under agents/ to add one.</p>}
    </div>
  );
}
