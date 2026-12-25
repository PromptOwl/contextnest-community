/**
 * Saved Board views (CU-wdqcq03xn2) — several named boards per nest, shared
 * with everyone who can see the nest unless marked private to their creator.
 *
 * A board is a VIEW over the nest's nodes, never a copy: it stores how to
 * slice them (dimension, columns, filter) and the per-column card order
 * (rank). Rank lives here and not on the nodes because reordering a column is
 * not an edit of any document — it must not seal versions — and because two
 * boards over the same tasks may order them differently.
 *
 * The config blob is the UI's (ui/src/lib/board-dimensions.ts BoardSettings
 * plus `ranks`), so the server validates shape and size rather than meaning.
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import type { NestPermission } from "../shared/access.js";
import type { Querier, SqlParam } from "../db/adapter.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { filterAccessible, resolveCallerEmail } from "../governance/access-guard.js";

const DIMENSIONS = ["folder", "status", "tag", "assignee", "priority", "field", "creator"] as const;
const SWIMLANES = ["assignee", "priority", "parent", "field"] as const;
/** A custom field key (src/nodes/custom-fields.ts KEY_RE). Whether the field
 *  still exists is the UI's concern — a deleted field's board shows one
 *  "No value" column rather than failing to load. */
const FIELD_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

export interface BoardConfig {
  dimension: (typeof DIMENSIONS)[number];
  /** Sub-group the columns into horizontal lanes (Linear/Jira swimlanes). */
  swimlane?: (typeof SWIMLANES)[number];
  /** Hide cards completed more than N days ago (Linear's "completed issues"). */
  hideDoneAfterDays?: number;
  /** dimension "field": the custom field whose values are the columns. */
  fieldKey?: string;
  /** swimlane "field": the custom field whose values are the lanes. */
  swimlaneField?: string;
  /** Only cards whose custom fields match, field key → value (custom-fields
   *  matchesFieldFilter semantics: "none" = unset, checkbox "true"/"false"). */
  filterFields?: Record<string, string>;
  tagNamespace?: string;
  layouts?: Record<string, { columnOrder?: string[]; hiddenColumns?: string[] }>;
  tasksOnly?: boolean;
  /** Only cards carrying every one of these tags (bare, no "#"). */
  filterTags?: string[];
  /** `${layoutKey}::${columnKey}` → node ids, top to bottom. */
  ranks?: Record<string, string[]>;
}

export interface Board {
  id: string;
  nest_id: string;
  name: string;
  private: boolean;
  position: number;
  created_by: string;
  created_by_email: string | null;
  config: BoardConfig;
  created_at: string;
  updated_at: string;
}

const MAX_NAME = 80;
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_LIST = 2000;
const MAX_KEYS = 500;
const MAX_BOARDS_PER_NEST = 100;

function now(): string {
  // Same "YYYY-MM-DD HH:MM:SS" UTC shape as the SQL defaults.
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function cleanName(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ValidationError("board name is required");
  }
  const name = raw.trim();
  if (name.length > MAX_NAME) {
    throw new ValidationError(`board name must be at most ${MAX_NAME} characters`);
  }
  return name;
}

const strList = (v: unknown, what: string): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new ValidationError(`${what} must be a list of strings`);
  }
  if (v.length > MAX_LIST) throw new ValidationError(`${what} is too long`);
  if (v.some((x) => x.length > 600)) throw new ValidationError(`${what} has an entry over 600 characters`);
  return [...new Set(v as string[])];
};

/** Shape-check a config from a client. Unknown keys are dropped. */
export function cleanConfig(raw: unknown): BoardConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("config must be an object");
  }
  const r = raw as Record<string, unknown>;
  const dimension = r.dimension ?? "folder";
  if (!(DIMENSIONS as readonly unknown[]).includes(dimension)) {
    throw new ValidationError(`config.dimension must be one of ${DIMENSIONS.join(", ")}`);
  }
  const out: BoardConfig = { dimension: dimension as BoardConfig["dimension"] };
  if (r.swimlane !== undefined && r.swimlane !== null && r.swimlane !== "") {
    if (!(SWIMLANES as readonly unknown[]).includes(r.swimlane)) {
      throw new ValidationError(`config.swimlane must be one of ${SWIMLANES.join(", ")}`);
    }
    out.swimlane = r.swimlane as BoardConfig["swimlane"];
  }
  const fieldKey = (v: unknown, what: string) => {
    if (typeof v !== "string" || !FIELD_KEY_RE.test(v)) {
      throw new ValidationError(`${what} must be a custom field key`);
    }
    return v;
  };
  if (out.dimension === "field") out.fieldKey = fieldKey(r.fieldKey, "config.fieldKey");
  if (out.swimlane === "field") out.swimlaneField = fieldKey(r.swimlaneField, "config.swimlaneField");
  if (r.filterFields !== undefined && r.filterFields !== null) {
    const f = r.filterFields;
    if (typeof f !== "object" || Array.isArray(f)) {
      throw new ValidationError("config.filterFields must be an object of field key → value");
    }
    const entries = Object.entries(f as Record<string, unknown>);
    if (entries.length > 20) throw new ValidationError("config.filterFields has too many entries");
    const clean: Record<string, string> = {};
    for (const [k, v] of entries) {
      fieldKey(k, "config.filterFields key");
      if (typeof v !== "string" || v.length > 200) {
        throw new ValidationError("config.filterFields values must be strings");
      }
      clean[k] = v;
    }
    if (entries.length > 0) out.filterFields = clean;
  }
  if (r.hideDoneAfterDays !== undefined && r.hideDoneAfterDays !== null) {
    const d = r.hideDoneAfterDays;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 3650) {
      throw new ValidationError("config.hideDoneAfterDays must be a whole number of days");
    }
    out.hideDoneAfterDays = d;
  }
  if (r.tagNamespace !== undefined) {
    if (typeof r.tagNamespace !== "string") {
      throw new ValidationError("config.tagNamespace must be a string");
    }
    out.tagNamespace = r.tagNamespace.slice(0, 100);
  }
  if (r.tasksOnly !== undefined) out.tasksOnly = r.tasksOnly === true;
  const filterTags = strList(r.filterTags, "config.filterTags");
  if (filterTags) out.filterTags = filterTags.map((t) => t.replace(/^#/, "")).filter(Boolean);
  const objOfLists = (v: unknown, what: string) => {
    if (v === undefined) return undefined;
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      throw new ValidationError(`${what} must be an object`);
    }
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length > MAX_KEYS) throw new ValidationError(`${what} has too many entries`);
    return entries;
  };
  const layouts = objOfLists(r.layouts, "config.layouts");
  if (layouts) {
    out.layouts = {};
    for (const [k, v] of layouts) {
      const l = (v ?? {}) as Record<string, unknown>;
      out.layouts[k] = {
        ...(l.columnOrder !== undefined
          ? { columnOrder: strList(l.columnOrder, "columnOrder") }
          : {}),
        ...(l.hiddenColumns !== undefined
          ? { hiddenColumns: strList(l.hiddenColumns, "hiddenColumns") }
          : {}),
      };
    }
  }
  const ranks = objOfLists(r.ranks, "config.ranks");
  if (ranks) {
    out.ranks = {};
    for (const [k, v] of ranks) out.ranks[k] = strList(v, "rank") ?? [];
  }
  if (JSON.stringify(out).length > MAX_CONFIG_BYTES) {
    throw new ValidationError("board config is too large");
  }
  return out;
}

interface Row {
  id: string;
  nest_id: string;
  name: string;
  private: number;
  position: number;
  created_by: string;
  created_by_email?: string | null;
  config_json: string;
  created_at: string;
  updated_at: string;
}

function toBoard(r: Row): Board {
  let config: BoardConfig = { dimension: "folder" };
  try {
    config = JSON.parse(r.config_json) as BoardConfig;
  } catch {
    // A corrupt blob shows as a fresh board rather than failing the list.
  }
  return {
    id: r.id,
    nest_id: r.nest_id,
    name: r.name,
    private: !!r.private,
    position: Number(r.position),
    created_by: r.created_by,
    created_by_email: r.created_by_email ?? null,
    config,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

const SELECT = `SELECT b.*, u.email AS created_by_email
  FROM boards b LEFT JOIN users u ON u.id = b.created_by`;

/** Boards the caller can see: every shared one, plus their own private ones. */
export async function listBoards(nestId: string, userId: string): Promise<Board[]> {
  const rows = (await getDb().all(
    `${SELECT} WHERE b.nest_id = ? AND (b.private = 0 OR b.created_by = ?)
      ORDER BY b.position, b.created_at`,
    [nestId, userId],
  )) as Row[];
  return rows.map(toBoard);
}

/** One board the caller can see (404 for someone else's private board). */
export async function getBoard(nestId: string, boardId: string, userId: string): Promise<Board> {
  return getVisible(nestId, boardId, userId);
}

async function getVisible(nestId: string, boardId: string, userId: string): Promise<Board> {
  const row = (await getDb().get(`${SELECT} WHERE b.id = ? AND b.nest_id = ?`, [
    boardId,
    nestId,
  ])) as Row | undefined;
  // A private board someone else owns is indistinguishable from a missing one.
  if (!row || (row.private && row.created_by !== userId)) {
    throw new NotFoundError("Board not found");
  }
  return toBoard(row);
}

/** Lowercased names of the boards the caller can see, minus `exceptId` — a
 *  name is unique among these (PO-1244). Someone else's private board doesn't
 *  count: refusing on it would reveal it exists.
 *  ponytail: checked, not a DB constraint (private scope); two simultaneous
 *  creates can still collide — add a unique index if that ever matters. */
async function takenNames(nestId: string, userId: string, exceptId?: string): Promise<Set<string>> {
  const rows = (await getDb().all(
    "SELECT id, name FROM boards WHERE nest_id = ? AND (private = 0 OR created_by = ?)",
    [nestId, userId],
  )) as Array<{ id: string; name: string }>;
  return new Set(rows.filter((r) => r.id !== exceptId).map((r) => r.name.toLowerCase()));
}

export async function createBoard(
  nestId: string,
  userId: string,
  input: { name?: unknown; private?: unknown; config?: unknown },
): Promise<Board> {
  let name = cleanName(input.name);
  // New board / Duplicate save a placeholder ("Untitled board", "X copy") and
  // then open rename — so a taken name gets the next free number, not a 409.
  const taken = await takenNames(nestId, userId);
  const base = name;
  for (let i = 2; taken.has(name.toLowerCase()); i++) {
    const suffix = ` ${i}`;
    name = `${base.slice(0, MAX_NAME - suffix.length)}${suffix}`;
  }
  const config = cleanConfig(input.config ?? { dimension: "tag" });
  const db = getDb();
  const count = (await db.get("SELECT COUNT(*) AS n FROM boards WHERE nest_id = ?", [
    nestId,
  ])) as { n: number | string };
  if (Number(count.n) >= MAX_BOARDS_PER_NEST) {
    throw new ValidationError(`a nest can have at most ${MAX_BOARDS_PER_NEST} boards`);
  }
  const max = (await db.get(
    "SELECT COALESCE(MAX(position), -1) AS p FROM boards WHERE nest_id = ?",
    [nestId],
  )) as { p: number | string };
  const id = randomUUID();
  const ts = now();
  await db.run(
    `INSERT INTO boards (id, nest_id, name, created_by, private, position, config_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, nestId, name, userId, input.private === true ? 1 : 0, Number(max.p) + 1, JSON.stringify(config), ts, ts],
  );
  return getVisible(nestId, id, userId);
}

/** A board's stored config, read inside `tx` and row-locked on Postgres, so a
 *  concurrent rank or layout save can't be lost between this read and the write. */
async function lockedConfig(tx: Querier, boardId: string): Promise<BoardConfig> {
  const lock = getDb().dialect === "postgres" ? " FOR UPDATE" : "";
  const row = (await tx.get(`SELECT config_json FROM boards WHERE id = ?${lock}`, [boardId])) as
    | { config_json: string }
    | undefined;
  if (!row) throw new NotFoundError("Board not found");
  try {
    return JSON.parse(row.config_json);
  } catch {
    return { dimension: "folder" };
  }
}

export async function updateBoard(
  nestId: string,
  boardId: string,
  userId: string,
  patch: { name?: unknown; private?: unknown; config?: unknown; position?: unknown },
): Promise<Board> {
  const board = await getVisible(nestId, boardId, userId);
  const sets: string[] = [];
  const params: SqlParam[] = [];
  const finalName = patch.name !== undefined ? cleanName(patch.name) : board.name;
  if (patch.name !== undefined) {
    sets.push("name = ?");
    params.push(finalName);
  }
  // A new name, or a private board going shared, must not match another board.
  if (
    (patch.name !== undefined || (patch.private === false && board.private)) &&
    (await takenNames(nestId, userId, boardId)).has(finalName.toLowerCase())
  ) {
    throw new ConflictError(`A board named "${finalName}" already exists in this nest. Pick another name.`);
  }
  if (patch.private !== undefined) {
    // Hiding a shared board from the team is the creator's call alone.
    if (board.created_by !== userId) {
      throw new ForbiddenError("Only the board's creator can change who sees it");
    }
    sets.push("private = ?");
    params.push(patch.private === true ? 1 : 0);
  }
  const next = patch.config !== undefined ? cleanConfig(patch.config) : undefined;
  if (patch.position !== undefined) {
    if (
      typeof patch.position !== "number" ||
      !Number.isInteger(patch.position) ||
      patch.position < 0 ||
      patch.position > 10_000
    ) {
      throw new ValidationError("position must be an integer from 0 to 10000");
    }
    sets.push("position = ?");
    params.push(patch.position);
  }
  if (sets.length === 0 && !next) return board;
  await getDb().transaction(async (tx) => {
    if (next) {
      // Ranks are written by rankColumn; a layout save that omits them keeps
      // the stored ones, read under the row lock so a rank landing meanwhile
      // isn't overwritten.
      if (next.ranks === undefined) {
        const stored = (await lockedConfig(tx, boardId)).ranks;
        if (stored) next.ranks = stored;
      }
      sets.push("config_json = ?");
      params.push(JSON.stringify(next));
    }
    sets.push("updated_at = ?");
    params.push(now());
    await tx.run(`UPDATE boards SET ${sets.join(", ")} WHERE id = ?`, [...params, boardId]);
  });
  return getVisible(nestId, boardId, userId);
}

/**
 * A column's new order from what a caller sent. The caller only names what it
 * can see, so an id it did not name keeps its slot; the slots of the ids it
 * named are refilled in its order, and new ids go last. An id the caller
 * cannot read is dropped from what it sent, so nobody can rank (or learn the
 * place of) a card they can't open. A full-column order replaces as before.
 */
export function mergeRank(stored: string[], incoming: string[], readable: Set<string>): string[] {
  const named = [...new Set(incoming.filter((id) => readable.has(id)))];
  const inNamed = new Set(named);
  const queue = [...named];
  const out: string[] = [];
  for (const id of stored) out.push(inNamed.has(id) ? queue.shift()! : id);
  return [...out, ...queue].filter((id, i, all) => all.indexOf(id) === i);
}

/**
 * Set one column's card order. Read-modify-write in a transaction, touching
 * only that column's entry — two people reordering different columns at once
 * both land, which a whole-config PUT would not give. Stored cards that left
 * the column are dropped, so an order never outgrows its column.
 */
export async function rankColumn(
  nestId: string,
  boardId: string,
  userId: string,
  input: { key?: unknown; order?: unknown },
): Promise<Board> {
  if (typeof input.key !== "string" || !input.key || input.key.length > 600) {
    throw new ValidationError("key must be a non-empty string");
  }
  const key = input.key;
  const order = strList(input.order, "order");
  if (!order) throw new ValidationError("order is required");
  const board = await getVisible(nestId, boardId, userId);
  const kept = await filterAccessible(nestId, userId, await resolveCallerEmail(userId), order.map((id) => ({ id })));
  const readable = new Set(kept.map((n) => n.id));
  const named = new Set(order);
  const unnamed = (board.config.ranks?.[key] ?? []).filter((id) => !named.has(id));
  // Imported here: board-items imports this module.
  const gone = unnamed.length
    ? await (await import("./board-items.js")).leftColumn(nestId, board, userId, key, unnamed)
    : new Set<string>();
  await getDb().transaction(async (tx) => {
    const config = await lockedConfig(tx, boardId);
    // This column goes last; past the key/size limits the least recently
    // ranked columns are dropped, so a board never becomes un-rankable.
    const ranks = { ...(config.ranks ?? {}) };
    const merged = mergeRank((ranks[key] ?? []).filter((id) => !gone.has(id)), order, readable);
    delete ranks[key];
    ranks[key] = merged;
    const keys = Object.keys(ranks);
    while (
      keys.length > 1 &&
      (keys.length > MAX_KEYS || JSON.stringify({ ...config, ranks }).length > MAX_CONFIG_BYTES)
    ) {
      delete ranks[keys.shift()!];
    }
    config.ranks = ranks;
    const clean = cleanConfig(config);
    await tx.run("UPDATE boards SET config_json = ?, updated_at = ? WHERE id = ?", [
      JSON.stringify(clean),
      now(),
      boardId,
    ]);
  });
  return getVisible(nestId, boardId, userId);
}

export async function deleteBoard(
  nestId: string,
  boardId: string,
  userId: string,
  permission: NestPermission,
): Promise<void> {
  const board = await getVisible(nestId, boardId, userId);
  const isCaretaker = permission === "owner" || permission === "admin";
  if (board.created_by !== userId && !isCaretaker) {
    throw new ForbiddenError("Only the board's creator or a nest admin can delete it");
  }
  await getDb().transaction(async (tx) => {
    // Its pins (PO-1634: a pinned board is a node_pins row `board:<id>`).
    await tx.run("DELETE FROM node_pins WHERE nest_id = ? AND node_id = ?", [nestId, `board:${boardId}`]);
    await tx.run("DELETE FROM boards WHERE id = ?", [boardId]);
  });
}
