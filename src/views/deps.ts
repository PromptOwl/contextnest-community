/**
 * §1.12 view serving — the I/O behind `ViewDeps`, wired to the access layer
 * and the table resolver this server already has. Nothing here re-implements
 * an ACL: visibility IS `filterAccessible`, intersected over the principals;
 * table rows ARE `queryTableNode`; selectors ARE the engine's evaluator; the
 * layout schema IS the engine's `viewMetaSchema`.
 */
import {
  parseDocument,
  parseSelector,
  evaluate,
  Resolver,
  isPublished,
  isArchived,
  isForgotten,
  isRejected,
  viewMetaSchema,
} from "@promptowl/contextnest-engine";
import type { ContextNode, ViewMeta } from "@promptowl/contextnest-engine";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { engineCache } from "../nodes/engine.js";
import { approvedOnlyIdsFor, filterAccessible, resolveCallerEmail } from "../governance/access-guard.js";
import { getApprovedVersion, getApprovedVersions, getVersion } from "../governance/version-service.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { queryTableNode } from "../tables/query.js";
import { summarizeNodes } from "./summary.js";
import { NotFoundError, ForbiddenError, ValidationError } from "../shared/errors.js";
import { blockIdOf, blockKindOf, orderTaskRows, resolveBlocks, servedBlocks, stageOf, taskExcerpt, visibleRank } from "./core.js";
import type {
  AuthorInfo, ErrorCode, FrameViewer, NodeSummary, Principal, TableRows, TaskFieldDef, TaskRow, TaskRowsResult, ViewDeps,
} from "./core.js";
import { bodyOnly, toNodeResponse } from "../nodes/service.js";
import { TASK_NODE_TYPE } from "../nodes/task-fields.js";
import { ticketFromTag, ticketTagOf, effectivePriorities } from "../nodes/task-rules.js";
import { addComputedFields, appliesTo, listFieldDefinitions, type FieldDefinition } from "../nodes/custom-fields.js";
import { nestTaskRules } from "../nests/service.js";
import { getBoard, type Board } from "../nests/board-service.js";
import { boardConfigOf, boardSummary, columnKeysOf, layoutKeyOf, resolvedColumns, type BoardConfig } from "../nests/board-items.js";
import { addedToNest, canSeeRoster, listNestPeople } from "../nests/people-service.js";
import { getDisplayState } from "../governance/version-service.js";
import { hasViewTag, VIEW_VIEWER_TAG } from "./app-mode.js";
import { displayNames } from "../channels/message-meta.js";
import { isHidden } from "../surfaces/draft-visibility.js";

/** Version rows that were releases when they were cut. */
const SEALED = new Set(["published", "approved"]);

export async function isSealedVersion(nestId: string, nodeId: string, version: number): Promise<boolean> {
  const row = await getVersion(nestId, nodeId, version);
  return !!row && SEALED.has(String(row.status));
}

/** Env kill switch (S1): `CN_VIEW_DATA=off` withholds every frame's data. */
export function viewDataKillSwitch(): boolean {
  return config.CN_VIEW_DATA_OFF;
}

/** A ref/binding → node id: a path or contextnest:// URI. Never a title. */
function refToId(ref: string): string {
  let id = ref.startsWith("contextnest://") ? ref.slice("contextnest://".length) : ref;
  id = id.replace(/^\/+/, "");
  return id.endsWith(".md") ? id.slice(0, -3) : id;
}

/** The ids every principal may read: filterAccessible, intersected. */
async function visibleTo(nestId: string, ids: string[], p: Principal[]): Promise<Set<string>> {
  let left = [...new Set(ids)];
  for (const principal of p) {
    if (left.length === 0) break;
    const kept = await filterAccessible(
      nestId,
      principal.userId,
      principal.email,
      left.map((id) => ({ id })),
    );
    left = kept.map((n) => n.id);
  }
  return new Set(left);
}

/**
 * The documents a selector matches that every principal may read, and the
 * readable set it was evaluated over. An approved-only principal is entitled
 * to approved VALUES, not just approved ids: a live copy's `status:
 * published` is a claim, not a review, so evaluation runs over each node's
 * approved version. Members see live copies: published ones, plus drafts
 * when `drafts` (a task row shows a task in review as it now reads), except
 * the ones some principal is served at the approved version everywhere else
 * (approvedOnlyIdsFor). `approved` names the documents read that way.
 */
async function selectDocs(
  nestId: string,
  selector: string,
  p: Principal[],
  drafts: boolean,
): Promise<{ matched: ContextNode[]; seen: Set<string>; approved: Set<string> }> {
  const { storage, versions: versionManager } = await engineCache.get(nestId);
  const all = await storage.discoverDocuments();
  const approvedOnly = p.some((x) => x.approvedOnly);
  const withheld = await Promise.all(p.map((x) => approvedOnlyIdsFor(nestId, x.userId)));
  const live = all.filter(
    (d) => !isForgotten(d) && !isArchived(d) && (approvedOnly ? !isRejected(d) : drafts || isPublished(d)),
  );
  const approved = new Set(live.filter((d) => approvedOnly || withheld.some((w) => isHidden(w, d.id))).map((d) => d.id));
  const approvedVersions = approved.size ? await getApprovedVersions(nestId) : new Map<string, number>();
  const docs: ContextNode[] = [];
  for (const d of live) {
    if (!approved.has(d.id)) {
      docs.push(d);
      continue;
    }
    const v = approvedVersions.get(d.id);
    if (v == null) continue;
    try {
      const raw = await versionManager.reconstructVersion(d.id, v);
      const past = parseDocument(`${d.id}.md`, raw, d.id);
      docs.push({ ...past, id: d.id, frontmatter: { ...past.frontmatter, status: "published" as any } });
    } catch {
      /* an unreadable approved version is simply not listed */
    }
  }
  const seen = await visibleTo(nestId, docs.map((d) => d.id), p);
  const documents = docs.filter((d) => seen.has(d.id));
  // The engine evaluates the selector over the reader's own scope, as it
  // asks: a node nobody in `p` may read cannot even steer the result.
  const matched = await evaluate(parseSelector(selector), {
    resolver: new Resolver({ documents }),
  });
  return { matched: matched.filter((d) => seen.has(d.id) && (drafts || isPublished(d))), seen, approved };
}

const fieldDefOf = (d: FieldDefinition): TaskFieldDef => ({
  key: d.key,
  label: d.label,
  type: d.type,
  options: [...d.options],
  unit: d.unit,
  required: d.required,
});

/** What reading a nest's tasks needs, fetched once per read. */
async function taskContext(nestId: string) {
  const [rules, defs] = await Promise.all([nestTaskRules(nestId), listFieldDefinitions(nestId)]);
  return { rules, defs, taskDefs: defs.filter((d) => appliesTo(d, TASK_NODE_TYPE)) };
}
type TaskContext = Awaited<ReturnType<typeof taskContext>>;

/**
 * Task documents as TaskRows, keyed by id: the node response every other
 * surface reads (toNodeResponse, with computed fields), plus the stage and,
 * on a board, the column and the rank among what every principal can read.
 * A public reader among `p` sees no person: the assignee and every user-type
 * field are blanked (an org reader, like a member, still sees them).
 */
async function taskRowsOf(
  nestId: string,
  docs: ContextNode[],
  p: Principal[],
  approved: Set<string>,
  ctx: TaskContext,
  board?: { cfg: BoardConfig; readable: Set<string> },
): Promise<Map<string, TaskRow>> {
  const out = new Map<string, TaskRow>();
  if (docs.length === 0) return out;
  const noPeople = p.some((x) => x.visibility === "public");
  const { rules, defs, taskDefs } = ctx;
  const display = docs.every((d) => approved.has(d.id)) ? null : await getDisplayState(nestId);
  const fieldOf = (d: FieldDefinition, v: unknown) => (noPeople && d.type === "user" ? null : (v ?? null));
  const nodes = addComputedFields(docs.map(toNodeResponse), defs);
  const lk = board ? layoutKeyOf(board.cfg) : "";
  for (const n of nodes) {
    const body = String(n.content ?? "").trim();
    const { excerpt, truncated } = taskExcerpt(body);
    const ticketTag = ticketTagOf(n.tags);
    const columns = board ? columnKeysOf(n, board.cfg) : undefined;
    const rankKey = columns ? `${lk}::${columns[0]}` : undefined;
    out.set(n.id, {
      id: n.id,
      title: n.title,
      body,
      excerpt,
      excerpt_truncated: truncated,
      status: approved.has(n.id) ? "published" : (display?.statuses.get(n.id) ?? n.status),
      stage: stageOf(n.tags, rules),
      ...(board
        ? {
            columns,
            rank_key: rankKey,
            rank: visibleRank(board.cfg.ranks?.[rankKey!] ?? [], n.id, board.readable),
          }
        : {}),
      assignee: noPeople ? null : (n.assignee ?? null),
      due: n.due ?? null,
      priority: n.priority ?? null,
      parent: n.parent ?? null,
      tags: n.tags,
      ticket: (ticketTag && ticketFromTag(ticketTag)) || null,
      fields: Object.fromEntries(taskDefs.map((d) => [d.key, fieldOf(d, n.fields?.[d.key])])),
      version: n.version,
      updated_at: n.updated_at == null ? null : String(n.updated_at),
    });
  }
  return out;
}

export function createViewDeps(): ViewDeps {
  const deps: ViewDeps = {
    async resolveRef(nestId, ref) {
      const id = assertSafeNodeId(refToId(ref));
      const { storage } = await engineCache.get(nestId);
      let doc: ContextNode;
      try {
        doc = await storage.readDocument(id);
      } catch {
        return null;
      }
      if (isForgotten(doc)) return null;
      return { id: doc.id, type: String(doc.frontmatter.type || "document") };
    },

    visible: visibleTo,

    async readMd(nestId, id, version) {
      const { storage, versions: versionManager } = await engineCache.get(nestId);
      let live: ContextNode;
      try {
        live = await storage.readDocument(id);
      } catch {
        return { ok: false, error: "not_found" };
      }
      if (isForgotten(live)) return { ok: false, error: "not_found" };
      // Retracted (rejected) or never released: nothing published to serve.
      if (isRejected(live)) return { ok: false, error: "not_published" };
      const approved = await getApprovedVersion(nestId, id);
      if (approved == null) return { ok: false, error: "not_published" };
      let target = approved;
      if (version !== undefined) {
        if (!(await isSealedVersion(nestId, id, version))) return { ok: false, error: "not_published" };
        target = version;
      }
      let raw: string;
      try {
        raw = await versionManager.reconstructVersion(id, target);
      } catch {
        return { ok: false, error: "history_error" };
      }
      return { ok: true, text: bodyOnly(id, raw), version: target };
    },

    async selectNodes(nestId, selector, p) {
      const { matched, approved } = await selectDocs(nestId, selector, p, false);
      const tasks = matched.filter((d) => d.frontmatter.type === TASK_NODE_TYPE);
      const rows = tasks.length ? await taskRowsOf(nestId, tasks, p, approved, await taskContext(nestId)) : new Map<string, TaskRow>();
      return matched.map(
        (d): NodeSummary => ({
          id: d.id,
          title: String(d.frontmatter.title ?? d.id),
          ...(typeof d.frontmatter.version === "number" ? { version: d.frontmatter.version } : {}),
          ...(d.frontmatter.status ? { status: String(d.frontmatter.status) } : {}),
          tags: (d.frontmatter.tags ?? []) as string[],
          ...(rows.has(d.id) ? { task: rows.get(d.id)! } : {}),
        }),
      );
    },

    async taskRows(nestId, q, p): Promise<TaskRowsResult | { error: ErrorCode }> {
      const viewer = p[0];
      if (!viewer) return { error: "not_found" };
      // The board, as every principal may see it (someone else's private board is not there).
      let board: Board | undefined;
      let cfg: BoardConfig | undefined;
      if (q.board) {
        try {
          for (const x of p) board = await getBoard(nestId, q.board, x.userId);
        } catch (err) {
          if (err instanceof NotFoundError || err instanceof ForbiddenError) return { error: "not_found" };
          throw err;
        }
        cfg = await boardConfigOf(nestId, board!);
      }
      const { matched, seen, approved } = await selectDocs(nestId, q.select, p, true);
      const tasks = matched.filter((d) => d.frontmatter.type === TASK_NODE_TYPE && (!q.ids || q.ids.includes(d.id)));
      const [ctx, people] = await Promise.all([taskContext(nestId), listNestPeople(nestId)]);
      const { rules, taskDefs } = ctx;
      const roster = (await canSeeRoster(nestId, viewer.userId, viewer.email, people)) ? people : [];
      const byId = await taskRowsOf(nestId, tasks, p, approved, ctx, cfg && { cfg, readable: seen });
      const ordered = orderTaskRows([...byId.values()], cfg && { columns: resolvedColumns(cfg).order ?? [] });
      const limit = q.ids ? ordered.length : q.limit;
      return {
        rows: ordered.slice(0, limit),
        truncated: ordered.length > limit,
        field_defs: taskDefs.map(fieldDefOf),
        priorities: effectivePriorities(rules).map((x) => ({ key: x.key, label: x.label })),
        stages: [...rules.stage_order],
        assignees: roster.filter((x) => addedToNest(x) && !x.partial).map((x) => ({ email: x.email, name: x.name ?? x.email })),
        ...(board && cfg ? { board: boardSummary(board, cfg) } : {}),
      };
    },

    async tableRows(nestId, id, approvedOnly, p): Promise<TableRows | { error: ErrorCode }> {
      if (!config.TYPE_TABLE_ENABLED) return { error: "feature_disabled" };
      const viewer = p[0];
      if (!viewer) return { error: "not_found" };
      // A working copy that is not itself published (a draft over the
      // approved table) serves the approved rows: what a member would see as
      // released, and what queryTableNode's published-only read cannot give.
      let readApproved = approvedOnly;
      if (!readApproved) {
        const { storage } = await engineCache.get(nestId);
        try {
          readApproved = !isPublished(await storage.readDocument(id));
        } catch {
          return { error: "not_found" };
        }
      }
      try {
        const result = await queryTableNode(nestId, id, "", false, {
          userId: viewer.userId,
          userEmail: viewer.email,
          approvedOnly: readApproved,
        });
        return {
          columns: result.columns,
          rows: result.rows.map((r) =>
            Object.fromEntries(result.columns.map((c, i) => [c, r[i] ?? ""])),
          ),
        };
      } catch (err) {
        if (err instanceof NotFoundError || err instanceof ForbiddenError) return { error: "not_found" };
        if (err instanceof ValidationError) return { error: "unsupported_binding" };
        return { error: "query_failed" };
      }
    },

    summarize: (nestId, input) => summarizeNodes(nestId, input, deps.readMd),
  };
  return deps;
}

/** A sealed version's content as the trust rule sees it: the body and, for a
 *  view, its layout. Versions never change, so the key is kept (bounded). */
const contentKeys = new Map<string, string>();
async function contentKeyOf(nestId: string, nodeId: string, version: number): Promise<string> {
  const k = `${nestId}\u0000${nodeId}\u0000${version}`;
  const hit = contentKeys.get(k);
  if (hit !== undefined) return hit;
  const { versions: versionManager } = await engineCache.get(nestId);
  const doc = parseDocument(`${nodeId}.md`, await versionManager.reconstructVersion(nodeId, version), nodeId);
  const key = JSON.stringify([String(doc.body ?? "").trim(), (doc.frontmatter as { view?: unknown }).view ?? null]);
  if (contentKeys.size >= 10_000) contentKeys.clear();
  contentKeys.set(k, key);
  return key;
}

/**
 * The authors of versions 1..upto for the trust rule — the server-stamped
 * `node_versions.author` (never the frontmatter `author`) of each version that
 * changed the content (body, and a view's layout). Approving or publishing
 * without changing it (the version an approval seals) authors nothing. One
 * computation for decideWriteTrust and decideDataTrust.
 *
 * `null` when the record is incomplete and the authors therefore cannot all
 * be named: every version sealed in the engine's history up to `upto`, and
 * `upto` itself, must have a row with an author, and every sealed version
 * must be readable. A draft number that was never sealed (its row superseded)
 * carries no content of its own and is not required; a draft row that is
 * there still counts as written.
 */
export async function listVersionAuthors(
  nestId: string,
  nodeId: string,
  uptoVersion: number,
): Promise<string[] | null> {
  const rows = (await getDb().all(
    "SELECT version, author FROM node_versions WHERE nest_id = ? AND node_id = ? AND version <= ?",
    [nestId, nodeId, uptoVersion],
  )) as Array<{ version: number; author: string | null }>;
  const byVersion = new Map(rows.map((r) => [Number(r.version), r.author]));
  let sealed: number[];
  try {
    const { versions: versionManager } = await engineCache.get(nestId);
    const history = await versionManager.getHistory(nodeId);
    sealed = (history?.versions ?? []).map((v) => v.version).filter((v) => v <= uptoVersion).sort((a, b) => a - b);
  } catch {
    return null;
  }
  for (const v of new Set([...sealed, uptoVersion])) {
    const author = byVersion.get(v);
    if (author === undefined || author === null) return null;
  }
  const authors = new Set<string>();
  // Unsealed rows (a draft at `upto`): written, so counted.
  for (const r of rows) if (!sealed.includes(Number(r.version))) authors.add(r.author ?? "");
  let prev: string | null = null;
  for (const v of sealed) {
    let key: string;
    try {
      key = await contentKeyOf(nestId, nodeId, v);
    } catch {
      return null;
    }
    if (key !== prev) authors.add(byVersion.get(v) ?? "");
    prev = key;
  }
  return [...authors];
}

/** Look authors up WITHOUT the anonymous-user fallback: an email that names
 *  nobody here stays `userId: null`, and decideDataTrust withholds on it. */
export async function authorInfos(nestId: string, emails: string[]): Promise<AuthorInfo[]> {
  const out: AuthorInfo[] = [];
  for (const email of [...new Set(emails)]) {
    const isSystem = email.startsWith("system:");
    if (!email || isSystem) {
      out.push({ email, userId: null, isSystem, nestPermission: "none" });
      continue;
    }
    const row = (await getDb().get(
      `SELECT u.id, u.is_service,
              (SELECT 1 FROM system_accounts sa WHERE sa.user_id = u.id) AS is_system
         FROM users u WHERE LOWER(u.email) = LOWER(?)`,
      [email],
    )) as { id: string; is_service: number | null; is_system: number | null } | undefined;
    if (!row) {
      out.push({ email, userId: null, isSystem: false, nestPermission: "none" });
      continue;
    }
    // Access-key, persona and named-system identities are not people who can
    // vouch for code: agent-written versions are the likeliest to carry
    // injected content, and such accounts often hold broad access.
    if (row.is_service || row.is_system) {
      out.push({ email, userId: row.id, isSystem: true, nestPermission: "none" });
      continue;
    }
    // A server admin who was never added to the nest is not one of its
    // writers: admin access to every nest is not a vouch for this one's code.
    const access = await resolveNestAccess(nestId, row.id);
    out.push({
      email,
      userId: row.id,
      isSystem: false,
      nestPermission: access.serverAdmin ? "none" : access.permission,
      approvedOnly: access.isPublicReader,
    });
  }
  return out;
}

export async function viewerPrincipal(nestId: string, userId: string): Promise<Principal> {
  const access = await resolveNestAccess(nestId, userId);
  return {
    userId,
    email: await resolveCallerEmail(userId),
    approvedOnly: access.isPublicReader,
    ...(access.isPublicReader ? { visibility: access.visibility === "public" ? "public" : "org" } : {}),
  };
}

/**
 * Someone the nest itself was given to (owner, collaborator, steward, team
 * member) — not a visibility-only reader, a document or folder grantee, an
 * access key, or a server admin through the admin override alone. Only they
 * get a view's write bridge.
 */
export async function isViewMember(nestId: string, userId: string): Promise<boolean> {
  const access = await resolveNestAccess(nestId, userId);
  return isChatMember(access) && !access.isHeadlessReader;
}

/** A server admin who reaches this nest only through the admin override. */
export async function isServerAdminOnly(nestId: string, userId: string): Promise<boolean> {
  return !!(await resolveNestAccess(nestId, userId)).serverAdmin;
}

/** The viewer as a `view:viewer` frame sees them: display name, else email. */
export async function frameViewer(p: Principal): Promise<FrameViewer> {
  const names = await displayNames([p.email]);
  return { id: p.userId, email: p.email, name: names.get(p.email.toLowerCase()) ?? p.email };
}

export interface ViewVersion {
  title: string;
  body: string;
  /** The parsed layout, or null when the stored block fails the engine schema. */
  meta: ViewMeta | null;
  /** This version carries the `view:viewer` tag (PO-1770). */
  viewer: boolean;
}

function viewVersionOf(nodeId: string, doc: { frontmatter: Record<string, unknown>; body?: string }): ViewVersion {
  const parsed = viewMetaSchema.safeParse(doc.frontmatter.view);
  return {
    title: String(doc.frontmatter.title || nodeId),
    body: doc.body ?? "",
    meta: parsed.success ? parsed.data : null,
    viewer: hasViewTag(doc.frontmatter.tags, VIEW_VIEWER_TAG),
  };
}

/** One version of a view as stored in its chain (throws when unreadable). */
export async function readViewVersion(nestId: string, viewId: string, version: number): Promise<ViewVersion> {
  const { versions: versionManager } = await engineCache.get(nestId);
  const raw = await versionManager.reconstructVersion(viewId, version);
  return viewVersionOf(viewId, parseDocument(`${viewId}.md`, raw, viewId) as any);
}

/** The live working copy of a view. */
export function liveViewVersion(viewId: string, doc: ContextNode): ViewVersion {
  return viewVersionOf(viewId, doc as any);
}

/**
 * A view's `summary` blocks as prose for an agent (context_get): the approved
 * layout, resolved for `userId`, each with its label and sources. Empty when
 * there is nothing to add, or the view is not written for agents.
 */
export async function agentSummaryProse(nestId: string, viewId: string, userId: string): Promise<string> {
  const approved = await getApprovedVersion(nestId, viewId);
  if (approved == null) return "";
  const { meta } = await readViewVersion(nestId, viewId, approved);
  if (!meta || (meta.audience && !meta.audience.includes("agent"))) return "";
  const ids = servedBlocks(meta).flatMap((b, i) => (blockKindOf(b) === "summary" ? [blockIdOf(b, i)] : []));
  if (ids.length === 0) return "";
  const blocks = await resolveBlocks(meta, nestId, [await viewerPrincipal(nestId, userId)], createViewDeps(), ids);
  return blocks
    .map((b) =>
      b.ok && b.kind === "summary"
        ? `**Generated summary:**\n${b.text}\n\n**Sources:** ${b.refs.join(", ")}` +
          (b.truncated ? "\n\nTruncated: this covers the first matching documents only." : "")
        : "**Generated summary:** unavailable.",
    )
    .join("\n\n");
}
