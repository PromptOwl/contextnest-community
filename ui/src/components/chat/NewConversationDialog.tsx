/**
 * "New message" (PO-1200, AC-C3-15): pick one person or agent for a direct
 * message, or several for a group. The server finds the conversation with
 * exactly these members if there is one, so starting the same set twice
 * opens the one that exists.
 */
import { useState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AgentHandle } from "../../lib/api";
import { memberSpec } from "../../lib/chat-harness";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { PeoplePicker, PickedChips, pickKey, type Candidate } from "./Presence";

export function NewConversationDialog({
  open,
  onOpenChange,
  people,
  agents,
  me,
  detail,
  nestFor,
  loading,
  onStart,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: MentionMember[];
  agents: AgentHandle[];
  me: string | null;
  /** Chat across every nest (PO-2182): the nests we share with a person, and
   *  the name of the nest this conversation would be in (null: no one nest
   *  has them all). Absent in a nest's own chat, where it is that nest. */
  detail?: (email: string) => string;
  nestFor?: (picked: Candidate[]) => string | null;
  /** The people are still on their way, or didn't come. */
  loading?: "loading" | "failed" | false;
  /** Rejects with the server's message. */
  onStart: (members: string[], picked: Candidate[]) => Promise<void>;
}) {
  const [picked, setPicked] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = (next: boolean) => {
    if (busy) return;
    if (!next) {
      setPicked([]);
      setError(null);
    }
    onOpenChange(next);
  };
  const toggle = (c: Candidate) =>
    setPicked((cur) => (cur.some((x) => pickKey(x) === pickKey(c)) ? cur.filter((x) => pickKey(x) !== pickKey(c)) : [...cur, c]));

  const nest = nestFor && picked.length ? nestFor(picked) : undefined;
  const start = async () => {
    if (!picked.length || busy || nest === null) return;
    setBusy(true);
    setError(null);
    try {
      await onStart(picked.map(memberSpec), picked);
      setPicked([]);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error | undefined)?.message || "Could not start the conversation");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-[460px]" data-testid="new-conversation">
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Pick one person or agent for a direct message, or several for a group. Only the people in it can read it.</DialogDescription>
        </DialogHeader>
        <PickedChips picked={picked} onToggle={toggle} label="To" />
        {loading ? (
          <p className="px-2 py-3 text-sm text-muted-foreground" role="status">{loading === "loading" ? "Loading people…" : "Couldn't load the people you share a nest with. Close this and try again."}</p>
        ) : (
          <PeoplePicker people={people} agents={agents} me={me} picked={picked} onToggle={toggle} autoFocus testId="new-conversation-picker" detail={detail} />
        )}
        {nest !== undefined && (
          <p className="text-sm text-muted-foreground" role="status" data-testid="new-conversation-nest">
            {nest === null ? "No one nest has all of them in it. Take someone out." : `This conversation will be in ${nest}.`}
          </p>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => close(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void start()} disabled={busy || picked.length === 0 || nest === null} data-testid="new-conversation-start">
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {picked.length > 1 ? "Start group" : "Start conversation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
