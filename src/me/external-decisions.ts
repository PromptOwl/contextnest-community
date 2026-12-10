/**
 * External edits waiting on the caller (PO-1628, One nest shape story 4): the
 * `external` section of My Work, which the Home rail's "Needs your decision"
 * reads next to `items` (reviews, deletion and access requests).
 *
 * An external edit is text typed into a document's file behind the server's
 * back, staged as a suggestion until someone decides it. This lists the
 * pending ones in the nests the caller can see, kept only where the caller can
 * open the document AND may decide the edit — the same gate the approve and
 * reject routes take (`canDecideExternalEdit`). So nobody learns of an edit
 * they could not act on: not its document's title, not that it exists.
 *
 * Reuses the nest's own list (`listNestExternalEdits`, which drops edits that
 * already match the latest version). Only nests that have a staged edit at
 * all are read, found with one indexed query.
 */
import { getDb } from "../db/client.js";
import { canReadNode } from "../governance/access-guard.js";
import { canDecideExternalEdit, listNestExternalEdits } from "../governance/external-edit-service.js";

export interface ExternalDecisionItem {
  type: "external";
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  suggestion_id: string;
  /** Where the text came from: the engine's suggestion source (e.g. "external"). */
  source: string;
  /** Who ran the scan that picked it up — not who typed it. */
  detected_by: string;
  detected_at: string;
}

const MAX_ITEMS = 100;

export async function listExternalDecisions(
  userId: string,
  email: string,
  nestName: Map<string, string>,
): Promise<ExternalDecisionItem[]> {
  const nestIds = [...nestName.keys()];
  if (nestIds.length === 0 || !email) return [];
  const db = getDb();
  const withEdits = (await db.all(
    `SELECT DISTINCT nest_id FROM node_suggestions WHERE nest_id IN (${nestIds.map(() => "?").join(",")})`,
    nestIds,
  )) as Array<{ nest_id: string }>;
  const out: ExternalDecisionItem[] = [];
  for (const { nest_id: nestId } of withEdits) {
    const edits = await listNestExternalEdits(nestId).catch((err) => {
      console.error("[me/work] external edits failed", nestId, err);
      return [];
    });
    if (edits.length === 0) continue;
    const titles = new Map(
      (
        (await db.all(
          `SELECT node_id, title FROM node_index WHERE nest_id = ? AND node_id IN (${edits.map(() => "?").join(",")})`,
          [nestId, ...edits.map((e) => e.document_id)],
        )) as Array<{ node_id: string; title: string }>
      ).map((r) => [r.node_id, r.title]),
    );
    for (const e of edits) {
      if (!(await canReadNode(nestId, e.document_id, userId, email))) continue;
      if (!(await canDecideExternalEdit(nestId, e.document_id, email, "approve")).allowed) continue;
      out.push({
        type: "external",
        nest_id: nestId,
        nest_name: nestName.get(nestId) ?? nestId,
        node_id: e.document_id,
        title: titles.get(e.document_id) || e.document_id,
        suggestion_id: e.suggestion_id,
        source: String(e.source ?? "external"),
        detected_by: e.actor,
        detected_at: e.detected_at,
      });
    }
  }
  // Newest first across nests, like the review items.
  out.sort((a, b) => (a.detected_at < b.detected_at ? 1 : -1));
  return out.slice(0, MAX_ITEMS);
}
