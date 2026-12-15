/**
 * VersionHistory — ported from packages/ui-components/src/DocumentViewer/VersionHistory.tsx
 * Adapted: `versions` and callbacks passed as props (no server-action imports).
 */
import React, { useState } from "react";
import { History, RotateCcw, ArrowLeft, ChevronRight, Loader2, CheckCircle2, XCircle, Eye, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { DiffViewer } from "./DiffViewer";
import { unifiedDiff } from "./diff-util";
import { resolveBody } from "./version-body";
import { DocumentViewer } from "../DocumentViewer";
import { parseServerDate } from "@/lib/dates";
import { formatClient, type ClientAttribution } from "@/lib/client-attribution";
import { versionAgent, clientTitle } from "@/lib/version-author";
import { NEVER_PUBLISHED_HINT } from "./version-hints";
import { verdictWord } from "@/lib/lifecycle-status";

export interface Version {
  version: number;
  content?: string;
  /**
   * This version's change log — the unified diff taking the previous version to
   * this one, as stored by the engine. Absent for a keyframe (a full snapshot,
   * so there is no patch) and for v1.
   */
  diff?: string;
  editedBy: string;
  /** The writer's display name, when they set one (#768 W3-2). */
  editedByName?: string;
  /** Display name when `editedBy` is a named system's generated address. */
  editedBySystem?: string;
  editedAt: string;
  changeNote?: string;
  status: "draft" | "pending_review" | "approved" | "published" | "rejected";
  /** Email of the steward who approved or rejected this version, when one
   *  has resolved a review. Drives the "Published by …" hint in the row. */
  resolvedBy?: string;
  /** The reviewer's display name, when they set one. */
  resolvedByName?: string;
  resolutionStatus?: "approved" | "rejected" | string;
  /** For a rejected version: "changes" (sent back) or "reject" (declined). */
  resolutionKind?: "changes" | "reject" | string;
  /** The reviewer's own note on that verdict — the rejection reason, or an
   *  approver's comment. Rendered in the row so it isn't buried behind a click. */
  resolutionNote?: string;
  /**
   * Caller attribution for the write that sealed this version (spec §9.4):
   * which agent, in which session, plus any custom keys. Absent when the write
   * carried none — most human saves through this UI do.
   *
   * Rendered NEXT TO "By:", never instead of it: `editedBy` is the authoring
   * identity the server authenticated, this is what the caller said about
   * itself.
   */
  client?: ClientAttribution;
}

/**
 * A verdict on an out-of-band (direct filesystem) edit.
 *
 * Only rejections are rendered here. An approval commits a version, so it
 * already appears in the list below as a real row — one that carries a diff
 * and a body — and showing it twice in two different visual treatments reads
 * as a duplicate rather than as an audit trail. The approve verdicts still
 * ride along in the API response for anything auditing the log directly.
 */
export interface ExternalEditVerdict {
  suggestion_id: string;
  status: "approved" | "rejected";
  actor: string;
  at: string;
  /** Rejection reason, or the approver's comment when they left one. */
  note?: string;
  source?: string;
}

interface VersionHistoryProps {
  versions: Version[];
  currentVersion: number;
  approvedVersion?: number | null;
  /** Verdicts on external edits, oldest first. Rejections render newest
   *  first; approvals are left to their own version row. */
  externalEditVerdicts?: ExternalEditVerdict[];
  loading?: boolean;
  onRestore?: (versionNumber: number) => Promise<void>;
  /**
   * Throw away the unreviewed edits sitting on top of the approved version.
   *
   * Offered only when there IS an approved version to fall back to — the same
   * action on a never-published document deletes it, and that decision belongs
   * to the document's own Delete, not to a panel about its history.
   */
  onDiscard?: () => Promise<void>;
  /**
   * How the preview pane renders a version's full body. "markdown" (default)
   * renders through DocumentViewer; "source" shows the raw text in a <pre> —
   * used for HTML artifacts, whose body is not markdown. Diffs are raw-text
   * either way.
   */
  previewAs?: "markdown" | "source";
  /**
   * Optional "view rendered" hook: the caller renders this version in its own
   * surface (e.g. the artifact iframe, pinned to ?v=N). Shown in the preview
   * pane for non-current versions.
   */
  onView?: (versionNumber: number) => void;
  /**
   * Fetch one version's full body, on demand. The list ships change logs rather
   * than N full bodies, so a body is loaded only when the user asks for full
   * content or a comparison against current. Resolve null when that version's
   * chain no longer reconstructs. Omit it and the full-content / vs-current
   * buttons are hidden, unless the version carries its body inline.
   */
  onLoadContent?: (versionNumber: number) => Promise<string | null>;
  className?: string;
}

/** What the preview pane shows for the selected version. */
type PreviewMode = "changes" | "content" | "vs-current";

/** Who wrote a version: a system by its name and badge, anyone else by email. */
/** A person as the history names them: display name, else the part of the
 *  email before the @; the email itself on hover (#768 W3-2). */
function Person({ email, name }: { email: string; name?: string }) {
  return <span title={email}>{name || email.split("@")[0]}</span>;
}

/** How a review ended, as the row says it: "Published by", "Sent back by",
 *  "Rejected by" (the Stream's words). */
function resolutionLabel(v: Version): string {
  return v.resolutionStatus === "rejected" ? `${verdictWord(v.resolutionKind)} by` : "Published by";
}

function EditedBy({ version }: { version: Version }) {
  if (!version.editedBySystem) return <Person email={version.editedBy} name={version.editedByName} />;
  return (
    <span title={version.editedBy}>
      {version.editedBySystem}{" "}
      <Badge variant="outline" className="text-[10px] px-1.5 py-0">
        System
      </Badge>
    </span>
  );
}

function formatDate(dateStr: string) {
  const date = parseServerDate(dateStr);
  if (!date) return "";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Long ids (e.g. review-request UUIDs) shortened to head…tail for readability.
function truncateId(id: string) {
  return id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-7)}` : id;
}

interface ParsedNote {
  action?: { label: string; rejected: boolean };
  restoredFrom?: number;
  requestId?: string;
  note?: string;
}

// Split a changeNote like "Approved review request <uuid>" into a labelled
// action + the bare request id so each can render on its own line. A
// "Restored from version N" note is surfaced as its own labelled marker so
// the row reads as a restore of version N, not just another edit.
export function parseChangeNote(changeNote?: string): ParsedNote {
  if (!changeNote) return {};
  const restore = changeNote.match(/^Restored from version\s+(\d+)/i);
  if (restore) {
    return { restoredFrom: Number(restore[1]) };
  }
  // Verdict on an out-of-band (direct filesystem) edit. Rejections have no
  // review request behind them, so the note is the whole record — badge the
  // verdict, keep the reason on its own line.
  const ext = changeNote.match(/^External edit (approved|rejected)(?::\s*([\s\S]*))?$/i);
  if (ext) {
    const rejected = ext[1].toLowerCase() === "rejected";
    return {
      action: {
        label: rejected ? "External Edit Rejected" : "External Edit Approved",
        rejected,
      },
      note: ext[2]?.trim() || undefined,
    };
  }
  // The default note a publish from review writes (#768 W2-3): "Published by
  // Rita" or "Published in a batch by Rita". Before #768 it was "Approved
  // review request <id>" / "Approved in bulk review"; both read the same.
  // Today's notes are the Stream's words already, so they read as written
  // (W3-2); the old bulk note had no name to give.
  if (/^Published (in a batch )?by \S/i.test(changeNote)) return { action: { label: changeNote, rejected: false } };
  if (/^Approved in bulk review$/i.test(changeNote)) return { action: { label: "Published in a batch", rejected: false } };
  const m = changeNote.match(/^(Approved|Rejected)\s+review\s+request\s+(\S+)/i);
  if (m) {
    const rejected = m[1].toLowerCase() === "rejected";
    return {
      action: { label: rejected ? "Review Rejected" : "Published in review", rejected },
      requestId: m[2],
    };
  }
  return { note: changeNote };
}

export function VersionHistory({
  versions,
  currentVersion,
  approvedVersion,
  externalEditVerdicts,
  loading = false,
  onRestore,
  onDiscard,
  previewAs = "markdown",
  onView,
  onLoadContent,
  className,
}: VersionHistoryProps) {
  const [previewVersion, setPreviewVersion] = useState<Version | null>(null);
  const [restoreVersion, setRestoreVersion] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // Default to this version's own change log — what changed in it, the way a
  // commit reads. Full body and vs-current each cost a server reconstruction,
  // so they load only when asked for.
  const [mode, setMode] = useState<PreviewMode>("changes");
  const [bodies, setBodies] = useState<Record<number, string | null>>({});
  // Requests in flight, so a re-render or a second click can't double-fetch.
  const inflight = React.useRef<Set<number>>(new Set());

  const ensureBody = React.useCallback(
    (versionNumber: number) => {
      if (!onLoadContent) return;
      if (versionNumber in bodies || inflight.current.has(versionNumber)) return;
      inflight.current.add(versionNumber);
      onLoadContent(versionNumber)
        .then((content) =>
          setBodies((b) => ({ ...b, [versionNumber]: content })),
        )
        .catch(() => setBodies((b) => ({ ...b, [versionNumber]: null })))
        .finally(() => inflight.current.delete(versionNumber));
    },
    [onLoadContent, bodies],
  );

  // A version already carrying its body (older callers pass content inline)
  // needs no fetch; the list endpoint's `content: ""` falls through to the
  // fetched body. See resolveBody.
  const bodyOf = (v: Version): string | null | undefined =>
    resolveBody(v.content, bodies[v.version]);

  // Full content and vs-current both need a body. A caller that neither passes
  // one inline nor supplies onLoadContent can never produce one, so those two
  // views are hidden rather than left spinning.
  const canLoadBody = !!onLoadContent || !!previewVersion?.content;

  const openPreview = (v: Version) => {
    setPreviewVersion(v);
    // No stored change log (v1, or a keyframe) — nothing to show but the body.
    if (v.diff) {
      setMode("changes");
    } else {
      setMode("content");
      ensureBody(v.version);
    }
  };

  const showMode = (next: PreviewMode) => {
    setMode(next);
    if (!previewVersion) return;
    if (next === "content") ensureBody(previewVersion.version);
    if (next === "vs-current") {
      ensureBody(previewVersion.version);
      ensureBody(currentVersion);
    }
  };

  const handleRestore = async () => {
    if (!restoreVersion || !onRestore) return;
    setRestoring(true);
    try {
      await onRestore(restoreVersion);
      setRestoreVersion(null);
    } finally {
      setRestoring(false);
    }
  };

  const handleDiscard = async () => {
    if (!onDiscard) return;
    setDiscarding(true);
    try {
      await onDiscard();
      setConfirmDiscard(false);
    } finally {
      setDiscarding(false);
    }
  };

  if (loading) {
    return (
      <Card className={className}>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <History className="h-4 w-4" />
            Version History
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center py-4">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        </CardContent>
      </Card>
    );
  }

  // Newest first, and rejections only — see ExternalEditVerdict above.
  const rejectedExternalEdits = (externalEditVerdicts ?? [])
    .filter((v) => v.status === "rejected")
    .reverse();

  const currentVersionStatus = versions.find(
    (v) => v.version === currentVersion,
  )?.status;
  const currentEntry = versions.find((v) => v.version === currentVersion);
  const currentContent = currentEntry ? bodyOf(currentEntry) : undefined;
  // Restore writes a new version, which the server rejects with 423 while a
  // review is open. Disable the restore affordances so the user never hits
  // that error — they must resolve the review first.
  const restoreLocked = currentVersionStatus === "pending_review";
  // Unreviewed edits are sitting on top of the approved version. Discarding is
  // the cheap way back — it costs no version, because a draft never entered the
  // history chain. Needs an approved version to return to; without one the
  // server would delete the document instead, which is Delete's job, not this
  // panel's. Locked under review for the same reason restore is.
  const canDiscardDraft =
    !!onDiscard &&
    !restoreLocked &&
    approvedVersion != null &&
    currentVersion !== approvedVersion;
  const statusBadgeColor =
    currentVersionStatus === "approved" || currentVersionStatus === "published"
      ? "bg-green-100 text-green-800 border-green-200"
      : currentVersionStatus === "rejected"
        ? "bg-red-100 text-red-800 border-red-200"
        : currentVersionStatus === "pending_review"
          ? "bg-amber-100 text-amber-800 border-amber-200"
          : "bg-muted text-muted-foreground";

  return (
    <Card className={className}>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <History className="h-4 w-4" />
          Version History
          {currentVersionStatus && (
            <Badge
              variant="outline"
              className={`text-[10px] capitalize ${statusBadgeColor}`}
            >
              {currentVersionStatus.replace("_", " ")}
            </Badge>
          )}
          <Badge variant="secondary" className="text-[10px] ml-auto">
            v{currentVersion}
          </Badge>
          {canDiscardDraft && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground hover:text-destructive"
              title={`Throw away the unreviewed edits and go back to v${approvedVersion}`}
              onClick={() => setConfirmDiscard(true)}
              data-testid="version-history-discard"
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" />
              Discard draft
            </Button>
          )}
        </CardTitle>
        {/* A draft with no approved version at all reads as an unexplained
            "Draft" badge — most visibly on an imported document the engine
            could not publish, whose file may still say `status: published`
            while the badge (which reads the governance DB) says otherwise.
            Say which state it is actually in and how to leave it. */}
        {currentVersionStatus === "draft" && approvedVersion == null && (
          <p className="text-xs text-muted-foreground pt-1">
            {NEVER_PUBLISHED_HINT.status}
            <br />
            {NEVER_PUBLISHED_HINT.guidance}
          </p>
        )}
      </CardHeader>
      <CardContent>
        {previewVersion ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={() => {
                  setPreviewVersion(null);
                  setMode("changes");
                }}
              >
                <ArrowLeft className="h-4 w-4 mr-1" /> Back
              </Button>
              <div className="flex items-center gap-1">
                {onView && previewVersion.version !== currentVersion && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7"
                    title="Render this version in the viewer"
                    onClick={() => onView(previewVersion.version)}
                  >
                    <Eye className="h-4 w-4 mr-1" /> View rendered
                  </Button>
                )}
                {previewVersion.diff && (
                  <Button
                    variant={mode === "changes" ? "secondary" : "outline"}
                    size="sm"
                    className="h-7"
                    onClick={() => showMode("changes")}
                  >
                    Changes
                  </Button>
                )}
                {/* Both of these need a body. Without onLoadContent there is no
                    way to get one, so offering the buttons would only strand
                    the pane on a spinner. */}
                {canLoadBody && (
                  <Button
                    variant={mode === "content" ? "secondary" : "outline"}
                    size="sm"
                    className="h-7"
                    onClick={() => showMode("content")}
                  >
                    Full content
                  </Button>
                )}
                {canLoadBody && previewVersion.version !== currentVersion && (
                  <Button
                    variant={mode === "vs-current" ? "secondary" : "outline"}
                    size="sm"
                    className="h-7"
                    onClick={() => showMode("vs-current")}
                  >
                    vs current
                  </Button>
                )}
                {onRestore && previewVersion.version !== currentVersion && (
                  <Button
                    size="sm"
                    className="h-7"
                    disabled={restoreLocked}
                    title={
                      restoreLocked
                        ? "Locked while awaiting steward review — resolve the review first"
                        : undefined
                    }
                    onClick={() => {
                      setRestoreVersion(previewVersion.version);
                      setPreviewVersion(null);
                    }}
                  >
                    <RotateCcw className="h-4 w-4 mr-1" />
                    {restoreLocked ? "Locked — review pending" : "Restore"}
                  </Button>
                )}
              </div>
            </div>
            <div>
              <div className="text-sm font-semibold flex items-center gap-2">
                Version {previewVersion.version}
                {previewVersion.version === approvedVersion && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-green-700">
                    <CheckCircle2 className="h-3 w-3" /> AI-active
                  </span>
                )}
              </div>
              <div className="text-xs text-muted-foreground">
                {formatDate(previewVersion.editedAt)} · <EditedBy version={previewVersion} />
                {previewVersion.changeNote && ` · ${previewVersion.changeNote}`}
              </div>
              {previewVersion.resolutionNote && (
                <div
                  className={`mt-1 text-xs break-words border-l-2 pl-2 ${
                    previewVersion.resolutionStatus === "rejected"
                      ? "border-red-300 text-red-800"
                      : "border-green-300 text-green-800"
                  }`}
                >
                  {resolutionLabel(previewVersion)}{" "}
                  {previewVersion.resolvedBy && <Person email={previewVersion.resolvedBy} name={previewVersion.resolvedByName} />}: {previewVersion.resolutionNote}
                </div>
              )}
            </div>
            <ScrollArea className="h-[60vh] max-h-[440px] pr-2">
              {(() => {
                const body = bodyOf(previewVersion);
                const waiting = body === undefined;

                // This version's own change log — stored by the engine, so it
                // renders with no reconstruction and no client-side diffing.
                if (mode === "changes" && previewVersion.diff) {
                  return (
                    <div className="space-y-1">
                      <div className="text-xs text-muted-foreground px-1">
                        Changes in v{previewVersion.version} (from v
                        {previewVersion.version - 1})
                      </div>
                      <DiffViewer patch={previewVersion.diff} className="max-h-none" />
                    </div>
                  );
                }

                if (mode === "vs-current") {
                  if (waiting || currentContent === undefined) {
                    return (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground p-4">
                        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                      </div>
                    );
                  }
                  if (body === null || currentContent === null) {
                    return (
                      <div className="text-sm text-muted-foreground p-4">
                        (no content)
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-1">
                      <div className="text-xs text-muted-foreground px-1">
                        Diff: v{previewVersion.version} → current (v{currentVersion})
                      </div>
                      <DiffViewer
                        patch={unifiedDiff(body, currentContent)}
                        className="max-h-none"
                      />
                    </div>
                  );
                }

                // Nothing fetched yet: a spinner only if something is actually
                // coming. With no way to load a body it would spin forever.
                if (waiting) {
                  return canLoadBody ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground p-4">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                    </div>
                  ) : (
                    <div className="text-sm text-muted-foreground p-4">
                      (no content)
                    </div>
                  );
                }
                if (body && previewAs === "source") {
                  return (
                    <pre className="whitespace-pre-wrap break-words bg-muted/30 rounded px-4 py-3 text-xs font-mono leading-relaxed">
                      {body}
                    </pre>
                  );
                }
                if (body) {
                  return (
                    <DocumentViewer
                      content={body}
                      className="min-h-0 max-h-none overflow-visible bg-muted/30 rounded px-4 py-3"
                    />
                  );
                }
                return (
                  <div className="text-sm text-muted-foreground p-4">
                    (no content)
                  </div>
                );
              })()}
            </ScrollArea>
          </div>
        ) : versions.length === 0 && rejectedExternalEdits.length === 0 ? (
          <div className="text-center py-4 text-sm text-muted-foreground">
            No version history
          </div>
        ) : (
          <ScrollArea className="h-[60vh] max-h-[480px] pr-2">
            {/* Verdicts on out-of-band edits. Kept out of the version list
                because a rejection commits nothing — it has no version to be
                listed under, and inventing one would renumber the chain. */}
            {!!rejectedExternalEdits.length && (
              <div className="mb-3 space-y-1">
                <div className="text-xs font-medium text-muted-foreground px-1">
                  Rejected external edits
                </div>
                {rejectedExternalEdits.map((v) => (
                  <div
                    key={v.suggestion_id}
                    className="p-2 rounded border bg-muted/20 space-y-0.5"
                  >
                    <div className="text-xs font-medium flex items-center gap-1 text-red-700">
                      <XCircle className="h-3 w-3" />
                      External edit rejected
                    </div>
                    {v.note && (
                      <div className="text-xs text-foreground/80 break-words">
                        {v.note}
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground break-words">
                      By:{" "}
                      <span className="font-medium text-foreground/80">
                        {v.actor}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatDate(v.at)}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-1">
              {versions.map((version) => {
                const isApproved = version.version === approvedVersion;
                const parsed = parseChangeNote(version.changeNote);
                return (
                  <div
                    key={version.version}
                    role="button"
                    tabIndex={0}
                    onClick={() => openPreview(version)}
                    className={`flex items-center justify-between p-2 rounded hover:bg-muted/50 cursor-pointer group ${
                      isApproved ? "bg-green-50 border border-green-200" : ""
                    }`}
                  >
                    <div className="flex-1 min-w-0 space-y-0.5">
                      <div className="text-sm font-medium flex items-center gap-2">
                        Version {version.version}
                        {parsed.restoredFrom !== undefined && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-blue-700">
                            <RotateCcw className="h-3 w-3" /> Restored from v
                            {parsed.restoredFrom}
                          </span>
                        )}
                        {isApproved && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-green-700">
                            <CheckCircle2 className="h-3 w-3" /> AI-active
                          </span>
                        )}
                      </div>
                      {parsed.action && (
                        <div
                          className={`text-xs font-medium flex items-center gap-1 ${
                            parsed.action.rejected
                              ? "text-red-700"
                              : "text-green-700"
                          }`}
                        >
                          {parsed.action.rejected ? (
                            <XCircle className="h-3 w-3" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          {parsed.action.label}
                        </div>
                      )}
                      {parsed.note && (
                        <div className="text-xs text-foreground/80 break-words">
                          {parsed.note}
                        </div>
                      )}
                      <div className="text-xs text-muted-foreground break-words">
                        By:{" "}
                        <span className="font-medium text-foreground/80">
                          <EditedBy version={version} />
                        </span>
                      </div>
                      {/* The agent the write named sits under the human, on
                          its own line and in the same type — two writers, not
                          one. Session and custom keys go to the hover title.
                          A block with no agent keeps the old "Client:" line,
                          in its old place under the date. */}
                      {version.client && versionAgent(version) ? (
                        <div
                          className="text-xs text-muted-foreground break-words"
                          title={clientTitle(version.client)}
                          data-testid="version-agent"
                        >
                          Agent:{" "}
                          <span className="font-medium text-foreground/80">
                            {versionAgent(version)}
                          </span>
                        </div>
                      ) : null}
                      <div className="text-xs text-muted-foreground">
                        {formatDate(version.editedAt)}
                      </div>
                      {version.client && !versionAgent(version) && (
                        <div className="text-xs text-muted-foreground break-words">
                          Client:{" "}
                          <span className="font-mono text-foreground/70">
                            {formatClient(version.client)}
                          </span>
                        </div>
                      )}
                      {version.resolvedBy && (
                        <div className="text-xs text-muted-foreground break-words">
                          {resolutionLabel(version)}
                          :{" "}
                          <span className="font-medium text-foreground/80">
                            <Person email={version.resolvedBy} name={version.resolvedByName} />
                          </span>
                        </div>
                      )}
                      {/* The reviewer's own words. Sits in the row rather than
                          behind a click — a rejection whose reason is hidden
                          reads as an unexplained verdict. */}
                      {version.resolutionNote && (
                        <div
                          className={`text-xs break-words border-l-2 pl-2 ${
                            version.resolutionStatus === "rejected"
                              ? "border-red-300 text-red-800"
                              : "border-green-300 text-green-800"
                          }`}
                        >
                          {version.resolutionStatus === "rejected"
                            ? "Reason"
                            : "Reviewer note"}
                          : {version.resolutionNote}
                        </div>
                      )}
                      {parsed.requestId && (
                        <div className="text-xs text-muted-foreground font-mono">
                          Review Request: {truncateId(parsed.requestId)}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {onRestore && version.version !== currentVersion && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity"
                          disabled={restoreLocked}
                          title={
                            restoreLocked
                              ? "Locked while awaiting steward review — resolve the review first"
                              : "Restore this version"
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            setRestoreVersion(version.version);
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    </div>
                  </div>
                );
              })}
            </div>
          </ScrollArea>
        )}
      </CardContent>

      <Dialog open={!!restoreVersion} onOpenChange={() => setRestoreVersion(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore Version {restoreVersion}?</DialogTitle>
            <DialogDescription>
              This will create a new version with the content from version {restoreVersion}. Your current content will be saved in the version history.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRestoreVersion(null)} disabled={restoring}>
              Cancel
            </Button>
            <Button onClick={handleRestore} disabled={restoring}>
              {restoring ? "Restoring..." : "Restore"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDiscard} onOpenChange={() => setConfirmDiscard(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard the draft?</DialogTitle>
            <DialogDescription>
              The document goes back to version {approvedVersion} — the last
              published one. Every edit made since is thrown away and can't be
              recovered. Unlike Restore, this adds no version to the history.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmDiscard(false)}
              disabled={discarding}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDiscard}
              disabled={discarding}
            >
              {discarding ? "Discarding..." : "Discard draft"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
