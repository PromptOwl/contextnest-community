/**
 * The Home rail (PO-1628, One nest shape story 4): the pure logic behind My
 * tasks, Needs your decision and Pinned nests. React-free so it unit-tests in
 * the node-only vitest setup.
 *
 * Every row comes from a server read that is already limited to what the
 * viewer may read or decide (`GET /me/work?sections=assigned,items,external`,
 * `GET /nests`, the chat unread summary). Nothing here widens it: a count is
 * the length of a list the viewer was given, never a total from elsewhere.
 */
import type { AssignedItem, WorkItem } from "./api";

/** One line each when a section has nothing (EX-22): no empty boxes. */
export const RAIL_EMPTY = {
  tasks: "No tasks assigned to you.",
  decisions: "Nothing waits on your decision.",
  apps: "No apps pinned to Home.",
  pinned: "No pinned nests yet.",
} as const;

/** How many rows a section shows before "All". */
export const RAIL_TASKS_SHOWN = 5;
export const RAIL_DECISIONS_SHOWN = 4;

export type DueTone = "late" | "soon" | "later";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const dayOf = (d: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) ? null : t;
};

/**
 * A due date as the rail says it, against the viewer's own calendar day
 * (`today`, YYYY-MM-DD): Overdue, Today, Tomorrow, a weekday within the week,
 * else a short date. Null when there is no due date.
 */
export function dueLabel(due: string | null | undefined, today: string): { text: string; tone: DueTone } | null {
  if (!due) return null;
  const d = dayOf(due);
  const t = dayOf(today);
  if (d === null || t === null) return null;
  const days = Math.round((d - t) / DAY_MS);
  if (days < 0) return { text: "Overdue", tone: "late" };
  if (days === 0) return { text: "Today", tone: "late" };
  if (days === 1) return { text: "Tomorrow", tone: "soon" };
  const date = new Date(d);
  if (days < 7) return { text: WEEKDAYS[date.getUTCDay()], tone: "soon" };
  return { text: `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`, tone: "later" };
}

/** My tasks: open tasks only, soonest due first (no due date last). */
export function railTasks(assigned: AssignedItem[] | undefined): AssignedItem[] {
  return (assigned ?? [])
    .filter((a) => !a.done)
    .slice()
    .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
}

/** A pending external edit the viewer may decide (`external` in My Work). */
export interface ExternalDecision {
  type: "external";
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  suggestion_id: string;
  source: string;
  detected_by: string;
  detected_at: string;
}

export type DecisionKind = "review" | "deletion" | "access" | "external";

export interface DecisionRow {
  key: string;
  kind: DecisionKind;
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  sub: string;
  at: string;
}

const KIND_WORD: Record<Exclude<DecisionKind, "external">, string> = {
  review: "Draft",
  deletion: "Delete request",
  access: "Access request",
};

/** Needs your decision: reviews, deletion and access requests, and external
 *  edits, as one list, newest first (`newestWaitingFirst`). */
export function decisionRows(items: WorkItem[] | undefined, external: ExternalDecision[] | undefined): DecisionRow[] {
  const rows: DecisionRow[] = [
    ...(items ?? []).map((i) => ({
      key: `${i.type}:${i.nest_id}:${i.request_id ?? i.node_id}`,
      kind: i.type as DecisionKind,
      nest_id: i.nest_id,
      nest_name: i.nest_name,
      node_id: i.node_id,
      title: i.title,
      // By display name, the email only when they set none (follow-up 2026-12-05).
      sub: `${KIND_WORD[i.type] ?? "Request"} · from ${i.requested_by_name?.trim() || i.requested_by} · ${i.nest_name}`,
      at: i.requested_at,
    })),
    ...(external ?? []).map((e) => ({
      key: `external:${e.nest_id}:${e.suggestion_id}`,
      kind: "external" as const,
      nest_id: e.nest_id,
      nest_name: e.nest_name,
      node_id: e.node_id,
      title: e.title,
      sub: `Made outside the app · ${e.nest_name}`,
      at: e.detected_at,
    })),
  ];
  return rows.sort(newestWaitingFirst);
}

/** Reviews carry SQL timestamps ("2026-12-04 08:00:00", UTC), external
 *  edits ISO ones: compared as instants, not strings. */
function instant(s: string): number {
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(t) ? 0 : t;
}

const TITLE_ORDER = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * The order of what waits on a decision: newest first. SQL stamps a request
 * to the second, so a batch submitted together shares one; inside a second
 * the title decides, descending with numbers compared as numbers, so a
 * numbered batch reads 54, 53 … 01 like the rest of the list (it read 45,
 * 46, 47 … before: recording 07, 2026-12-07). The key last, so the order
 * never depends on the order the rows arrived in.
 */
export function newestWaitingFirst(
  a: { at: string; title: string; key: string },
  b: { at: string; title: string; key: string },
): number {
  return instant(b.at) - instant(a.at) || TITLE_ORDER.compare(b.title, a.title) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export type DecisionTarget = { to: "nest-tab"; tab: "stream" | "external-edits" } | { to: "review-pane" };

/**
 * Where a decision opens: its nest's Stream (One nest shape: decisions live
 * there). While a server has no Stream, it opens where the decision is made
 * today: the nest's External edits tab, or the review pane in My Work.
 */
export function decisionTarget(row: Pick<DecisionRow, "kind">, streamOn: boolean): DecisionTarget {
  if (streamOn) return { to: "nest-tab", tab: "stream" };
  if (row.kind === "external") return { to: "nest-tab", tab: "external-edits" };
  return { to: "review-pane" };
}

export interface PinnedNestRow {
  id: string;
  name: string;
  /** Unread chat messages in the nest (the chat summary's own count). */
  newCount: number;
  /** Decisions in the rail that belong to this nest. */
  decideCount: number;
}

/**
 * Pinned nests, in the order given (the nest list's), each with "N new" and
 * "N to decide". Counts come only from lists the viewer was given: a nest
 * missing from `nests` (no longer readable) is not listed and counts nothing.
 */
export function pinnedNestRows(
  nests: Array<{ id: string; name?: string | null; pinned?: boolean }>,
  chat: { nests: Array<{ nest_id: string; unread: number }> } | null | undefined,
  decisions: Array<Pick<DecisionRow, "nest_id">>,
): PinnedNestRow[] {
  const unread = new Map((chat?.nests ?? []).map((n) => [n.nest_id, n.unread]));
  return nests
    .filter((n) => n.pinned)
    .map((n) => ({
      id: n.id,
      name: String(n.name ?? n.id),
      newCount: unread.get(n.id) ?? 0,
      decideCount: decisions.filter((d) => d.nest_id === n.id).length,
    }));
}
