/**
 * Adaptive Cards for Teams (PO-1050, AC-TMS-07): a parity port of the Slack
 * cards (adapters/slack/blockkit.ts). Pure: a CardModel in, card JSON out.
 * Every line comes from the same core copy (core/card-model.ts).
 *
 *  - The card posted in the channel is the base card everyone sees: the
 *    proposal, and "<in-channel reviewers> can approve this". Its
 *    `refresh.userIds` (≤ 60) are those reviewers: Teams refreshes the card
 *    for them, and they get the reviewer card with Action.Execute
 *    Approve / Edit / Reject.
 *  - Model- and nest-derived text is defused: no markdown link and no HTML
 *    can come from a title or a summary.
 *  - "<@aad>" mentions are left in; the adapter replaces them with names.
 */
import {
  PICKABLE_REASONS,
  REASON_LABELS,
  footerLine,
  kindWord,
  leadIn,
  outcomeContext,
  outcomeHeadline,
  type CardItem,
  type CardModel,
  type CardOutcome,
} from "../../core/card-model.js";
import { fixedCardText } from "../../core/card-text.js";
import type { ApprovalMessage, ReviewDmModel } from "../../contract.js";
import { NOTE_MAX, approvalText, overdueText, parseIso, summaryText, verdictVerb } from "../../core/approval-model.js";

export const ADAPTIVE = "application/vnd.microsoft.card.adaptive";
export const MAX_REFRESH_USERS = 60;
type Card = Record<string, any>;

/** Card verbs (Action.Execute `verb`). */
export const VERB = {
  refresh: "refresh",
  approve: "approve",
  approveSelected: "approve_selected",
  updateRecord: "update_record",
  keepRecord: "keep_record",
  reject: "reject",
  edit: "edit",
  editSave: "edit_save",
  rejectSave: "reject_save",
  confirmYes: "confirm_yes",
  confirmNo: "confirm_no",
} as const;

/** Model or nest text: no markdown link, no HTML, no mention can come out of it. */
export function defuse(s: string): string {
  return s
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/\]\(/g, "] (")
    .replace(/\r/g, "");
}
const clip = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join("")}…` : s);
const safeUrl = (u: string | null | undefined) => (u && /^https:\/\/[^\s<>()[\]]+$/.test(u) ? u : null);

const tb = (text: string, extra: Record<string, unknown> = {}): Card => ({ type: "TextBlock", text, wrap: true, ...extra });
const small = (text: string): Card => tb(text, { size: "Small", isSubtle: true, spacing: "Small" });
const exec = (title: string, verb: string, data: Record<string, unknown>, style?: "positive" | "destructive"): Card => ({
  type: "Action.Execute",
  title,
  verb,
  data,
  ...(style ? { style } : {}),
});

export function adaptiveCard(body: Card[], actions: Card[] = [], refresh?: Card | null): Card {
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.4",
    body,
    ...(actions.length ? { actions } : {}),
    ...(refresh ? { refresh } : {}),
  };
}

export const attachment = (card: Card) => ({ contentType: ADAPTIVE, content: card });

function rangeLine(m: CardModel): string {
  const n = `from ${m.message_count} message${m.message_count === 1 ? "" : "s"}`;
  if (m.from_label && m.to_label && m.from_label !== m.to_label) return `${n}, ${m.from_label} to ${m.to_label}`;
  if (m.from_label) return `${n}, ${m.from_label}`;
  return n;
}
const folderLine = (m: CardModel, it: CardItem) => `📁 ${defuse(it.folder)} in ${defuse(m.nest_name)}`;
const draftLine = (it: CardItem) => {
  const u = safeUrl(it.draft_url);
  return u ? `[Full draft (reviewers)](${u})` : "Full draft (reviewers)";
};

function shownText(m: CardModel, it: CardItem): { title: string; summary: string | null } {
  if (m.surface_ok) return { title: it.title, summary: it.summary };
  return { title: fixedCardText([{ kind: it.kind, op: it.op }], m.nest_name).title, summary: null };
}
function titleBlocks(t: { title: string; summary: string | null }): Card[] {
  return [tb(`**${defuse(clip(t.title, 300))}**`, { spacing: "Small" }), ...(t.summary ? [tb(defuse(clip(t.summary, 1500)), { spacing: "Small" })] : [])];
}

export interface Audience {
  /** "<@a>, <@b>" of the in-channel reviewers, or null when none can be named. */
  names: string | null;
  /** Their Bot Framework ids, for refresh.userIds. */
  userIds: string[];
}

function whoLine(m: CardModel, a: Audience): string {
  return a.names ? `${a.names} can approve this.` : `A ${defuse(m.nest_name)} reviewer can approve this from their pending list in Nest.`;
}

function refreshOf(m: CardModel, a: Audience): Card | null {
  const ids = a.userIds.slice(0, MAX_REFRESH_USERS);
  return ids.length ? { action: exec("Show my options", VERB.refresh, { p: m.proposal_id }), userIds: ids } : null;
}

/** The decide buttons by card kind, as Slack shows them. */
function decideActions(m: CardModel, canEdit: boolean): Card[] {
  const d = { p: m.proposal_id };
  const edit = canEdit ? [exec("Edit", VERB.edit, d)] : [];
  if (m.kind === "agent") return [exec("Save agent", VERB.approve, d, "positive"), ...edit, exec("Don't suggest this", VERB.reject, d)];
  if (m.kind === "conflict") return [exec("Update the record", VERB.updateRecord, d, "positive"), ...edit, exec("Keep the record", VERB.keepRecord, d)];
  if (m.items.length > 1) return [exec("Approve selected", VERB.approveSelected, d, "positive"), ...edit, exec("Reject all", VERB.reject, d)];
  return [exec("Approve", VERB.approve, d, "positive"), ...edit, exec("Reject", VERB.reject, d)];
}

/**
 * The proposal card. `reviewer` set = the card a reviewer gets on refresh
 * (with the buttons, and Edit only when they may edit every item).
 */
export function proposalCard(m: CardModel, a: Audience, reviewer: { canEdit: boolean } | null = null): Card {
  if (m.outcome) return outcomeCard(m);
  const body: Card[] = [];
  if (m.kind === "conflict") {
    const it = m.items[0];
    if (!m.surface_ok) {
      body.push(tb(defuse(fixedCardText([{ kind: "correction", op: "edit" }], m.nest_name).title)));
    } else {
      body.push(tb(defuse(leadIn("correction", m.forced))), ...titleBlocks({ title: it.title, summary: null }));
      if (it.on_record) {
        body.push(tb(`**On record:** ${defuse(clip(it.on_record, 1500))}`), tb(`**This thread:** ${defuse(clip(it.summary, 1500))}`));
      } else {
        body.push(tb("This thread may change a record that some people here can't read. Compare it in the nest before deciding."));
      }
      if (it.why) body.push(small(`Why: ${defuse(it.why)}`));
    }
    body.push(small(draftLine(it)));
  } else if (m.items.length > 1 && m.kind !== "agent") {
    body.push(tb(m.forced ? defuse(leadIn("decision", true)) : `This thread has ${m.items.length} things worth keeping:`));
    m.items.forEach((it, i) => {
      const t = shownText(m, it);
      body.push(...titleBlocks(t), small(`${folderLine(m, it)} · ${draftLine(it)}${it.why && m.surface_ok ? ` · Why: ${defuse(it.why)}` : ""}`));
      if (reviewer) {
        body.push({ type: "Input.Toggle", id: `keep:${it.id}`, title: clip(m.surface_ok ? `Keep: ${it.title}` : `Keep item ${i + 1}: ${kindWord(it.kind)}`, 200), value: "true", valueOn: "true", valueOff: "false" });
      }
    });
    body.push(small(rangeLine(m)));
  } else {
    const it = m.items[0];
    if (it) {
      body.push(tb(defuse(leadIn(m.kind === "agent" ? "agent_suggestion" : it.kind, m.forced))), ...titleBlocks(shownText(m, it)));
      body.push(small(`${folderLine(m, it)} · ${rangeLine(m)} · ${draftLine(it)}`));
      if (m.kind !== "agent") body.push(small(it.why && m.surface_ok ? `Why: ${defuse(it.why)}` : "Why: worth keeping for the team"));
    }
  }
  if (m.note) body.push(small(defuse(m.note)));
  body.push(tb(whoLine(m, a), { spacing: "Medium" }));
  body.push(small(footerLine(m.expires_label)));
  return adaptiveCard(body, reviewer ? decideActions(m, reviewer.canEdit) : [], refreshOf(m, a));
}

/** A decided card: the outcome and its context lines, as Slack shows them. */
export function outcomeCard(m: CardModel): Card {
  const raw = m.outcome!;
  const o: CardOutcome =
    raw.type === "approved"
      ? { ...raw, kept: raw.kept.map((k) => ({ ...k, path: defuse(k.path) })), notKept: raw.notKept.map(defuse), editedBy: raw.editedBy ? defuse(raw.editedBy) : raw.editedBy }
      : raw.type === "rejected"
        ? raw
        : { ...raw, title: defuse(raw.title) };
  // §4.17: no model- or nest-derived text in a room where not everyone reads the nest.
  const shown: CardOutcome = m.surface_ok
    ? o
    : o.type === "approved"
      ? { ...o, kept: o.kept.map((k) => ({ path: "a record", version: k.version })), notKept: o.notKept.map(() => "an item"), editedBy: null }
      : o.type === "rejected"
        ? o
        : { ...o, title: "this proposal" };
  const body: Card[] = [tb(outcomeHeadline(shown))];
  if (m.surface_ok && shown.type === "approved" && (shown.kept.length > 1 || shown.notKept.length)) {
    body.push(tb([...shown.kept.map((k) => `✅ ${k.path}${k.version != null ? ` · v${k.version}` : ""}`), ...shown.notKept.map((t) => `Not kept: ${t}`)].join("\n\n")));
  }
  for (const line of outcomeContext(shown, defuse(m.nest_name))) {
    // Teams has no 🧠 ask; the expired card says how to ask here.
    body.push(small(line.startsWith("React 🧠") ? 'Mention Nest in the thread and say "remember this" if it\'s still worth keeping' : line));
  }
  return adaptiveCard(body);
}

export interface EditFormItem {
  id: string;
  title: string;
  summary: string;
  body: string;
  kind: string;
  folder: string;
}

/** Edit and approve (the Slack edit dialog as a card). `m` = the signed metadata. */
export function editFormCard(items: EditFormItem[], m: string, nestName: string, target: string, errors: string[] = []): Card {
  const body: Card[] = [tb("**Edit and approve**"), small(`Saving to ${defuse(target)} in ${defuse(nestName)}. The folder and nest can't be changed here.`)];
  for (const e of errors) body.push(tb(defuse(e), { color: "Attention" }));
  for (const it of items) {
    if (items.length > 1) body.push({ type: "Input.Toggle", id: `keep:${it.id}`, title: clip(`Keep: ${it.title}`, 200), value: "true", valueOn: "true", valueOff: "false" });
    body.push({ type: "Input.Text", id: `title:${it.id}`, label: items.length > 1 ? `Title (${kindWord(it.kind)} · ${it.folder})` : "Title", value: it.title.slice(0, 80), maxLength: 80 });
    body.push({ type: "Input.Text", id: `summary:${it.id}`, label: "Summary (1–3 sentences)", value: it.summary.slice(0, 400), maxLength: 400, isMultiline: true });
    body.push({ type: "Input.Text", id: `body:${it.id}`, label: "Draft", value: it.body.slice(0, 2000), maxLength: 2000, isMultiline: true });
  }
  return adaptiveCard(body, [exec("Save and approve", VERB.editSave, { m }, "positive"), exec("Cancel", VERB.refresh, { p: proposalOf(m) })]);
}

/** Reject, with the reason (the Slack reject dialog as a card). */
export function rejectFormCard(m: string): Card {
  return adaptiveCard(
    [
      tb("**Reject**"),
      tb("Why isn't this worth keeping? Optional. Nest won't propose it again for 7 days, and the draft is deleted."),
      { type: "Input.ChoiceSet", id: "reason", label: "Reason", style: "expanded", isRequired: false, choices: PICKABLE_REASONS.map((r) => ({ title: REASON_LABELS[r], value: r })) },
    ],
    [exec("Reject", VERB.rejectSave, { m }, "destructive"), exec("Cancel", VERB.refresh, { p: proposalOf(m) })],
  );
}

/** The first-use confirm ("Is that you?"): `value` is what the Slack confirm button carries. */
export function confirmCard(prompt: string, value: string): Card {
  return adaptiveCard([tb(defuse(prompt))], [exec("Yes, that's me", VERB.confirmYes, { v: value }, "positive"), exec("That's not me", VERB.confirmNo, { v: value }, "destructive")]);
}

/** The proposal id inside signed metadata, for Cancel (it only re-shows the card). */
function proposalOf(m: string): string | null {
  try {
    const p = JSON.parse(Buffer.from(m.split(".")[0] ?? "", "base64url").toString("utf8")) as { p?: unknown };
    return typeof p.p === "string" ? p.p : null;
  } catch {
    return null;
  }
}

// ─── approvals in a 1:1 chat (PO-2014; Slack's adapters/slack/approval-blocks.ts) ──

/** Review DM verbs (Action.Execute `verb`). */
export const REVIEW_VERB = { approve: "review_approve", changes: "review_changes", reject: "review_reject" } as const;
/** The note input on each Request changes / Reject step. */
export const reviewNoteId = (action: "changes" | "reject") => `note_${action}`;

const SUBMIT_NOTE_MAX = 500;
const PRIORITY_WORD: Record<string, string> = { low: "Low priority", high: "High priority", urgent: "Urgent" };

/** Adaptive Cards show this in the reader's own time zone. */
export function teamsCardDate(iso: string | null | undefined): string {
  const ms = parseIso(iso);
  if (!Number.isFinite(ms)) return "";
  const t = new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  return `{{DATE(${t}, SHORT)}} {{TIME(${t})}}`;
}

const openUrl = (title: string, url: string | null | undefined): Card[] => {
  const u = safeUrl(url);
  return u ? [{ type: "Action.OpenUrl", title, url: u }] : [];
};

function noteStep(m: ReviewDmModel, action: "changes" | "reject"): Card {
  const changes = action === "changes";
  return {
    type: "Action.ShowCard",
    title: changes ? "Request changes" : "Reject",
    card: {
      type: "AdaptiveCard",
      body: [
        tb(changes ? `Send **${defuse(clip(m.title, 200))}** back to its author for changes. They see your note.` : `Reject **${defuse(clip(m.title, 200))}**. The author sees your note.`),
        { type: "Input.Text", id: reviewNoteId(action), label: changes ? "What should change?" : "Why is it rejected?", isMultiline: true, maxLength: NOTE_MAX },
      ],
      actions: [exec(changes ? "Send back" : "Reject", changes ? REVIEW_VERB.changes : REVIEW_VERB.reject, { d: m.dmId, rv: m.version }, changes ? undefined : "destructive")],
    },
  };
}

function outcomeLine(s: Extract<ReviewDmModel["state"], { kind: "closed" }>): string {
  const by = s.by ? ` by ${defuse(s.by)}` : "";
  const at = teamsCardDate(s.at);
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
      return "No longer connected. Your Teams account isn't connected to ContextNest any more, so this can't be decided here.";
  }
}

/** A review request, or how it ended (A3, B2, B3, C1, D8). Every button names the version it was shown for. */
export function reviewDmCard(m: ReviewDmModel): Card {
  const open = m.state.kind === "open";
  const body: Card[] = [];
  if (m.state.kind === "open" && m.state.updatedTo) body.push(tb(`**Updated to v${m.version}. Review again.**`));
  if (m.state.kind === "open" && m.state.overdue) body.push(tb("⏰ **Overdue.** This review is past its time limit."));
  if (open) body.push(small("Review requested"));
  body.push(tb(`**${defuse(clip(m.title, 300))}**${m.folder ? ` in ${defuse(m.folder)}` : ""}`, { spacing: "Small" }));
  body.push(small(`${defuse(m.nest)} · v${m.version}${m.prime ? " · ⭐ Prime" : ""}`));
  body.push(small([`Submitted by ${defuse(m.submitter)}`, ...(PRIORITY_WORD[m.priority] ? [PRIORITY_WORD[m.priority]] : [])].join(" · ")));
  if (m.note?.trim()) body.push(tb(`“${defuse(clip(m.note.trim(), SUBMIT_NOTE_MAX))}”`));
  if (!open) {
    const s = m.state as Extract<ReviewDmModel["state"], { kind: "closed" }>;
    body.push(tb(outcomeLine(s), { spacing: "Medium" }));
    if (s.note?.trim() && (s.outcome === "changes" || s.outcome === "rejected")) body.push(small(`“${defuse(clip(s.note.trim(), 300))}”`));
    return adaptiveCard(body, openUrl("Open in ContextNest", m.link));
  }
  body.push(small("Edit & approve is in ContextNest. Turn these messages off on your Account page."));
  return adaptiveCard(body, [
    exec("Approve", REVIEW_VERB.approve, { d: m.dmId, rv: m.version }, "positive"),
    noteStep(m, "changes"),
    noteStep(m, "reject"),
    ...openUrl("Open in ContextNest", m.link),
  ]);
}

/** Any approval message as Teams sends it: the notification text and the card. */
export function approvalCard(msg: ApprovalMessage): { text: string; card: Card } {
  const text = approvalText(msg);
  switch (msg.kind) {
    case "review":
      return { text, card: reviewDmCard(msg.model) };
    case "summary":
      return { text, card: adaptiveCard([tb(summaryText(msg.count))], openUrl("Open My Work", msg.myWorkUrl)) };
    case "verdict": {
      const m = msg.model;
      const icon = m.outcome === "approved" ? "✅" : m.outcome === "changes" ? "↩️" : "❌";
      const body = [tb(`${icon} **${defuse(clip(m.title, 300))}** (v${m.version}) in ${defuse(m.nest)} was ${verdictVerb(m.outcome)} by ${defuse(m.by)}.`)];
      if (m.note?.trim() && m.outcome !== "approved") body.push(tb(`“${defuse(clip(m.note.trim(), 1000))}”`));
      return { text, card: adaptiveCard(body, openUrl("Open in ContextNest", m.link)) };
    }
    case "overdue":
      return { text, card: adaptiveCard([tb(overdueText(msg.hours))]) };
  }
}
