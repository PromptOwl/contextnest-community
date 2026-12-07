/**
 * Document pins (CU-wdqcq02crw) — experimental, behind EXPERIMENTAL_DOC_PINS.
 *
 * Two kinds of pin on one table (node_pins, migration 071). Since migration
 * 097 the same table also holds a channel's pinned MESSAGES (scope 'nest' with
 * `message_id` set) and a person's saved messages (scope 'user' with
 * `message_id` set; src/channels/pins.ts and saved.ts). Every query here is
 * `message_id IS NULL`: a document pin is a row without a message.
 *   - editorial (scope 'nest'): the nest's own front page. A steward pins for
 *     everyone, in an order they choose. Who may: the nest owner, a nest admin,
 *     the server admin, or a nest-wide reviewer steward — the same curator set
 *     that may define custom fields (assertCanManageFields). A write
 *     collaborator is an author, not a curator, and is refused.
 *   - personal (scope 'user'): my own bookmark row, invisible to everyone else.
 *     Read access to the document is all it takes — the nest_pins rule one
 *     level down.
 *
 * Reads go through the same access rules as documents (filterAccessible), and
 * only documents still in the node index are returned, so a pin never hands out
 * a title the caller couldn't open or an id that no longer resolves.
 *
 * Pin anything you open (PO-1634, One nest shape story 5): the same rows also
 * hold saved boards. A board pin's node_id is `board:<board id>` (no migration:
 * a node id is a storage path and never carries that prefix in practice, and
 * the node_index joins above never match it). A board pin is shown only to
 * someone who reaches the nest's boards (a member, not a document grantee) and,
 * for a private board, only to its creator and never as a pin for everyone.
 * Every pin carries its `kind`; apps, views, tables, artifacts and boards are
 * `tile`s, every other document is a list row.
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { ensureNodeIndex } from "./node-index.js";
import { resolveNestAccess, isNestArchived } from "../shared/access.js";
import {
  getStewardsForUser,
  isUniqueViolation,
} from "../governance/stewardship-service.js";
import {
  canReadNode,
  filterAccessible,
  resolveCallerEmail,
} from "../governance/access-guard.js";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../shared/errors.js";
import { layoutHasApp } from "../views/app-mode.js";

export type PinScope = "nest" | "user";

/** What a pin is (PO-1634). The first five are tiles; a document is a row. */
export type PinKind = "app" | "view" | "table" | "artifact" | "board" | "document";

/** A saved board's pin id: `board:<board id>`. */
export const BOARD_PIN_PREFIX = "board:";

export function boardIdOfPin(nodeId: string): string | null {
  return nodeId.startsWith(BOARD_PIN_PREFIX) && nodeId.length > BOARD_PIN_PREFIX.length
    ? nodeId.slice(BOARD_PIN_PREFIX.length)
    : null;
}

/** The kind of a node pin from its type (and, for a view, whether it is an app). */
export function pinKindOf(type: string, isApp: boolean): PinKind {
  if (type === "view") return isApp ? "app" : "view";
  if (type === "table" || type === "artifact") return type;
  return "document";
}

/** Node types that pin as tiles (boards are tiles too, but are not nodes). */
const TILE_NODE_TYPES = ["view", "table", "artifact"] as const;

/** What every pins surface (REST and MCP) says while the switch is off. */
export const DOC_PINS_OFF =
  "Pins are an experimental feature that is not enabled on this server. A superadmin can turn them on in Settings (EXPERIMENTAL_DOC_PINS).";

/** Whether an index row is an app view (PO-1613), from the frontmatter the
 *  node index already holds — no document read. */
function indexRowIsApp(type: string, frontmatterJson: string | null | undefined): boolean {
  if (type !== "view" || !frontmatterJson) return false;
  try {
    return layoutHasApp((JSON.parse(frontmatterJson) as { view?: unknown }).view);
  } catch {
    return false;
  }
}

/** Most pins one list may hold — the editorial strip, or one person's own.
 *  GET returns every pin in a list, so the list has to stay bounded. */
export const MAX_PINS_PER_LIST = 50;

export interface DocPin {
  node_id: string;
  scope: PinScope;
  title: string;
  type: string;
  status: string;
  position: number;
  pinned_by: string | null;
  pinned_at: string;
  /** A §1.12 view whose layout has an html block (PO-1613): the UI shows it
   *  as an app tile that opens the view as the app. */
  app: boolean;
  /** What it is (PO-1634): app, view, table, artifact, board or document. */
  kind: PinKind;
  /** Shown as a tile (everything but a document, which is a list row). */
  tile: boolean;
}

export interface NestPins {
  editorial: DocPin[];
  personal: DocPin[];
  /** Whether the caller may pin for everyone / reorder — for the UI. */
  can_pin_editorial: boolean;
}

export function parseScope(raw: unknown): PinScope {
  if (raw === "nest" || raw === "user") return raw;
  throw new ValidationError('scope must be "nest" (pin for everyone) or "user" (pin for me)');
}

export function parseNodeId(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ValidationError("node_id is required");
  }
  const id = raw.trim();
  // Same containment rule as every node route: an id is a storage path.
  if (id.split("/").some((seg) => seg === ".." || seg === ".")) {
    throw new ValidationError("invalid node_id");
  }
  return id;
}

/**
 * Throws unless the caller may change editorial pins here. Mirrors
 * assertCanManageFields: open mode is the anonymous owner; an archived nest is
 * read-only for everyone.
 */
export async function assertCanCurate(nestId: string, userId: string): Promise<void> {
  if (config.AUTH_MODE === "open") {
    if (await isNestArchived(nestId)) {
      throw new ForbiddenError("This nest is archived, so it is read-only. Restore it to change its pins.");
    }
    return;
  }
  const access = await resolveNestAccess(nestId, userId);
  if (!access.exists) throw new NotFoundError("Nest not found");
  if (access.archived) {
    throw new ForbiddenError("This nest is archived, so it is read-only. Restore it to change its pins.");
  }
  if (access.rawPermission === "owner" || access.rawPermission === "admin") return;
  if (access.callerEmail) {
    const rows = await getStewardsForUser(nestId, access.callerEmail);
    if (rows.some((s) => s.role === "reviewer" && s.scope === "nest")) return;
  }
  throw new ForbiddenError(
    "Only the nest owner, a nest admin, the server admin or a nest-wide reviewer steward can pin documents for everyone.",
  );
}

async function canCurate(nestId: string, userId: string): Promise<boolean> {
  try {
    await assertCanCurate(nestId, userId);
    return true;
  } catch (err) {
    if (err instanceof ForbiddenError || err instanceof NotFoundError) return false;
    throw err;
  }
}

/** Whether the caller reaches this nest's saved boards: the boards route's
 *  read tier (a member, a team, the nest's visibility). A document or folder
 *  grantee reaches only what was granted, so not the boards. */
async function reachesBoards(nestId: string, userId: string): Promise<boolean> {
  if (config.AUTH_MODE === "open") return true;
  const access = await resolveNestAccess(nestId, userId);
  return access.exists && access.permission !== "none";
}

/**
 * The boards among `boardIds` this caller may see pinned, id → name. A
 * private board only for its creator; with `forEveryone`, never a private one
 * (a pin for everyone that only one person can see would be a placeholder).
 */
async function visibleBoards(
  nestId: string,
  userId: string,
  boardIds: string[],
  forEveryone = false,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (boardIds.length === 0 || !(await reachesBoards(nestId, userId))) return out;
  const rows = (await getDb().all(
    `SELECT id, name, private, created_by FROM boards WHERE nest_id = ? AND id IN (${boardIds.map(() => "?").join(", ")})`,
    [nestId, ...boardIds],
  )) as Array<{ id: string; name: string; private: number | boolean; created_by: string }>;
  for (const r of rows) {
    const isPrivate = !!Number(r.private);
    if (isPrivate && (forEveryone || r.created_by !== userId)) continue;
    out.set(r.id, r.name);
  }
  return out;
}

/** A board pin's target must be a board the caller sees — else 404, the same
 *  answer as a missing one. A private board may only be pinned for its creator. */
async function assertPinnableBoard(nestId: string, boardId: string, userId: string, scope: PinScope): Promise<string> {
  const seen = await visibleBoards(nestId, userId, [boardId]);
  const name = seen.get(boardId);
  if (name === undefined) throw new NotFoundError("Board not found");
  if (scope === "nest" && (await visibleBoards(nestId, userId, [boardId], true)).size === 0) {
    throw new ForbiddenError("A private board can only be pinned to your own Home. Share it with the nest first.");
  }
  return name;
}

/** The document must exist and the caller must be able to read it — else 404,
 *  the same answer for both so a pin is not an existence oracle. */
async function assertReadableDocument(nestId: string, nodeId: string, userId: string): Promise<void> {
  await ensureNodeIndex(nestId);
  const row = await getDb().get(
    "SELECT 1 FROM node_index WHERE nest_id = ? AND node_id = ?",
    [nestId, nodeId],
  );
  const email = await resolveCallerEmail(userId);
  if (!row || !(await canReadNode(nestId, nodeId, userId, email))) {
    throw new NotFoundError(`Document not found: ${nodeId}`);
  }
}

interface PinRow {
  node_id: string;
  scope: PinScope;
  position: number | string;
  pinned_by: string | null;
  created_at: string;
  title: string;
  type: string;
  status: string;
  frontmatter_json: string;
}

/**
 * Every pin the caller may see in this nest: the editorial strip in its chosen
 * order, then the caller's own. One query per list, joined to node_index so a
 * row whose document is gone is never returned.
 */
export async function listPins(nestId: string, userId: string | undefined): Promise<NestPins> {
  await ensureNodeIndex(nestId);
  const db = getDb();
  const select = `SELECT p.node_id, p.scope, p.position, p.pinned_by, p.created_at,
                         i.title, i.type, i.status, i.frontmatter_json
                    FROM node_pins p
                    JOIN node_index i ON i.nest_id = p.nest_id AND i.node_id = p.node_id`;
  const editorialRows = (await db.all(
    `${select} WHERE p.nest_id = ? AND p.scope = 'nest' AND p.message_id IS NULL ORDER BY p.position, p.created_at, p.node_id`,
    [nestId],
  )) as PinRow[];
  const personalRows = userId
    ? ((await db.all(
        `${select} WHERE p.nest_id = ? AND p.scope = 'user' AND p.user_id = ? AND p.message_id IS NULL
          ORDER BY p.position, p.created_at, p.node_id`,
        [nestId, userId],
      )) as PinRow[])
    : [];

  const toPin = (r: PinRow): Omit<DocPin, "kind" | "tile"> & { id: string } => ({
    id: r.node_id,
    node_id: r.node_id,
    scope: r.scope,
    title: r.title || r.node_id,
    type: r.type,
    status: r.status,
    position: Number(r.position),
    pinned_by: r.pinned_by,
    pinned_at: r.created_at,
    app: indexRowIsApp(r.type, r.frontmatter_json),
  });
  const email = await resolveCallerEmail(userId);
  const curator = userId ? await canCurate(nestId, userId) : false;
  // pinned_by is an email. Curators manage the strip and already see the
  // roster; a reader or a document grantee can't otherwise list the nest's
  // members, so it is withheld from them.
  // One access pass over both lists (each element is judged on its own, so a
  // document in both lists survives or drops in both).
  const visible = (
    await filterAccessible(nestId, userId ?? "", email, [...editorialRows, ...personalRows].map(toPin))
  ).map(({ id: _id, ...pin }) => (curator ? pin : { ...pin, pinned_by: null }));

  const withApp: DocPin[] = visible.map((p) => {
    const kind = pinKindOf(p.type, p.app);
    return { ...p, app: kind === "app", kind, tile: kind !== "document" };
  });

  // Saved boards (PO-1634): not in node_index, so read beside it, in the same
  // order the documents are (position, then pin time).
  const boardRows = (await db.all(
    `SELECT node_id, scope, position, pinned_by, created_at FROM node_pins
      WHERE nest_id = ? AND message_id IS NULL AND node_id LIKE 'board:%'
        AND (scope = 'nest' OR (scope = 'user' AND user_id = ?))
      ORDER BY position, created_at, node_id`,
    [nestId, userId ?? ""],
  )) as Array<Omit<PinRow, "title" | "type" | "status" | "frontmatter_json">>;
  const ids = (scope: PinScope) =>
    boardRows.filter((r) => r.scope === scope).map((r) => boardIdOfPin(r.node_id)).filter((x): x is string => !!x);
  const forAll = userId ? await visibleBoards(nestId, userId, ids("nest"), true) : new Map<string, string>();
  const mine = userId ? await visibleBoards(nestId, userId, ids("user")) : new Map<string, string>();
  const boards: DocPin[] = [];
  for (const r of boardRows) {
    const id = boardIdOfPin(r.node_id);
    const name = id ? (r.scope === "nest" ? forAll : mine).get(id) : undefined;
    if (name === undefined) continue;
    boards.push({
      node_id: r.node_id,
      scope: r.scope,
      title: name,
      type: "board",
      status: "published",
      position: Number(r.position),
      pinned_by: curator ? r.pinned_by : null,
      pinned_at: r.created_at,
      app: false,
      kind: "board",
      tile: true,
    });
  }
  const all = [...withApp, ...boards];
  const ordered = (scope: PinScope) =>
    all
      .filter((p) => p.scope === scope)
      .sort((a, b) => a.position - b.position || a.pinned_at.localeCompare(b.pinned_at) || a.node_id.localeCompare(b.node_id));

  return {
    editorial: ordered("nest"),
    personal: ordered("user"),
    can_pin_editorial: curator,
  };
}

/**
 * Whether one view is an app (PO-1613): its layout has an html block — the
 * same shape test as PO-1585's `view_app.available`. Reads the node index, like
 * the pin lists, so pinning and listing never disagree. An unreadable or
 * missing node is simply not an app here.
 */
export async function isAppView(nestId: string, nodeId: string, userId: string, email: string): Promise<boolean> {
  await ensureNodeIndex(nestId);
  const row = (await getDb().get(
    "SELECT type, frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?",
    [nestId, nodeId],
  )) as { type: string; frontmatter_json: string } | undefined;
  if (!row || !indexRowIsApp(row.type, row.frontmatter_json)) return false;
  return canReadNode(nestId, nodeId, userId, email);
}

export interface HomeApp {
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  pinned_at: string;
  /** What the tile is (PO-1634): app, view, table, artifact or board. */
  kind: Exclude<PinKind, "document">;
}

/** A document pinned to my Home (PO-1634): a list row under Pinned. */
export interface HomeDocument {
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  type: string;
  pinned_at: string;
}

/**
 * The caller's Home pins: their own pins (scope 'user') across every nest they
 * still reach, oldest pin first. `apps` are the tiles (apps, views, tables,
 * artifacts, boards: PO-1613 then PO-1634); `documents` are the rows. Each
 * nest's rows go through the same read filter as GET /nests/:id/pins, so an
 * item the caller can no longer read (a revoked grant, a removed share, a
 * board made private) is never listed — and neither is its title or its nest.
 */
export async function listHomePins(userId: string, nestScope?: string | null): Promise<{ apps: HomeApp[]; documents: HomeDocument[] }> {
  if (!userId) return { apps: [], documents: [] };
  const rows = (await getDb().all(
    `SELECT p.nest_id, p.node_id, p.created_at, p.position, n.name AS nest_name
       FROM node_pins p
       JOIN nests n ON n.id = p.nest_id
      WHERE p.scope = 'user' AND p.user_id = ? AND p.message_id IS NULL${nestScope ? " AND p.nest_id = ?" : ""}
      ORDER BY p.created_at, p.nest_id, p.position, p.node_id`,
    nestScope ? [userId, nestScope] : [userId],
  )) as Array<{ nest_id: string; node_id: string; created_at: string; nest_name: string }>;
  if (rows.length === 0) return { apps: [], documents: [] };
  const byNest = new Map<string, typeof rows>();
  for (const r of rows) byNest.set(r.nest_id, [...(byNest.get(r.nest_id) ?? []), r]);
  const email = (await resolveCallerEmail(userId)) ?? "";
  const keep = new Map<string, { title: string; kind: PinKind; type: string }>();
  const key = (nestId: string, nodeId: string) => `${nestId}\u0000${nodeId}`;
  // Nests are independent: check them side by side, not one after another.
  await Promise.all(
    [...byNest].map(async ([nestId, nestRows]) => {
      const access = await resolveNestAccess(nestId, userId);
      if (!access.exists || (access.permission === "none" && !access.hasGrant)) return;
      const nodeIds = nestRows.map((r) => r.node_id).filter((id) => !boardIdOfPin(id));
      if (nodeIds.length > 0) {
        await ensureNodeIndex(nestId);
        const indexed = (await getDb().all(
          `SELECT node_id, title, type, frontmatter_json FROM node_index WHERE nest_id = ? AND node_id IN (${nodeIds.map(() => "?").join(", ")})`,
          [nestId, ...nodeIds],
        )) as Array<{ node_id: string; title: string; type: string; frontmatter_json: string }>;
        const isApp = new Set(indexed.filter((i) => indexRowIsApp(i.type, i.frontmatter_json)).map((i) => i.node_id));
        const readable = await filterAccessible(
          nestId,
          userId,
          email,
          indexed.map((i) => ({ id: i.node_id, node_id: i.node_id, title: i.title, type: i.type })),
        );
        for (const r of readable) {
          keep.set(key(nestId, r.node_id), { title: r.title || r.node_id, kind: pinKindOf(r.type, isApp.has(r.node_id)), type: r.type });
        }
      }
      const boardIds = nestRows.map((r) => boardIdOfPin(r.node_id)).filter((x): x is string => !!x);
      const boards = await visibleBoards(nestId, userId, boardIds);
      for (const [id, name] of boards) keep.set(key(nestId, `${BOARD_PIN_PREFIX}${id}`), { title: name, kind: "board", type: "board" });
    }),
  );
  const apps: HomeApp[] = [];
  const documents: HomeDocument[] = [];
  for (const r of rows) {
    const k = keep.get(key(r.nest_id, r.node_id));
    if (!k) continue;
    const base = { nest_id: r.nest_id, nest_name: r.nest_name, node_id: r.node_id, title: k.title, pinned_at: r.created_at };
    if (k.kind === "document") documents.push({ ...base, type: k.type });
    else apps.push({ ...base, kind: k.kind });
  }
  return { apps, documents };
}

/** The caller's Home tiles (PO-1613, every kind since PO-1634). A nest-scoped
 *  key passes its nest so only that nest's pins are read. */
export async function listHomeApps(userId: string, nestScope?: string | null): Promise<HomeApp[]> {
  return (await listHomePins(userId, nestScope)).apps;
}

/**
 * Pin a document. Idempotent: pinning what is already pinned returns the
 * existing pin. A new pin goes to the END of its list.
 */
export async function pinDocument(params: {
  nestId: string;
  nodeId: string;
  scope: PinScope;
  userId: string;
}): Promise<{ pin: DocPin; created: boolean }> {
  const { nestId, nodeId, scope, userId } = params;
  if (scope === "nest") await assertCanCurate(nestId, userId);
  const boardId = boardIdOfPin(nodeId);
  const boardName = boardId ? await assertPinnableBoard(nestId, boardId, userId, scope) : null;
  if (!boardId) await assertReadableDocument(nestId, nodeId, userId);

  const db = getDb();
  const owner = scope === "user" ? userId : null;
  const existing = async () =>
    (await db.get(
      `SELECT node_id, scope, position, pinned_by, created_at FROM node_pins
        WHERE nest_id = ? AND node_id = ? AND scope = ? AND message_id IS NULL
          AND ${owner === null ? "user_id IS NULL" : "user_id = ?"}`,
      owner === null ? [nestId, nodeId, scope] : [nestId, nodeId, scope, owner],
    )) as Omit<PinRow, "title" | "type" | "status"> | undefined;

  const listWhere = `nest_id = ? AND scope = ? AND message_id IS NULL AND ${owner === null ? "user_id IS NULL" : "user_id = ?"}`;
  const listParams = owner === null ? [nestId, scope] : [nestId, scope, owner];
  let created = false;
  if (!(await existing())) {
    // Pins no one can see must not use up the cap (see pruneHiddenPins).
    await pruneHiddenPins(nestId, scope, userId);
    const capped = () =>
      new ValidationError(
        `A nest can hold at most ${MAX_PINS_PER_LIST} ${scope === "nest" ? "pins for everyone" : "of your own pins"} — unpin one first.`,
      );
    try {
      // One statement does the cap check, the position and the insert: the
      // new pin lands after whatever is there at that moment, and HAVING
      // refuses it when the list is already full (no row → changes 0). On
      // SQLite (one writer) that is exact; on Postgres READ COMMITTED two
      // inserts racing can still tie on position or overshoot the cap by the
      // racers — reads order by (position, created_at, node_id), so a tie is
      // deterministic and the next reorder rewrites it. The select-list
      // parameters are cast explicitly: Postgres would otherwise have to infer
      // their types from the target columns.
      const r = await db.run(
        `INSERT INTO node_pins (id, nest_id, node_id, scope, user_id, position, pinned_by)
         SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
                COALESCE(MAX(position), -1) + 1, CAST(? AS TEXT)
           FROM node_pins WHERE ${listWhere}
         HAVING COUNT(*) < CAST(? AS INTEGER)`,
        [randomUUID(), nestId, nodeId, scope, owner, await resolveCallerEmail(userId), ...listParams, MAX_PINS_PER_LIST],
      );
      if (r.changes === 0) throw capped();
      created = true;
    } catch (err) {
      // Two clicks racing: the loser trips the partial unique index. The pin
      // exists, which is what the caller asked for.
      if (!isUniqueViolation(err)) throw err;
    }
  }

  const row = await existing();
  // Unpinned by someone else between our insert and this read — the pin the
  // caller asked for is gone, so say so rather than 500.
  if (!row) throw new NotFoundError(`Document is no longer pinned: ${nodeId}`);
  const meta = boardName !== null
    ? { title: boardName, type: "board", status: "published", frontmatter_json: null as string | null }
    : ((await db.get(
        "SELECT title, type, status, frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?",
        [nestId, nodeId],
      )) as { title: string; type: string; status: string; frontmatter_json: string | null } | undefined);
  const isApp = indexRowIsApp(meta?.type ?? "", meta?.frontmatter_json);
  const kind: PinKind = boardName !== null ? "board" : pinKindOf(meta?.type ?? "document", isApp);
  return {
    created,
    pin: {
      node_id: row.node_id,
      scope: row.scope,
      title: meta?.title || nodeId,
      type: meta?.type ?? "document",
      status: meta?.status ?? "draft",
      position: Number(row.position),
      pinned_by: row.pinned_by,
      pinned_at: row.created_at,
      app: isApp,
      kind,
      tile: kind !== "document",
    },
  };
}

/** Remove a pin. Idempotent — returns whether a row was removed. */
export async function unpinDocument(params: {
  nestId: string;
  nodeId: string;
  scope: PinScope;
  userId: string;
}): Promise<boolean> {
  const { nestId, nodeId, scope, userId } = params;
  if (scope === "nest") {
    await assertCanCurate(nestId, userId);
    const r = await getDb().run(
      "DELETE FROM node_pins WHERE nest_id = ? AND node_id = ? AND scope = 'nest' AND message_id IS NULL",
      [nestId, nodeId],
    );
    return r.changes > 0;
  }
  const r = await getDb().run(
    "DELETE FROM node_pins WHERE nest_id = ? AND node_id = ? AND scope = 'user' AND user_id = ? AND message_id IS NULL",
    [nestId, nodeId, userId],
  );
  return r.changes > 0;
}

/**
 * Reorder the editorial strip. `nodeIds` must name every editorial pin exactly
 * once — a partial list would leave the unnamed pins' positions ambiguous, and
 * a stale client (someone else pinned meanwhile) should be told, not silently
 * merged.
 */
export async function reorderEditorialPins(params: {
  nestId: string;
  nodeIds: unknown;
  userId: string;
}): Promise<void> {
  const { nestId, userId } = params;
  await assertCanCurate(nestId, userId);
  if (!Array.isArray(params.nodeIds) || params.nodeIds.some((x) => typeof x !== "string")) {
    throw new ValidationError("node_ids must be an array of document ids");
  }
  const nodeIds = params.nodeIds as string[];
  const db = getDb();
  await ensureNodeIndex(nestId);
  const orderedSql = `SELECT p.node_id FROM node_pins p
       JOIN node_index i ON i.nest_id = p.nest_id AND i.node_id = p.node_id
      WHERE p.nest_id = ? AND p.scope = 'nest' AND p.message_id IS NULL
      ORDER BY p.position, p.created_at, p.node_id`;
  // What this curator can see — the set GET showed them. Resolved before the
  // transaction: the access check reads through its own queries, not `tx`.
  // Only pins whose document still exists count at all (a row whose document
  // vanished outside the app is invisible to everyone).
  const email = await resolveCallerEmail(userId);
  const before = (await db.all(orderedSql, [nestId])) as Array<{ node_id: string }>;
  const seen = new Set(
    (await filterAccessible(nestId, userId, email, before.map((r) => ({ id: r.node_id })))).map((r) => r.id),
  );
  // Validate and write in one transaction. On SQLite (one writer) a pin added
  // or removed meanwhile can't slip past the check; on Postgres READ COMMITTED
  // a concurrent pin can still land at MAX+1 with a stale position — cosmetic,
  // reads tie-break on (position, created_at, node_id).
  await db.transaction(async (tx) => {
    const full = ((await tx.all(orderedSql, [nestId])) as Array<{ node_id: string }>).map((r) => r.node_id);
    const visible = full.filter((id) => seen.has(id));
    const have = new Set(visible);
    const given = new Set(nodeIds);
    if (
      given.size !== nodeIds.length ||
      given.size !== have.size ||
      nodeIds.some((id) => !have.has(id))
    ) {
      throw new ValidationError(
        "node_ids must list every editorial pin exactly once (reload the pins and try again)",
      );
    }
    const order = mergeEditorialOrder(full, nodeIds);
    // Dangling rows sink behind the real ones rather than keeping a slot.
    await tx.run(
      "UPDATE node_pins SET position = ? WHERE nest_id = ? AND scope = 'nest' AND message_id IS NULL",
      [order.length, nestId],
    );
    for (let i = 0; i < order.length; i++) {
      await tx.run(
        "UPDATE node_pins SET position = ? WHERE nest_id = ? AND node_id = ? AND scope = 'nest' AND message_id IS NULL",
        [i, nestId, order[i]],
      );
    }
  });
}

/**
 * The new editorial order when a curator reorders the pins they can see.
 * `full` is every editorial pin in its current order; `visibleOrder` is the
 * curator's new order of the subset they can see (every id in it is in
 * `full`). Their order fills the slots their pins held; pins they can't see
 * keep their slots. With nothing hidden, the result is `visibleOrder`.
 */
export function mergeEditorialOrder(full: string[], visibleOrder: string[]): string[] {
  const visible = new Set(visibleOrder);
  let next = 0;
  return full.map((id) => (visible.has(id) ? visibleOrder[next++] : id));
}

/**
 * Drop someone's personal pins in a nest — their saved messages too (097) —
 * once they no longer reach it at all.
 * One rule for leaving and for being removed as a collaborator: anyone who
 * still reaches the nest (a team share, a document/folder grant, its
 * visibility) keeps their pins. Runs after the access change has committed,
 * so the access check sees it.
 *
 * Revoking a team share or a grant does not call this. Pins on documents the
 * person can no longer read stay in the table, hidden by listPins' read
 * filter, and are pruned the next time that person pins something
 * (pruneHiddenPins), so they never count against the cap.
 */
export async function dropPersonalPinsIfGone(nestId: string, userId: string): Promise<void> {
  const access = await resolveNestAccess(nestId, userId);
  if (access.exists && (access.permission !== "none" || access.hasGrant)) return;
  await getDb().run(
    "DELETE FROM node_pins WHERE nest_id = ? AND scope = 'user' AND user_id = ?",
    [nestId, userId],
  );
}

/**
 * Remove pins in one list that nobody using that list can see, so they don't
 * count against MAX_PINS_PER_LIST:
 *   - personal (the caller's own list): pins whose document is gone, or that
 *     the caller can no longer read (a revoked grant or team share). Nobody
 *     else ever sees these rows, so deleting them changes nothing visible.
 *   - editorial (shared by every member): only pins whose document is gone.
 *     A pin one curator can't read may still be visible to other members, so
 *     it is never pruned on access.
 */
async function pruneHiddenPins(nestId: string, scope: PinScope, userId: string): Promise<void> {
  const db = getDb();
  if (scope === "nest") {
    await db.run(
      `DELETE FROM node_pins
        WHERE nest_id = ? AND scope = 'nest' AND message_id IS NULL
          AND node_id NOT LIKE 'board:%'
          AND NOT EXISTS (SELECT 1 FROM node_index i
                           WHERE i.nest_id = node_pins.nest_id AND i.node_id = node_pins.node_id)`,
      [nestId],
    );
    return;
  }
  // My board pins on boards I no longer see (made private by someone else).
  const boardPins = (await db.all(
    `SELECT node_id FROM node_pins
      WHERE nest_id = ? AND scope = 'user' AND user_id = ? AND message_id IS NULL AND node_id LIKE 'board:%'`,
    [nestId, userId],
  )) as Array<{ node_id: string }>;
  if (boardPins.length > 0) {
    const seen = await visibleBoards(
      nestId,
      userId,
      boardPins.map((r) => boardIdOfPin(r.node_id)).filter((x): x is string => !!x),
    );
    for (const r of boardPins) {
      const id = boardIdOfPin(r.node_id);
      if (id && seen.has(id)) continue;
      await db.run(
        "DELETE FROM node_pins WHERE nest_id = ? AND node_id = ? AND scope = 'user' AND user_id = ? AND message_id IS NULL",
        [nestId, r.node_id, userId],
      );
    }
  }
  const rows = (await db.all(
    `SELECT p.node_id, i.node_id AS indexed
       FROM node_pins p
       LEFT JOIN node_index i ON i.nest_id = p.nest_id AND i.node_id = p.node_id
      WHERE p.nest_id = ? AND p.scope = 'user' AND p.user_id = ? AND p.message_id IS NULL
        AND p.node_id NOT LIKE 'board:%'`,
    [nestId, userId],
  )) as Array<{ node_id: string; indexed: string | null }>;
  if (rows.length === 0) return;
  const email = await resolveCallerEmail(userId);
  const readable = new Set(
    (
      await filterAccessible(
        nestId,
        userId,
        email,
        rows.filter((r) => r.indexed !== null).map((r) => ({ id: r.node_id })),
      )
    ).map((r) => r.id),
  );
  const hidden = rows.map((r) => r.node_id).filter((id) => !readable.has(id));
  for (const id of hidden) {
    await db.run(
      "DELETE FROM node_pins WHERE nest_id = ? AND node_id = ? AND scope = 'user' AND user_id = ? AND message_id IS NULL",
      [nestId, id, userId],
    );
  }
}
