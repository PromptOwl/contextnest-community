/**
 * The nest's Stream (PO-1629, One nest shape story 2; mock frame 4): one list
 * for what the Activity, Review queue and External edits tabs used to hold.
 *
 *   - Filters: Needs your decision (with its count), Everything, Documents,
 *     Apps and tables, Agents, Made outside the app, People.
 *   - A draft in review shows its changed lines with Publish / Edit / Reject;
 *     an edit made outside the app is labelled so, with Accept / Reject. Both
 *     call the existing endpoints (approve / reject, external-edits approve /
 *     reject); a viewer who may not decide sees the item with no buttons.
 *   - What was decided moves under "Earlier, already decided" with who decided.
 *
 * The list comes from GET /nests/:id/stream (reads.nestStream), which keeps
 * only documents the viewer can read and counts only what they may decide.
 */
import { fieldChangeDetail, fieldChangeVerb } from "../../../../src/governance/stream-phrase";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, GitBranch, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import * as api from "../../lib/api";
import { reads } from "../../lib/queries";
import { refreshAfterDecision } from "../../lib/decision-refresh";
import { relTime } from "../../lib/dates";
import { STREAM_FILTERS, STREAM_FILTER_LABELS, type StreamFilter } from "../../lib/nest-tabs";

interface Props {
  nestId: string;
  filter: StreamFilter;
  onFilterChange: (filter: StreamFilter) => void;
  onOpenDocument: (nodeId: string) => void;
  /** Deletion flags, which only the nest's admins resolve: shown under Needs your decision. */
  pendingDeletions?: api.DeletionRequest[];
  onResolveDeletion?: (request: api.DeletionRequest, action: "delete" | "decline") => void;
  /** After a decision here, so the page around it re-reads what it holds
   *  itself (the nest page's review queue and header counts). */
  onDecided?: () => void;
}

const AVATAR_TONES = ["bg-indigo-700", "bg-teal-700", "bg-violet-600", "bg-sky-700", "bg-rose-700", "bg-amber-700"];

function tone(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

function who(name: string | null, email: string | null): string {
  return name || (email ? email.split("@")[0] : "Someone");
}

function Avatar({ label, outside }: { label: string; outside?: boolean }) {
  if (outside) {
    return (
      <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-700 text-white">
        <GitBranch className="h-4 w-4" />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sm font-semibold text-white", tone(label))}
    >
      {label.charAt(0).toUpperCase()}
    </span>
  );
}

type LabelTone = "blue" | "orange" | "green" | "red" | "slate" | "violet";
const LABEL_TONES: Record<LabelTone, string> = {
  blue: "bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300",
  orange: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
  green: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
  red: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
  slate: "bg-muted text-muted-foreground",
  violet: "bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300",
};

function Label({ children, tone: t }: { children: string; tone: LabelTone }) {
  return <span className={cn("mr-2 rounded px-1.5 py-0.5 text-xs font-semibold", LABEL_TONES[t])}>{children}</span>;
}

/** "out-of-band-edit" means the file changed on disk; a named source says where. */
function sourceText(source: string | null): string {
  if (!source || source === "out-of-band-edit") return "changed outside the app";
  return `changed in ${source}`;
}

function Diff({ item }: { item: api.NestStreamDecision }) {
  if (item.changes.length === 0) return null;
  return (
    <div className="mt-2 overflow-x-auto rounded-md bg-muted/70 px-3 py-2 font-mono text-[13px] leading-6" data-testid="nest-stream-diff">
      {item.changes.map((c, i) => (
        <div
          key={i}
          className={cn(
            "whitespace-pre-wrap break-words",
            c.op === "+" ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 line-through dark:text-red-400",
          )}
        >
          {c.op === "+" ? "+ " : "- "}
          {c.text}
        </div>
      ))}
      {item.more_changes > 0 && (
        <div className="text-muted-foreground">
          {item.more_changes} more changed {item.more_changes === 1 ? "line" : "lines"}
        </div>
      )}
    </div>
  );
}

function PendingItem({
  nestId,
  item,
  onOpenDocument,
  onDecided,
}: {
  nestId: string;
  item: api.NestStreamDecision;
  onOpenDocument: (nodeId: string) => void;
  onDecided: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const outside = item.kind === "external_edit";
  const by = who(item.by_name, item.by);

  const accept = async () => {
    setBusy("accept");
    try {
      if (outside) await api.approveExternalEdit(nestId, item.document_id, item.suggestion_id!);
      else await api.approveNode(nestId, item.document_id);
      toast.success(outside ? `Accepted the edit to ${item.title}` : `Published ${item.title}`);
      await onDecided();
    } catch (e) {
      toast.error((e as Error)?.message || "Could not decide it");
    } finally {
      setBusy(null);
    }
  };
  const reject = async () => {
    if (!reason.trim()) return;
    setBusy("reject");
    try {
      if (outside) await api.rejectExternalEdit(nestId, item.document_id, item.suggestion_id!, reason.trim());
      else await api.rejectNode(nestId, item.document_id, reason.trim(), "reject");
      toast.success(`Rejected ${outside ? "the edit to " : ""}${item.title}`);
      setRejecting(false);
      setReason("");
      await onDecided();
    } catch (e) {
      toast.error((e as Error)?.message || "Could not reject it");
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="flex gap-3 border-b py-4 last:border-b-0" data-testid="nest-stream-pending" data-kind={item.kind}>
      <Avatar label={by} outside={outside} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 text-sm leading-6">
            {outside ? <Label tone="orange">Made outside the app</Label> : <Label tone="blue">Draft</Label>}
            <button
              type="button"
              className="font-semibold hover:underline"
              onClick={() => onOpenDocument(item.document_id)}
            >
              {item.title}
            </button>
            <span className="text-muted-foreground">
              {" · "}
              {outside ? `${sourceText(item.source)} by ${by}` : `proposed by ${by}`}
              {item.note && !outside ? ` · “${item.note}”` : ""}
            </span>
          </p>
          <time className="shrink-0 text-xs text-muted-foreground">{relTime(item.at)}</time>
        </div>
        <Diff item={item} />
        {item.can_decide && !rejecting && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void accept()} disabled={!!busy} data-testid="nest-stream-accept">
              {busy === "accept" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}
              {outside ? "Accept the edit" : "Publish"}
            </Button>
            {!outside && (
              <Button size="sm" variant="outline" onClick={() => onOpenDocument(item.document_id)} data-testid="nest-stream-edit">
                Edit
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setRejecting(true)} disabled={!!busy} data-testid="nest-stream-reject">
              Reject
            </Button>
          </div>
        )}
        {item.can_decide && rejecting && (
          <div className="mt-3 space-y-2" data-testid="nest-stream-reject-form">
            <Textarea
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={outside ? "Why is this edit rejected?" : "What needs to change?"}
              aria-label="Reason"
              className="min-h-[64px] text-sm"
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void reject()}
                disabled={!reason.trim() || !!busy}
                data-testid="nest-stream-reject-confirm"
              >
                {busy === "reject" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Reject
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

type EarlierRow =
  | { at: string; decision: api.NestStreamDecision }
  | { at: string; activity: api.NestStreamActivity };

const APP_TYPES = new Set(["artifact", "app", "table", "board", "view", "dashboard", "workflow"]);

function EarlierItem({ row, onOpenDocument }: { row: EarlierRow; onOpenDocument: (nodeId: string) => void }) {
  if ("decision" in row) {
    const d = row.decision;
    const v = d.decided!;
    const decider = who(v.by_name, v.by);
    const outside = d.kind === "external_edit";
    const verb = v.status === "rejected" ? "rejected" : outside ? "accepted" : "published";
    return (
      <li className="flex gap-3 border-b py-3.5 last:border-b-0" data-testid="nest-stream-decided" data-kind={d.kind}>
        <Avatar label={decider} />
        <p className="min-w-0 flex-1 text-sm leading-6">
          {v.status === "rejected" ? (
            <Label tone="red">Rejected</Label>
          ) : outside ? (
            <Label tone="orange">Made outside the app</Label>
          ) : (
            <Label tone="green">Published</Label>
          )}
          <span>{decider} </span>
          <span className="text-muted-foreground">{verb} </span>
          <button type="button" className="font-semibold hover:underline" onClick={() => onOpenDocument(d.document_id)}>
            {d.title}
          </button>
          {!outside && d.by && <span className="text-muted-foreground"> · proposed by {who(d.by_name, d.by)}</span>}
          {v.status === "rejected" && v.note && <span className="text-muted-foreground"> · “{v.note}”</span>}
        </p>
        <time className="shrink-0 text-xs text-muted-foreground">{relTime(v.at)}</time>
      </li>
    );
  }
  const a = row.activity;
  const name = who(a.by_name, a.by);
  const app = APP_TYPES.has(a.type);
  const verb =
    a.status === "pending_review"
      ? "submitted for review"
      : a.kind === "created"
        ? "created"
        : a.kind === "fields"
          ? fieldChangeVerb(a.fields)
          : a.kind === "approved" || a.kind === "published"
          ? "published"
          : a.kind === "rejected"
            ? "got changes requested on"
            : "updated";
  return (
    <li className="flex gap-3 border-b py-3.5 last:border-b-0" data-testid="nest-stream-activity">
      <Avatar label={name} />
      <p className="min-w-0 flex-1 text-sm leading-6">
        {app ? (
          <Label tone="green">App</Label>
        ) : a.type === "task" ? (
          <Label tone="violet">Task</Label>
        ) : a.by_agent ? (
          <Label tone="slate">Agent</Label>
        ) : null}
        <span>{name} </span>
        <span className="text-muted-foreground">{verb} </span>
        <button type="button" className="font-semibold hover:underline" onClick={() => onOpenDocument(a.document_id)}>
          {a.title}
        </button>
        {a.kind === "fields" && fieldChangeDetail(a.fields) && <span className="text-muted-foreground"> {fieldChangeDetail(a.fields)}</span>}
      </p>
      <time className="shrink-0 text-xs text-muted-foreground">{relTime(a.at)}</time>
    </li>
  );
}

function sortKey(at: string): string {
  return at.replace(" ", "T");
}

export function NestStream({ nestId, filter, onFilterChange, onOpenDocument, pendingDeletions = [], onResolveDeletion, onDecided: onDecidedProp }: Props) {
  const qc = useQueryClient();
  const page = useQuery(reads.nestStream(nestId, filter));
  const count = useQuery(reads.nestDecisionCount(nestId));
  const needs = page.data?.needs_decision ?? count.data?.needs_decision ?? 0;
  const deletions = filter === "needs" || filter === "everything" ? pendingDeletions : [];
  const pending = page.data?.pending ?? [];
  const earlier: EarlierRow[] = [
    ...(page.data?.decided ?? []).map((d) => ({ at: d.decided!.at, decision: d })),
    ...(page.data?.activity ?? []).map((a) => ({ at: a.at, activity: a })),
  ].sort((x, y) => sortKey(y.at).localeCompare(sortKey(x.at)));

  // A decision changes the list, every count of what waits (here, the nest
  // page's header, My Work, the Home rail) and the documents.
  const onDecided = async () => {
    await refreshAfterDecision(qc, nestId);
    onDecidedProp?.();
  };

  return (
    <div className="space-y-2" data-testid="nest-stream">
      <div role="tablist" aria-label="Stream filters" className="flex flex-wrap gap-2 pb-1">
        {STREAM_FILTERS.map((f) => {
          const selected = filter === f;
          return (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`nest-stream-filter-${f}`}
              onClick={() => !selected && onFilterChange(f)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            >
              {STREAM_FILTER_LABELS[f]}
              {f === "needs" && needs > 0 && (
                <span
                  data-testid="nest-stream-needs-count"
                  className={cn(
                    "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold",
                    selected ? "bg-primary-foreground/20 text-primary-foreground" : "bg-orange-100 text-orange-700",
                  )}
                >
                  {needs}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {page.isLoading ? (
        <div className="flex justify-center py-12" data-testid="nest-stream-loading">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : page.isError ? (
        <p className="py-12 text-center text-sm text-muted-foreground">Could not load the stream. Try again in a moment.</p>
      ) : (
        <>
          {(pending.length > 0 || deletions.length > 0) && (
            <ul aria-label="Waiting" className="border-b">
              {pending.map((item) => (
                <PendingItem key={item.id} nestId={nestId} item={item} onOpenDocument={onOpenDocument} onDecided={onDecided} />
              ))}
              {deletions.map((r) => (
                <li key={r.id} className="flex gap-3 border-b py-4 last:border-b-0" data-testid="nest-stream-deletion">
                  <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-red-50 text-red-700">
                    <Trash2 className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm leading-6">
                      <Label tone="red">Deletion request</Label>
                      <button type="button" className="font-semibold hover:underline" onClick={() => onOpenDocument(r.nodeId)}>
                        {r.title || r.nodeId}
                      </button>
                      <span className="text-muted-foreground">
                        {" · "}
                        {r.requestedBy} · “{r.reason}”
                      </span>
                    </p>
                    {onResolveDeletion && (
                      <div className="mt-3 flex gap-2">
                        <Button size="sm" variant="destructive" onClick={() => onResolveDeletion(r, "delete")}>
                          {r.targetType === "nest_archive" ? "Archive" : "Delete"}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => onResolveDeletion(r, "decline")}>
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {filter === "needs" && pending.length === 0 && deletions.length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground" data-testid="nest-stream-nothing-waits">
              Nothing waits on your decision.
            </p>
          )}
          {earlier.length > 0 && (
            <section aria-labelledby="nest-stream-earlier" className="pt-3">
              <h2 id="nest-stream-earlier" className="text-xs font-medium text-muted-foreground">
                Earlier, already decided
              </h2>
              <ul className="border-b">
                {earlier.map((row) => (
                  <EarlierItem
                    key={"decision" in row ? row.decision.id : row.activity.id}
                    row={row}
                    onOpenDocument={onOpenDocument}
                  />
                ))}
              </ul>
            </section>
          )}
          {filter !== "needs" && pending.length === 0 && earlier.length === 0 && (
            <p className="py-12 text-center text-sm text-muted-foreground" data-testid="nest-stream-empty">
              Nothing here yet.
            </p>
          )}
        </>
      )}
    </div>
  );
}
