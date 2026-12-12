/**
 * Approvals in Slack (PO-1762, PRD A3, A4, B2, B3, C1–C3, D8): the Block Kit
 * for a review request DM, its in-place updates, the note dialog, the burst
 * summary and the submitter's verdict. Pure: a model in, Block Kit out.
 *
 * No document text, ever (A3): the nest, title, folder, version, submitter,
 * their note, the priority and a Prime badge. Every nest- or person-derived
 * string is mrkdwn-escaped, so a title can't become a mention or a link.
 */
import { ACTION, LIMITS, VIEW, clip, esc, validateBlocks } from "./blockkit.js";

type Block = Record<string, any>;

/** How a review ended, as a DM shows it. */
export type ReviewDmOutcome = "approved" | "changes" | "rejected" | "withdrawn" | "disconnected";

export interface ReviewDmModel {
  dmId: string;
  nest: string;
  title: string;
  folder: string | null;
  version: number;
  submitter: string;
  note: string | null;
  priority: string;
  prime: boolean;
  /** "Open in ContextNest"; omitted when the server has no public URL. */
  link: string | null;
  state:
    | { kind: "open"; updatedTo?: boolean; overdue?: boolean }
    | { kind: "closed"; outcome: ReviewDmOutcome; by: string | null; at: string | null; note?: string | null };
}

export const NOTE_MAX = 2000;
const SUBMIT_NOTE_MAX = 500;

const safeUrl = (u: string | null | undefined) => (u && /^https:\/\/[^\s<>|]+$/.test(u) ? u : null);
const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text: clip(text, LIMITS.sectionText) } });
const context = (lines: string[]): Block => ({ type: "context", elements: lines.slice(0, LIMITS.contextElements).map((t) => ({ type: "mrkdwn", text: clip(t, 2000) })) });
const button = (text: string, actionId: string, value: string, style?: "primary" | "danger"): Block => ({
  type: "button",
  text: { type: "plain_text", text: clip(text, LIMITS.buttonText), emoji: true },
  action_id: actionId,
  value,
  ...(style ? { style } : {}),
});
const urlButton = (text: string, actionId: string, url: string): Block => ({ type: "button", text: { type: "plain_text", text: clip(text, LIMITS.buttonText), emoji: true }, action_id: actionId, url });

/** Slack renders this in the reader's own time zone; the fallback is UTC. */
export function slackDate(iso: string | null | undefined): string {
  const ms = iso ? Date.parse(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`) : NaN;
  if (!Number.isFinite(ms)) return "";
  const fallback = new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} at {time}|${fallback}>`;
}

const PRIORITY_WORD: Record<string, string> = { low: "Low priority", high: "High priority", urgent: "Urgent" };

function headline(m: ReviewDmModel): string {
  const where = m.folder ? ` in ${esc(m.folder)}` : "";
  return `*${esc(m.title)}*${where}\n${esc(m.nest)} · v${m.version}${m.prime ? " · ⭐ Prime" : ""}`;
}

function outcomeLine(s: Extract<ReviewDmModel["state"], { kind: "closed" }>): string {
  const by = s.by ? ` by ${esc(s.by)}` : "";
  const at = slackDate(s.at);
  const when = at ? ` · ${at}` : "";
  switch (s.outcome) {
    case "approved":
      return `✅ Approved${by}${when}`;
    case "changes":
      return `↩️ Sent back for changes${by}${when}`;
    case "rejected":
      return `❌ Rejected${by}${when}`;
    case "withdrawn":
      return `Withdrawn${when}. Nothing to review.`;
    case "disconnected":
      return "No longer connected. Your Slack account isn't connected to ContextNest any more, so this can't be decided here.";
  }
}

/** The text Slack shows in notifications and to screen readers. No document text. */
export function reviewDmFallback(m: ReviewDmModel): string {
  const t = clip(m.title, 150);
  if (m.state.kind === "closed") {
    const plain = outcomeLine(m.state).replace(/<!date\^[^|]+\|([^>]+)>/g, "$1");
    return clip(`${t}: ${plain}`, 300);
  }
  if (m.state.updatedTo) return `${t} was updated to v${m.version}. Review again.`;
  return `Review requested: ${t} (v${m.version}) in ${clip(m.nest, 100)}`;
}

/** A3 / B2 / B3 / C1 / D8: the request, or how it ended. */
export function renderReviewDm(m: ReviewDmModel): Block[] {
  const v = JSON.stringify({ d: m.dmId });
  const blocks: Block[] = [];
  const open = m.state.kind === "open";
  if (open && m.state.kind === "open" && m.state.updatedTo) blocks.push(section(`*Updated to v${m.version}. Review again.*`));
  if (open && m.state.kind === "open" && m.state.overdue) blocks.push(section("⏰ *Overdue.* This review is past its time limit."));
  blocks.push(section(`${open ? "Review requested\n" : ""}${headline(m)}`));
  const facts = [`Submitted by ${esc(m.submitter)}`];
  if (m.priority && PRIORITY_WORD[m.priority]) facts.push(PRIORITY_WORD[m.priority]);
  blocks.push(context([facts.join(" · ")]));
  if (m.note?.trim()) blocks.push(section(`> ${esc(clip(m.note.trim(), SUBMIT_NOTE_MAX)).replace(/\n/g, "\n> ")}`));
  const link = safeUrl(m.link);
  if (open) {
    const els = [
      button("Approve", ACTION.reviewApprove, v, "primary"),
      button("Request changes", ACTION.reviewChanges, v),
      button("Reject", ACTION.reviewReject, v, "danger"),
    ];
    if (link) els.push(urlButton("Open in ContextNest", ACTION.reviewOpen, link));
    blocks.push({ type: "actions", block_id: "review_actions", elements: els });
    blocks.push(context(["Edit & approve is in ContextNest. Turn these messages off on your Account page."]));
  } else {
    const s = m.state as Extract<ReviewDmModel["state"], { kind: "closed" }>;
    blocks.push(section(outcomeLine(s)));
    if (s.note?.trim() && (s.outcome === "changes" || s.outcome === "rejected")) blocks.push(context([`“${esc(clip(s.note.trim(), 300))}”`]));
    if (link) blocks.push({ type: "actions", block_id: "review_open", elements: [urlButton("Open in ContextNest", ACTION.reviewOpen, link)] });
  }
  return blocks;
}

/** A6: the reply in the request's thread when the review escalates. */
export function overdueReply(hours: number | null): string {
  return hours && hours > 0
    ? `⏰ Overdue: this has waited ${hours} hour${hours === 1 ? "" : "s"} for review.`
    : "⏰ Overdue: this review is past its time limit.";
}

/** A4: the required note for Request changes and Reject. */
export function renderReviewNoteModal(meta: string, kind: "changes" | "reject", title: string): Block {
  const changes = kind === "changes";
  return {
    type: "modal",
    callback_id: VIEW.reviewNote,
    private_metadata: meta,
    title: { type: "plain_text", text: changes ? "Request changes" : "Reject" },
    submit: { type: "plain_text", text: changes ? "Send back" : "Reject" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      section(
        changes
          ? `Send *${esc(clip(title, 200))}* back to its author for changes. They see your note.`
          : `Reject *${esc(clip(title, 200))}*. The author sees your note.`,
      ),
      {
        type: "input",
        block_id: "note",
        label: { type: "plain_text", text: changes ? "What should change?" : "Why is it rejected?" },
        element: { type: "plain_text_input", action_id: "v", multiline: true, max_length: NOTE_MAX },
      },
    ],
  };
}

/** C3: one message instead of a burst of requests. */
export function renderSummaryDm(count: number, myWorkUrl: string | null): { text: string; blocks: Block[] } {
  const text = `${count} more review request${count === 1 ? "" : "s"} came in at once. They're waiting in My Work.`;
  const blocks: Block[] = [section(text)];
  const url = safeUrl(myWorkUrl);
  if (url) blocks.push({ type: "actions", block_id: "review_summary", elements: [urlButton("Open My Work", ACTION.reviewOpen, url)] });
  return { text, blocks };
}

export interface VerdictModel {
  outcome: "approved" | "changes" | "rejected";
  title: string;
  nest: string;
  version: number;
  by: string;
  note: string | null;
  link: string | null;
}

/** C2: the submitter's verdict, as their in-app and email verdicts say it. */
export function renderVerdictDm(m: VerdictModel): { text: string; blocks: Block[] } {
  const what = `*${esc(m.title)}* (v${m.version}) in ${esc(m.nest)}`;
  const line =
    m.outcome === "approved"
      ? `✅ ${what} was approved by ${esc(m.by)}.`
      : m.outcome === "changes"
        ? `↩️ ${what} was sent back for changes by ${esc(m.by)}.`
        : `❌ ${what} was rejected by ${esc(m.by)}.`;
  const blocks: Block[] = [section(line)];
  if (m.note?.trim() && m.outcome !== "approved") blocks.push(section(`> ${esc(clip(m.note.trim(), 1000)).replace(/\n/g, "\n> ")}`));
  const url = safeUrl(m.link);
  if (url) blocks.push({ type: "actions", block_id: "verdict_open", elements: [urlButton("Open in ContextNest", ACTION.reviewOpen, url)] });
  const verb = m.outcome === "approved" ? "approved" : m.outcome === "changes" ? "sent back for changes" : "rejected";
  return { text: `${clip(m.title, 150)} was ${verb} by ${clip(m.by, 100)}`, blocks };
}

/** Every message here is checked against Slack's limits before it is sent. */
export function approvalBlocksValid(blocks: Block[]): boolean {
  return validateBlocks(blocks, "message").length === 0;
}
