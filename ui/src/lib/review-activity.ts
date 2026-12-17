/**
 * The Activity timeline beside a document under review: who started the draft,
 * who submitted it and why, and what reviewers decided, newest first. Pure.
 */
export interface ActivityVersion {
  version: number;
  editedBy?: string;
  editedAt?: string;
  changeNote?: string | null;
  resolvedBy?: string;
  resolutionStatus?: string;
  resolutionNote?: string;
  resolutionKind?: string;
}

export interface ActivityEvent {
  key: string;
  kind: "edited" | "submitted" | "approved" | "changes" | "rejected";
  who: string;
  text: string;
  at?: string;
  note?: string;
}

/** The server's own "Auto-published on create|edit (<reason>)" stamp, the
 *  same shape src/nodes/service.ts isAutoPublishStamp matches: it says
 *  nothing about the change and uses internal words, so no line shows it
 *  (#768 walk-through W-5; the Stream hides it the same way). */
const AUTO_PUBLISH_STAMP = /^Auto-published on (create|edit) \([^()\n]+\)$/;
function personNote(note: string | null | undefined): string | undefined {
  const n = note?.trim();
  return n && !AUTO_PUBLISH_STAMP.test(n) ? n : undefined;
}

export function reviewActivity(
  versions: readonly ActivityVersion[],
  submitted: { by: string; at: string; note?: string } | null,
  limit = 12,
): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  if (submitted) {
    out.push({ key: "submitted", kind: "submitted", who: submitted.by, text: "submitted for review", at: submitted.at, note: submitted.note });
  }
  for (const v of [...versions].sort((a, b) => b.version - a.version)) {
    if (v.resolvedBy) {
      const kind = v.resolutionStatus === "approved" ? "approved" : v.resolutionKind === "reject" ? "rejected" : "changes";
      const text = { approved: `published v${v.version}`, rejected: `rejected v${v.version}`, changes: `requested changes on v${v.version}` }[kind];
      out.push({ key: `r${v.version}`, kind, who: v.resolvedBy, text, note: v.resolutionNote });
    }
    if (v.editedBy) {
      out.push({
        key: `v${v.version}`,
        kind: "edited",
        who: v.editedBy,
        text: v.version === 1 ? "started this document" : `saved v${v.version}`,
        at: v.editedAt,
        note: personNote(v.changeNote),
      });
    }
  }
  return out.slice(0, limit);
}

/** The newest send-back with a reason, so the reason survives the author's later edits. */
export function latestSendBack<V extends ActivityVersion>(versions: readonly V[]): V | null {
  return versions.reduce<V | null>(
    (a, v) => (v.resolutionNote && v.resolutionStatus !== "approved" && (!a || v.version > a.version) ? v : a),
    null,
  );
}
