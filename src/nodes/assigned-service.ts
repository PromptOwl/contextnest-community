/**
 * "Assigned to you" for My Work (CU-wdqcq03xn2): open tasks and cards whose
 * board `assignee` is the caller, across the nests they can see.
 *
 * Served from the node_index mirror (no vault crawl), looked up by its
 * indexed `assignee` column (PO-2058). Every hit is re-checked on the parsed
 * metadata, then access-checked per document, so a stale row can never
 * surface someone else's card or a doc the caller can't open.
 */
import { getDb } from "../db/client.js";
import { canReadNode } from "../governance/access-guard.js";
import { nestDoneTagSet } from "../nests/service.js";
import { assigneeKeyOf, taskFieldsOf } from "./task-fields.js";
import { openBlockerCounts } from "./relations.js";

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
  /** The document's tags, lowercase and without the leading `#` — the stage
   *  (`stage:doing`) and anything else a filter might use. */
  tags: string[];
  /** Present (true) only on a finished task, and only when the caller asked
   *  for them (`includeDone`). Open tasks carry no flag. */
  done?: true;
  /** When the task was completed, for a finished task. */
  completed_at?: string | null;
}

const MAX_ITEMS = 100;
/** The Done filter shows the most recently finished tasks only. */
const MAX_DONE = 50;

const normTag = (t: unknown) => String(t).toLowerCase().replace(/^#/, "");

/**
 * `includeDone` also returns the caller's finished tasks (marked `done`), after
 * the open ones. A task is finished when it has a completion stamp OR carries
 * one of its nest's done tags — a task closed by tag through an agent or a
 * file sync has no stamp, and used to sit in the open list forever.
 */
export async function listAssignedTo(
  email: string,
  userId: string,
  nestName: Map<string, string>,
  opts: {
    includeDone?: boolean;
    /** Aborted when the client goes away: no further check starts (PO-2078). */
    signal?: AbortSignal;
    /** Off for a count: skip the "blocked" label read (PO-2078). Default on. */
    blockers?: boolean;
  } = {},
): Promise<AssignedItem[]> {
  const nestIds = [...nestName.keys()];
  if (nestIds.length === 0 || !email) return [];
  const me = email.toLowerCase();
  const rows = (await getDb().all(
    `SELECT nest_id, node_id, frontmatter_json FROM node_index
      WHERE assignee = ?
        AND nest_id IN (${nestIds.map(() => "?").join(",")})`,
    [me, ...nestIds],
  )) as Array<{ nest_id: string; node_id: string; frontmatter_json: string }>;

  const doneTagsByNest = new Map<string, Set<string>>();
  const doneTagsOf = async (nestId: string) => {
    let set = doneTagsByNest.get(nestId);
    if (!set) {
      set = await nestDoneTagSet(nestId).catch(() => new Set<string>());
      doneTagsByNest.set(nestId, set);
    }
    return set;
  };

  const candidates: AssignedItem[] = [];
  for (const r of rows) {
    let fm: any;
    try {
      fm = JSON.parse(r.frontmatter_json);
    } catch {
      continue;
    }
    const f = taskFieldsOf(fm?.metadata);
    // The column is a lookup key; the parsed metadata decides.
    if (assigneeKeyOf(fm?.metadata) !== me) continue;
    const tags: string[] = Array.isArray(fm?.tags) ? fm.tags.map(normTag) : [];
    const doneTags = await doneTagsOf(r.nest_id);
    const finished = !!f.completed_at || tags.some((t) => doneTags.has(t));
    if (finished && !opts.includeDone) continue;
    candidates.push({
      nest_id: r.nest_id,
      nest_name: nestName.get(r.nest_id) ?? r.nest_id,
      node_id: r.node_id,
      title: fm?.title != null ? String(fm.title) : r.node_id,
      type: fm?.type || "document",
      due: f.due ?? null,
      priority: f.priority ?? null,
      assigned_at: f.assigned_at ?? null,
      tags,
      ...(finished ? { done: true as const, completed_at: f.completed_at ?? null } : {}),
    });
  }
  // Sort before capping, so the soonest-due cards are the ones kept: overdue
  // and soonest first (no due date last), then most recently assigned. The
  // access check then runs only until the cap fills.
  candidates.sort(
    (a, b) =>
      Number(!!a.done) - Number(!!b.done) ||
      (a.done
        ? (b.completed_at ?? b.assigned_at ?? "").localeCompare(a.completed_at ?? a.assigned_at ?? "")
        : (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
          (b.assigned_at ?? "").localeCompare(a.assigned_at ?? "")),
  );
  // Separate caps: finished tasks never push open ones off the list.
  const out: AssignedItem[] = [];
  let open = 0;
  let done = 0;
  for (const c of candidates) {
    if (c.done ? done >= MAX_DONE : open >= MAX_ITEMS) continue;
    opts.signal?.throwIfAborted();
    if (!(await canReadNode(c.nest_id, c.node_id, userId, me))) continue;
    out.push(c);
    if (c.done) done++;
    else open++;
  }
  // "Blocked" for the My Work rows — one edges query per nest that has rows.
  const byNest = new Map<string, AssignedItem[]>();
  for (const item of out) {
    const list = byNest.get(item.nest_id) ?? [];
    list.push(item);
    byNest.set(item.nest_id, list);
  }
  for (const [nestId, items] of opts.blockers === false ? [] : byNest) {
    opts.signal?.throwIfAborted();
    const counts = await openBlockerCounts(nestId, items.map((i) => i.node_id));
    for (const i of items) {
      const n = counts.get(i.node_id);
      if (n) i.open_blockers = n;
    }
  }
  return out;
}
