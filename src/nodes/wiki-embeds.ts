/**
 * Open a [[link]] in place (PO-1855): what one linked node looks like to the
 * person (or agent) reading the document that links it.
 *
 * One answer for the document page's embed (GET …/nodes/:id/embed) and for
 * `context_get { include_links: true }`. What may be read, and which body, is
 * not decided here: the caller passes context_get's read (nodes/served-body.ts
 * linkedReader — getNodeForCaller, then the body context_get serves), so an
 * archived node is not there and a key or an agent never gets a draft. Every
 * link that read refuses, and a link to nothing, is counted in `hidden_count`
 * and never named — "1 item you can't open". One level: a linked node's own
 * links are not followed.
 */
import { buildWikiTitleIndex, extractWikiLinks, resolveWikiTarget, type ContextNode } from "@promptowl/contextnest-engine";
import { ensureNodeIndex, readIndexedNodes } from "./node-index.js";
import { taskFieldsOf } from "./task-fields.js";
import * as versions from "../governance/version-service.js";
import * as stewardship from "../governance/stewardship-service.js";
import { getPendingReview } from "../governance/review-service.js";
import { displayNames } from "../channels/message-meta.js";
import { cantOpenProse, linkNodeId } from "../shared/linked-lines.js";

export interface EmbedCaller {
  userEmail: string;
  /** "read" for a read-only key: never offered edits. */
  capability?: "read" | "write";
}

/** One linked node as the caller may read it: the node, the body served and
 *  its version, and whether that body is the caller's own working draft. */
export type ReadLinked = (
  id: string,
) => Promise<{ node: ContextNode; body: string; version: number | null; own: boolean } | null>;

export interface LinkedNode {
  id: string;
  title: string;
  type: string;
  /** The served version's status: published, draft, pending_review … */
  status: string;
  version: number;
  /** The published version, when there is one. */
  published_version: number | null;
  /** The body served. */
  body: string;
  /** "own": the caller's own unpublished draft is what is served. */
  draft: "own" | null;
  tags: string[];
  assignee?: string;
  assignee_name?: string;
  due?: string;
  completed_at?: string;
  can_edit: boolean;
  /** Someone else's draft is on top of the version served, so a save from here
   *  would be refused. Told only to people who may edit the node. */
  newer_draft?: true;
}

/** One linked node as `caller` may see it, or null when they may not. */
export async function linkedNode(nestId: string, id: string, caller: EmbedCaller, read: ReadLinked): Promise<LinkedNode | null> {
  const got = await read(linkNodeId(id));
  if (!got) return null;
  const { node, body, own } = got;
  const [current, approved] = await Promise.all([
    versions.getCurrentVersion(nestId, node.id),
    versions.getApprovedVersion(nestId, node.id),
  ]);
  const version = got.version ?? current;
  const status = own
    ? (await getPendingReview(nestId, node.id))?.version === version
      ? "pending_review"
      : "draft"
    : version === approved || approved == null
      ? String(node.frontmatter.status ?? "published")
      : "published";
  const f = taskFieldsOf(node.frontmatter.metadata);
  const canEdit =
    caller.capability !== "read" &&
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
    draft: own ? "own" : null,
    tags: (node.frontmatter.tags ?? []).map(String),
    ...(f.assignee ? { assignee: f.assignee, ...(name ? { assignee_name: name } : {}) } : {}),
    ...(f.due ? { due: f.due } : {}),
    ...(f.completed_at ? { completed_at: f.completed_at } : {}),
    can_edit: canEdit,
    ...(canEdit && version < current ? { newer_draft: true as const } : {}),
  };
}

/** Every node `body` links to that the caller may read, and how many links they can't open. */
export async function linkedNodes(
  nestId: string,
  body: string,
  caller: EmbedCaller,
  read: ReadLinked,
): Promise<{ links: LinkedNode[]; hidden_count: number; hidden: Set<string> }> {
  let index: ReturnType<typeof buildWikiTitleIndex> | null = null;
  const links: LinkedNode[] = [];
  const seen = new Set<string>();
  const hidden = new Set<string>();
  for (const target of new Set(extractWikiLinks(body || "").map(linkNodeId))) {
    // By id first; a link written by title resolves through the index.
    let linked = await linkedNode(nestId, target, caller, read);
    if (!linked) {
      if (!index) {
        await ensureNodeIndex(nestId);
        index = buildWikiTitleIndex((await readIndexedNodes(nestId)).map((n) => ({ ...n, body: "" })));
      }
      const id = resolveWikiTarget(target, index);
      if (id && id !== target) linked = await linkedNode(nestId, id, caller, read);
    }
    if (!linked) {
      hidden.add(target);
      continue;
    }
    if (seen.has(linked.id)) continue;
    seen.add(linked.id);
    links.push(linked);
  }
  // `hidden` names what the caller can't open: for masking only, never served.
  return { links, hidden_count: hidden.size, hidden };
}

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
