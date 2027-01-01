/**
 * Home's briefing (PO-1654; One nest shape EX-21, EX-22): what changed since
 * the person's last visit and what waits on them, across every nest they can
 * read, as lines of fact. No model is called to list them.
 *
 * Every line comes from a read that is already limited to this person, so
 * nothing here decides access on its own:
 *   - My Work (`buildMyWork`): decisions they may take (reviews, deletion and
 *     access requests), edits made outside the app they may decide, their open
 *     tasks, the open threads that @mention them, their unread inbox;
 *   - the document Stream (`streamForCaller`): versions others wrote since the
 *     last visit, in nests they read, documents they may open.
 * Both are the existing cross-nest reads; this module adds no fan-out.
 *
 * The person's Home state lives in their `user_onboarding` row (migration
 * 107): the last two visits, whether Hootie speaks first (on/off), and
 * the one cached summary paragraph with the key of the facts it was written
 * from. A cached paragraph is served only while the facts hash to the same
 * key, so a paragraph that named something the person can no longer read is
 * never shown again: the line is gone, the key changed.
 *
 * Snoozes are the person's own marks in `stream_marks` (kind `hootie_snooze`,
 * ref = the line id, at = until when), the per-person marks table.
 */
import { createHash, randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { buildMyWork, parseMyWorkPaging } from "../me/my-work.js";
import { displayNames } from "../channels/message-meta.js";
import { licensedReadsAllowed } from "../auth/free-tier.js";
import type { BriefLine, Briefing } from "./briefing-types.js";
import { systemSnapshot, words } from "./system-nest.js";
import { effectiveHootieBrand } from "./brand.js";
import { HOOTIE_HANDLE } from "../agents/reserved.js";

/** The card's wording is a document in the Hootie system nest (cards/briefing). */
const why = (key: string, vars?: Record<string, string | null | undefined>) => words("cards/briefing", "why", key, vars);

/** Two opens closer than this are one visit: "since your last visit" stays put. */
const VISIT_GAP_MS = 30 * 60_000;
/** A first visit looks back this far. */
const FIRST_VISIT_LOOKBACK_MS = 7 * 24 * 3600_000;
/** Changed documents shown as lines; the rest are a count. */
const CHANGED_SHOWN = 6;
/** How long a snooze lasts. */
const SNOOZE_MS = 24 * 3600_000;
const SNOOZE_KIND = "hootie_snooze";

const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
/** "2026-12-05 08:00:00" (UTC, no zone) or ISO → ms. */
export function toMs(s: string | null | undefined): number {
  if (!s) return NaN;
  return Date.parse(NO_ZONE.test(s) ? `${s.replace(" ", "T")}Z` : s);
}
const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ─── The person's Home state ────────────────────────────────────────────

interface HomeState {
  seen_at: string | null;
  prev_seen_at: string | null;
  /** null: the server default (HOOTIE_PROACTIVE). */
  proactive: boolean | null;
  brief_key: string | null;
  brief_text: string | null;
}

async function ensureRow(userId: string): Promise<void> {
  const now = new Date().toISOString();
  await getDb().run(
    "INSERT INTO user_onboarding (user_id, nest_id, dismissed_at, reopened, created_at, updated_at) VALUES (?, NULL, NULL, 0, ?, ?) ON CONFLICT (user_id) DO NOTHING",
    [userId, now, now],
  );
}

async function readHomeState(userId: string): Promise<HomeState> {
  const r = (await getDb().get(
    "SELECT home_seen_at, home_prev_seen_at, hootie_proactive, brief_key, brief_text FROM user_onboarding WHERE user_id = ?",
    [userId],
  )) as { home_seen_at: string | null; home_prev_seen_at: string | null; hootie_proactive: string | null; brief_key: string | null; brief_text: string | null } | undefined;
  return {
    seen_at: r?.home_seen_at ?? null,
    prev_seen_at: r?.home_prev_seen_at ?? null,
    proactive: r?.hootie_proactive === "on" ? true : r?.hootie_proactive === "off" ? false : null,
    brief_key: r?.brief_key ?? null,
    brief_text: r?.brief_text ?? null,
  };
}

/**
 * The person opened Home. Opens within VISIT_GAP_MS of the last one continue
 * that visit (the window stays where it was); a later one starts a new visit,
 * and the one before becomes "since". Returns the window's start (null: first
 * visit).
 */
export async function markVisit(userId: string, now = Date.now()): Promise<string | null> {
  await ensureRow(userId);
  const s = await readHomeState(userId);
  const last = toMs(s.seen_at);
  const prev = !s.seen_at ? null : now - last > VISIT_GAP_MS ? s.seen_at : s.prev_seen_at;
  await getDb().run("UPDATE user_onboarding SET home_seen_at = ?, home_prev_seen_at = ? WHERE user_id = ?", [new Date(now).toISOString(), prev, userId]);
  return prev;
}

/** The visit window as it stands, without marking a visit (MCP, nudges). */
export async function currentSince(userId: string): Promise<string | null> {
  return (await readHomeState(userId)).prev_seen_at;
}

/** Does Hootie speak first on Home for this person? */
export async function isProactive(userId: string): Promise<boolean> {
  return (await readHomeState(userId)).proactive ?? config.HOOTIE_PROACTIVE;
}

export async function setProactive(userId: string, on: boolean): Promise<void> {
  await ensureRow(userId);
  await getDb().run("UPDATE user_onboarding SET hootie_proactive = ? WHERE user_id = ?", [on ? "on" : "off", userId]);
}

export async function cachedSummary(userId: string, key: string): Promise<string | null> {
  const s = await readHomeState(userId);
  return s.brief_key === key && s.brief_text ? s.brief_text : null;
}

async function storeSummary(userId: string, key: string, text: string): Promise<void> {
  await ensureRow(userId);
  await getDb().run("UPDATE user_onboarding SET brief_key = ?, brief_text = ? WHERE user_id = ?", [key, text, userId]);
}

// ─── Snoozes ────────────────────────────────────────────────────────────

export async function snooze(userId: string, nestId: string, lineId: string, now = Date.now()): Promise<string> {
  const until = new Date(now + SNOOZE_MS).toISOString();
  const db = getDb();
  await db.run("DELETE FROM stream_marks WHERE user_id = ? AND nest_id = ? AND kind = ? AND ref = ? AND subject = ''", [userId, nestId, SNOOZE_KIND, lineId]);
  await db.run("INSERT INTO stream_marks (user_id, nest_id, kind, ref, subject, at) VALUES (?, ?, ?, ?, '', ?)", [userId, nestId, SNOOZE_KIND, lineId, until]);
  return until;
}

async function snoozed(userId: string, now: number): Promise<Set<string>> {
  const rows = (await getDb().all("SELECT ref, at FROM stream_marks WHERE user_id = ? AND kind = ?", [userId, SNOOZE_KIND])) as Array<{ ref: string; at: string }>;
  return new Set(rows.filter((r) => toMs(r.at) > now).map((r) => r.ref));
}

// ─── The facts ──────────────────────────────────────────────────────────

type MyWorkRows = {
  items?: Array<{ type: "review" | "deletion" | "access"; nest_id: string; nest_name: string; node_id: string; title: string; requested_by: string; requested_at: string; request_id?: string | null; target_type?: string; level?: string }>;
  /** Every decision waiting (decision-service); the briefing takes the edits made outside the app from it. */
  decisions?: Array<{ kind: string; nest_id: string; nest_name: string; document_id: string; title: string; suggestion_id: string | null; at: string }>;
  assigned?: Array<{ nest_id: string; nest_name: string; node_id: string; title: string; type: string; due: string | null; assigned_at: string | null; done?: true }>;
  mentions?: Array<{ kind: string; nest_id: string; nest_name: string; node_id: string; title: string; channel: string | null; thread_id: string; author_label: string; mentioned_at: string; for_agent: string | null }>;
  notifications?: Array<{ id: string; nest_id: string; nest_name: string; kind: string; message: string; created_at: string; node_id: string | null }>;
};

const ASSIGNED_BY = /^(.+?) assigned you "/;

/** The facts, deterministic. `since` null = a first visit. */
export async function buildBriefing(params: {
  userId: string;
  email: string;
  since: string | null;
  now?: number;
  /** One nest's lines only (a nest-scoped key): nothing is read elsewhere,
   *  so the key says nothing about the person's other nests. */
  onlyNestId?: string | null;
}): Promise<Omit<Briefing, "summary" | "proactive">> {
  const now = params.now ?? Date.now();
  // The card's wording, as approved in the system nest (else the seed).
  await systemSnapshot().catch(() => undefined);
  const me = params.email.toLowerCase();
  const sinceMs = params.since ? toMs(params.since) : now - FIRST_VISIT_LOOKBACK_MS;
  const isNew = (at: string | null | undefined) => {
    const t = toMs(at);
    return Number.isFinite(t) && t > sinceMs;
  };
  const today = day(now);

  const w = (await buildMyWork({
    userId: params.userId,
    ...parseMyWorkPaging({ limit: 100 }),
    onlyNestId: params.onlyNestId ?? null,
    sections: ["items", "decisions", "assigned", "mentions", "notifications"],
  })) as MyWorkRows;

  const names = await displayNames([...(w.items ?? []).map((i) => i.requested_by)]);
  const nameOf = (email: string) => names.get(String(email ?? "").toLowerCase()) ?? email;

  const waiting: BriefLine[] = [];
  for (const i of w.items ?? []) {
    const who = nameOf(i.requested_by);
    const reason = why(i.type, { who, nest: i.nest_name, level: i.level === "write" ? "edit" : "read" });
    waiting.push({
      id: `${i.type}:${i.nest_id}:${i.request_id ?? i.node_id}`,
      kind: "decision",
      nest_id: i.nest_id,
      nest_name: i.nest_name,
      node_id: i.node_id,
      title: i.title,
      why: reason,
      at: i.requested_at,
      new: isNew(i.requested_at),
      actions: ["open", "decide", "snooze"],
      ref: { decision: i.type, request_id: i.request_id ?? null },
    });
  }
  for (const d of w.decisions ?? []) {
    if (d.kind !== "external_edit" || !d.suggestion_id) continue;
    const e = { nest_id: d.nest_id, nest_name: d.nest_name, node_id: d.document_id, title: d.title, suggestion_id: d.suggestion_id, detected_at: d.at };
    waiting.push({
      id: `external:${e.nest_id}:${e.suggestion_id}`,
      kind: "external",
      nest_id: e.nest_id,
      nest_name: e.nest_name,
      node_id: e.node_id,
      title: e.title,
      why: why("external"),
      at: e.detected_at,
      new: isNew(e.detected_at),
      actions: ["open", "decide", "snooze"],
      ref: { decision: "external", suggestion_id: e.suggestion_id },
    });
  }
  // Who assigned a task: the inbox row the assignment wrote (assign-notify.ts).
  const assignedBy = new Map<string, string>();
  for (const n of w.notifications ?? []) {
    if (n.kind !== "assigned" || !n.node_id) continue;
    const m = ASSIGNED_BY.exec(n.message ?? "");
    if (m) assignedBy.set(`${n.nest_id}\u0000${n.node_id}`, m[1]);
  }
  for (const t of w.assigned ?? []) {
    if (t.done) continue;
    const due = t.due && /^\d{4}-\d{2}-\d{2}/.test(t.due) ? t.due.slice(0, 10) : null;
    const dueNow = !!due && due <= today;
    const fresh = isNew(t.assigned_at);
    if (!dueNow && !fresh) continue;
    const by = assignedBy.get(`${t.nest_id}\u0000${t.node_id}`);
    const when = !due ? "" : due < today ? why("overdue", { due }) : due === today ? why("due_today") : why("due_on", { due });
    waiting.push({
      id: `task:${t.nest_id}:${t.node_id}`,
      kind: "task",
      nest_id: t.nest_id,
      nest_name: t.nest_name,
      node_id: t.node_id,
      title: t.title,
      why: `${by ? why("task_by", { who: by }) : why("task")}${when}`,
      at: t.assigned_at,
      new: fresh,
      due,
      actions: ["open", "reassign", "snooze"],
    });
  }
  for (const m of w.mentions ?? []) {
    if (m.for_agent) continue;
    const where = m.channel ? `#${m.channel}` : m.kind === "conversation" ? "a direct message" : `a comment on ${m.title}`;
    waiting.push({
      id: `mention:${m.nest_id}:${m.thread_id}`,
      kind: "mention",
      nest_id: m.nest_id,
      nest_name: m.nest_name,
      node_id: m.node_id,
      title: m.channel ? `#${m.channel}` : m.title,
      why: why("mention", { who: m.author_label, where }),
      at: m.mentioned_at,
      new: isNew(m.mentioned_at),
      actions: ["open", "snooze"],
      ref: { thread_id: m.thread_id, channel: m.channel },
    });
  }
  // Answers to the person's questions: replies on threads they are in.
  for (const n of w.notifications ?? []) {
    if (n.kind !== "comment_reply" || !n.node_id) continue;
    waiting.push({
      id: `reply:${n.nest_id}:${n.id}`,
      kind: "reply",
      nest_id: n.nest_id,
      nest_name: n.nest_name,
      node_id: n.node_id,
      title: n.message.replace(/\s+/g, " ").trim().slice(0, 140),
      why: why("reply"),
      at: n.created_at,
      new: isNew(n.created_at),
      actions: ["open", "snooze"],
    });
  }

  let changed: BriefLine[] = [];
  let changedTotal = 0;
  if (config.EXPERIMENTAL_DOC_STREAM && (await licensedReadsAllowed())) {
    ({ lines: changed, total: changedTotal } = await changedSince({ ...params, me, sinceMs, waiting }));
  }

  const hidden = await snoozed(params.userId, now);
  const keep = (l: BriefLine) => !hidden.has(l.id);
  const order = (a: BriefLine, b: BriefLine) => Number(b.new) - Number(a.new) || (toMs(b.at) || 0) - (toMs(a.at) || 0);
  const shownWaiting = waiting.filter(keep).sort(order);
  const shownChanged = changed.filter(keep);
  const key = briefingKey(params.since, shownWaiting, shownChanged, changedTotal);
  return {
    since: params.since,
    waiting: shownWaiting,
    changed: shownChanged,
    changed_total: changedTotal,
    key,
    quiet: !shownWaiting.some((l) => l.new) && shownChanged.length === 0,
  };
}

/** Documents others changed since the window opened, one line per document. */
async function changedSince(p: { userId: string; email: string; me: string; sinceMs: number; waiting: BriefLine[]; onlyNestId?: string | null }): Promise<{ lines: BriefLine[]; total: number }> {
  const { streamForCaller } = await import("../governance/stream-read.js");
  const page = await streamForCaller({
    userId: p.userId,
    userEmail: p.email,
    // Documents only, as the nest Stream: #general is chat, not a change (walk W-2).
    filters: { since: sqlTime(p.sinceMs), documentsOnly: true },
    limit: 100,
    facets: false,
    ...(p.onlyNestId ? { onlyNest: p.onlyNestId } : {}),
  });
  // A decision line already says it; the person's own writes are not news.
  const decided = new Set(p.waiting.map((l) => `${l.nest_id}\u0000${l.node_id}`));
  const latest = new Map<string, (typeof page.items)[number]>();
  for (const it of page.items) {
    if (it.author && it.author.toLowerCase() === p.me) continue;
    const k = `${it.nestId}\u0000${it.nodeId}`;
    if (decided.has(k) || latest.has(k)) continue;
    latest.set(k, it);
  }
  const items = [...latest.values()];
  const owners = await ownersOf(items.map((i) => ({ nest: i.nestId, node: i.nodeId })));
  const lines = items.map((it): BriefLine & { mine?: boolean } => {
    const verb = it.kind === "created" ? "created" : it.kind === "approved" || it.kind === "published" ? "published" : it.kind === "rejected" ? "sent back" : "edited";
    // Hootie's writes carry its handle; the line shows its name (walk 1 W-5).
    const agent = it.client?.agent === HOOTIE_HANDLE ? effectiveHootieBrand().name : it.client?.agent;
    const who = agent ? `${agent} (for ${it.authorName ?? it.author ?? "someone"})` : (it.authorName ?? it.author);
    const mine = owners.get(`${it.nestId}\u0000${it.nodeId}`) === p.me;
    return {
      id: `changed:${it.nestId}:${it.nodeId}@${it.version}`,
      kind: "changed",
      nest_id: it.nestId,
      nest_name: it.nestName,
      node_id: it.nodeId,
      title: it.title,
      why: `${who ? why("changed_by", { who, verb }) : why("changed", { verb })}${mine ? why("yours") : ""}`,
      ...(mine ? { mine: true } : {}),
      at: it.at,
      new: true,
      actions: ["open", "snooze"],
    };
  });
  // Documents the person wrote first: they are the likelier "yours".
  lines.sort((a, b) => Number(!!(b as { mine?: boolean }).mine) - Number(!!(a as { mine?: boolean }).mine));
  return { lines: lines.slice(0, CHANGED_SHOWN).map(({ mine: _m, ...l }: BriefLine & { mine?: boolean }) => l), total: lines.length };
}

/** Who a document is by: its frontmatter author, else its first version's. */
export async function ownersOf(docs: Array<{ nest: string; node: string }>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (docs.length === 0) return out;
  const db = getDb();
  const pairs = docs.map(() => "(nest_id = ? AND node_id = ?)").join(" OR ");
  const args = docs.flatMap((d) => [d.nest, d.node]);
  const fm = (await db.all(`SELECT nest_id, node_id, frontmatter_json FROM node_index WHERE ${pairs}`, args)) as Array<{ nest_id: string; node_id: string; frontmatter_json: string }>;
  for (const r of fm) {
    try {
      const a = (JSON.parse(r.frontmatter_json) as { author?: unknown }).author;
      if (typeof a === "string" && a.includes("@")) out.set(`${r.nest_id}\u0000${r.node_id}`, a.toLowerCase());
    } catch {
      /* unreadable frontmatter: fall back to the first version */
    }
  }
  const first = (await db.all(
    `SELECT v.nest_id, v.node_id, v.author FROM node_versions v
      WHERE (${docs.map(() => "(v.nest_id = ? AND v.node_id = ?)").join(" OR ")})
        AND v.version = (SELECT MIN(v2.version) FROM node_versions v2 WHERE v2.nest_id = v.nest_id AND v2.node_id = v.node_id)`,
    args,
  )) as Array<{ nest_id: string; node_id: string; author: string | null }>;
  for (const r of first) {
    const k = `${r.nest_id}\u0000${r.node_id}`;
    if (!out.has(k) && r.author && !r.author.startsWith("system:")) out.set(k, r.author.toLowerCase());
  }
  return out;
}

/** The facts' fingerprint: what the summary paragraph was written from. */
function briefingKey(since: string | null, waiting: BriefLine[], changed: BriefLine[], changedTotal: number): string {
  const h = createHash("sha256");
  h.update(JSON.stringify([since, changedTotal, ...[...waiting, ...changed].map((l) => [l.id, l.new, l.title, l.why])]));
  return h.digest("hex").slice(0, 32);
}

/** EX-22 and the quiet case: one line, no model. */
function quietLine(b: Pick<Briefing, "waiting" | "since">): string {
  const n = b.waiting.length;
  const head = words("cards/briefing", "quiet", b.since ? "since" : "first");
  return words("cards/briefing", "quiet", n === 0 ? "none_waiting" : n === 1 ? "one_waiting" : "many_waiting", { head, n });
}

/** The facts as the model reads them: one line each, ids for citing. */
export function briefingFacts(b: Omit<Briefing, "summary" | "proactive">): string {
  const out: string[] = [];
  const fmt = (l: BriefLine) => `- [[${l.title}]] · ${l.nest_name} · ${l.why}${l.new ? " · NEW" : ""}`;
  out.push(`## Waiting on the person (${b.waiting.length})`, ...b.waiting.map(fmt));
  out.push("", `## Changed by others since their last visit (${b.changed_total}, first ${b.changed.length} shown)`, ...b.changed.map(fmt));
  return out.join("\n");
}

/**
 * The paragraph for these facts: the cached one when the facts hash to the
 * same key; a fixed line when nothing is new (EX-22); else one round of the
 * one loop (agent.ts) with no tools, on Hootie's model route, from the
 * system nest's prompt (prompts/briefing-summary), stored against the key.
 * Called only when the person opens Home (epic rule 5: no timer calls a
 * model). Null when no model is configured: the card stands on its own.
 */
export async function summarize(userId: string, b: Omit<Briefing, "summary" | "proactive">, signal: AbortSignal): Promise<string | null> {
  if (b.quiet) return quietLine(b);
  const hit = await cachedSummary(userId, b.key);
  if (hit) return hit;
  const [{ dataFenceTag, frameAsData }, { hootieRoute, loop }, { systemSnapshot: snapshotNow }, { TurnContext }] = await Promise.all([
    import("./agent.js"),
    import("./runner.js"),
    import("./system-nest.js"),
    import("./turn.js"),
  ]);
  const hr = await hootieRoute(userId);
  if (!hr) return null;
  // One round, no tools: the turn exists only for the loop's bookkeeping.
  const turn = new TurnContext({ nestId: null, turnId: randomUUID(), caller: { userId, email: "" }, userText: "", budget: { searches: 0, reads: 0, lookups: 0, wallClockMs: 30_000 } });
  const fence = dataFenceTag();
  let text = "";
  for await (const ev of loop(hr, {
    system: (await snapshotNow()).doc("prompts/briefing-summary")?.body ?? "",
    turns: [{ role: "user", content: frameAsData(briefingFacts(b), fence) }],
    tools: [],
    turn,
    fenceTag: fence,
    signal,
    stillAllowed: async () => true,
  })) {
    if (ev.type === "text") text += ev.text;
  }
  text = text.trim();
  if (text) await storeSummary(userId, b.key, text);
  return text || null;
}
