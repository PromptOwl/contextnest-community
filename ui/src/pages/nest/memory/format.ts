/**
 * Memory's copy helpers, shared by Setup › Memory, the rule page, the digest
 * pane and Control room › Memory. The server sends the words that carry
 * meaning (state lines, approved and backlog displays); these only format
 * money, dates and the strip.
 */
import type { MemoryRuleRow, MemorySettings, MemoryStarter } from "../../../lib/api";

export const money = (n: number | null | undefined) => (typeof n === "number" ? `$${n.toFixed(2)}` : "–");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Mon Dec 21 06:00" in UTC, the nest's timezone. */
export function slot(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${iso.slice(11, 16)}`;
}

/** "Dec 14" */
export function shortDay(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export const ownerName = (r: Pick<MemoryRuleRow, "owner">) => (typeof r.owner === "string" ? r.owner : r.owner?.name ?? "–");

/** "Dec 14 · 9 lines · $0.21" */
export function lastRunText(r: MemoryRuleRow): string {
  const l = r.last_run;
  if (!l) return "Not run yet";
  const parts = [shortDay(l.at)];
  if (typeof l.lines === "number" && l.lines > 0) parts.push(`${l.lines} ${l.lines === 1 ? "line" : "lines"}`);
  else if (l.status === "quiet") parts.push("nothing due");
  else if (l.status && l.status !== "ok") parts.push(l.status.replace(/_/g, " "));
  if (typeof l.cost_usd === "number") parts.push(money(l.cost_usd));
  return parts.join(" · ");
}

export const nextRunText = (r: MemoryRuleRow) => (typeof r.next_run_display === "string" ? r.next_run_display : slot(r.next_run));

export const costCell = (s: Pick<MemorySettings, "cost_this_month_usd" | "cost_cap_usd">) =>
  `AI cost this month ${money(s.cost_this_month_usd)} of ${money(s.cost_cap_usd)} cap`;

export const budgetCell = (s: Pick<MemorySettings, "used_this_week" | "weekly_review_budget" | "left_this_week">) =>
  `Review budget this week ${s.used_this_week} of ${s.weekly_review_budget} digest lines · ${s.left_this_week} left`;

/** "Watch expired review_by dates · 12 notes past their review_by date" */
export function starterText(s: MemoryStarter): string {
  if (s.text) return s.text;
  const n = s.match_count ?? s.due ?? 0;
  return `${s.title ?? s.name ?? "Starter"} · ${n} ${n === 1 ? "note matches" : "notes match"} today`;
}

export const starterName = (s: MemoryStarter) => s.name ?? s.title ?? "Starter";
