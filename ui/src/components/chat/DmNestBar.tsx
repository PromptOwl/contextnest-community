/**
 * A one-on-one's shared nest (PO-1556): one line under the header of a
 * direct message between two people. Off by default. One asks, the other
 * answers, either stops. The rule is shown before anyone agrees.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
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

type Pending = { action: "ask" } | { action: "answer"; yes: true } | { action: "stop" };

export function DmNestBar({ nestId, conversationId }: { nestId: string; conversationId: string }) {
  const qc = useQueryClient();
  const key = ["dm-nest", nestId, conversationId];
  const q = useQuery({ queryKey: key, queryFn: () => api.getDmNest(nestId, conversationId), retry: false });
  const [confirm, setConfirm] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const s = q.data;

  const run = async (body: Parameters<typeof api.dmNestAction>[2]) => {
    setBusy(true);
    try {
      qc.setQueryData(key, await api.dmNestAction(nestId, conversationId, body));
    } catch (e) {
      toast.error((e as Error)?.message || "Could not do that");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  let line: ReactNode;
  let actions: ReactNode = null;
  if (s.status === "on" && s.nest) {
    line = (
      <>
        Shared nest on: <a className="underline" href={`/nest/${s.nest.id}`}>{s.nest.name}</a>. Agreed by both of you. Only you two can read it.
      </>
    );
    actions = (
      <Button size="sm" variant="ghost" onClick={() => setConfirm({ action: "stop" })} data-testid="dm-nest-stop">
        Stop
      </Button>
    );
  } else if (s.status === "asked" && s.waiting_on_you) {
    line = <>You were asked to keep a shared nest for this conversation. Nothing is saved unless you say yes.</>;
    actions = (
      <>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ action: "answer", yes: false })} data-testid="dm-nest-no">
          No
        </Button>
        <Button size="sm" disabled={busy} onClick={() => setConfirm({ action: "answer", yes: true })} data-testid="dm-nest-yes">
          Yes, keep a nest
        </Button>
      </>
    );
  } else if (s.status === "asked") {
    line = <>You asked to keep a shared nest. Waiting for an answer. Nothing is saved yet.</>;
  } else {
    const blocked = s.can_ask_after && new Date(s.can_ask_after) > new Date();
    line =
      s.status === "stopped"
        ? <>The shared nest is stopped. You both still read what was saved{s.nest ? <>: <a className="underline" href={`/nest/${s.nest.id}`}>{s.nest.name}</a></> : null}. Nothing new is saved.</>
        : blocked
          ? <>They said no. You can ask again after {s.can_ask_after!.slice(0, 10)}.</>
          : <>No shared nest. Nothing from this conversation is kept.</>;
    if (!blocked) {
      actions = (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ action: "ask" })} data-testid="dm-nest-ask">
          {s.status === "stopped" ? "Ask to turn it back on" : "Ask to keep a shared nest"}
        </Button>
      );
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground" data-testid="dm-nest-bar" data-status={s.status}>
      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">{line}</p>
      {actions}
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent data-testid="dm-nest-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.action === "stop" ? "Stop the shared nest?" : confirm?.action === "ask" ? "Ask to keep a shared nest?" : "Keep a shared nest?"}
            </AlertDialogTitle>
            <AlertDialogDescription>{s.rule}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirm && void run(confirm)} data-testid="dm-nest-confirm-go">
              {confirm?.action === "stop" ? "Stop it" : confirm?.action === "ask" ? "Ask" : "Yes, keep it"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
