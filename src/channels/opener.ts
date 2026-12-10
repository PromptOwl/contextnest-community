/**
 * A new channel starts with something to say (epic cold-start-in-channels,
 * story 1, PO-1549).
 *
 * When a channel is made, the nest agent (nest-agent.ts) posts ONE first
 * message: up to three documents whose title, tags or folder match the
 * channel's name and purpose, what is open about each (no owner named, in
 * review), and up to two questions a person can tap into the composer.
 *
 * Rules (the epic's "rules that must not break"):
 *   - No model call. Matching is words against the document index.
 *   - Nobody learns of a document they cannot read: a document is named only
 *     when EVERY person who can read the channel can read it (checked when it
 *     is composed), and again for the reader at read time (someone added to
 *     the nest later).
 *   - It never claims to be listening unless the channel's watch is active
 *     now (read time).
 *   - Posted once, at creation. Never for an existing channel, never again
 *     after someone deletes it, never in a direct message.
 *
 * The stored message carries a server-only `opener` mark (agents/reserved.ts
 * SERVER_CLIENT_KEYS) with the documents' ids and titles; no read path returns
 * that mark raw. The body shown is rebuilt for each reader from it
 * (`openerForReader`). The stored `body` names no document, so search finds no title through it.
 */
import { getDb } from "../db/client.js";
import { createThread, syncAnnotationsNode } from "../annotations/service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { getPendingReview } from "../governance/review-service.js";
import { getApprovedVersion } from "../governance/version-service.js";
import { listNestPeople } from "../nests/people-service.js";
import { isPrivateChannel, listPeople } from "../chat/containers.js";
import { emitChatEvent } from "../chat/events.js";
import { justWritten } from "../mentions/mention-index.js";
import { serializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { ConflictError, NotFoundError } from "../shared/errors.js";
import { safeJson } from "../shared/json.js";
import { CHANNEL_FOLDER } from "./channel-node.js";
import { displayNames } from "./message-meta.js";
import { ensureNestAgent, nestNameOf } from "./nest-agent.js";

/** Most documents the first message names. */
export const MAX_OPENER_DOCS = 3;
/** Most candidates checked against every reader before it stops looking. */
const MAX_CANDIDATES = 12;

/** Tests only: make the document search fail (EX-9). */
export const openerTestHooks: { failSearch?: boolean } = {};

export interface OpenerDoc {
  id: string;
  title: string;
  /** approved: an approved version exists and nothing is in review; in_review: a review is pending. */
  status: "approved" | "in_review";
  /** The owner named on the document (display name), or null. */
  owner: string | null;
}

export interface OpenerQuestion {
  text: string;
  /** The document the question names, so it drops with it. */
  doc_id: string | null;
}

/** The server-only mark on the first message. */
export interface OpenerMark {
  state: "found" | "empty" | "error";
  channel: string;
  /** A private channel is named without a "#" (PO-1639). */
  private?: boolean;
  nest: string;
  docs: OpenerDoc[];
  questions: OpenerQuestion[];
}

/** The mark as one reader sees it: only documents they can read, and whether the agent listens now. */
export interface OpenerView extends OpenerMark {
  listening: boolean;
  agent_name: string;
}

// ─── Matching ───────────────────────────────────────────────────────────

const STOP = new Set(
  "the and for with from this that what when where which into about our your their its are was were will would should could have has had not but all any can our out new use using via per one two how who why channel channels team general random talk chat stuff things".split(
    " ",
  ),
);

/** The words a channel is about: its name split on dashes, then its purpose. */
export function channelWords(name: string, purpose: string): string[] {
  const words = `${name.replace(/[-_]+/g, " ")} ${purpose}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)].slice(0, 16);
}

const stem = (w: string) => w.replace(/(ing|es|s)$/, "");

function wordsOf(text: string): Set<string> {
  return new Set(
    String(text ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map(stem),
  );
}

interface IndexRow {
  node_id: string;
  folder: string;
  title: string;
  type: string;
  status: string;
  updated_at: string | null;
  frontmatter_json: string;
}

/** The owner a document names: an `owner` field (frontmatter, its custom fields, or a task's assignee). */
function ownerOf(fm: Record<string, unknown>): string | null {
  const meta = (fm.metadata && typeof fm.metadata === "object" ? fm.metadata : {}) as Record<string, unknown>;
  const fields = ((meta.fields && typeof meta.fields === "object" ? meta.fields : fm.fields && typeof fm.fields === "object" ? fm.fields : {}) ?? {}) as Record<string, unknown>;
  const pick = (v: unknown): string | null => {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const first = v.find((x) => typeof x === "string" && x.trim());
      if (first) return String(first).trim();
    }
    return null;
  };
  return pick(fm.owner) ?? pick(fields.owner) ?? pick(fields.owners) ?? pick(meta.owner) ?? pick(meta.assignee) ?? pick(fm.assignee);
}

/** Index rows that match the words, best first. Channels, conversations and agents are never candidates. */
async function candidates(nestId: string, words: string[]): Promise<Array<IndexRow & { score: number }>> {
  if (openerTestHooks.failSearch) throw new Error("search failed (test)");
  if (words.length === 0) return [];
  const stems = words.map(stem);
  const rows = (await getDb().all(
    "SELECT node_id, folder, title, type, status, updated_at, frontmatter_json FROM node_index WHERE nest_id = ?",
    [nestId],
  )) as IndexRow[];
  const scored: Array<IndexRow & { score: number }> = [];
  for (const r of rows) {
    if (r.folder === CHANNEL_FOLDER || r.folder.startsWith("conversations") || r.folder.startsWith("agents") || r.type === "agent") continue;
    const fm = (safeJson(r.frontmatter_json) ?? {}) as Record<string, unknown>;
    const title = wordsOf(r.title);
    const tags = wordsOf(Array.isArray(fm.tags) ? fm.tags.join(" ") : String(fm.tags ?? ""));
    const folder = wordsOf(r.folder);
    let score = 0;
    for (const s of stems) {
      if (title.has(s)) score += 3;
      if (tags.has(s)) score += 2;
      if (folder.has(s)) score += 1;
    }
    if (score > 0) scored.push({ ...r, score });
  }
  return scored.sort((a, b) => b.score - a.score || String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? ""))).slice(0, MAX_CANDIDATES);
}

// ─── Who can read the channel ───────────────────────────────────────────

type Reader = { userId: string; email: string };

/** Every person who can read the channel: its member list when private, else everyone added to the nest. */
async function channelReaders(nestId: string, channelId: string): Promise<Reader[]> {
  if (await isPrivateChannel(nestId, channelId)) {
    return (await listPeople(nestId, channelId)).map((p) => ({ userId: p.user_id, email: p.email }));
  }
  return (await listNestPeople(nestId))
    .filter((p) => p.userId && p.source !== "directory" && p.source !== "grant" && !p.email.toLowerCase().endsWith(".invalid"))
    .map((p) => ({ userId: p.userId!, email: p.email }));
}

async function everyoneCanRead(nestId: string, nodeId: string, readers: Reader[]): Promise<boolean> {
  const can = await Promise.all(readers.map((r) => canOpenNode(nestId, nodeId, r.userId, r.email).catch(() => false)));
  return can.every(Boolean);
}

// ─── Composing ──────────────────────────────────────────────────────────

/** Compose the first message's mark. Never throws: a failed search is `state: "error"`. */
export async function composeOpener(nestId: string, channelId: string, channel: string, purpose: string): Promise<OpenerMark> {
  const nest = await nestNameOf(nestId);
  const priv = await isPrivateChannel(nestId, channelId).catch(() => false);
  const base: OpenerMark = { state: "empty", channel, ...(priv ? { private: true } : {}), nest, docs: [], questions: [] };
  try {
    const [found, readers] = await Promise.all([candidates(nestId, channelWords(channel, purpose)), channelReaders(nestId, channelId)]);
    const docs: Array<OpenerDoc & { rawOwner: string | null }> = [];
    for (const c of found) {
      if (docs.length >= MAX_OPENER_DOCS) break;
      const [pending, version] = await Promise.all([getPendingReview(nestId, c.node_id), getApprovedVersion(nestId, c.node_id)]);
      const approved = version !== null || c.status === "published" || c.status === "approved";
      if (!pending && !approved) continue; // a plain draft is its author's
      if (!(await everyoneCanRead(nestId, c.node_id, readers))) continue; // rule 4
      const fm = (safeJson(c.frontmatter_json) ?? {}) as Record<string, unknown>;
      docs.push({ id: c.node_id, title: c.title || c.node_id, status: pending ? "in_review" : "approved", owner: null, rawOwner: ownerOf(fm) });
    }
    if (docs.length === 0) return base;
    const names = await displayNames(docs.map((d) => d.rawOwner ?? "").filter((o) => o.includes("@")));
    const out: OpenerDoc[] = docs.map(({ rawOwner, ...d }) => ({ ...d, owner: rawOwner ? (names.get(rawOwner.toLowerCase()) ?? rawOwner) : null }));
    const questions: OpenerQuestion[] = [];
    const unowned = out.find((d) => !d.owner);
    if (unowned) questions.push({ text: `Who owns ${unowned.title}?`, doc_id: unowned.id });
    questions.push({ text: "What changed this week?", doc_id: null });
    return { ...base, state: "found", docs: out, questions: questions.slice(0, 2) };
  } catch (err) {
    console.warn("[opener] could not look", nestId, channel, (err as Error)?.message ?? err);
    return { ...base, state: "error" };
  }
}

// ─── Text ───────────────────────────────────────────────────────────────

function docLine(d: OpenerDoc): string {
  if (d.status === "in_review") return `${d.title}, in review`;
  return d.owner ? `${d.title}, approved, owner ${d.owner}` : `${d.title}, no owner named`;
}

/** The plain text of the first message as one reader sees it (MCP reads and the stored body use this). */
export function openerText(v: Pick<OpenerView, "state" | "channel" | "private" | "nest" | "docs" | "questions" | "listening">): string {
  const lines: string[] = [];
  const label = v.private ? v.channel : `#${v.channel}`;
  if (v.state === "error") {
    lines.push(`I could not look through ${v.nest} just now. Try again to see what it already knows about ${label}.`);
  } else if (v.docs.length === 0) {
    lines.push(
      `Nothing in ${v.nest} matches ${label} yet.`,
      "",
      "Three ways to start: link a document with [[ ]], paste a link, or ask a question.",
    );
  } else {
    lines.push(`This channel starts with what ${v.nest} already knows.`, "", `${v.docs.length === 1 ? "One document looks" : `${v.docs.length === 2 ? "Two" : "Three"} documents look`} related to ${v.channel}:`);
    for (const d of v.docs) lines.push(`- ${docLine(d)}`);
    if (v.questions.length) lines.push("", `Ask: ${v.questions.map((q) => `"${q.text}"`).join(" or ")}`);
  }
  if (v.listening) lines.push("", "When you settle something worth keeping, I will suggest it here. I save nothing until one of you approves.");
  return lines.join("\n");
}

/** What the stored body says: no document names (they are rebuilt per reader). */
function storedBody(mark: OpenerMark): string {
  if (mark.state === "error") return openerText({ ...mark, docs: [], questions: [], listening: false });
  if (mark.docs.length === 0) return openerText({ ...mark, listening: false });
  return `This channel starts with what ${mark.nest} already knows.`;
}

// ─── Posting ────────────────────────────────────────────────────────────

/** The stored attribution of the nest agent's first message. */
function openerClient(mark: OpenerMark): ClientMetadata {
  return { nest_agent: true, opener: mark } as unknown as ClientMetadata;
}

/**
 * Post the first message in a channel that was just made. Best effort: the
 * channel works whatever happens here (EX-9). Not fanned out: it names
 * nobody, notifies nobody and wakes nobody.
 */
export async function postOpener(nestId: string, channelId: string, channel: string, purpose: string): Promise<string | null> {
  try {
    const agent = await ensureNestAgent(nestId);
    const mark = await composeOpener(nestId, channelId, channel, purpose);
    const thread = await createThread(nestId, channelId, { body: storedBody(mark), anchor: null }, agent.persona.email, openerClient(mark));
    const messageId = justWritten(thread, agent.persona.email) ?? thread.comments[0]?.id ?? null;
    await syncAnnotationsNode(nestId, channelId, agent.persona.email).catch(() => {});
    emitChatEvent(nestId, {
      type: "message.new",
      conversation: channelId,
      thread_id: thread.id,
      message_id: messageId,
      reply: false,
      author: agent.persona.email.toLowerCase(),
      author_name: agent.persona.name,
      agent: agent.persona.name,
    });
    return messageId;
  } catch (err) {
    console.warn("[opener] not posted", nestId, channel, (err as Error)?.message ?? err);
    return null;
  }
}

/** Try again (EX-9): compose the first message again, in place. Only while it says it could not look. */
export async function retryOpener(
  caller: { nestId: string; userId: string; userEmail: string },
  channelId: string,
  channel: string,
  purpose: string,
  messageId: string,
): Promise<{ ok: true }> {
  const db = getDb();
  const row = (await db.get(
    `SELECT c.id, c.thread_id, c.client_json FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND t.nest_id = ? AND t.node_id = ? AND c.deleted_at IS NULL`,
    [messageId, caller.nestId, channelId],
  )) as { id: string; thread_id: string; client_json: string | null } | undefined;
  const mark = (safeJson(row?.client_json) as { opener?: OpenerMark } | null)?.opener;
  if (!row || !mark) throw new NotFoundError("That is not the channel's first message.");
  const already = () => new ConflictError("The first message already lists what the nest knows.");
  if (mark.state !== "error") throw already();
  const next = await composeOpener(caller.nestId, channelId, channel, purpose);
  // Only over the error mark we read: of two retries at once, the second gets 409.
  const written = await db.run("UPDATE annotation_comments SET body = ?, client_json = ? WHERE id = ? AND client_json = ?", [
    storedBody(next),
    serializeClient(openerClient(next)),
    row.id,
    row.client_json,
  ]);
  if (!written.changes) throw already();
  emitChatEvent(caller.nestId, { type: "message.changed", conversation: channelId, thread_id: row.thread_id, message_id: row.id, change: "opener" });
  // The mark is not returned: it is not filtered for this caller. The reader re-reads.
  return { ok: true };
}

/** The mark for this reader: documents they cannot open drop out, with the questions that name them. */
export async function openerForReader(
  caller: { nestId: string; userId: string; userEmail: string },
  mark: OpenerMark,
  live: { listening: boolean; agentName: string },
): Promise<OpenerView> {
  const docs: OpenerDoc[] = [];
  for (const d of Array.isArray(mark.docs) ? mark.docs : []) {
    if (await canOpenNode(caller.nestId, d.id, caller.userId, caller.userEmail).catch(() => false)) docs.push(d);
  }
  const kept = new Set(docs.map((d) => d.id));
  const questions = (Array.isArray(mark.questions) ? mark.questions : []).filter((q) => !q.doc_id || kept.has(q.doc_id));
  return {
    state: mark.state,
    channel: mark.channel,
    ...(mark.private ? { private: true } : {}),
    nest: mark.nest,
    docs,
    // A reader who can see none of the documents is told nothing matches, not that some are hidden.
    questions: docs.length ? questions : [],
    listening: live.listening,
    agent_name: live.agentName,
  };
}
