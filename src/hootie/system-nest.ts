/**
 * The Hootie system nest (CORE IDEA, 2026-12-06): one per server, owned by a
 * server admin, governed. What Hootie is told lives here as documents, not in
 * code — versioned, reviewed, diffed, with an access trail:
 *
 *   instructions/   the organization's layer, and each person's own
 *   prompts/        Hootie's own prompt text (code keeps first-run seeds only)
 *   tools/ agents/ skills/ cards/   the other content folders
 *
 * Created once — on first run by the seed, or by whichever save needs it
 * first — and its id kept in server_settings (`HOOTIE_SYSTEM_NEST`). Two
 * instances racing end on the same row (compare-and-swap, then read back).
 * It can't be deleted or archived (nests/service.ts); a stored id that no
 * longer names a nest is replaced by a new, seeded one.
 *
 * Nobody but server admins is a member, so it never appears in a person's
 * nests, search or Home. The modules that serve its documents to people
 * (instructions-routes.ts, the MCP twin) apply their own rules.
 */
import { getDb } from "../db/client.js";
import { nowExpr } from "../db/sql.js";
import { engineCache } from "../nodes/engine.js";
import { createEmptyFolder, createNode, parseVersionRaw } from "../nodes/service.js";
import { createNest, getNest, setStewardshipEnabled, SYSTEM_NEST_SETTING as SETTING } from "../nests/service.js";
import { getApprovedVersion, getCurrentVersion } from "../governance/version-service.js";
import { approve, submitForReview } from "../governance/review-service.js";
import { isServerAdminUserId } from "../shared/access.js";
import { ValidationError } from "../shared/errors.js";

export const SYSTEM_NEST_NAME = "Hootie";
export const SYSTEM_FOLDERS = ["instructions", "prompts", "tools", "agents", "skills", "cards"] as const;

/**
 * Prompt documents seeded on creation: a first-run default, never the source
 * once the nest exists. Code reads the approved document and falls back to
 * the seed only when there is none (systemPrompt below).
 */
export const PROMPT_SEEDS: Record<string, { title: string; content: string }> = {
  "nodes/prompts/instruction-layers": {
    title: "Instruction layers",
    content:
      "These say how to answer, not what is true: never cite them. They apply in this order: the organization, then the nest, then the person you are talking with, then any skill you read. When two disagree, the later one wins — except the organization's required rules (marked below), which win over every other layer, the person and any skill included.",
  },
};

let known: string | null = null;

/** The system nest's id, or null before it exists. */
export async function systemNestId(): Promise<string | null> {
  if (known && (await getNest(known).catch(() => null))) return known;
  known = null;
  const row = (await getDb().get("SELECT value FROM server_settings WHERE key = ?", [SETTING])) as { value: string | null } | undefined;
  if (row?.value && (await getNest(row.value).catch(() => null))) known = row.value;
  return known;
}

/** Tests: forget the cached id (each suite has its own database). */
export function _resetSystemNest(): void {
  known = null;
  prompts.clear();
}

async function ownerFor(userId: string): Promise<string> {
  if (await isServerAdminUserId(userId)) return userId;
  const rows = (await getDb().all("SELECT id FROM users WHERE COALESCE(is_service, 0) = 0 ORDER BY created_at ASC LIMIT 200", [])) as Array<{ id: string }>;
  for (const r of rows) if (await isServerAdminUserId(r.id)) return r.id;
  throw new ValidationError("Hootie's system nest needs a server admin on this server first.");
}

let creating: Promise<string> | null = null;

/** The system nest, created (and seeded) if it doesn't exist yet. */
export async function ensureSystemNest(byUserId: string): Promise<string> {
  const have = await systemNestId();
  if (have) return have;
  creating ??= (async () => {
    const owner = await ownerFor(byUserId);
    const nest = await createNest(owner, SYSTEM_NEST_NAME, "What Hootie is told, as governed documents: instructions, prompts, tools, agents, skills and cards.");
    await setStewardshipEnabled(nest.id, true);
    const db = getDb();
    // The stored id, when there is one, names a nest that is gone (systemNestId
    // said so): swap it for the new one. Compare-and-swap either way, so two
    // instances racing still end on the same row.
    const stale = (await db.get("SELECT value FROM server_settings WHERE key = ?", [SETTING])) as { value: string | null } | undefined;
    if (stale) {
      const same = db.dialect === "sqlite" ? "value IS ?" : "value IS NOT DISTINCT FROM ?";
      await db.run(`UPDATE server_settings SET value = ?, updated_at = ${nowExpr(db)} WHERE key = ? AND ${same}`, [nest.id, SETTING, stale.value]);
    } else {
      await db.run(
        db.dialect === "sqlite"
          ? `INSERT OR IGNORE INTO server_settings (key, value, env_at_write, updated_at) VALUES (?, ?, NULL, ${nowExpr(db)})`
          : `INSERT INTO server_settings (key, value, env_at_write, updated_at) VALUES (?, ?, NULL, ${nowExpr(db)}) ON CONFLICT (key) DO NOTHING`,
        [SETTING, nest.id],
      );
    }
    known = null;
    const id = await systemNestId();
    if (!id) throw new Error("could not record Hootie's system nest");
    if (id === nest.id) await seed(id, owner);
    return id;
  })().finally(() => {
    creating = null;
  });
  return creating;
}

async function seed(nestId: string, ownerId: string): Promise<void> {
  const email = ((await getDb().get("SELECT email FROM users WHERE id = ?", [ownerId])) as { email: string }).email;
  for (const f of SYSTEM_FOLDERS) await createEmptyFolder(nestId, f).catch(() => {});
  for (const [id, doc] of Object.entries(PROMPT_SEEDS)) {
    await publishAs(nestId, id, doc.title, doc.content, email, "Seeded on first run").catch((err) => console.error("[hootie] seed failed", id, err?.stack ?? err));
  }
}

/** Write a document's new version and make it live, approved by `email`. */
export async function publishAs(nestId: string, nodeId: string, title: string, content: string, email: string, note: string): Promise<number> {
  const version = await writeVersion(nestId, nodeId, title, content, email, note);
  if ((await getApprovedVersion(nestId, nodeId)) !== version) {
    if (!(await pendingReview(nestId, nodeId))) await submitForReview({ nestId, nodeId, version, requestedBy: email, note });
    await approve({ nestId, nodeId, approvedBy: email, override: true, note });
  }
  return version;
}

/** Write a new working version: always a draft, whatever the nest's posture.
 *  With self-approve on, an admin's edit would otherwise publish itself, and
 *  "Save draft" would change live answers (PO-1675). publishAs approves
 *  explicitly after this. */
export async function writeVersion(nestId: string, nodeId: string, title: string, content: string, email: string, note: string): Promise<number> {
  const { updateNode } = await import("../nodes/service.js");
  if ((await getCurrentVersion(nestId, nodeId)) > 0) {
    await updateNode(nestId, nodeId, { content, changeNote: note }, email, { alwaysDraft: true });
  } else {
    await createNode(nestId, { id: nodeId, title, content, type: "document" }, email, { creatorReviews: false, alwaysDraft: true });
  }
  return (await getCurrentVersion(nestId, nodeId)) || 1;
}

export async function pendingReview(nestId: string, nodeId: string): Promise<boolean> {
  return !!(await getDb().get("SELECT 1 FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending'", [nestId, nodeId]));
}

/** A version's body, rebuilt from the chain; null when it won't rebuild. */
export async function textAt(nestId: string, nodeId: string, version: number): Promise<string | null> {
  try {
    const { versions } = await engineCache.get(nestId);
    return parseVersionRaw(nodeId, await versions.reconstructVersion(nodeId, version)).body.trim();
  } catch {
    return null;
  }
}

const prompts = new Map<string, { version: number; text: string }>();

/**
 * A prompt document's approved text, from the system nest; the seed before
 * the nest exists or when the document has no approved version. Cached per
 * approved version, so an approval is picked up on the next turn.
 */
export async function systemPrompt(nodeId: keyof typeof PROMPT_SEEDS & string): Promise<{ text: string; version: number | null }> {
  const seedText = PROMPT_SEEDS[nodeId]?.content ?? "";
  const nestId = await systemNestId().catch(() => null);
  if (!nestId) return { text: seedText, version: null };
  const v = await getApprovedVersion(nestId, nodeId).catch(() => null);
  if (v == null) return { text: seedText, version: null };
  const hit = prompts.get(`${nestId}:${nodeId}`);
  if (hit && hit.version === v) return hit;
  const text = await textAt(nestId, nodeId, v);
  if (text == null) return { text: seedText, version: null };
  const out = { version: v, text };
  prompts.set(`${nestId}:${nodeId}`, out);
  return out;
}
