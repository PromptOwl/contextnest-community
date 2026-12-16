/**
 * Open a [[link]] in place (PO-1855): what one linked node looks like to the
 * person (or agent) reading the document that links it.
 *
 * One answer for the document page's embed (GET …/nodes/:id/embed) and for
 * `context_get { include_links: true }`:
 *  - only a node the caller may read (canReadNode, the views' check); every
 *    other link, and a link to nothing, is counted in `hidden_count` and
 *    never named — "1 item you can't open";
 *  - the version: the caller's own draft when the head is theirs, else the
 *    published version when someone else's draft is on top (or the caller
 *    reads published only), else the working copy;
 *  - one level: a linked node's own links are not followed.
 */
import { buildWikiTitleIndex, extractWikiLinks, resolveWikiTarget, type ContextNode } from "@promptowl/contextnest-engine";
import { engineCache } from "./engine.js";
import { ensureNodeIndex, readIndexedNodes } from "./node-index.js";
import { approvedBodyOrNull } from "./readable-body.js";
import { taskFieldsOf } from "./task-fields.js";
import * as versions from "../governance/version-service.js";
import * as stewardship from "../governance/stewardship-service.js";
import { canReadNode } from "../governance/access-guard.js";
import { ownsWorkingDraft } from "../governance/org-contribution.js";
import { getPendingReview } from "../governance/review-service.js";
import { isPublicReader } from "../shared/access.js";
import { approvedOnlyForSurfaceEdit } from "../surfaces/draft-visibility.js";
import { displayNames } from "../channels/message-meta.js";
import { assertSafeNodeId } from "../shared/node-id.js";

export interface EmbedCaller {
  userId: string;
  userEmail: string;
  /** "read" for a read-only key: never offered edits. */
  capability?: "read" | "write";
}

export interface LinkedNode {
  id: string;
  title: string;
  type: string;
  /** The served version's status: published, draft, pending_review … */
  status: string;
  version: number;
  /** The published version, when the body served is someone's draft or older. */
  published_version: number | null;
  /** The body served (see the version rule above). */
  body: string;
  /** "own": the caller's own unpublished draft is what is served. */
  draft: "own" | null;
  tags: string[];
  assignee?: string;
  assignee_name?: string;
  due?: string;
  completed_at?: string;
  can_edit: boolean;
}

/** The node behind one link target, or null when there is none. */
async function readTarget(nestId: string, id: string): Promise<ContextNode | null> {
  try {
    assertSafeNodeId(id);
  } catch {
    return null;
  }
  const { storage } = await engineCache.get(nestId);
  return storage.readDocument(id).catch(() => null);
}

/** One linked node as `caller` may see it, or null when they may not. */
export async function linkedNode(nestId: string, id: string, caller: EmbedCaller): Promise<LinkedNode | null> {
  const node = await readTarget(nestId, id);
  if (!node || !(await canReadNode(nestId, node.id, caller.userId, caller.userEmail).catch(() => false))) return null;
  const [current, approved, own, publishedOnly] = await Promise.all([
    versions.getCurrentVersion(nestId, node.id),
    versions.getApprovedVersion(nestId, node.id),
    ownsWorkingDraft(nestId, node.id, caller.userEmail),
    (async () =>
      (await isPublicReader(nestId, caller.userId)) ||
      (await approvedOnlyForSurfaceEdit(nestId, node.id, caller.userId)))(),
  ]);
  const othersDraftOnTop = !own && approved != null && current > approved;
  let body = node.body || "";
  let version = current;
  let status = String(node.frontmatter.status ?? "published");
  if (publishedOnly || othersDraftOnTop) {
    const published = approved == null ? null : await approvedBodyOrNull(nestId, node.id);
    if (published === null) return null; // nothing published this reader may see
    body = published;
    version = approved!;
    status = "published";
  } else if (own && (await getPendingReview(nestId, node.id))?.version === current) {
    status = "pending_review";
  }
  const f = taskFieldsOf(node.frontmatter.metadata);
  const canEdit =
    caller.capability !== "read" &&
    !publishedOnly &&
    (await stewardship.canUserEdit(nestId, node.id, caller.userEmail).catch(() => ({ allowed: false }))).allowed;
  const name = f.assignee ? (await displayNames([f.assignee])).get(f.assignee.toLowerCase()) : undefined;
  return {
    id: node.id,
    title: String(node.frontmatter.title ?? node.id),
    type: String(node.frontmatter.type || "document"),
    status,
    version,
    published_version: approved ?? null,
    body,
    draft: own && !publishedOnly ? "own" : null,
    tags: (node.frontmatter.tags ?? []).map(String),
    ...(f.assignee ? { assignee: f.assignee, ...(name ? { assignee_name: name } : {}) } : {}),
    ...(f.due ? { due: f.due } : {}),
    ...(f.completed_at ? { completed_at: f.completed_at } : {}),
    can_edit: canEdit,
  };
}

/** Every node `body` links to that the caller may read, and how many links they can't open. */
export async function linkedNodes(
  nestId: string,
  body: string,
  caller: EmbedCaller,
): Promise<{ links: LinkedNode[]; hidden_count: number; hidden: Set<string> }> {
  const targets = extractWikiLinks(body || "");
  let index: ReturnType<typeof buildWikiTitleIndex> | null = null;
  const links: LinkedNode[] = [];
  const seen = new Set<string>();
  const hidden = new Set<string>();
  for (const target of targets) {
    let id: string | null = (await readTarget(nestId, target)) ? target : null;
    if (!id) {
      if (!index) {
        await ensureNodeIndex(nestId);
        index = buildWikiTitleIndex((await readIndexedNodes(nestId)).map((n) => ({ ...n, body: "" })));
      }
      id = resolveWikiTarget(target, index);
    }
    if (id && seen.has(id)) continue;
    const linked = id ? await linkedNode(nestId, id, caller) : null;
    if (!linked) {
      hidden.add(target);
      continue;
    }
    seen.add(linked.id);
    links.push(linked);
  }
  // `hidden` names what the caller can't open: for masking only, never served.
  return { links, hidden_count: hidden.size, hidden };
}

/** "1 item you can't open" / "2 items you can't open". */
export const cantOpenProse = (n: number) => `${n} ${n === 1 ? "item" : "items"} you can't open`;

/** The linked nodes as prose, for an agent. */
export function linkedNodesProse(r: { links: LinkedNode[]; hidden_count: number }): string {
  const parts = r.links.map((l) => {
    const facts = [
      l.type,
      l.status,
      l.assignee_name ?? l.assignee ? `assigned to ${l.assignee_name ?? l.assignee}` : null,
      l.due ? `due ${l.due}` : null,
      l.completed_at ? "done" : null,
    ].filter(Boolean);
    return `### ${l.title} (${l.id})\n${facts.join(" · ")}\n\n${l.body.trim() || "(no content)"}`;
  });
  if (r.hidden_count) parts.push(cantOpenProse(r.hidden_count));
  return parts.length ? `**Linked items:**\n\n${parts.join("\n\n")}` : "**Linked items:** none";
}
