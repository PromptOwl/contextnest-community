/**
 * ReviewActions — ported from packages/ui-components/src/stewardship/ReviewActions.tsx
 * Adapted: onApprove/onReject callbacks instead of server-action imports.
 */
import React, { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { APPROVE_BUTTON_CLASS, SEND_BACK_BUTTON_CLASS } from "@/lib/review-actions-style";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  CheckCircle2,
  XCircle,
  Undo2,
  Loader2,
  AlertCircle,
  MessageSquare,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";

interface ReviewActionsProps {
  documentTitle: string;
  version: number;
  onApprove: (note?: string) => Promise<void>;
  /** "changes" sends it back to the author; "reject" declines it for good. */
  onReject: (note: string, kind: "changes" | "reject") => Promise<void>;
  className?: string;
}

// The same three decisions as My Work and the nest's Stream (#768 W2-6).
type ActionType = "approve" | "changes" | "reject" | null;

export function ReviewActions({
  documentTitle,
  version,
  onApprove,
  onReject,
  className,
}: ReviewActionsProps) {
  const [actionType, setActionType] = useState<ActionType>(null);
  const [note, setNote] = useState("");
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAction = async () => {
    if (!actionType) return;
    if (actionType !== "approve" && !note.trim()) {
      setError(actionType === "reject" ? "Say why, so the author knows." : "Say what needs to change, so the author can fix it.");
      return;
    }
    setProcessing(true);
    setError(null);
    try {
      if (actionType === "approve") await onApprove(note || undefined);
      else await onReject(note, actionType);
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${actionType} document`);
    } finally {
      setProcessing(false);
    }
  };

  const handleClose = () => {
    if (!processing) {
      setActionType(null);
      setNote("");
      setError(null);
    }
  };

  return (
    <>
      <div className={className}>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            className={APPROVE_BUTTON_CLASS}
            onClick={() => setActionType("approve")}
            data-testid="review-actions-publish"
          >
            <CheckCircle2 className="h-4 w-4 mr-2" /> Publish
          </Button>
          <Button
            variant="outline"
            className={SEND_BACK_BUTTON_CLASS}
            onClick={() => setActionType("changes")}
            data-testid="review-actions-request-changes"
          >
            <Undo2 className="h-4 w-4 mr-2" /> Request changes
          </Button>
          <Button
            variant="ghost"
            className="text-destructive hover:text-destructive"
            onClick={() => setActionType("reject")}
            data-testid="review-actions-reject"
          >
            Reject
          </Button>
        </div>
      </div>

      <Dialog open={!!actionType} onOpenChange={handleClose}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>
              {actionType === "approve" ? "Publish document" : actionType === "reject" ? "Reject" : "Request changes"}
            </DialogTitle>
            <DialogDescription>
              {actionType === "approve"
                ? `Publish "${documentTitle}" (v${version}). Readers and AI will see this version.`
                : actionType === "reject"
                  ? `Decline "${documentTitle}" (v${version}) for good. The author is told why.`
                  : `Send "${documentTitle}" (v${version}) back to the author. They are told what needs to change.`}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="review-note">
                <MessageSquare className="h-4 w-4 inline mr-2" />
                {actionType === "approve" ? "Note (optional)" : actionType === "reject" ? "Reason (required)" : "Feedback (required)"}
              </Label>
              <Textarea
                id="review-note"
                placeholder={
                  actionType === "approve"
                    ? "Add any notes for the author..."
                    : "Explain what changes are needed..."
                }
                value={note}
                onChange={(e) => setNote(e.target.value)}
                disabled={processing}
                className="min-h-[100px]"
              />
              {actionType === "changes" && (
                <p className="text-xs text-muted-foreground">
                  Providing clear feedback helps authors make the right changes.
                </p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleClose} disabled={processing}>
              Cancel
            </Button>
            <Button
              onClick={handleAction}
              disabled={processing}
              className={
                actionType === "approve"
                  ? "bg-green-600 hover:bg-green-700"
                  : actionType === "changes"
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-red-600 hover:bg-red-700"
              }
            >
              {processing ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : actionType === "approve" ? (
                <CheckCircle2 className="h-4 w-4 mr-2" />
              ) : (
                <XCircle className="h-4 w-4 mr-2" />
              )}
              {actionType === "approve" ? "Publish" : actionType === "reject" ? "Reject" : "Send back"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
