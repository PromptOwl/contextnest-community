/**
 * My Work's Reader comments (CU-wdqcq01xc2): what public readers wrote on
 * documents the caller may approve, waiting to be published or rejected.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { APPROVE_BUTTON_CLASS, REJECT_BUTTON_CLASS } from "@/lib/review-actions-style";
import * as api from "../../lib/api";
import { relTime } from "../../lib/dates";
import { keys } from "../../lib/queries";
import { EmptyState } from "../EmptyState";

export function ReaderCommentRows({
  comments,
  onOpen,
}: {
  comments: api.PendingPublicComment[];
  onOpen: (c: api.PendingPublicComment) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (c: api.PendingPublicComment, decision: "approved" | "rejected") => {
    setBusy(c.id);
    try {
      await api.moderateAnnotationComment(c.nestId, c.nodeId, c.threadId, c.id, decision, c.body);
      toast.success(decision === "approved" ? "Comment published" : "Comment rejected");
    } catch (e: any) {
      toast.error(e?.message || "Could not save your decision");
    } finally {
      // Also after a refusal: the comment was edited or decided elsewhere.
      await qc.invalidateQueries({ queryKey: keys.readerComments() });
      setBusy(null);
    }
  };
  if (comments.length === 0) {
    return (
      <EmptyState compact title="No reader comments waiting." hint="Comments public readers leave on your documents show up here before anyone else sees them." testId="my-work-tab-empty" />
    );
  }
  return (
    <ul className="divide-y rounded-lg border" aria-label="Reader comments" data-testid="my-work-reader-comments">
      {comments.map((c) => (
        <li key={c.id} className="flex flex-wrap items-start gap-3 px-4 py-3" data-testid="my-work-reader-comment">
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{c.author}</span> on{" "}
              <button type="button" className="text-primary hover:underline" onClick={() => onOpen(c)}>
                {c.title}
              </button>{" "}
              · {c.nestName} · {relTime(c.createdAt)}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{c.body}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" className={APPROVE_BUTTON_CLASS} disabled={busy !== null} onClick={() => void decide(c, "approved")} data-testid="my-work-reader-comment-approve">
              Approve
            </Button>
            <Button size="sm" variant="outline" className={REJECT_BUTTON_CLASS} disabled={busy !== null} onClick={() => void decide(c, "rejected")} data-testid="my-work-reader-comment-reject">
              Reject
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
