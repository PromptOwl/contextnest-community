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
import { canReadNode, filterAccessible } from "../governance/access-guard.js";
import { nestDoneTagSet, nestTaskRules } from "../nests/service.js";
import { ValidationError } from "../shared/errors.js";
import { stageOf } from "../views/core.js";
import { TASK_NODE_TYPE, assigneeKeyOf, taskFieldsOf } from "./task-fields.js";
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
  opts: { includeDone?: boolean } = {},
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
  for (const [nestId, items] of byNest) {
    const counts = await openBlockerCounts(nestId, items.map((i) => i.node_id));
    for (const i of items) {
      const n = counts.get(i.node_id);
      if (n) i.open_blockers = n;
    }
  }
  return out;
}

/** A row of the `issues` section: every task the caller is assigned to or wrote. */
export interface IssueItem {
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  type: string;
  /** The value of the nest's stage tag (`stage:doing` → `doing`), or null. */
  stage: string | null;
  /** `done` when finished (completion stamp or a done tag), else `open`. */
  status: "open" | "done";
  assignee: string | null;
  /** Who wrote it: the frontmatter author, else the first version's author. */
  author: string | null;
  parent: string | null;
  priority: string | null;
  due: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** The document's tags exactly as stored (`#` and case kept). */
  tags: string[];
}

export interface IssuePage {
  items: IssueItem[];
  limit: number;
  /** Pass back as `cursor` for the next page; null on the last page. */
  next_cursor: string | null;
  has_more: boolean;
}

/** Default and largest page of issues. */
export const ISSUES_PAGE_DEFAULT = 50;
export const ISSUES_PAGE_MAX = 100;

type CursorKey = { u: string; n: string; i: string };
const encodeCursor = (k: CursorKey) => Buffer.from(JSON.stringify(k)).toString("base64url");
/** The position a cursor names; throws ValidationError on one we did not give. */
export function decodeIssuesCursor(raw: unknown): CursorKey | null {
  if (raw === undefined || raw === null || raw === "") return null;
  try {
    const k = JSON.parse(Buffer.from(String(raw), "base64url").toString("utf8"));
    if (typeof k?.u === "string" && typeof k?.n === "string" && typeof k?.i === "string") return k;
  } catch {
    /* falls through */
  }
  throw new ValidationError("cursor is not one this server gave: pass back issues_pagination.next_cursor as it came.");
}
/** Newest first, then nest id, then node id: a total order, so pages never overlap. */
const issueOrder = (a: CursorKey, b: CursorKey) =>
  a.u !== b.u ? (a.u < b.u ? 1 : -1) : a.n !== b.n ? (a.n < b.n ? -1 : 1) : a.i < b.i ? -1 : a.i > b.i ? 1 : 0;

/**
 * Every task the caller is assigned to (any node type, as `assigned`) or wrote
 * (type `task`), across the nests in `nestName`, newest first, one page at a
 * time. One query: the assignee index and the version-author index, joined
 * to node_index; never a per-nest document scan. Rows are re-checked on the
 * parsed metadata and access-checked per document, as `listAssignedTo` does.
 */
export async function listMyIssues(
  email: string,
  userId: string,
  nestName: Map<string, string>,
  opts: { includeDone?: boolean; limit?: number | null; cursor?: CursorKey | null } = {},
): Promise<IssuePage> {
  const limit = Math.min(Math.max(Math.floor(Number(opts.limit) || ISSUES_PAGE_DEFAULT), 1), ISSUES_PAGE_MAX);
  const nestIds = [...nestName.keys()];
  if (nestIds.length === 0 || !email) return { items: [], limit, next_cursor: null, has_more: false };
  const me = email.toLowerCase();
  const inNests = nestIds.map(() => "?").join(",");
  const rows = (await getDb().all(
    `SELECT n.nest_id, n.node_id, n.frontmatter_json, n.updated_at,
            (SELECT f.author FROM node_versions f
              WHERE f.nest_id = n.nest_id AND f.node_id = n.node_id AND f.author NOT LIKE 'system:%'
              ORDER BY f.version LIMIT 1) AS first_author
       FROM node_index n
       JOIN (SELECT nest_id, node_id FROM node_index WHERE assignee = ? AND nest_id IN (${inNests})
             UNION
             SELECT v.nest_id, v.node_id FROM node_versions v
               JOIN node_index t ON t.nest_id = v.nest_id AND t.node_id = v.node_id AND t.type = 'task'
              WHERE v.author IN (?, ?) AND v.nest_id IN (${inNests})) m
         ON m.nest_id = n.nest_id AND m.node_id = n.node_id`,
    [me, ...nestIds, email, me, ...nestIds],
  )) as Array<{ nest_id: string; node_id: string; frontmatter_json: string; updated_at: string | null; first_author: string | null }>;

  const perNest = new Map<string, Promise<{ done: Set<string>; rules: Awaited<ReturnType<typeof nestTaskRules>> }>>();
  const nestRules = (nestId: string) => {
    let p = perNest.get(nestId);
    if (!p) {
      p = Promise.all([nestDoneTagSet(nestId).catch(() => new Set<string>()), nestTaskRules(nestId)]).then(([done, rules]) => ({ done, rules }));
      perNest.set(nestId, p);
    }
    return p;
  };

  const candidates: Array<{ k: CursorKey; item: IssueItem }> = [];
  for (const r of rows) {
    let fm: any;
    try {
      fm = JSON.parse(r.frontmatter_json);
    } catch {
      continue;
    }
    const f = taskFieldsOf(fm?.metadata);
    const author = (fm?.author ? String(fm.author) : r.first_author) ?? null;
    const assigned = assigneeKeyOf(fm?.metadata) === me;
    const wrote = (fm?.type || "document") === TASK_NODE_TYPE && author?.toLowerCase() === me;
    // The indexes find candidates; the parsed document decides.
    if (!assigned && !wrote) continue;
    const tags: string[] = Array.isArray(fm?.tags) ? fm.tags.map(String) : [];
    const { done: doneTags, rules } = await nestRules(r.nest_id);
    const finished = !!f.completed_at || tags.some((t) => doneTags.has(normTag(t)));
    if (finished && !opts.includeDone) continue;
    const updated = fm?.updated_at ?? r.updated_at ?? null;
    candidates.push({
      k: { u: updated ?? "", n: r.nest_id, i: r.node_id },
      item: {
        nest_id: r.nest_id,
        nest_name: nestName.get(r.nest_id) ?? r.nest_id,
        node_id: r.node_id,
        title: fm?.title != null ? String(fm.title) : r.node_id,
        type: fm?.type || "document",
        stage: stageOf(tags, rules),
        status: finished ? "done" : "open",
        assignee: f.assignee ?? null,
        author,
        parent: f.parent ?? null,
        priority: f.priority ?? null,
        due: f.due ?? null,
        created_at: fm?.created_at ?? null,
        updated_at: updated,
        tags,
      },
    });
  }
  candidates.sort((a, b) => issueOrder(a.k, b.k));
  const after = opts.cursor ?? null;
  const rest = after ? candidates.filter((c) => issueOrder(c.k, after) > 0) : candidates;
  // Access is checked a page's worth at a time, one batch per nest
  // (filterAccessible, the list form of canReadNode); a row the batch leaves
  // out is re-checked with canReadNode, so the rows kept are exactly the
  // per-document rule's. The cursor is the last row looked at, so a row the
  // caller cannot read is never checked twice.
  const items: IssueItem[] = [];
  let pos = 0;
  while (items.length < limit && pos < rest.length) {
    const chunk = rest.slice(pos, pos + limit - items.length);
    pos += chunk.length;
    const readable = new Set<string>();
    const byNest = new Map<string, string[]>();
    for (const c of chunk) byNest.set(c.k.n, [...(byNest.get(c.k.n) ?? []), c.k.i]);
    for (const [nestId, ids] of byNest) {
      const ok = await filterAccessible(nestId, userId, me, ids.map((id) => ({ id }))).catch(() => [] as Array<{ id: string }>);
      for (const n of ok) readable.add(`${nestId}\u0000${n.id}`);
      for (const id of ids) {
        if (!readable.has(`${nestId}\u0000${id}`) && (await canReadNode(nestId, id, userId, me))) readable.add(`${nestId}\u0000${id}`);
      }
    }
    for (const c of chunk) if (readable.has(`${c.k.n}\u0000${c.k.i}`)) items.push(c.item);
  }
  const last = pos - 1;
  const hasMore = last + 1 < rest.length;
  return { items, limit, next_cursor: hasMore ? encodeCursor(rest[last].k) : null, has_more: hasMore };
}
