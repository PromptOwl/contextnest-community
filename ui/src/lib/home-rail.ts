/**
 * The Home rail (PO-1628, One nest shape story 4): the pure logic behind My
 * tasks, Needs your decision and Pinned nests. React-free so it unit-tests in
 * the node-only vitest setup.
 *
 * Every row comes from a server read that is already limited to what the
 * viewer may read or decide (`GET /me/work?sections=assigned,decisions`,
 * `GET /nests`, the chat unread summary). Nothing here widens it: a count is
 * the length of a list the viewer was given, never a total from elsewhere.
 */
import type { AssignedItem, HomeDecision } from "./api";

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

export type DecisionKind = HomeDecision["kind"];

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

const KIND_WORD: Record<Exclude<DecisionKind, "external_edit">, string> = {
  review: "Draft",
  deletion: "Delete request",
  access: "Access request",
};

/**
 * Needs your decision: My Work's `decisions` section as rail rows, newest
 * first. The server decides what is in it (for each nest, what that nest's
 * Stream counts); this only words each row. A click opens the nest's Stream,
 * where every kind is decided.
 */
export function decisionRows(decisions: HomeDecision[] | undefined): DecisionRow[] {
  const rows: DecisionRow[] = (decisions ?? []).map((d) => ({
    key: `${d.nest_id}:${d.id}`,
    kind: d.kind,
    nest_id: d.nest_id,
    nest_name: d.nest_name,
    node_id: d.document_id,
    title: d.title,
    // By display name, the email only when they set none (follow-up 2026-12-05).
    sub:
      d.kind === "external_edit"
        ? `Made outside the app · ${d.nest_name}`
        : `${KIND_WORD[d.kind]} · from ${d.by_name?.trim() || d.by || "someone"} · ${d.nest_name}`,
    at: d.at,
  }));
  // Reviews carry SQL timestamps ("2026-12-04 08:00:00", UTC), outside
  // edits ISO ones: compare as instants, not strings.
  const ms = (s: string) => {
    const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
    return Number.isNaN(t) ? 0 : t;
  };
  return rows.sort((a, b) => ms(b.at) - ms(a.at));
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
