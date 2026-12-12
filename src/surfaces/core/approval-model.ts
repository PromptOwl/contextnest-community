/**
 * Approvals in a DM (PO-1762): the words every surface shares. Pure: the
 * models from contract.ts in, plain text out. A surface's renderer (Slack's
 * Block Kit in adapters/slack/approval-blocks.ts) adds layout, buttons and
 * escaping on top, and uses `approvalText` as its notification fallback; the
 * message log records the same text, so it reads alike for every surface.
 *
 * No document text, ever (A3): nest, title, folder, version, submitter, their
 * note, the priority and Prime.
 */
import type { ApprovalMessage, ApprovalOutcome, ReviewDmModel, Surface, VerdictModel } from "../contract.js";

/** The reviewer's note on Request changes / Reject (A4). */
export const NOTE_MAX = 2000;

const SURFACE_LABEL: Record<Surface, string> = { slack: "Slack", teams: "Teams", email: "email" };
export const surfaceLabel = (s: Surface): string => SURFACE_LABEL[s] ?? s;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function parseIso(iso: string | null | undefined): number {
  return iso ? Date.parse(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`) : NaN;
}

/** A time for a surface with no formatter of its own: "2026-12-12 09:30 UTC". */
export function plainDate(iso: string | null | undefined): string {
  const ms = parseIso(iso);
  return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
}

type Closed = Extract<ReviewDmModel["state"], { kind: "closed" }>;
type DateFmt = (iso: string) => string;

/** How a closed request reads: "Approved by Dana · 2026-12-12 09:30 UTC". */
export function outcomeText(s: Closed, fmt: DateFmt = plainDate): string {
  const by = s.by ? ` by ${s.by}` : "";
  const at = s.at ? fmt(s.at) : "";
  const when = at ? ` · ${at}` : "";
  switch (s.outcome) {
    case "approved":
      return `Approved${by}${when}`;
    case "changes":
      return `Sent back for changes${by}${when}`;
    case "rejected":
      return `Rejected${by}${when}`;
    case "withdrawn":
      return `Withdrawn${when}. Nothing to review.`;
    case "disconnected":
      return "No longer connected. Your account isn't connected to ContextNest any more, so this can't be decided here.";
  }
}

export function reviewDmText(m: ReviewDmModel, fmt: DateFmt = plainDate): string {
  const t = clip(m.title, 150);
  if (m.state.kind === "closed") return clip(`${t}: ${outcomeText(m.state, fmt)}`, 300);
  if (m.state.updatedTo) return `${t} was updated to v${m.version}. Review again.`;
  return `Review requested: ${t} (v${m.version}) in ${clip(m.nest, 100)}`;
}

export function summaryText(count: number): string {
  return `${count} more review request${count === 1 ? "" : "s"} came in at once. They're waiting in My Work.`;
}

export function overdueText(hours: number | null): string {
  return hours && hours > 0
    ? `⏰ Overdue: this has waited ${hours} hour${hours === 1 ? "" : "s"} for review.`
    : "⏰ Overdue: this review is past its time limit.";
}

const VERDICT_VERB: Record<VerdictModel["outcome"], string> = { approved: "approved", changes: "sent back for changes", rejected: "rejected" };

export function verdictText(m: VerdictModel): string {
  return `${clip(m.title, 150)} was ${VERDICT_VERB[m.outcome]} by ${clip(m.by, 100)}`;
}
export const verdictVerb = (o: VerdictModel["outcome"]): string => VERDICT_VERB[o];

/** The plain text of any approval message: the notification line, and what the message log keeps. */
export function approvalText(msg: ApprovalMessage, fmt: DateFmt = plainDate): string {
  switch (msg.kind) {
    case "review":
      return reviewDmText(msg.model, fmt);
    case "summary":
      return summaryText(msg.count);
    case "verdict":
      return verdictText(msg.model);
    case "overdue":
      return overdueText(msg.hours);
  }
}

/** B3: a click on a review that was already decided: who decided it and when. */
export function decidedText(outcome: ApprovalOutcome | null, by: string | null, at: string | null, fmt: DateFmt = plainDate): string {
  const who = by ? ` by ${by}` : "";
  const date = at ? fmt(at) : "";
  const when = date ? ` (${date})` : "";
  switch (outcome) {
    case "approved":
      return `Already approved${who}${when}. Nothing changed.`;
    case "changes":
      return `Already sent back for changes${who}${when}. Nothing changed.`;
    case "rejected":
      return `Already rejected${who}${when}. Nothing changed.`;
    case "withdrawn":
      return `This review was withdrawn${when}. Nothing changed.`;
    default:
      return "This review was already decided. Nothing changed.";
  }
}
