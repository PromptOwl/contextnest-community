/**
 * "New channel": a small form in a dialog, on every width. It asks who can
 * see the channel (PO-1612): everyone in the nest, or private with the
 * people picked here. A private channel is private from the create call.
 */
import { useState } from "react";
import { AlertCircle, Globe, Loader2, Lock, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { AgentHandle } from "../../lib/api";
import { memberSpec, type NewChannelInput } from "../../lib/chat-harness";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { PeoplePicker, pickKey, pickLabel, type Candidate } from "./Presence";

/** What the server accepts: 1-63 lowercase letters, digits and dashes. */
const asChannelName = (typed: string) =>
  typed.toLowerCase().replace(/^#+/, "").replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 63);

const AUDIENCES = [
  { private: false, label: "Everyone in the nest", detail: "Anyone added to this nest can find, read and join it.", icon: Globe, testId: "new-channel-public" },
  { private: true, label: "Private", detail: "Only you and the people you add can find or read it.", icon: Lock, testId: "new-channel-private" },
] as const;

/** Who can see the channel, and, when private, who is in it. */
export function ChannelAudienceFields({
  isPrivate,
  onPrivateChange,
  picked,
  onToggle,
  people,
  agents,
  me,
}: {
  isPrivate: boolean;
  onPrivateChange: (next: boolean) => void;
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
        <div role="radiogroup" aria-labelledby="new-channel-audience-label" className="grid gap-2 sm:grid-cols-2">
          {AUDIENCES.map((a) => {
            const on = a.private === isPrivate;
            const Icon = a.icon;
            return (
              <button
                key={a.testId}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onPrivateChange(a.private)}
                data-testid={a.testId}
                className={cn(
                  "flex items-start gap-2 rounded-md border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  on ? "border-foreground/40 bg-muted/60" : "hover:bg-muted/40",
                )}
              >
                <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", on ? "text-foreground" : "text-muted-foreground")} aria-hidden />
                <span className="flex flex-col">
                  <span className="text-sm font-medium">{a.label}</span>
                  <span className="text-xs text-muted-foreground">{a.detail}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {isPrivate && (
        <div className="space-y-1.5" data-testid="new-channel-members">
          <Label>Add people (optional)</Label>
          {picked.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Members">
              {picked.map((c) => (
                <li key={pickKey(c)} className="flex h-7 items-center gap-1 rounded-md border bg-muted/40 pl-2 pr-1 text-sm">
                  <span className="max-w-[12rem] truncate">{pickLabel(c)}</span>
                  <button type="button" onClick={() => onToggle(c)} aria-label={`Remove ${pickLabel(c)}`} className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="max-h-48 overflow-y-auto">
            <PeoplePicker people={people} agents={agents} me={me} picked={picked} onToggle={onToggle} testId="new-channel-picker" />
          </div>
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
  /** Rejects with the server's message (name taken, reserved name). */
  onCreate: (input: NewChannelInput) => Promise<void>;
  /** Who can be added to a private channel: people added to the nest, and agents. */
  people?: MentionMember[];
  agents?: AgentHandle[];
  me?: string | null;
}) {
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [picked, setPicked] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setName("");
    setPurpose("");
    setIsPrivate(false);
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
      await onCreate({ name, purpose: purpose.trim(), isPrivate, members: isPrivate ? picked.map(memberSpec) : [] });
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
      <DialogContent className="sm:max-w-[480px]">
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
            <ChannelAudienceFields isPrivate={isPrivate} onPrivateChange={setIsPrivate} picked={picked} onToggle={toggle} people={people} agents={agents} me={me} />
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
              {isPrivate ? "Create private channel" : "Create channel"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
