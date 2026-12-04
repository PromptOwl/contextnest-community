/**
 * "Sal isn't in this nest. Invite Sal?" (PO-1625).
 *
 * Shown right after a write that @mentioned someone who cannot open the nest
 * (request() in lib/api dispatches MENTION_INVITE_EVENT from the response).
 * The mention itself granted nothing. From here the writer either:
 *   - Invite: the ordinary share (POST /collaborators), Viewer by default,
 *     Editor on request. Its billing confirm, notification and level cap all
 *     apply, because it is the same call the Collaborators tab makes.
 *   - Ask an owner to invite: an access request the owners decide in My Work,
 *     when the writer may not share the nest.
 *
 * A small card above the composer, at the right, not a modal: the post already
 * went out, and "Not now" (or Escape) leaves things exactly as they are. One
 * person at a time; several names queue.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as api from "@/lib/api";
import {
  MENTION_INVITE_EVENT,
  actionLabel,
  promptLine,
  shortName,
  type InviteAction,
  type MentionInviteOffer,
  type OffNestPerson,
} from "@/lib/mention-invite";

interface Pending {
  nestId: string;
  person: OffNestPerson;
  action: InviteAction;
}

export function MentionInviteHost() {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [role, setRole] = useState<"read" | "write">("read");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const on = (e: Event) => {
      const offer = (e as CustomEvent<MentionInviteOffer>).detail;
      if (!offer) return;
      setQueue((q) => {
        const key = (p: Pending) => `${p.nestId}:${p.person.email.toLowerCase()}`;
        const have = new Set(q.map(key));
        const add = offer.people
          .map((person) => ({ nestId: offer.nestId, person, action: offer.action }))
          .filter((p) => !have.has(key(p)));
        return [...q, ...add];
      });
    };
    window.addEventListener(MENTION_INVITE_EVENT, on);
    return () => window.removeEventListener(MENTION_INVITE_EVENT, on);
  }, []);

  const current = queue[0] ?? null;
  const next = useCallback(() => {
    setQueue((q) => q.slice(1));
    setRole("read");
  }, []);

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, busy, next]);

  if (!current) return null;
  const { person, action, nestId } = current;
  const name = shortName(person);

  const act = async () => {
    setBusy(true);
    try {
      if (action === "share") {
        await api.addCollaborator(nestId, { email: person.email, permission: role });
        toast.success(`${name} is invited`, {
          description: `${name} can now ${role === "write" ? "view and edit" : "view"} this nest and has been told.`,
        });
      } else {
        const { created } = await api.requestInvite(nestId, person.email);
        toast.success(created ? "Asked an owner" : "You already asked", {
          description: created
            ? `A nest owner or admin will decide whether to invite ${name}. You'll be told the answer.`
            : `Your request to invite ${name} is still waiting for an owner.`,
        });
      }
      next();
    } catch (err: any) {
      toast.error(err?.message || (action === "share" ? `Couldn't invite ${name}` : "Couldn't send the request"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Invite someone you mentioned"
      data-testid="mention-invite-prompt"
      className="fixed bottom-28 right-6 z-50 w-[min(92vw,440px)] rounded-lg border bg-background p-4 shadow-lg"
    >
      <div className="flex items-start gap-3">
        <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="text-sm font-medium" data-testid="mention-invite-line">
              {promptLine(person)}
            </p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {person.email}
              {action === "ask" ? " · You can't share this nest, so an owner decides." : " · Your mention did not reach them."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {action === "share" && (
              <Select value={role} onValueChange={(v) => setRole(v as "read" | "write")} disabled={busy}>
                <SelectTrigger className="h-8 w-[110px]" aria-label="Access level" data-testid="mention-invite-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="read">Viewer</SelectItem>
                  <SelectItem value="write">Editor</SelectItem>
                </SelectContent>
              </Select>
            )}
            <Button size="sm" onClick={() => void act()} disabled={busy} data-testid="mention-invite-act">
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {actionLabel(person, action)}
            </Button>
            <Button size="sm" variant="ghost" onClick={next} disabled={busy}>
              Not now
            </Button>
          </div>
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={next}
          disabled={busy}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
