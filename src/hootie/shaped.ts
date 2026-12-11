/**
 * "What shaped this answer" (PO-1657): the governed layer under one Hootie
 * answer, built from the turn record (TurnContext: the instruction layers it
 * was framed by and the tool calls that ran) and the documents it cited.
 *
 * Nothing here reads anything new for the model, and nothing names what the
 * asker can't read: layers are the ones resolved for them; skills are the
 * ones their turn read; sources are what the answer cited out of their own
 * reads. The only lookups are each cited document's approved version and its
 * approver, on documents they already read, and both follow the version
 * history's own rule (`versionHistoryScope`, PO-1465): someone who reads the
 * nest only through its visibility is told no reviewer's name, and nothing
 * of a draft they were not given (PO-1701).
 */
import { getDb } from "../db/client.js";
import { getApprovedVersion, getCurrentVersion } from "../governance/version-service.js";
import { versionHistoryScope } from "../governance/access-guard.js";
import type { ShapedCard } from "./cards.js";
import { presentToolUse } from "./present.js";
import { nestNodeKey, type TurnContext } from "./turn.js";

export const PERMISSION_NOTE = "Answered only from what you can read.";

interface CitedNode {
  id: string;
  title: string;
  /** The node's kind as the turn read it (a `skill` it cited is a skill it followed). */
  type?: string;
  nest_id?: string;
  nest_name?: string;
}

async function approval(nestId: string, nodeId: string): Promise<{ version: number | null; current: number; by: string | null }> {
  const [version, current] = await Promise.all([getApprovedVersion(nestId, nodeId).catch(() => null), getCurrentVersion(nestId, nodeId).catch(() => 0)]);
  if (version == null) return { version: null, current, by: null };
  const row = (await getDb().get(
    `SELECT COALESCE(NULLIF(u.name, ''), a.approved_by) AS who
       FROM approved_versions a LEFT JOIN users u ON LOWER(u.email) = LOWER(a.approved_by)
      WHERE a.nest_id = ? AND a.node_id = ?`,
    [nestId, nodeId],
  )) as { who: string | null } | undefined;
  // A server identity (an auto-publish, a heal) is not a person who approved.
  const who = row?.who && !row.who.startsWith("system:") ? row.who : null;
  return { version, current, by: who };
}

export async function shapedCard(params: {
  turn: TurnContext;
  cited: CitedNode[];
  /** The nest a nest's Hootie asks about (null on Home). */
  nestId: string | null;
  nestName?: string | null;
  /** The open document, read with its draft (routes.ts include_drafts). */
  anchorId?: string | null;
  /** A nest id → its name, as the asker's scope knows it (Home). */
  nestNameOf?: (nestId: string) => string | null;
}): Promise<ShapedCard> {
  const { turn, cited, nestId, anchorId } = params;
  const nameOf = (id: string) => (id === nestId ? params.nestName ?? null : params.nestNameOf?.(id) ?? null);

  const layers: ShapedCard["layers"] = turn.layers.map((l) => ({
    layer: l.layer,
    title: l.title,
    version: l.version,
    nest_id: l.nest_id,
    node_id: l.node_id,
    opens: l.layer === "organization" ? "settings" : l.layer === "person" ? "account" : "node",
  }));

  // The skills this turn read (use_skill names one the list op handed over).
  const skills: ShapedCard["skills"] = [];
  for (const c of turn.calls) {
    if (c.tool !== "use_skill") continue;
    const i = (c.input ?? {}) as { nest?: unknown; id?: unknown };
    const id = typeof i.id === "string" ? i.id : null;
    const nest = [...turn.allowNestNodes.keys()].map((k) => k.split("\u0000")).find(([, n]) => n === id)?.[0];
    if (!id || !nest || skills.some((s) => s.node_id === id && s.nest_id === nest)) continue;
    skills.push({ nest_id: nest, nest_name: nameOf(nest), node_id: id, title: turn.allowNestNodes.get(nestNodeKey(nest, id)) ?? id, version: (await approval(nest, id)).version });
  }

  // A skill the answer cites is one it followed, even when retrieval handed
  // it over and the model never needed use_skill (FIX-1657: with the real
  // model that is the usual path). It is named once, as the skill.
  for (const n of cited) {
    if (n.type !== "skill") continue;
    const nest = n.nest_id ?? nestId ?? "";
    if (!nest || skills.some((s) => s.node_id === n.id && s.nest_id === nest)) continue;
    skills.push({ nest_id: nest, nest_name: n.nest_name ?? nameOf(nest), node_id: n.id, title: n.title, version: (await approval(nest, n.id)).version });
  }
  const isSkill = (n: CitedNode) => skills.some((s) => s.node_id === n.id && s.nest_id === (n.nest_id ?? nestId ?? ""));

  const sources: ShapedCard["sources"] = await Promise.all(
    cited.filter((n) => !isSkill(n)).map(async (n) => {
      const nest = n.nest_id ?? nestId ?? "";
      const a = await approval(nest, n.id);
      const scope = await versionHistoryScope(nest, n.id, turn.caller.userId, turn.caller.email, { liveVersion: a.current || null });
      // What was read: the approved text, unless this is the open document
      // with a newer draft (or there is no approved version at all) AND the
      // asker is someone a draft is handed to: not limited to approved
      // versions, or it is their own draft.
      const draft = (a.version == null || (n.id === anchorId && a.current > a.version)) && (!scope.approvedOnly || scope.ownDraftVersion != null);
      return {
        nest_id: nest,
        nest_name: n.nest_name ?? nameOf(nest),
        node_id: n.id,
        title: n.title,
        version: draft ? a.current || null : a.version,
        status: draft ? ("draft" as const) : ("published" as const),
        approved_by: draft || !scope.identities ? null : a.by,
      };
    }),
  );

  const tools = [...new Set(turn.calls.map((c) => presentToolUse(c.tool, c.input)))];
  return { kind: "shaped", layers, skills, sources, tools, note: PERMISSION_NOTE };
}
