/**
 * The welcome email's summary (PRD §5.2.6): what a new person will find in the
 * nest, from the documents THEY can read.
 *
 * - Candidates (≤12): the always-include documents they can read, then the
 *   most recently updated approved documents, listed as them. Never a
 *   channel, a conversation, a draft, a pending change or an archived
 *   document, and nothing canOpenNode refuses.
 * - Cached per audience: sha256 of the nest's name and description and the
 *   sorted (document, version) pairs. Two people who read the same documents
 *   share one summary; a new approved version makes a new one. The cache
 *   stores no assistant name (A1): the name is applied when the email renders.
 * - One model round, no tools, on hootieRoute(), prompt
 *   `prompts/nest-share-summary`, bodies fenced and cut to 1,200 characters,
 *   15 s deadline, logged in hootie_asks (surface 'summary').
 * - The model's text is post-checked; any doubt, and no model, an error, a
 *   timeout or the server's 200 rounds a day, gives the fallback line.
 */
import { createHash, randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { listNodesForCaller } from "../nodes/service.js";
import { readableAlwaysInclude } from "../governance/always-include-service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { isChannelId } from "../channels/channel-node.js";
import { isConversationId } from "../chat/containers.js";
import { inertEmailText, BARE_DOMAIN, inertLine } from "../hootie/inert.js";
import { dropAsk, finishAsk, reserveSummaryRound } from "../agents/ask-caps.js";

export interface Candidate {
  id: string;
  title: string;
  version: number;
  content: string;
}

export const MAX_CANDIDATES = 12;
const BODY_CHARS = 1200;
const DEADLINE_MS = 15_000;
const SUMMARY_ROUNDS_PER_DAY = 200;
const FALLBACK_TTL_MS = 60 * 60 * 1000;
const KEEP_PER_NEST = 20;
const SUMMARY_MAX = 600;

/** Test seam: the model deadline (EX-10 waits for it). */
export const summaryTiming = { deadlineMs: DEADLINE_MS };

const NOT_DOCUMENTS = new Set(["channel", "conversation"]);

/**
 * What this person can read, in candidate order, and how many approved
 * documents that is in all (the fallback's N).
 */
export async function audienceCandidates(
  nestId: string,
  user: { id: string; email: string },
): Promise<{ candidates: Candidate[]; total: number }> {
  const [always, listed] = await Promise.all([
    readableAlwaysInclude(nestId, { userId: user.id, userEmail: user.email }).catch(() => []),
    listNodesForCaller(nestId, user.id, { approvedOnly: true, withContent: true }),
  ]);
  const recent = listed
    .filter((n) => !NOT_DOCUMENTS.has(n.type) && !isChannelId(n.id) && !isConversationId(n.id) && !n.archived)
    .sort((a, b) => String(b.updated_at ?? b.created_at ?? "").localeCompare(String(a.updated_at ?? a.created_at ?? "")));
  const seen = new Set<string>();
  const all: Candidate[] = [];
  for (const d of [
    ...always.map((a) => ({ id: a.id, title: a.title, version: a.version, content: a.content })),
    ...recent.map((n) => ({ id: n.id, title: n.title, version: n.approvedVersion ?? n.version, content: n.content ?? "" })),
  ]) {
    if (seen.has(d.id) || isChannelId(d.id) || isConversationId(d.id)) continue;
    seen.add(d.id);
    all.push(d);
  }
  const open: Candidate[] = [];
  for (const d of all) if (await canOpenNode(nestId, d.id, user.id, user.email)) open.push(d);
  return { candidates: open.slice(0, MAX_CANDIDATES), total: open.length };
}

/**
 * The cache key: one audience is one set of (document, version) under one
 * name and description, and one readable count N (the fallback states N, so
 * two audiences with the same top documents but different N never share).
 */
export function audienceKey(name: string, description: string, candidates: Candidate[], total: number): string {
  const pairs = candidates.map((c) => `${c.id}@${c.version}`).sort();
  return createHash("sha256").update(JSON.stringify([name, description, pairs, total])).digest("hex");
}

const FORBIDDEN = ["password", "verify your", "login", "sign in", "wire", "gift card", "urgent"];

/** Whether the model's text may go out: no bait words, no address, no domain. */
export function postCheck(text: string): boolean {
  const lower = text.toLowerCase();
  if (!text.trim()) return false;
  if (FORBIDDEN.some((w) => lower.includes(w))) return false;
  if (text.includes("@")) return false;
  BARE_DOMAIN.lastIndex = 0;
  if (BARE_DOMAIN.test(text) || /(?:https?|ftp|mailto):|\/\/|www\./i.test(text)) return false;
  return true;
}

const documents = (n: number) => `${n} ${n === 1 ? "document" : "documents"}`;

const listTitles = (titles: string[]) =>
  titles.length <= 1 ? titles.join("") : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;

/** The fixed summary (§5.2.6): no model, an error, or a post-check that failed. */
export function fallbackText(nestName: string, description: string, candidates: Candidate[], total: number): string {
  if (!total || !candidates.length) return emptyNestText(nestName);
  // Owner- and editor-written text: neutralized like the model's (no live links or addresses).
  const titles = candidates.slice(0, 3).map((c) => inertLine(c.title));
  const name = inertLine(nestName);
  const head =
    total <= 3
      ? `${name} holds ${documents(total)} you can read: ${listTitles(titles)}.`
      : `${name} holds ${documents(total)} you can read, including ${listTitles(titles)}.`;
  const desc = inertLine(description);
  return desc ? `${head} ${desc}` : head;
}

export function emptyNestText(nestName: string): string {
  return `Nothing's in ${inertLine(nestName)} yet. Open it to add the first document.`;
}

/**
 * The summary for this audience: cached, else one model round, else the
 * fallback. Never throws: any failure is the fallback.
 */
export async function nestSummary(params: {
  nestId: string;
  nestName: string;
  description: string;
  candidates: Candidate[];
  total: number;
  /** Whose readable set this is: the asks log counts the round against no one's cap. */
  userId: string;
}): Promise<{ text: string; source: "model" | "fallback" | "cache" | "empty" }> {
  const { nestId, nestName, description, candidates, total } = params;
  if (!candidates.length) return { text: emptyNestText(nestName), source: "empty" };
  const key = audienceKey(nestName, description, candidates, total);
  const db = getDb();
  const hit = (await db.get("SELECT text, source, created_at FROM nest_summaries WHERE nest_id = ? AND audience_key = ?", [nestId, key])) as
    | { text: string; source: string; created_at: string }
    | undefined;
  if (hit && (hit.source === "model" || Date.now() - Date.parse(hit.created_at) < FALLBACK_TTL_MS)) {
    return { text: hit.text, source: "cache" };
  }
  const fallback = fallbackText(nestName, description, candidates, total);
  let text = fallback;
  let source: "model" | "fallback" = "fallback";
  const fromModel = await modelSummary(params).catch(() => null);
  if (fromModel && postCheck(fromModel)) {
    text = inertEmailText(fromModel.replace(/\s+/g, " ").trim(), SUMMARY_MAX);
    source = "model";
  }
  if (hit) await db.run("DELETE FROM nest_summaries WHERE nest_id = ? AND audience_key = ?", [nestId, key]);
  const insert =
    db.dialect === "sqlite"
      ? "INSERT OR IGNORE INTO nest_summaries (nest_id, audience_key, text, source, created_at) VALUES (?, ?, ?, ?, ?)"
      : "INSERT INTO nest_summaries (nest_id, audience_key, text, source, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING";
  await db.run(insert, [nestId, key, text, source, new Date().toISOString()]);
  // The newest 20 per nest.
  await db.run(
    `DELETE FROM nest_summaries WHERE nest_id = ? AND audience_key NOT IN (
       SELECT audience_key FROM (SELECT audience_key FROM nest_summaries WHERE nest_id = ? ORDER BY created_at DESC LIMIT ${KEEP_PER_NEST}) keep)`,
    [nestId, nestId],
  );
  return { text, source };
}

/** One round, no tools, or null (no model, the day's rounds are spent, an error, the deadline). */
async function modelSummary(params: { nestId: string; nestName: string; description: string; candidates: Candidate[]; userId: string }): Promise<string | null> {
  const [{ dataFenceTag, frameAsData }, { hootieRoute, loop }, { systemSnapshot }, { TurnContext }] = await Promise.all([
    import("../hootie/agent.js"),
    import("../hootie/runner.js"),
    import("../hootie/system-nest.js"),
    import("../hootie/turn.js"),
  ]);
  const hr = await hootieRoute(params.userId);
  if (!hr) return null;
  // Reserved before the round (insert, then count), so concurrent sends can't pass the day's limit.
  const roundId = await reserveSummaryRound({ userId: params.userId, nestId: params.nestId, limit: SUMMARY_ROUNDS_PER_DAY });
  if (!roundId) return null;
  const facts = [
    `Nest: ${params.nestName}`,
    ...(params.description ? [`Description: ${params.description}`] : []),
    "",
    ...params.candidates.map((c) => `## ${c.title}\n${c.content.slice(0, BODY_CHARS)}`),
  ].join("\n");
  const turn = new TurnContext({
    nestId: params.nestId,
    turnId: randomUUID(),
    caller: { userId: params.userId, email: "" },
    userText: "",
    budget: { searches: 0, reads: 0, lookups: 0, wallClockMs: summaryTiming.deadlineMs },
  });
  const fence = dataFenceTag();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), summaryTiming.deadlineMs);
  let status = "answered";
  const system = (await systemSnapshot()).doc("prompts/nest-share-summary")?.body ?? "";
  const round = (async () => {
    let text = "";
    for await (const ev of loop(hr, {
      system,
      turns: [{ role: "user", content: frameAsData(facts, fence) }],
      tools: [],
      turn,
      fenceTag: fence,
      signal: abort.signal,
      stillAllowed: async () => true,
    })) {
      if (ev.type === "text") text += ev.text;
    }
    return text;
  })();
  round.catch(() => {});
  const deadline = new Promise<null>((resolve) => abort.signal.addEventListener("abort", () => resolve(null)));
  try {
    const text = await Promise.race([round, deadline]);
    if (text === null || abort.signal.aborted) {
      status = "timeout";
      return null;
    }
    return text.trim() || null;
  } catch {
    status = "failed";
    return null;
  } finally {
    clearTimeout(timer);
    await finishAsk(roundId, status, hr.route.model);
  }
}
