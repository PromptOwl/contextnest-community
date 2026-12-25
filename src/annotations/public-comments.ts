/**
 * Public-reader comment policy & moderation helpers (CU-wdqcq01xc2).
 *
 * Centralizes every rule for signed-in visitors who reach a public nest only
 * through its visibility (`isPublicReader === true`):
 *   - Per-nest posture `nests.public_comments`: 'off' (default) | 'moderated'.
 *   - Anti-abuse bounds: body length, human browser session, daily rate limit,
 *     and max pending comments per (user, nest).
 *   - Visibility matrix & email masking so public readers never see pending
 *     comments from others or harvest collaborator/reader email addresses.
 */

import type { Context } from "hono";
import { isAgentCaller, type AuthEnv } from "../auth/middleware.js";
import { getDb } from "../db/client.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { isPublicReader, resolveNestAccess } from "../shared/access.js";
import { canUserApprove } from "../governance/stewardship-service.js";
import { resolveNodeGrant } from "../governance/grants-service.js";
import { isNestMember } from "../channels/channel-service.js";
import { tryConsume } from "../shared/rate-limit.js";
import { AppError, ForbiddenError, ValidationError } from "../shared/errors.js";
import { listPendingPublicComments, listThreads, type PendingPublicComment } from "./service.js";
import type {
  AnnotationComment,
  AnnotationThread,
  CommentOrigin,
  PublicCommentsMode,
} from "./types.js";

const MAX_PUBLIC_COMMENT_CHARS = 4_000;
const MAX_PENDING_PUBLIC_COMMENTS = 10;
const PUBLIC_COMMENT_DAILY_LIMIT = { max: 20, windowMs: 24 * 60 * 60 * 1000 };

export function isValidPublicCommentsMode(value: unknown): value is PublicCommentsMode {
  return value === "off" || value === "moderated";
}

export async function getNestPublicComments(nestId: string): Promise<PublicCommentsMode> {
  const row = (await getDb().get("SELECT public_comments FROM nests WHERE id = ?", [nestId])) as
    | { public_comments?: string | null }
    | undefined;
  return isValidPublicCommentsMode(row?.public_comments) ? row!.public_comments : "off";
}

export async function setNestPublicComments(nestId: string, mode: PublicCommentsMode): Promise<void> {
  await getDb().run("UPDATE nests SET public_comments = ? WHERE id = ?", [mode, nestId]);
}

/**
 * True when the caller reaches this document only through the nest's
 * visibility. A share on the document is standing of its own, so a grantee
 * comments as a member does, though `isPublicReader` counts them (PO-1347).
 */
export async function isCommentGuest(nestId: string, nodeId: string, userId: string): Promise<boolean> {
  return (await isPublicReader(nestId, userId)) && (await resolveNodeGrant(nestId, userId, nodeId)) === null;
}

/**
 * Whether the caller may post (or, with `editing`, rewrite) a comment on this
 * document, and the `origin` it is stored with. Throws when not.
 */
export async function checkCommentWriteGate(
  c: Context<AuthEnv>,
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
  body: string,
  opts: { editing?: boolean } = {},
): Promise<CommentOrigin> {
  if (!(await isCommentGuest(nestId, nodeId, userId))) {
    return "member";
  }

  // Anonymous callers can never post comments ("logged in, under stewardship").
  if (!userId || userId === ANON_USER_ID) {
    throw new ForbiddenError("Sign in to comment on this page.");
  }
  // A person in a browser session only: no API keys, no OAuth apps.
  if (isAgentCaller(c)) {
    throw new ForbiddenError("Reader comments are posted from the web app. Sign in from the browser instead.");
  }
  if ((await getNestPublicComments(nestId)) === "off") {
    throw new ForbiddenError("Reader comments are not enabled on this nest.");
  }
  if (body.trim().length > MAX_PUBLIC_COMMENT_CHARS) {
    throw new ValidationError(
      `Comments must be ${MAX_PUBLIC_COMMENT_CHARS.toLocaleString("en-US")} characters or fewer.`,
    );
  }

  // Before the daily limit, so a refusal here does not spend one of the day's.
  if (!opts.editing) {
    const row = (await getDb().get(
      `SELECT COUNT(*) AS c FROM annotation_comments c
         JOIN annotation_threads t ON t.id = c.thread_id
        WHERE t.nest_id = ? AND LOWER(c.author) = ? AND c.moderation_status = 'pending' AND c.deleted_at IS NULL`,
      [nestId, userEmail.toLowerCase()],
    )) as { c: number | string } | undefined;
    if (Number(row?.c ?? 0) >= MAX_PENDING_PUBLIC_COMMENTS) {
      throw new AppError(
        429,
        `You already have ${MAX_PENDING_PUBLIC_COMMENTS} comments awaiting steward review in this nest.`,
      );
    }
  }
  if (!tryConsume(`public-comment:${nestId}:${userId}`, PUBLIC_COMMENT_DAILY_LIMIT)) {
    throw new AppError(429, "You have reached the daily comment limit for this nest. Try again later.");
  }

  return "public_reader";
}

/**
 * True when this caller may moderate public-reader comments on this node
 * (nest owner/admin, server admin, or steward allowed to approve the node).
 */
export async function canModerateCommentsOnNode(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
): Promise<boolean> {
  if (!userId || userId === ANON_USER_ID) return false;
  const access = await resolveNestAccess(nestId, userId);
  if (access.isPublicReader || access.permission === "none") return false;
  if (access.permission === "owner" || access.permission === "admin") return true;
  if (!userEmail) return false;
  // requestedBy "": a reader wrote the comment, so having written the document's
  // latest version (separation of duties) must not stop a steward here.
  return (await canUserApprove(nestId, nodeId, userEmail, { requestedBy: "" })).allowed;
}

/** The pending reader comments this caller may decide, across nests. */
export async function pendingCommentsFor(
  userId: string,
  userEmail: string,
): Promise<PendingPublicComment[]> {
  const verdicts = new Map<string, boolean>();
  const out: PendingPublicComment[] = [];
  // ponytail: one approval check per document with something pending; batch per nest if queues grow long.
  for (const item of await listPendingPublicComments()) {
    const key = `${item.nestId}\u0000${item.nodeId}`;
    if (!verdicts.has(key)) {
      verdicts.set(key, await canModerateCommentsOnNode(item.nestId, item.nodeId, userId, userEmail));
    }
    if (verdicts.get(key)) out.push(item);
  }
  return out;
}

/**
 * Display label for a public reader view — never leak raw email addresses.
 */
function maskEmailToLabel(email: string, nameMap: Map<string, string>): string {
  const displayName = nameMap.get((email || "").toLowerCase());
  return displayName && !displayName.includes("@") ? displayName : "Reader";
}

async function loadDisplayNames(emails: Iterable<string>): Promise<Map<string, string>> {
  const list = [...new Set([...emails].map((e) => (e || "").toLowerCase()).filter(Boolean))];
  const map = new Map<string, string>();
  if (list.length === 0) return map;
  const placeholders = list.map(() => "?").join(",");
  const rows = (await getDb().all(
    `SELECT LOWER(email) AS email, name FROM users WHERE LOWER(email) IN (${placeholders})`,
    list,
  )) as Array<{ email: string; name: string | null }>;
  for (const r of rows) {
    if (r.name && r.name.trim()) map.set(r.email, r.name.trim());
  }
  return map;
}

/**
 * Apply the RFC visibility matrix and email masking before returning threads.
 */
async function filterAndMaskThreadsForCaller(
  threads: AnnotationThread[],
  opts: {
    viewerEmail: string;
    isPublicReader: boolean;
    isModerator: boolean;
  },
): Promise<AnnotationThread[]> {
  const me = (opts.viewerEmail || "").toLowerCase();
  const canSeePending = (author: string) =>
    opts.isModerator || (!!me && author.toLowerCase() === me);

  const visibleThreads = threads
    // The team's own discussion is not published by turning reader comments on:
    // a public reader gets threads readers opened (with their replies) and their own.
    .filter((t) => !opts.isPublicReader || t.origin === "public_reader" || (!!me && t.createdBy.toLowerCase() === me))
    .filter((t) => {
      const status = t.moderationStatus ?? "approved";
      if (status === "approved") return true;
      if (status === "pending") return canSeePending(t.createdBy);
      return opts.isModerator; // rejected
    })
    .map((t) => {
      const visibleComments = t.comments.filter((c) => {
        const status = c.moderationStatus ?? "approved";
        if (status === "approved") return true;
        if (status === "pending") return canSeePending(c.author);
        return opts.isModerator;
      });
      return { ...t, comments: visibleComments };
    })
    .filter((t) => t.comments.length > 0);

  if (!opts.isPublicReader) return visibleThreads;

  // Mask raw emails for public readers so roster/reader emails are never exposed.
  const emails = new Set<string>();
  for (const t of visibleThreads) {
    emails.add(t.createdBy);
    if (t.resolvedBy) emails.add(t.resolvedBy);
    for (const c of t.comments) emails.add(c.author);
  }
  const names = await loadDisplayNames(emails);
  const mask = (email: string): string => maskEmailToLabel(email, names);

  return visibleThreads.map((t) => ({
    ...t,
    createdBy: mask(t.createdBy),
    resolvedBy: t.resolvedBy ? mask(t.resolvedBy) : null,
    comments: t.comments.map((c: AnnotationComment) => ({
      ...c,
      author: mask(c.author),
    })),
  }));
}

/**
 * A document's threads as this caller may see them. Every answer that carries
 * threads (REST reads and writes, MCP) goes through here, never `listThreads`.
 */
export async function threadsForCaller(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
): Promise<AnnotationThread[]> {
  // Which view an app comment came through: for people added to the nest.
  const viaView = !!userId && (await isNestMember(nestId, userId));
  const [threads, guest] = await Promise.all([
    listThreads(nestId, nodeId, { viaView }),
    isCommentGuest(nestId, nodeId, userId),
  ]);
  const held = threads.some((t) => [t, ...t.comments].some((x) => (x.moderationStatus ?? "approved") !== "approved"));
  if (!guest && !held) return threads;
  return filterAndMaskThreadsForCaller(threads, {
    viewerEmail: userId && userId !== ANON_USER_ID ? userEmail : "",
    isPublicReader: guest,
    isModerator: !guest && (await canModerateCommentsOnNode(nestId, nodeId, userId, userEmail)),
  });
}
