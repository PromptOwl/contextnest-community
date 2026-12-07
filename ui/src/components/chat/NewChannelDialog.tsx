/**
 * "New channel": a small form in a dialog, on every width. Who can read it is
 * one of three choices, each saying what it means (PO-1555); a private one
 * takes its members here and is private from the create call (PO-1612).
 */
import { useState } from "react";
import { AlertCircle, FolderLock, Globe, Loader2, Lock } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { AgentHandle } from "../../lib/api";
import { memberSpec, type NewChannelInput } from "../../lib/chat-harness";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { PeoplePicker, PickedChips, pickKey, type Candidate } from "./Presence";

export type ChannelAccess = "nest" | "private" | "own_nest";

/** What the server accepts: 1-63 lowercase letters, digits and dashes. */
const asChannelName = (typed: string) =>
  typed.toLowerCase().replace(/^#+/, "").replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 63);

/** The three ways a channel can be read, and what each means. */
const AUDIENCES: ReadonlyArray<{ value: ChannelAccess; label: string; detail: string; icon: typeof Globe; testId: string }> = [
  {
    value: "nest",
    label: "Everyone in the nest",
    detail: "Everyone added to this nest can read and post. What you save goes into this nest.",
    icon: Globe,
    testId: "new-channel-public",
  },
  {
    value: "private",
    label: "Private",
    detail: "Only you and the people you add can find or read it. What you save goes into this nest, where everyone in it can read it.",
    icon: Lock,
    testId: "new-channel-private",
  },
  {
    value: "own_nest",
    label: "Private, with its own nest",
    detail:
      "Only the people you add can read the channel, and what you save goes into a new nest of its own. Its readers are always the channel's members: someone you remove loses it at once.",
    icon: FolderLock,
    testId: "new-channel-own-nest",
  },
];

/** Who can see the channel, and, when private, who is in it. */
export function ChannelAudienceFields({
  access,
  onAccessChange,
  picked,
  onToggle,
  people,
  agents,
  me,
}: {
  access: ChannelAccess;
  onAccessChange: (next: ChannelAccess) => void;
  picked: readonly Candidate[];
  onToggle: (c: Candidate) => void;
  people: MentionMember[];
  agents: AgentHandle[];
  me: string | null;
}) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label id="new-channel-audience-label">Who can see it</Label>
        {/* Native radios: one Tab stop, arrow keys move between the cards. */}
        <div role="radiogroup" aria-labelledby="new-channel-audience-label" className="grid gap-2">
          {AUDIENCES.map((a) => {
            const on = a.value === access;
            const Icon = a.icon;
            return (
              <label
                key={a.testId}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                  on ? "border-foreground/40 bg-muted/60" : "hover:bg-muted/40",
                )}
              >
                <input
                  type="radio"
                  name="new-channel-audience"
                  className="sr-only"
                  checked={on}
                  onChange={() => onAccessChange(a.value)}
                  data-testid={a.testId}
                />
                <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", on ? "text-foreground" : "text-muted-foreground")} aria-hidden />
                <span className="flex flex-col">
                  <span className="text-sm font-medium">{a.label}</span>
                  <span className="text-xs text-muted-foreground">{a.detail}</span>
                </span>
              </label>
            );
          })}
        </div>
      </div>
      {access !== "nest" && (
        <div className="space-y-1.5" data-testid="new-channel-members">
          <Label>Add people (optional)</Label>
          <PickedChips picked={picked} onToggle={onToggle} label="Members" />
          <PeoplePicker people={people} agents={access === "own_nest" ? [] : agents} me={me} picked={picked} onToggle={onToggle} testId="new-channel-picker" />
        </div>
      )}
    </div>
  );
}

export function NewChannelDialog({
  open,
  onOpenChange,
  onCreate,
  people = [],
  agents = [],
  me = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Rejects with the server's message (name taken, reserved name, no nest allowed). */
  onCreate: (input: NewChannelInput) => Promise<void>;
  /** Who can be added to a private channel: people added to the nest, and agents. */
  people?: MentionMember[];
  agents?: AgentHandle[];
  me?: string | null;
}) {
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [access, setAccess] = useState<ChannelAccess>("nest");
  const [picked, setPicked] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setName("");
    setPurpose("");
    setAccess("nest");
    setPicked([]);
    setError(null);
  };
  const close = (next: boolean) => {
    if (busy) return;
    if (!next) reset();
    onOpenChange(next);
  };
  const toggle = (c: Candidate) =>
    setPicked((cur) => (cur.some((x) => pickKey(x) === pickKey(c)) ? cur.filter((x) => pickKey(x) !== pickKey(c)) : [...cur, c]));

  const submit = async () => {
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      // createChannelWithMembers drops `members` for a public channel (EX-8).
      await onCreate({ name, purpose: purpose.trim(), isPrivate: access !== "nest", ownNest: access === "own_nest", members: picked.map(memberSpec) });
      reset();
      onOpenChange(false);
    } catch (e: any) {
      setError(e?.message || "Could not create the channel");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[480px]">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>New channel</DialogTitle>
            <DialogDescription>A place for one topic.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-channel-name">Name</Label>
              <Input
                id="new-channel-name"
                autoFocus
                value={name}
                onChange={(e) => setName(asChannelName(e.target.value))}
                placeholder="launch"
                autoComplete="off"
                data-testid="new-channel-name"
              />
              <p className="text-xs text-muted-foreground">Lowercase letters, digits and dashes.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-channel-purpose">What it's for (optional)</Label>
              <Input
                id="new-channel-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="Everything about the December launch"
                autoComplete="off"
                data-testid="new-channel-purpose"
              />
            </div>
            <ChannelAudienceFields access={access} onAccessChange={setAccess} picked={picked} onToggle={toggle} people={people} agents={agents} me={me} />
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name} data-testid="new-channel-create">
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {access !== "nest" ? "Create private channel" : "Create channel"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
