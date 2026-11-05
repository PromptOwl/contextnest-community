/**
 * "Assigned to you" for My Work (CU-wdqcq03xn2): open tasks and cards whose
 * board `assignee` is the caller, across the nests they can see.
 *
 * Served from the node_index mirror (no vault crawl). The LIKE is only a cheap
 * prefilter — frontmatter_json is plain JSON.stringify output — and every hit
 * is re-checked on the parsed metadata, then access-checked per document, so
 * a loose match can never surface someone else's card or a doc the caller
 * can't open.
 */
import { getDb } from "../db/client.js";
import { canReadNode } from "../governance/access-guard.js";
import { nestDoneTagSet } from "../nests/service.js";
import { taskFieldsOf } from "./task-fields.js";
import { openBlockerCounts } from "./relations.js";
import { bareTag } from "./task-rules.js";

export interface AssignedItem {
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  type: string;
  due: string | null;
  priority: string | null;
  assigned_at: string | null;
  /** Open blockers (task relations); absent when nothing open blocks it. */
  open_blockers?: number;
}

const MAX_ITEMS = 100;

export async function listAssignedTo(
  email: string,
  userId: string,
  nestName: Map<string, string>,
): Promise<AssignedItem[]> {
  const nestIds = [...nestName.keys()];
  if (nestIds.length === 0 || !email) return [];
  const me = email.toLowerCase();
  const rows = (await getDb().all(
    `SELECT nest_id, node_id, frontmatter_json FROM node_index
      WHERE nest_id IN (${nestIds.map(() => "?").join(",")})
        AND LOWER(frontmatter_json) LIKE ?`,
    [...nestIds, `%${me}%`],
  )) as Array<{ nest_id: string; node_id: string; frontmatter_json: string }>;

  const doneByNest = new Map<string, Set<string>>();
  const candidates: AssignedItem[] = [];
  for (const r of rows) {
    let fm: any;
    try {
      fm = JSON.parse(r.frontmatter_json);
    } catch {
      continue;
    }
    const f = taskFieldsOf(fm?.metadata);
    // The API lowercases on write; a file sync or import may not.
    if (f.assignee?.toLowerCase() !== me || f.completed_at) continue;
    // Imports and file syncs land in a done column without the stamp.
    const done = doneByNest.get(r.nest_id) ?? (await nestDoneTagSet(r.nest_id));
    doneByNest.set(r.nest_id, done);
    const tags: unknown[] = Array.isArray(fm?.tags) ? fm.tags : [];
    if (tags.some((t) => done.has(bareTag(t)))) continue;
    candidates.push({
      nest_id: r.nest_id,
      nest_name: nestName.get(r.nest_id) ?? r.nest_id,
      node_id: r.node_id,
      title: fm?.title != null ? String(fm.title) : r.node_id,
      type: fm?.type || "document",
      due: f.due ?? null,
      priority: f.priority ?? null,
      assigned_at: f.assigned_at ?? null,
    });
  }
  // Sort before capping, so the soonest-due cards are the ones kept: overdue
  // and soonest first (no due date last), then most recently assigned. The
  // access check then runs only until the cap fills.
  candidates.sort(
    (a, b) =>
      (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
      (b.assigned_at ?? "").localeCompare(a.assigned_at ?? ""),
  );
  const out: AssignedItem[] = [];
  for (const c of candidates) {
    if (!(await canReadNode(c.nest_id, c.node_id, userId, me))) continue;
    out.push(c);
    if (out.length >= MAX_ITEMS) break;
  }
  // "Blocked" for the My Work rows — one edges query per nest that has rows.
  const byNest = new Map<string, AssignedItem[]>();
  for (const item of out) {
    const list = byNest.get(item.nest_id) ?? [];
    list.push(item);
    byNest.set(item.nest_id, list);
  }
  for (const [nestId, items] of byNest) {
    const counts = await openBlockerCounts(nestId, items.map((i) => i.node_id));
    for (const i of items) {
      const n = counts.get(i.node_id);
      if (n) i.open_blockers = n;
    }
  }
  return out;
}
