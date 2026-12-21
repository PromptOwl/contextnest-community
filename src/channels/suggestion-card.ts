/**
 * The nest agent suggests in the channel and a person decides (epic
 * cold-start-in-channels, story 3, PO-1551, EX-1 to EX-21).
 *
 * Nothing new is filed here. The watcher (memory/watcher.ts) already files a
 * draft under review in the persona's name for each item the model proposes.
 * When that watcher is the nest agent, this posts ONE card message for each
 * draft in the channel, carrying the #590 `proposal` mark (server-only, see
 * agents/reserved.ts), so its live status comes from the review request like
 * every approve card (channel-service proposalStatuses), and My Work's review
 * queue shows the same request: deciding in one place clears the other
 * (EX-19).
 *
 * A person decides it with the ordinary review services, as themselves:
 *   approve    reviews.approve (a reviewer publishes it, EX-2). Someone who
 *              cannot approve leaves it in the queue and the card says so
 *              (EX-3). A viewer or an agent is refused (EX-4, EX-20).
 *   edit       the person's text becomes a new version under their name,
 *              then approve (EX-11; the approve-with-edits rule).
 *   dismiss    "Not worth saving": the review is withdrawn, nobody is told,
 *              and the same thing is not suggested again (EX-12).
 * The card is outdated when the document moved on since it was made (409
 * with the newer text, EX-6); a second approval is told who did it (EX-7).
 * Deleting a message the card was made from withdraws it (EX-17).
 */
import { createHash } from "node:crypto";
import { getDb } from "../db/client.js";
import { createThread, syncAnnotationsNode } from "../annotations/service.js";
import { emitChatEvent } from "../chat/events.js";
import { justWritten } from "../mentions/mention-index.js";
import { approve, cancelReview, getPendingReview } from "../governance/review-service.js";
import { canUserApprove, canUserEdit } from "../governance/stewardship-service.js";
import { getApprovedVersion, getCurrentVersion } from "../governance/version-service.js";
import { updateNode } from "../nodes/service.js";
import { engineCache } from "../nodes/engine.js";
import { inertAnswer } from "../hootie/inert.js";
import { serializeClient, deserializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { agentPrincipalOf } from "../agents/principals.js";
import { resolveNestAccess } from "../shared/access.js";
import { upsertAgent, type MetacognitionAgent } from "../metacognition/store.js";
import { displayNames } from "./message-meta.js";
import { getNestAgent, NEST_AGENT_NODE, withAgentConfigLock } from "./nest-agent.js";
import { withNodeWriteLock } from "../shared/node-write-lock.js";
import { channelNameOf } from "./channel-node.js";

const PREVIEW_MAX = 600;
const MAX_DIFF_LINES = 40;
const MAX_DISMISSED = 200;

/** Test hooks: make the save fail (EX-18). */
export const suggestionTestHooks: { failSave?: boolean } = {};

export interface SuggestionSources {
  /** Real message ids the card was made from (EX-17). */
  message_ids: string[];
  /** Display names, in the order they spoke (EX-1). */
  authors: string[];
  from: string | null;
  to: string | null;
}

/** The `proposal` mark a nest-agent card carries (#590's, with story 3's fields). */
export interface SuggestionMark {
  kind: "new" | "edit";
  node_id: string;
  version: number;
  review_id: string;
  title: string;
  preview: string;
  folder: string;
  tags: string[];
  /** Edit cards: the lines that go and the lines that come (EX-5). */
  diff: Array<{ op: "-" | "+"; text: string }>;
  /** Edit cards: the approved version the edit is to. */
  base_version: number | null;
  sources: SuggestionSources;
  status: string;
  /** Who tapped Approve without the right to approve: it waits for a reviewer (EX-3). */
  asked_by?: string;
  /** "Not worth saving" (EX-12) or a source message deleted (EX-17). */
  withdrawn?: "dismissed" | "source_deleted";
  withdrawn_by?: string;
  /** The last save failed (EX-18): the card offers Retry. */
  error?: string;
  /** #590 compatibility: no agent handle is woken by a decision. */
  proposed_by: null;
  // ── Approve always (story 4, PO-1552) ──
  /** Saved by Approve always: under whose approval, and when (EX-1, EX-5). */
  auto?: { by: string; at: string; version?: number | null };
  /** Undone (EX-9): who and when. The document is archived, its history kept. */
  undone?: { by: string; at: string };
  /** Approve always was on but this one asks, and why (EX-2, EX-6, EX-8, EX-12, EX-15, EX-16). */
  auto_note?: string;
}

// ─── Sensitive talk (EX-16) ─────────────────────────────────────────────

const SENSITIVE: RegExp[] = [
  /\b(pass(word|code|phrase)|pwd|api[\s_-]?key|secret[\s_-]?key|private[\s_-]?key|access[\s_-]?token)\b\s*(is|=|:)/i,
  /\b\d{3}-\d{2}-\d{4}\b/, // a US social security number
  /\b(?:\d[ -]?){13,19}\b/, // a card number
  /\b(diagnos(ed|is)|prescri(bed|ption)|chemo(therapy)?|hiv|cancer|pregnan(t|cy)|rehab|therapy for|mental health|medical leave|sick leave)\b/i,
];

/** Does this text hold a password, a card or ID number, or a health detail? */
export function looksSensitive(...texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => !!t && SENSITIVE.some((re) => re.test(t)));
}

// ─── Dismissals (EX-12) ─────────────────────────────────────────────────

/** A suggestion's fingerprint: the same title (new) or the same document (edit). */
export function suggestionKey(kind: "new" | "edit", nodeIdOrTitle: string): string {
  const norm = nodeIdOrTitle.trim().toLowerCase().replace(/\s+/g, " ");
  return createHash("sha256").update(`${kind}:${norm}`).digest("hex").slice(0, 24);
}

type Dismissal = { key: string; by: string; at: string };

function dismissalsOf(agent: MetacognitionAgent | null): Dismissal[] {
  const d = (agent?.config as { dismissed?: unknown } | undefined)?.dismissed;
  return Array.isArray(d) ? (d as Dismissal[]) : [];
}

export async function wasDismissed(nestId: string, key: string): Promise<boolean> {
  return dismissalsOf(await getNestAgent(nestId)).some((d) => d.key === key);
}

export function rememberDismissal(nestId: string, key: string, by: string): Promise<void> {
  return withAgentConfigLock(nestId, async () => {
    const agent = await getNestAgent(nestId);
    if (!agent) return;
    const dismissed = [...dismissalsOf(agent).filter((d) => d.key !== key), { key, by, at: new Date().toISOString() }].slice(-MAX_DISMISSED);
    await upsertAgent({ nestId, nodeId: NEST_AGENT_NODE, config: { ...agent.config, dismissed }, enabled: agent.enabled, savedBy: agent.created_by });
  });
}

// ─── Posting a card ─────────────────────────────────────────────────────

/** Lines removed and added, in order (a short, readable diff, not an LCS). */
export function lineDiff(before: string, after: string): Array<{ op: "-" | "+"; text: string }> {
  const a = before.split("\n").map((l) => l.trimEnd());
  const b = after.split("\n").map((l) => l.trimEnd());
  const inB = new Set(b);
  const inA = new Set(a);
  const out: Array<{ op: "-" | "+"; text: string }> = [];
  for (const l of a) if (l.trim() && !inB.has(l)) out.push({ op: "-", text: l });
  for (const l of b) if (l.trim() && !inA.has(l)) out.push({ op: "+", text: l });
  return out.slice(0, MAX_DIFF_LINES);
}

function previewOf(content: string): string {
  const text = content
    .replace(/\r/g, "")
    .replace(/^#\s+.*\n+/, "")
    .replace(/\n*_Proposed by .*$/s, "")
    .trim();
  return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1)}…` : text;
}

async function bodyAt(nestId: string, nodeId: string): Promise<{ title: string; body: string; tags: string[] }> {
  const { storage } = await engineCache.get(nestId);
  const doc = await storage.readDocument(nodeId);
  return { title: String(doc.frontmatter.title ?? nodeId), body: doc.body ?? "", tags: ((doc.frontmatter.tags ?? []) as string[]).map((t) => String(t).replace(/^#/, "")) };
}

/**
 * The draft moved on since its card was made: the card shows the draft as
 * it is now (version, title, preview, tags), so whoever decides it sees what
 * would be published.
 */
export async function refreshCard(nestId: string, loc: CardLocation, patch: Partial<SuggestionMark> = {}): Promise<SuggestionMark> {
  const doc = await bodyAt(nestId, loc.mark.node_id);
  const version = await getCurrentVersion(nestId, loc.mark.node_id);
  return saveMark(loc, { ...patch, version, title: doc.title, preview: previewOf(doc.body), tags: doc.tags });
}

/** The approved text an edit is made against, read before the edit is filed. */
export async function approvedBase(nestId: string, nodeId: string): Promise<{ version: number | null; body: string }> {
  const version = await getApprovedVersion(nestId, nodeId).catch(() => null);
  const doc = await bodyAt(nestId, nodeId).catch(() => null);
  return { version: typeof version === "number" ? version : null, body: doc?.body ?? "" };
}

const storedBody = (m: SuggestionMark) =>
  inertAnswer(
    m.kind === "new"
      ? `This sounds settled. Save it? Suggested new document: ${m.title}. Nothing is saved until a person approves.`
      : `That changes ${m.title}. Update it? Suggested edit. Nothing changes until a person approves.`,
  );

/**
 * Post the card for one draft the watcher just filed. Best effort: a card
 * that cannot be posted withdraws its review (a draft nobody can see in the
 * channel waits for nobody), the agent-proposals rule.
 */
export async function postSuggestionCard(opts: {
  nestId: string;
  agent: MetacognitionAgent;
  channelId: string;
  kind: "new" | "edit";
  nodeId: string;
  reviewId: string;
  version: number;
  folder: string;
  baseBody: string | null;
  baseVersion: number | null;
  sources: Array<{ id: string; author: string; created_at: string }>;
}): Promise<string | null> {
  const { nestId, agent } = opts;
  try {
    const doc = await bodyAt(nestId, opts.nodeId);
    const names = await displayNames(opts.sources.map((s) => s.author));
    const authors = [...new Set(opts.sources.map((s) => names.get(s.author.toLowerCase()) ?? s.author))];
    const times = opts.sources.map((s) => s.created_at).sort();
    const mark: SuggestionMark = {
      kind: opts.kind,
      node_id: opts.nodeId,
      version: opts.version,
      review_id: opts.reviewId,
      title: doc.title,
      preview: previewOf(doc.body),
      folder: opts.folder,
      tags: doc.tags,
      diff: opts.kind === "edit" ? lineDiff(opts.baseBody ?? "", doc.body) : [],
      base_version: opts.baseVersion,
      sources: { message_ids: opts.sources.map((s) => s.id), authors, from: times[0] ?? null, to: times.at(-1) ?? null },
      status: "pending",
      proposed_by: null,
    };
    const thread = await createThread(nestId, opts.channelId, { body: storedBody(mark), anchor: null }, agent.persona.email, { nest_agent: true } as unknown as ClientMetadata);
    const messageId = justWritten(thread, agent.persona.email) ?? thread.comments[0]?.id ?? null;
    if (!messageId) throw new Error("card not written");
    await getDb().run("UPDATE annotation_comments SET client_json = ? WHERE id = ?", [
      serializeClient({ nest_agent: true, proposal: mark } as unknown as ClientMetadata),
      messageId,
    ]);
    await syncAnnotationsNode(nestId, opts.channelId, agent.persona.email).catch(() => {});
    emitChatEvent(nestId, {
      type: "message.new",
      conversation: opts.channelId,
      thread_id: thread.id,
      message_id: messageId,
      reply: false,
      author: agent.persona.email.toLowerCase(),
    } as any);
    return messageId;
  } catch (err) {
    console.warn("[suggestion] card not posted; withdrawing its review", nestId, opts.nodeId, (err as Error)?.message ?? err);
    await cancelReview({ nestId, nodeId: opts.nodeId, cancelledBy: agent.persona.email }).catch(() => {});
    return null;
  }
}

// ─── Deciding a card ────────────────────────────────────────────────────

type Caller = { nestId: string; userId: string; userEmail: string };

export interface CardLocation {
  messageId: string;
  channelId: string;
  mark: SuggestionMark;
  client: Record<string, unknown>;
}

/** The nest agent's card behind a message in this channel, or 404. */
export async function locateCard(nestId: string, channelId: string, messageId: string): Promise<CardLocation> {
  const row = (await getDb().get(
    `SELECT c.id, c.client_json, c.deleted_at FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND t.nest_id = ? AND t.node_id = ?`,
    [messageId, nestId, channelId],
  )) as { id: string; client_json: string | null; deleted_at: string | null } | undefined;
  const client = (row && !row.deleted_at ? deserializeClient(row.client_json) : undefined) as Record<string, unknown> | undefined;
  const mark = client?.proposal as SuggestionMark | undefined;
  if (!row || client?.nest_agent !== true || !mark || typeof mark.review_id !== "string") throw new NotFoundError("Not found");
  return { messageId: row.id, channelId, mark, client };
}

export async function saveMark(loc: CardLocation, patch: Partial<SuggestionMark>): Promise<SuggestionMark> {
  const mark = { ...loc.mark, ...patch };
  for (const k of Object.keys(patch) as Array<keyof SuggestionMark>) if (patch[k] === undefined) delete mark[k];
  await getDb().run("UPDATE annotation_comments SET client_json = ? WHERE id = ?", [serializeClient({ ...loc.client, proposal: mark } as unknown as ClientMetadata), loc.messageId]);
  return mark;
}

export type CardDecision = "approve" | "edit" | "dismiss" | "approve_always" | "undo";

export interface CardResult {
  /** What the card says now. */
  outcome: "approved" | "waiting_for_reviewer" | "dismissed" | "undone";
  node_id: string;
  decided_by: string;
  card: SuggestionMark;
}

async function reviewRow(nestId: string, reviewId: string) {
  return (await getDb().get("SELECT status, resolved_by, resolved_at FROM review_requests WHERE id = ? AND nest_id = ?", [reviewId, nestId])) as
    | { status: string; resolved_by: string | null; resolved_at: string | null }
    | undefined;
}

/**
 * A person decides a card. The caller has already been checked as able to
 * read and post in the channel (the route). Agents never decide (EX-20).
 */
export function decideCard(
  caller: Caller,
  loc: CardLocation,
  decision: unknown,
  input: { content?: unknown; baseUrl?: string; confirm?: unknown; signedIn?: boolean },
): Promise<CardResult & { approve_always?: unknown; stopped?: boolean }> {
  // One decision per card at a time (EX-7), each on the card as it is now: two taps never overwrite each other.
  return withCardLock(loc.messageId, async () => decide(caller, await locateCard(caller.nestId, loc.channelId, loc.messageId), decision, input));
}

const cardLockKey = (messageId: string) => `suggestion-card::${messageId}`;

/** Run fn holding one card's lock: decisions, withdrawals and Approve always's save never overlap on a card. */
export function withCardLock<T>(messageId: string, fn: () => Promise<T>): Promise<T> {
  return withNodeWriteLock(cardLockKey(messageId), fn);
}

async function decide(
  caller: Caller,
  loc: CardLocation,
  decision: unknown,
  input: { content?: unknown; baseUrl?: string; confirm?: unknown; signedIn?: boolean },
): Promise<CardResult & { approve_always?: unknown; stopped?: boolean }> {
  if (decision !== "approve" && decision !== "edit" && decision !== "dismiss" && decision !== "approve_always" && decision !== "undo") {
    throw new ValidationError('decision must be "approve", "edit", "dismiss", "approve_always" or "undo"');
  }
  if (await agentPrincipalOf(caller.userId)) throw new ForbiddenError("An agent cannot decide a suggestion. A person approves it.");
  const { nestId } = caller;
  // Story 4 (PO-1552): Undo a save that Approve always made (EX-9, EX-10, EX-12).
  if (decision === "undo") {
    const { undoSaved } = await import("./approve-always.js");
    const r = await undoSaved(caller, loc, input.confirm);
    return { outcome: "undone", node_id: r.node_id, decided_by: caller.userEmail, card: r.card, stopped: r.stopped };
  }
  // Story 4: approve this one and turn on Approve always here, for this
  // person, signed in to the app (EX-1, EX-7, EX-13). Checked BEFORE the approval.
  if (decision === "approve_always") {
    const { ONLY_SIGNED_IN, setApproveAlways, viewFor } = await import("./approve-always.js");
    if (!input.signedIn) throw new ForbiddenError(ONLY_SIGNED_IN);
    if (loc.mark.kind !== "new") throw new ValidationError("Approve always covers new documents only. Approve this edit on its own.");
    const channel = channelNameOf(loc.channelId) ?? "";
    // A private channel is never watched with Approve always (EX-3): refuse
    // before approving, not after (PO-1552 review).
    const { isPrivateContainer } = await import("../chat/containers.js");
    if (await isPrivateContainer(nestId, loc.channelId)) {
      throw new ValidationError("Approve always is for public channels only. Approve this one on its own.");
    }
    const pre = await viewFor({ ...caller, signedIn: true }, loc.channelId, channel, false);
    if (!pre.mine && !pre.can_turn_on) throw new ForbiddenError(pre.refusal ?? "Approve always is not offered to you here.");
    // Already inside this card's lock: approve directly, not through decideCard (which would wait on itself).
    const res = await decide(caller, loc, "approve", input);
    if (res.outcome !== "approved") return res;
    const on = await setApproveAlways({ ...caller, signedIn: true }, loc.channelId, true);
    return { ...res, approve_always: on.approve_always };
  }
  // A viewer reads the card and cannot decide it (EX-4): deciding needs write access.
  const access = await resolveNestAccess(nestId, caller.userId);
  if (!["write", "admin", "owner"].includes(access.permission)) throw new ForbiddenError("Only someone who can edit this nest can decide a suggestion.");
  // The nest agent filed the review, so it is the one that withdraws it, for the person who asked.
  const persona = (await getNestAgent(nestId))?.persona.email ?? caller.userEmail;
  const mark = loc.mark;
  if (mark.withdrawn) throw new ConflictError(mark.withdrawn === "dismissed" ? "This suggestion was dismissed." : "This suggestion was withdrawn: a message it came from was deleted.");
  const review = await reviewRow(nestId, mark.review_id);
  // The same person's second Approve (another tab, a double tap): already done, not an error.
  if (decision === "approve" && review?.status === "approved" && review.resolved_by?.toLowerCase() === caller.userEmail.toLowerCase()) {
    return { outcome: "approved", node_id: mark.node_id, decided_by: caller.userEmail, card: mark };
  }
  if (review && review.status !== "pending") {
    // EX-7: the second tap is told who did it.
    const who = review.resolved_by ? ((await displayNames([review.resolved_by])).get(review.resolved_by.toLowerCase()) ?? review.resolved_by) : "someone";
    throw new ConflictError(`${who} already ${review.status === "approved" ? "approved" : review.status === "rejected" ? "turned down" : "closed"} this suggestion.`);
  }
  if (!review) throw new ConflictError("This suggestion is no longer waiting for anyone.");

  if (decision === "dismiss") {
    await cancelReview({ nestId, nodeId: mark.node_id, cancelledBy: persona });
    await rememberDismissal(nestId, suggestionKey(mark.kind, mark.kind === "new" ? mark.title : mark.node_id), caller.userEmail);
    const card = await saveMark(loc, { withdrawn: "dismissed", withdrawn_by: caller.userEmail, error: undefined });
    return { outcome: "dismissed", node_id: mark.node_id, decided_by: caller.userEmail, card };
  }

  // EX-6: the document moved on since the card was made.
  const current = await getCurrentVersion(nestId, mark.node_id).catch(() => null);
  if (current !== null && current !== mark.version) {
    const now = await bodyAt(nestId, mark.node_id).catch(() => null);
    throw new ConflictError(
      `Someone changed ${mark.title} after this suggestion (now version ${current}). Compare before approving: ${now ? now.body.slice(0, 2000) : "(not readable)"}`,
    );
  }

  const pending = await getPendingReview(nestId, mark.node_id);
  const approval = await canUserApprove(nestId, mark.node_id, caller.userEmail, { requestedBy: pending?.requestedBy ?? "" });
  if (decision === "edit") {
    if (typeof input.content !== "string" || !input.content.trim()) throw new ValidationError("content is required to edit first");
    if (input.content.length > 500_000) throw new ValidationError("content is too long");
    const edit = await canUserEdit(nestId, mark.node_id, caller.userEmail);
    if (!edit.allowed || !approval.allowed) throw new ForbiddenError("Edit first needs both edit and approve rights here. Ask a reviewer.");
    await updateNode(nestId, mark.node_id, { content: input.content, changeNote: "Edited before approval, from a suggestion in the channel" }, caller.userEmail, { reviewerEdit: true });
    // The card now stands for this person's version: a Retry after a failed approve is not "outdated" (EX-6).
    const edited = await getCurrentVersion(nestId, mark.node_id).catch(() => null);
    if (typeof edited === "number") loc = { ...loc, mark: await saveMark(loc, { version: edited }) };
  } else if (!approval.allowed) {
    // EX-3: it stays in the queue; the card says who asked and that it waits.
    const card = await saveMark(loc, { asked_by: caller.userEmail, error: undefined });
    return { outcome: "waiting_for_reviewer", node_id: mark.node_id, decided_by: caller.userEmail, card };
  }

  try {
    if (suggestionTestHooks.failSave) throw new Error("save failed (test)");
    await approve({ nestId, nodeId: mark.node_id, approvedBy: caller.userEmail, note: "Approved from a suggestion in the channel", baseUrl: input.baseUrl, withEdits: decision === "edit" });
  } catch (err) {
    const again = await reviewRow(nestId, mark.review_id);
    if (again && again.status === "approved" && again.resolved_by) {
      // Approved by this person after all (a second tap from another tab): that is success, not an error.
      if (again.resolved_by.toLowerCase() === caller.userEmail.toLowerCase()) {
        return { outcome: "approved", node_id: mark.node_id, decided_by: caller.userEmail, card: await saveMark(loc, { error: undefined }) };
      }
      const who = (await displayNames([again.resolved_by])).get(again.resolved_by.toLowerCase()) ?? again.resolved_by;
      throw new ConflictError(`${who} already approved this suggestion.`);
    }
    // EX-18: it did not save; the card says so and offers Retry. Never "approved".
    await saveMark(loc, { error: "It did not save. Try again." });
    throw new ConflictError(`It did not save: ${(err as Error)?.message ?? "error"}. Try again.`);
  }
  const card = await saveMark(loc, { error: undefined });
  return { outcome: "approved", node_id: mark.node_id, decided_by: caller.userEmail, card };
}

/**
 * A message was deleted (EX-17): every pending nest-agent card made from it
 * is withdrawn, and its review taken out of the queue. Best effort.
 */
export async function withdrawCardsFrom(nestId: string, channelId: string, deletedMessageId: string, by: string): Promise<void> {
  try {
    const rows = (await getDb().all(
      `SELECT c.id, c.client_json FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
        WHERE t.nest_id = ? AND t.node_id = ? AND c.deleted_at IS NULL AND c.client_json LIKE ?`,
      [nestId, channelId, `%${deletedMessageId}%`],
    )) as Array<{ id: string; client_json: string | null }>;
    for (const r of rows) {
      const client = deserializeClient(r.client_json) as Record<string, unknown> | undefined;
      const mark = client?.proposal as SuggestionMark | undefined;
      if (client?.nest_agent !== true || !mark || mark.withdrawn || !mark.sources?.message_ids?.includes(deletedMessageId)) continue;
      const persona = (await getNestAgent(nestId))?.persona.email ?? by;
      await withCardLock(r.id, async () => {
        // Checked under the card's lock: a decision a moment ago wins.
        if ((await reviewRow(nestId, mark.review_id))?.status !== "pending") return;
        await cancelReview({ nestId, nodeId: mark.node_id, cancelledBy: persona }).catch(() => {});
        await saveMark(await locateCard(nestId, channelId, r.id), { withdrawn: "source_deleted", withdrawn_by: by });
      });
    }
  } catch (err) {
    console.warn("[suggestion] withdraw failed", nestId, deletedMessageId, (err as Error)?.message ?? err);
  }
}

export function cardText(r: CardResult): string {
  if (r.outcome === "undone") return `Undone. ${r.card.title} (${r.node_id}) is archived; its history is kept. The nest agent will not suggest it again.`;
  if (r.outcome === "approved") return `Approved. ${r.card.title} (${r.node_id}) is published.`;
  if (r.outcome === "waiting_for_reviewer") return `Sent to the review queue. A reviewer decides ${r.card.title}; the card says it is waiting.`;
  return `Dismissed. ${r.card.title} will not be suggested again. Nobody was told.`;
}
