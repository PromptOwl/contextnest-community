/**
 * ReviewPane — the document under review, opened beside the queue
 * (CU-wdqcq05mhk). Replaces the read-only review modal: the reviewer reads the
 * pending text, compares it with what is published, sees why the author made
 * the change, and decides in place.
 *
 * Decisions are one step: Publish takes an optional comment inline,
 * Request changes takes a required reason inline. Edit draft hands off to the
 * document editor, where the edit-and-approve flow (CU-wdqcq04wnw) lives.
 */
import { displayNameFor } from "../../lib/person-name";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronRight,
  CornerUpLeft,
  Eye,
  FileDiff,
  FileText,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Send,
  SkipForward,
  X,
} from "lucide-react";
import * as api from "../../lib/api";
import { keys, reads, useNodeStewards } from "../../lib/queries";
import { decideWikiLinkAction } from "../../lib/wiki-preview";
import { parseServerDate } from "@/lib/dates";
import {
  defaultReviewTab,
  isReviewerOnly,
  readOnlyReason,
  requestChangesError,
  propertyChanges,
  reviewComparison,
  reviewedVersion,
  withPropertySummary,
  type ReviewPaneTab,
  type ReviewProperties,
} from "../../lib/review-pane";
import { MarkdownEditor } from "../MarkdownEditor";
import { ReviewChanges } from "./ReviewChanges";
import { ReviewProvenance, provenanceRows } from "./ReviewProvenance";
import { ReviewTaskDetails, isTaskLike } from "./ReviewTaskDetails";
import { summarizeChange } from "./change-summary";
import { rowDiffLines, tableRowDiff } from "../../lib/table-row-diff";
import { crumbFolders } from "../../lib/review-queues";
import { latestSendBack, reviewActivity } from "../../lib/review-activity";
import type { ReviewRequest } from "./ReviewQueue";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { isSentBack, statusWord } from "@/lib/lifecycle-status";
import { SEND_BACK_BUTTON_CLASS } from "@/lib/review-actions-style";

interface ReviewPaneProps {
  nestId: string;
  request: ReviewRequest;
  /** Lower-cased email of the caller, for the separation-of-duties message. */
  currentUser?: string;
  /** Edit draft hands off to approve-with-edits, which needs edit rights and
   *  refuses prime documents — offer it only when it can work. */
  canEditDocs: boolean;
  primeTags: string[];
  /** Always-include documents are prime too. */
  alwaysIncludeTags?: string[];
  /** `baseVersion`: the version of the body this pane is showing; pass it to
   *  api.approveNode so a newer save is refused, not published unread. */
  onApprove: (note: string | undefined, baseVersion: number | undefined) => Promise<void>;
  onRequestChanges: (note: string) => Promise<void>;
  /** Decline for good (reason required). Omit to hide Reject. */
  onReject?: (note: string) => Promise<void>;
  /** Pass over this one without deciding and open the next. Omit when there is
   *  no next, and the button is not shown. */
  onSkip?: () => void;
  /** Open the document in the editor (Edit, Save & approve). */
  onEditDraft: () => void;
  onOpenDocument: (nodeId: string) => void;
  onClose: () => void;
  /** "workspace": My Work's full-height layout, with the decision and Activity
   *  in a right rail. Default: the stacked pane of a nest's Review tab. */
  layout?: "stacked" | "workspace";
  nestName?: string;
  /** Workspace: the breadcrumb's nest name opens the nest. */
  onOpenNest?: () => void;
  /** Workspace: where this document stands. Default: in review. */
  state?: "review" | "draft" | "sent_back" | "rejected";
  /** Workspace: replaces the reviewer's decision (your own draft or submission). */
  panel?: ReactNode;
}

const STATE = {
  review: { label: statusWord("pending_review"), cls: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300", dot: "bg-amber-500" },
  draft: { label: statusWord("draft"), cls: "bg-muted text-muted-foreground", dot: "bg-muted-foreground" },
  sent_back: { label: statusWord("draft", "changes"), cls: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300", dot: "bg-red-500" },
  rejected: { label: statusWord("rejected"), cls: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300", dot: "bg-red-500" },
} as const;

function since(dateStr: string) {
  const date = parseServerDate(dateStr);
  if (!date) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function ReviewPane({
  nestId,
  request,
  currentUser,
  canEditDocs,
  primeTags,
  alwaysIncludeTags = [],
  onApprove,
  onRequestChanges,
  onReject,
  onSkip,
  onEditDraft,
  onOpenDocument,
  onClose,
  layout = "stacked",
  nestName,
  onOpenNest,
  state = "review",
  panel,
}: ReviewPaneProps) {
  const workspace = layout === "workspace";
  const qc = useQueryClient();
  const nodeId = request.nodeId;

  // Pending body + metadata, and which version is published.
  const { data: full, isLoading: bodyLoading } = useQuery(reads.node(nestId, nodeId));
  const { data: versions } = useQuery(reads.nodeVersions(nestId, nodeId));
  const node = full?.node;
  const body: string = node?.content ?? "";
  const pendingVersion = request.version;
  // What the reviewer compares against (PO-1678): a different published
  // version, or nothing — because the document is new, or because the version
  // under review is the published one sent for review again.
  const comparison = versions
    ? reviewComparison({
        approvedVersion: versions.approvedVersion ?? null,
        pendingVersion,
        versions: (versions.versions ?? []) as Array<{ version: number; status?: string }>,
      })
    : null;
  const approvedVersion = comparison?.kind === "changes" ? comparison.baseline : null;
  const hasPublished = approvedVersion != null;
  // The header's word for a change with nothing to compare against.
  const unbasedLabel = comparison?.kind === "republished" ? "already published" : "first version";

  // The published body is fetched only once there is one to compare against.
  const { data: published, isLoading: publishedLoading } = useQuery({
    queryKey: ["review-pane-published", nestId, nodeId, approvedVersion],
    queryFn: () => api.getNodeVersionContent(nestId, nodeId, approvedVersion as number),
    enabled: hasPublished,
  });
  const publishedBody = published?.content ?? null;
  // The pending version's properties come from the same read as the published
  // ones, so the two sides are built by one function: a live node read adds
  // computed fields (time in status) that no stored version has, and that
  // showed as a change on every review.
  const { data: pending, isLoading: pendingLoading } = useQuery({
    queryKey: ["review-pane-version", nestId, nodeId, pendingVersion],
    queryFn: () => api.getNodeVersionContent(nestId, nodeId, pendingVersion),
    enabled: hasPublished,
  });

  const [tab, setTab] = useState<ReviewPaneTab>("preview");
  // Pick the default tab once per document, after we know whether a
  // published version exists. A tab the reviewer chose is left alone.
  const [tabChosenFor, setTabChosenFor] = useState<string | null>(null);
  useEffect(() => {
    if (tabChosenFor === nodeId) return;
    // New document, versions still loading: drop the last document's tab.
    if (!versions) return setTab("preview");
    // Every surface opens on what changed; the full draft is one click away
    // (PO-1678 — My Work used to open on the whole document).
    setTab(defaultReviewTab({ approvedVersion, pendingVersion }));
    setTabChosenFor(nodeId);
  }, [versions, nodeId, approvedVersion, pendingVersion, tabChosenFor]);

  // Inline decisions: no second dialog.
  const [mode, setMode] = useState<"idle" | "approve" | "changes" | "reject">("idle");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  useEffect(() => {
    setMode("idle");
    setNote("");
    setError(null);
    setLinkError(null);
  }, [nodeId]);

  // The queue row can be stale: someone else decided it, the author withdrew
  // it, or (production, 2026-12-07) the review row and the document disagree.
  // The node read reports pending_review only while a pending review row
  // exists, and the server answers a decision on a resolved review with
  // NOT_IN_REVIEW. Either way: no Approve button, the real state, and the
  // one action that works.
  const [goneByServer, setGoneByServer] = useState(false);
  useEffect(() => setGoneByServer(false), [nodeId]);
  // Only "draft" and "rejected" are trusted from the read: a public-visibility
  // reviewer is served the approved body labelled "published" even while a
  // review is open, so "published" waits for the server's answer instead.
  const notInReview =
    state === "review" && (goneByServer || node?.status === "draft" || node?.status === "rejected");

  const lockedReason = readOnlyReason(request, currentUser);
  // Nest write access isn't enough: a reviewer/viewer steward on this document
  // can't author it (same rule as the editor's isReviewerOnly).
  const { data: stewardData } = useNodeStewards(nestId, nodeId);
  const canEditDraft =
    canEditDocs &&
    !!stewardData &&
    !isReviewerOnly(stewardData.stewards ?? [], currentUser) &&
    !!node &&
    !api.isPrimeNode(node, primeTags, alwaysIncludeTags);

  // po-1859: pin the first version shown; a later one waits for "Review vN".
  const [seen, setSeen] = useState<{ nodeId: string; version: number } | null>(null);
  // A version_changed refusal already told the reviewer (PO-1736): take the reloaded version as read.
  const [repin, setRepin] = useState(false);
  useEffect(() => {
    if (node?.version === undefined) return;
    if (seen?.nodeId !== nodeId) {
      setSeen({ nodeId, version: node.version });
      setRepin(false);
    } else if (repin && node.version !== seen.version) {
      setSeen({ nodeId, version: node.version });
      setRepin(false);
    }
  }, [node?.version, nodeId, seen?.nodeId, seen?.version, repin]);
  const reviewed = reviewedVersion(seen?.nodeId === nodeId ? seen.version : undefined, node?.version, request.version);

  const decide = async (kind: "approve" | "changes" | "reject") => {
    if (kind !== "approve") {
      const err = requestChangesError(note);
      if (err) {
        setMode(kind);
        setError(err);
        return;
      }
    }
    setProcessing(true);
    setError(null);
    try {
      // The version the reviewer read (po-1859), or while it loads the
      // request's, never none (an omitted version skips the check; R2-F4).
      if (kind === "approve") await onApprove(note.trim() || undefined, reviewed.publish);
      else if (kind === "reject" && onReject) await onReject(note.trim());
      else await onRequestChanges(note.trim());
    } catch (e) {
      const code = (e as api.ApiError)?.body?.code;
      if (code === "NOT_IN_REVIEW") setGoneByServer(true);
      else setError(e instanceof Error ? e.message : "That didn't go through. Try again.");
      // Gone from review, or the author saved since this pane loaded
      // (PO-1736): re-read the document and its request, so the pane shows
      // where it stands and the next Publish carries the new version. Any
      // other refusal leaves the pane as it is, with the server's words.
      if (code === "version_changed") setRepin(true);
      if (code === "NOT_IN_REVIEW" || code === "version_changed") {
        void qc.invalidateQueries({ queryKey: keys.node(nestId, nodeId) });
        void qc.invalidateQueries({ queryKey: keys.reviewQueue(nestId, "pending") });
      }
      if (code === "NOT_IN_REVIEW") void qc.invalidateQueries({ queryKey: keys.myWorkAll() });
    } finally {
      setProcessing(false);
    }
  };

  // Same wiki-link rule as the editor; reviewers can't create documents, so a
  // broken link gets a note rather than the create flow.
  const handleWikiLinkClick = async (
    title: string,
    _id: string | null,
    displayText?: string | null,
  ) => {
    setLinkError(null);
    try {
      const { nodes } = await qc.fetchQuery(reads.nodes(nestId));
      const action = decideWikiLinkAction(
        nodes as Array<{ id: string; title: string }>,
        title,
        false,
        displayText,
      );
      if (action.kind === "navigate") {
        onOpenDocument(action.node.id);
        return;
      }
      setLinkError(
        `"${action.title}" doesn't exist in this nest. Reviewers can't create new documents — ask an editor to add it.`,
      );
    } catch (e) {
      console.error("[ReviewPane] wiki-link lookup failed", nestId, title, e);
      setLinkError("Couldn't look up that document — try again later.");
    }
  };

  const title = request.title || node?.title || nodeId;
  const type: string | undefined = node?.type;
  const tabs: Array<{ key: ReviewPaneTab; label: string; icon: typeof Eye }> = hasPublished
    ? [
        { key: "changes", label: "Changes", icon: FileDiff },
        { key: "preview", label: "Full draft", icon: Eye },
        { key: "published", label: `Live version (v${approvedVersion})`, icon: FileText },
      ]
    : [{ key: "preview", label: "Full draft", icon: Eye }];
  if (workspace) {
    for (const t of tabs) {
      if (t.key === "published") t.label = `Published v${approvedVersion}`;
    }
  }
  const typeLabel = type ? type.charAt(0).toUpperCase() + type.slice(1) : null;
  const pendingProperties: ReviewProperties | null = pending?.properties ?? null;
  const changedProperties =
    published?.properties && pendingProperties ? propertyChanges(published.properties, pendingProperties) : [];
  const changeSummary =
    hasPublished && publishedBody != null
      ? withPropertySummary(summarizeChange(publishedBody, body || ""), changedProperties)
      : null;

  // The nest's people, so a version author or verdict is named by display
  // name, not email (PO-1640). Members-only read; empty otherwise.
  const roster = useQuery(reads.mentionable(nestId)).data?.people;
  const requester = request.requestedByName || displayNameFor(request.requestedBy, roster);
  const provenance = provenanceRows({
    requestedBy: requester,
    requestedAt: request.requestedAt,
    runId: request.runId,
    lastEdit: (node as { last_edit?: any } | undefined)?.last_edit ?? null,
  });
  const verdict: any = state === "sent_back" || state === "rejected" ? latestSendBack(versions?.versions ?? []) : null;
  const callout = verdict?.resolutionNote
    ? { tone: "back" as const, title: `${displayNameFor(verdict.resolvedBy, roster)} ${verdict.resolutionKind === "reject" ? "rejected this" : "asked for changes"}`, text: verdict.resolutionNote as string }
    : request.requestNote
      ? { tone: "note" as const, title: `${requester}’s note · submitted ${since(request.requestedAt)}`, text: request.requestNote }
      : null;

  const notInReviewBlock = (
    <NotInReviewNotice title={workspace ? undefined : title} status={node?.status} version={node?.version} resolutionKind={(node as any)?.resolutionKind} onOpenDocument={() => onOpenDocument(nodeId)} />
  );

  const decision = notInReview ? notInReviewBlock : lockedReason ? (
          <div className="flex gap-2 text-sm text-muted-foreground" data-testid="review-pane-readonly">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{lockedReason}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {mode !== "idle" && (
              <Textarea
                autoFocus
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  setError(null);
                }}
                disabled={processing}
                placeholder={
                  mode === "changes"
                    ? "What needs to change? (required)"
                    : mode === "reject"
                      ? "Why is this being rejected? (required)"
                      : "Comment for the author (optional)"
                }
                className="min-h-[72px] text-sm"
                data-testid="review-pane-note-input"
              />
            )}
            {error && <p className="text-xs text-destructive">{error}</p>}
            {reviewed.changedTo !== null && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900" role="alert" data-testid="review-pane-changed">
                <p>
                  Changed while you were away: you opened v{reviewed.publish}; the author saved v{reviewed.changedTo}, which is shown
                  now. Read it before you publish.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-1.5 h-7"
                  onClick={() => setSeen({ nodeId, version: reviewed.changedTo! })}
                  data-testid="review-pane-review-new"
                >
                  Review v{reviewed.changedTo}
                </Button>
              </div>
            )}
            <div className={workspace ? "flex flex-col-reverse items-stretch gap-2 [&_button]:w-full" : "flex flex-wrap items-center gap-2"}>
              <div className={workspace ? "flex flex-col items-stretch gap-1" : "mr-auto flex items-center gap-2"}>
                {mode === "idle" && canEditDraft && (
                  <Button
                    variant={workspace ? "outline" : "ghost"}
                    size={workspace ? "default" : "sm"}
                    disabled={processing}
                    onClick={onEditDraft}
                    data-testid="review-pane-edit"
                  >
                    <Pencil className="mr-1.5 h-4 w-4" /> Edit draft
                  </Button>
                )}
                {mode === "idle" && onSkip && (
                  <Button
                    // po-1795: bordered like Edit draft beside it in the panel.
                    variant={workspace ? "outline" : "ghost"}
                    size={workspace ? "default" : "sm"}
                    disabled={processing}
                    onClick={onSkip}
                    data-testid="review-pane-skip"
                    title="Leave this for later and open the next change. It stays in your queue."
                  >
                    <SkipForward className="mr-1.5 h-4 w-4" /> Skip
                  </Button>
                )}
                {mode === "idle" && (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                    onClick={() => setMode("approve")}
                  >
                    Add a comment
                  </button>
                )}
                {mode !== "idle" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={processing}
                    onClick={() => {
                      setMode("idle");
                      setNote("");
                      setError(null);
                    }}
                    data-testid="review-pane-cancel"
                  >
                    Cancel
                  </Button>
                )}
              </div>
              {onReject && mode !== "approve" && mode !== "changes" && (
                <Button
                  // po-1795: a bordered button like the others, red as the destructive one.
                  variant="outline"
                  size={workspace ? "default" : "sm"}
                  className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  disabled={processing}
                  onClick={() => (mode === "reject" ? decide("reject") : setMode("reject"))}
                  data-testid="review-pane-reject"
                  title="Decline this for good. The author is told it is not coming back in this form."
                >
                  {processing && mode === "reject" ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <X className="mr-1.5 h-4 w-4" />
                  )}
                  {mode === "reject" ? "Reject with reason" : "Reject"}
                </Button>
              )}
              {mode !== "approve" && mode !== "reject" && (
                <Button
                  variant="outline"
                  className={SEND_BACK_BUTTON_CLASS}
                  disabled={processing}
                  onClick={() => (mode === "changes" ? decide("changes") : setMode("changes"))}
                  data-testid="review-pane-request-changes"
                  title="Send it back to the author with a reason. They are expected to revise it."
                >
                  {processing && mode === "changes" ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CornerUpLeft className="mr-2 h-4 w-4" />
                  )}
                  {mode === "changes" ? "Send back to author" : "Request changes"}
                </Button>
              )}
              {mode !== "changes" && mode !== "reject" && (
                <Button
                  className="bg-green-600 text-white shadow-sm hover:bg-green-700 focus-visible:ring-green-600"
                  disabled={processing || bodyLoading || !versions || reviewed.changedTo !== null}
                  onClick={() => decide("approve")}
                  data-testid="review-pane-approve"
                  title="Publishes the change you are reading as the live version."
                >
                  {processing ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                  )}
                  {mode === "approve" ? "Post comment & publish" : "Publish"}
                </Button>
              )}
            </div>
          </div>
        );

  const textCard = (
      <div className="min-w-0">
        {/* The text, three ways. */}
        <div className="min-w-0">
          {comparison?.kind === "new" && state === "review" && (
            // A first version has nothing to compare against: say so, so the
            // full document is not mistaken for "the diff failed" (PO-1678).
            <p
              className="mb-3 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
              data-testid="review-pane-new-document"
            >
              <span className="font-medium">New document.</span> Nothing is published yet, so everything below is new.
            </p>
          )}
          {comparison?.kind === "republished" && state === "review" && (
            // A published document sent for review again is not new, and has
            // no earlier text to compare with: v{n} is what readers see now.
            <p
              className="mb-3 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
              data-testid="review-pane-already-published"
            >
              <span className="font-medium">Already published.</span> v{comparison.version} is the published version, sent
              for review again, so there are no changes to show. The full document is below.
            </p>
          )}
          {(workspace || tabs.length > 1) && (
            <div className="mb-3 flex gap-1 border-b" role="tablist">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  onClick={() => setTab(t.key)}
                  data-testid={`review-pane-tab-${t.key}`}
                  className={cn(
                    "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors",
                    tab === t.key
                      ? "border-primary font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <t.icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              ))}
            </div>
          )}
          {linkError && (
            <div className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
              {linkError}
            </div>
          )}
          <div className="rounded-lg border bg-background">
            {bodyLoading || (tab !== "preview" && publishedLoading) || (tab === "changes" && pendingLoading) ? (
              // Never let "still loading" read as "empty": approving on an
              // empty box is the one mistake this pane must not invite.
              <p className="p-4 text-sm text-muted-foreground">Loading content…</p>
            ) : tab === "changes" ? (
              publishedBody == null ? (
                <p className="p-4 text-sm text-muted-foreground">
                  The published version can't be reconstructed, so there's nothing to compare.
                </p>
              ) : (
                <ReviewChanges
                  before={{ body: publishedBody, properties: published?.properties ?? null }}
                  after={{ body: body || "", properties: pendingProperties }}
                  baselineVersion={approvedVersion as number}
                  pendingVersion={pendingVersion}
                  docKey={nodeId}
                  onOpenFull={() => setTab("preview")}
                >
                  {type === "table" && <TableRowChanges before={publishedBody} after={body || ""} />}
                </ReviewChanges>
              )
            ) : (
              (tab === "published" ? publishedBody : body)?.trim() ? (
              <MarkdownEditor
                compact
                // Remount per document and per tab, or TipTap keeps the
                // previous body on swap.
                key={`${nodeId}:${tab}`}
                content={(tab === "published" ? publishedBody : body) || ""}
                onChange={() => {}}
                editable={false}
                nestId={nestId}
                onWikiLinkClick={handleWikiLinkClick}
              />
              ) : (
                <p className="p-4 text-sm text-muted-foreground" data-testid="review-pane-empty-body">
                  This {typeLabel ? typeLabel.toLowerCase() : "document"} has no written description. What you are
                  publishing is in the details above.
                </p>
              )
            )}
          </div>
        </div>

      </div>
  );

  if (workspace) {
    return (
      <div className="min-w-0 space-y-4" data-testid="review-pane">
        <div>
          <div className="flex items-center gap-2">
            <nav aria-label="Location" className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {/* Nest › folders › the document, by its title: the nest and the
                  document are links (#768 walk-through W-5). */}
              {nestName && (
                <span className="flex items-center gap-1.5">
                  {onOpenNest ? (
                    <button type="button" className="hover:text-foreground hover:underline" onClick={onOpenNest}>
                      {nestName}
                    </button>
                  ) : (
                    nestName
                  )}
                  <ChevronRight className="h-3 w-3 opacity-50" aria-hidden />
                </span>
              )}
              {crumbFolders(nodeId).map((c, i) => (
                <span key={i} className="flex items-center gap-1.5">
                  {c}
                  <ChevronRight className="h-3 w-3 opacity-50" aria-hidden />
                </span>
              ))}
              <button
                type="button"
                className="font-medium text-foreground hover:underline"
                onClick={() => onOpenDocument(nodeId)}
                data-testid="review-pane-crumb-document"
              >
                {title}
              </button>
            </nav>
            <Button variant="ghost" size="icon" className="h-8 w-8 lg:hidden" onClick={onClose} aria-label="Close review">
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-xl font-semibold leading-tight">{title}</h2>
            <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium", STATE[state].cls)}>
              <span className={cn("h-1.5 w-1.5 rounded-full", STATE[state].dot)} aria-hidden />
              {STATE[state].label}
            </span>
            {type && (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-primary">
                {type}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            <span className="font-medium text-foreground/80">{requester}</span>
            {" · "}
            {hasPublished ? `based on v${approvedVersion}` : unbasedLabel}
            {" · "}v{pendingVersion}
            {" · "}
            {state === "review" ? "submitted" : "updated"} {since(request.requestedAt)}
            {hasPublished && (
              <>
                {" · "}
                <button type="button" className="text-primary hover:underline" onClick={() => setTab("published")}>
                  view published v{approvedVersion}
                </button>
              </>
            )}
          </p>
        </div>

        {callout && (
          <div
            className={cn(
              "flex gap-3 rounded-lg border px-4 py-3 text-sm",
              callout.tone === "back"
                ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30"
                : "border-primary/30 bg-primary/5",
            )}
            data-testid="review-pane-note"
          >
            {callout.tone === "back" ? (
              <CornerUpLeft className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden />
            ) : (
              <Send className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
            )}
            <div className="min-w-0">
              <p className="text-xs font-medium">{callout.title}</p>
              <p className="mt-0.5 whitespace-pre-wrap">{callout.text}</p>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-5 xl:grid xl:grid-cols-[minmax(0,1fr)_260px]">
          <div className="order-2 min-w-0 space-y-3 xl:order-1">
            {isTaskLike(node as any) && <ReviewTaskDetails node={node as any} />}
            {changeSummary && (
              <p className="text-sm text-muted-foreground" data-testid="review-pane-change-summary">
                <span className="font-medium text-foreground">What changed: </span>
                {changeSummary}
              </p>
            )}
            {textCard}
          </div>
          <aside className="order-1 space-y-4 xl:order-2 xl:sticky xl:top-0 xl:self-start">
            <div className="rounded-lg border bg-card p-4 shadow-sm">
              {notInReview ? notInReviewBlock : panel ?? (
                <>
                  <p className="text-sm font-semibold">Waiting for review</p>
                  <p className="mb-3 mt-0.5 text-xs text-muted-foreground">
                    A reviewer can publish it, or send it back with feedback.
                  </p>
                  {decision}
                </>
              )}
            </div>
            <div className="rounded-lg border bg-card p-4 shadow-sm" data-testid="review-pane-activity">
              <p className="mb-3 text-sm font-semibold">Activity</p>
              <ol className="space-y-3">
                {reviewActivity(
                  (versions?.versions ?? []) as any[],
                  state === "review" ? { by: requester, at: request.requestedAt, note: request.requestNote } : null,
                ).map((e) => {
                  const Icon = { edited: Plus, submitted: Send, approved: CheckCircle2, changes: CornerUpLeft, rejected: X }[e.kind];
                  return (
                    <li key={e.key} className="flex gap-2.5 text-xs">
                      <span
                        className={cn(
                          "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                          e.kind === "submitted"
                            ? "bg-amber-100 text-amber-700"
                            : e.kind === "approved"
                              ? "bg-green-100 text-green-700"
                              : e.kind === "edited"
                                ? "bg-muted text-muted-foreground"
                                : "bg-red-100 text-red-700",
                        )}
                      >
                        <Icon className="h-3 w-3" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-muted-foreground">
                          <span className="font-medium text-foreground">{displayNameFor(e.who, roster)}</span> {e.text}
                          {e.at && ` · ${since(e.at)}`}
                        </p>
                        {e.note && <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted/60 px-2 py-1.5">{e.note}</p>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">Where this came from</summary>
              <div className="mt-2 space-y-2">
                {provenance.map((r) => (
                  <p key={r.label} className="break-words">
                    <span className="capitalize text-muted-foreground">{r.label}: </span>
                    {r.value}
                  </p>
                ))}
              </div>
            </details>
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="review-pane">
      {/* Header: what this is, who sent it, what it changes. */}
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold leading-tight">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            From <span className="font-medium text-foreground/80">{requester}</span> ·{" "}
            {since(request.requestedAt)}
            {" · "}
            {hasPublished ? `edits live v${approvedVersion} into v${pendingVersion}` : unbasedLabel}
            {typeLabel && <> · {typeLabel}</>}
          </p>
          <p
            className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/70"
            title={nodeId}
          >
            {nodeId}
          </p>
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose} aria-label="Close review">
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Why the author made the change, in full. */}
      {request.requestNote && (
        <div
          className="flex gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm dark:border-blue-900 dark:bg-blue-950/40"
          data-testid="review-pane-note"
        >
          <Send className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
          <div className="min-w-0">
            <p className="text-xs font-medium text-blue-800 dark:text-blue-300">
              {requester}&rsquo;s note
            </p>
            <p className="mt-0.5 whitespace-pre-wrap">{request.requestNote}</p>
          </div>
        </div>
      )}

      <ReviewProvenance
        requestedBy={requester}
        requestedAt={request.requestedAt}
        runId={request.runId}
        lastEdit={(node as { last_edit?: any } | undefined)?.last_edit ?? null}
      />

      {isTaskLike(node as any) && <ReviewTaskDetails node={node as any} />}

      {changeSummary && (
        <p
          className="rounded-lg border bg-muted/40 px-4 py-2 text-sm"
          data-testid="review-pane-change-summary"
        >
          <span className="font-medium">What changed: </span>
          {changeSummary}
        </p>
      )}

      {textCard}

      {/* Decision bar: sticks to the bottom of the screen so the decision never
          scrolls away from the change, however long the diff. */}
      <div
        className="sticky bottom-0 z-10 -mx-1 rounded-lg border bg-background/95 p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] backdrop-blur"
        data-testid="review-pane-actions"
      >
        {decision}
      </div>
    </div>
  );
}

/** A table draft's changes by row (added / changed / removed, by `:key`),
 *  above the line diff. Renders nothing when a keyed diff would mislead. */
function TableRowChanges({ before, after }: { before: string; after: string }) {
  const diff = tableRowDiff(before, after);
  if (!diff) return null;
  return (
    <div className="border-b px-4 py-3" data-testid="review-pane-row-diff">
      <p className="mb-1 text-xs font-medium text-muted-foreground">Row changes (by {diff.keyColumn})</p>
      <ul className="space-y-0.5 font-mono text-xs">
        {rowDiffLines(diff).map((line, i) => (
          <li
            key={i}
            className={cn(
              line.startsWith("+") && "text-green-700 dark:text-green-400",
              line.startsWith("-") && "text-red-700 dark:text-red-400",
              line.startsWith("~") && "text-amber-700 dark:text-amber-400",
            )}
          >
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A change that is no longer in review: what happened and the one action that
 * works. Shared by the review pane and My Work, so neither offers Approve on a
 * review the server no longer has.
 */
export function NotInReviewNotice({
  title,
  status,
  version,
  resolutionKind,
  onOpenDocument,
  onClose,
}: {
  /** The document it is about, when the card stands on its own (My Work,
   *  after the row has gone): without it the card named nothing (W-4). */
  title?: string;
  status?: string | null;
  version?: number | null;
  /** How its review ended (GET /nodes/:id `resolutionKind`). */
  resolutionKind?: string | null;
  onOpenDocument: () => void;
  onClose?: () => void;
}) {
  return (
    <div className="space-y-2" data-testid="review-pane-not-in-review">
      <p className="text-sm font-semibold">Not waiting for review</p>
      {title && <p className="text-sm font-medium" data-testid="review-pane-not-in-review-title">{title}</p>}
      <p className="text-xs text-muted-foreground">{notInReviewText(status, version, resolutionKind)}</p>
      <div className="flex flex-col gap-2">
        <Button variant="outline" size="sm" onClick={onOpenDocument} data-testid="review-pane-open-document">
          <FileText className="mr-2 h-4 w-4" aria-hidden /> Open document
        </Button>
        {onClose && (
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

/** What happened to a change that is no longer in review, in one sentence. */
export function notInReviewText(status?: string | null, version?: number | null, resolutionKind?: string | null): string {
  if (isSentBack(status, resolutionKind)) {
    return "It was sent back to the author. They can revise it and submit it again.";
  }
  if (status === "published" || status === "approved") {
    return `It was already published${version ? `: version ${version} is live` : ""}. Open the document to see it.`;
  }
  if (status === "rejected") {
    return "A reviewer rejected it for good. The author can start a new review.";
  }
  return "It was withdrawn or changed, so there is nothing to publish right now. Open the document to see where it stands.";
}
