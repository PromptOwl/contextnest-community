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
import type { SqlParam } from "../db/adapter.js";
import { ARCHIVED_LIKE } from "./node-index.js";
import { canReadNode, filterAccessible } from "../governance/access-guard.js";
import { nestDoneTagSet, nestDoneTagSetAndRules } from "../nests/service.js";
import { defaultTaskRules } from "./task-rules.js";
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
/** The issues query: one page of candidates after `after`, newest first.
 *  Exported so the query-plan test EXPLAINs exactly this SQL. */
export function issuesQuery(
  nestIds: string[],
  me: string,
  opts: { includeDone?: boolean; after?: CursorKey | null; take: number },
): { sql: string; params: SqlParam[] } {
  const inNests = nestIds.map(() => "?").join(",");
  // node_index.updated_at is the frontmatter's `updated_at`, the one source
  // the order and the cursor use. A task edited while someone pages moves to
  // the top: it shows on their next first page, not twice in one walk.
  const u = "COALESCE(n.updated_at, '')";
  const after = opts.after
    ? ` AND (${u} < ? OR (${u} = ? AND (n.nest_id > ? OR (n.nest_id = ? AND n.node_id > ?))))`
    : "";
  return {
    sql: `SELECT n.nest_id, n.node_id, n.frontmatter_json, ${u} AS sort_at,
            (SELECT f.author FROM node_versions f
              WHERE f.nest_id = n.nest_id AND f.node_id = n.node_id AND f.author NOT LIKE 'system:%'
              ORDER BY f.version LIMIT 1) AS first_author
       FROM node_index n
       JOIN (SELECT nest_id, node_id FROM node_index WHERE assignee = ? AND nest_id IN (${inNests})
             UNION
             SELECT v.nest_id, v.node_id FROM node_versions v
              WHERE LOWER(v.author) = ? AND v.nest_id IN (${inNests})
                AND v.version = (SELECT MIN(f.version) FROM node_versions f
                                  WHERE f.nest_id = v.nest_id AND f.node_id = v.node_id
                                    AND f.author NOT LIKE 'system:%')) m
         ON m.nest_id = n.nest_id AND m.node_id = n.node_id
      WHERE n.type = ? AND n.frontmatter_json NOT LIKE ?${
        // Skips stamped tasks early. An empty stamp, or a custom field with the
        // same key, says nothing about it: toItem decides those.
        opts.includeDone
          ? ""
          : ` AND (n.frontmatter_json NOT LIKE '%"completed_at":"%'
                OR n.frontmatter_json LIKE '%"completed_at":""%'
                OR n.frontmatter_json LIKE '%"fields":{%"completed_at":"%')`
      }${after}
      ORDER BY ${u} DESC, n.nest_id, n.node_id
      LIMIT ?`,
    params: [
      me,
      ...nestIds,
      me,
      ...nestIds,
      TASK_NODE_TYPE,
      ARCHIVED_LIKE,
      ...(opts.after ? [opts.after.u, opts.after.u, opts.after.n, opts.after.n, opts.after.i] : []),
      opts.take,
    ],
  };
}

/**
 * Every task the caller is assigned to or wrote (first version's author, or
 * the frontmatter author when set), across the nests in `nestName`, newest
 * first, one page at a time. Keyset paging in SQL over the assignee index and
 * the version-author index: each page looks up and sorts every match, but reads
 * rules and access for its own rows only; never a per-nest document scan. Archived tasks are left
 * out. Rows are re-checked on the parsed metadata and access-checked, one
 * batch per nest on the page.
 *
 * Not covered: a task whose frontmatter names the person as author but with
 * no version by them (an import) — no index finds it cheaply.
 */
export async function listMyIssues(
  email: string,
  userId: string,
  nestName: Map<string, string>,
  opts: {
    includeDone?: boolean;
    limit?: number | null;
    cursor?: CursorKey | null;
    /** Aborted when the client goes away: no further check starts (PO-2078). */
    signal?: AbortSignal;
  } = {},
): Promise<IssuePage> {
  const limit = Math.min(Math.max(Math.floor(Number(opts.limit) || ISSUES_PAGE_DEFAULT), 1), ISSUES_PAGE_MAX);
  const nestIds = [...nestName.keys()];
  if (nestIds.length === 0 || !email) return { items: [], limit, next_cursor: null, has_more: false };
  const me = email.toLowerCase();

  // Per-nest rules, loaded only for nests that have a row in a fetched batch.
  const perNest = new Map<string, ReturnType<typeof nestDoneTagSetAndRules>>();
  const nestRules = (nestId: string) => {
    let p = perNest.get(nestId);
    if (!p) {
      // One nest's rules failing must not fail the whole list: that nest falls back to the defaults.
      p = nestDoneTagSetAndRules(nestId).catch((err) => {
        console.error("[me/work] issues: task rules read failed", nestId, err);
        return { done: new Set<string>(), rules: defaultTaskRules("") };
      });
      perNest.set(nestId, p);
    }
    return p;
  };
  const toItem = async (r: { nest_id: string; node_id: string; frontmatter_json: string; sort_at: string; first_author: string | null }): Promise<IssueItem | null> => {
    let fm: any;
    try {
      fm = JSON.parse(r.frontmatter_json);
    } catch {
      return null;
    }
    const f = taskFieldsOf(fm?.metadata);
    const author = (fm?.author ? String(fm.author) : r.first_author) ?? null;
    // The indexes find candidates; the parsed document decides.
    if (assigneeKeyOf(fm?.metadata) !== me && author?.toLowerCase() !== me) return null;
    const tags: string[] = Array.isArray(fm?.tags) ? fm.tags.map(String) : [];
    const { done: doneTags, rules } = await nestRules(r.nest_id);
    const finished = !!f.completed_at || tags.some((t) => doneTags.has(normTag(t)));
    if (finished && !opts.includeDone) return null;
    return {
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
      updated_at: r.sort_at || null,
      tags,
    };
  };

  // Fetch a little more than a page; when re-checks or access drop rows,
  // fetch the next batch after the last row looked at. The cursor is the last
  // row looked at, so a dropped row is never looked at twice.
  const take = Math.min(limit * 2, ISSUES_PAGE_MAX * 2);
  const items: IssueItem[] = [];
  let after = opts.cursor ?? null;
  let hasMore = false;
  for (;;) {
    opts.signal?.throwIfAborted();
    const q = issuesQuery(nestIds, me, { includeDone: opts.includeDone, after, take: take + 1 });
    const fetched = (await getDb().all(q.sql, q.params)) as Array<{ nest_id: string; node_id: string; frontmatter_json: string; sort_at: string; first_author: string | null }>;
    const batch = fetched.slice(0, take);
    // A page's worth at a time, so per-nest rules and access are read only
    // for the nests of rows that can still land on this page.
    let pos = 0;
    while (pos < batch.length && items.length < limit) {
      const chunk = batch.slice(pos, pos + limit - items.length);
      pos += chunk.length;
      const kept: IssueItem[] = [];
      for (const r of chunk) {
        const item = await toItem(r);
        if (item) kept.push(item);
      }
      // One access batch per nest (filterAccessible, the list form of
      // canReadNode); whatever it leaves out is re-checked with canReadNode,
      // so the rows kept are exactly the per-document rule's.
      const readable = new Set<string>();
      const byNest = new Map<string, string[]>();
      for (const it of kept) byNest.set(it.nest_id, [...(byNest.get(it.nest_id) ?? []), it.node_id]);
      for (const [nestId, ids] of byNest) {
        opts.signal?.throwIfAborted();
        const ok = await filterAccessible(nestId, userId, me, ids.map((id) => ({ id }))).catch(() => [] as Array<{ id: string }>);
        for (const n of ok) readable.add(`${nestId}\u0000${n.id}`);
        for (const id of ids) {
          if (!readable.has(`${nestId}\u0000${id}`) && (await canReadNode(nestId, id, userId, me))) readable.add(`${nestId}\u0000${id}`);
        }
      }
      for (const it of kept) if (readable.has(`${it.nest_id}\u0000${it.node_id}`)) items.push(it);
    }
    const last = pos - 1;
    if (last >= 0) after = { u: batch[last].sort_at ?? "", n: batch[last].nest_id, i: batch[last].node_id };
    const rowsBeyond = last < batch.length - 1 || fetched.length > take;
    if (items.length >= limit) {
      hasMore = rowsBeyond;
      break;
    }
    if (!rowsBeyond) break;
  }
  return { items, limit, next_cursor: hasMore && after ? encodeCursor(after) : null, has_more: hasMore };
}
