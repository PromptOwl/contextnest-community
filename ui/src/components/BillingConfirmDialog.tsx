import { useEffect, useState } from "react";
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
import { BILLING_CONFIRM_EVENT, type BillingChange, type BillingConfirmRequest } from "@/lib/api";

/** Each billing class in the words Settings → License uses (pricing spec v21). */
export const BILLING_CLASS_LABEL: Record<BillingChange["from"], string> = {
  viewer: "Viewer",
  user: "Seat",
};

function ChangeLine({ c }: { c: BillingChange }) {
  return (
    <>
      <strong>{c.everyone ? "Everyone else on this server" : (c.name ?? c.email ?? "A person without an account yet")}</strong>: {BILLING_CLASS_LABEL[c.from]} →{" "}
      {BILLING_CLASS_LABEL[c.to]}
    </>
  );
}

/**
 * Asks before a grant gives someone a billed role. api.ts fires the
 * event on a 409 billing_confirm and resends with the confirm header on a yes.
 */
export function BillingConfirmHost() {
  const [queue, setQueue] = useState<BillingConfirmRequest[]>([]);
  useEffect(() => {
    const onConfirm = (e: Event) => {
      e.preventDefault(); // claimed: api.ts waits for resolve
      const req = (e as CustomEvent<BillingConfirmRequest>).detail;
      setQueue((q) => [...q, req]);
    };
    window.addEventListener(BILLING_CONFIRM_EVENT, onConfirm);
    return () => window.removeEventListener(BILLING_CONFIRM_EVENT, onConfirm);
  }, []);

  const current = queue[0];
  const invite = current?.teamInvite;
  // Radix also fires onOpenChange(false) after an action click: only the first answer counts.
  const answer = (confirmed: boolean) => {
    if (!current) return;
    current.resolve(confirmed);
    setQueue((q) => (q[0] === current ? q.slice(1) : q));
  };

  return (
    <AlertDialog open={!!current} onOpenChange={(open) => !open && answer(false)}>
      <AlertDialogContent data-testid="billing-confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {invite?.teamName ? "Add to both Teams?" : invite ? "Add to Hosted Team and share this Nest?" : "This gives someone a billed role"}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            {invite ? (
              <div className="space-y-2">
                <p>
                  Add <strong>{invite.email}</strong> to your Hosted Team and invite them to <strong>{invite.teamName || "this Nest"}</strong> as
                  {" "}<strong>{invite.permission === "admin" ? "Admin" : ["write", "editor"].includes(invite.permission) ? "Editor" : "Viewer"}</strong>.
                </p>
                <p>This uses one seat unless they already have one.</p>
                <p>Hosted Team members also get Editor access to every Nest shared with the Team.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <p>
                  Each person is billed once, so someone who already holds a seat is not billed again. This change
                  moves:
                </p>
                {/* A list only when one change raises several people (e.g. sharing with a team). */}
                {current && current.changes.length === 1 ? (
                  <p>
                    <ChangeLine c={current.changes[0]} />
                  </p>
                ) : (
                  <ul className="list-disc pl-5">
                    {current?.changes.map((c, i) => (
                      <li key={`${c.email}-${i}`}>
                        <ChangeLine c={c} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => answer(true)} data-testid="billing-confirm">
            {invite?.teamName ? "Add to both Teams" : invite ? "Add and invite" : "Confirm"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
