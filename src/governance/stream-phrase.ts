/**
 * How a task field change reads in the Stream (PO-1648) — import-free, so
 * the Stream page (ui/src/lib/doc-stream.ts), the nest Stream and the MCP
 * `context_stream` text say the same words.
 *
 * A reassignment, a due date or a priority is saved as a new version of the
 * task; the stream marks such a version `kind: "fields"` and lists what
 * changed. The assignee is a display name (never an email), dates are days.
 */
export type StreamField = "assignee" | "due" | "priority";

export interface StreamFieldChange {
  field: StreamField;
  from: string | null;
  to: string | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-10" → "Dec 10"; anything else as it is. */
export function dayLabel(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return v;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}` : v;
}

const valueOf = (c: StreamFieldChange) => (c.to === null ? null : c.field === "due" ? dayLabel(c.to) : c.to);

/** The verb before the task's title. */
export function fieldChangeVerb(changes: StreamFieldChange[] | null | undefined): string {
  if (!changes || changes.length !== 1) return "updated";
  const [c] = changes;
  switch (c.field) {
    case "assignee":
      return c.to === null ? "unassigned" : c.from === null ? "assigned" : "reassigned";
    case "due":
      return c.to === null ? "removed the due date of" : "changed the due date of";
    case "priority":
      return c.to === null ? "cleared the priority of" : "set the priority of";
  }
}

/** What follows the title: "to Dana Okafor", "(assignee Dana Okafor, due Dec 10)", or null. */
export function fieldChangeDetail(changes: StreamFieldChange[] | null | undefined): string | null {
  if (!changes || changes.length === 0) return null;
  if (changes.length === 1) {
    const v = valueOf(changes[0]);
    return v === null ? null : `to ${v}`;
  }
  const NAMES: Record<StreamField, string> = { assignee: "assignee", due: "due", priority: "priority" };
  return `(${changes.map((c) => `${NAMES[c.field]} ${valueOf(c) ?? "none"}`).join(", ")})`;
}
