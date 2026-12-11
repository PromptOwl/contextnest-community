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
import { getApprovedVersion, getCurrentVersion, getVersions, setApprovedVersion } from "../governance/version-service.js";
import { approve } from "../governance/review-service.js";
import { isServerAdminUserId } from "../shared/access.js";
import { ValidationError } from "../shared/errors.js";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import yaml from "js-yaml";
import { bundledSeedsDir } from "../surfaces/services/seed-service.js";

/** The link in Settings → Hootie says the same words (W-6). */
export const SYSTEM_NEST_NAME = "Hootie's prompts and tools";
export const SYSTEM_FOLDERS = ["instructions", "prompts", "tools", "agents", "skills", "cards"] as const;

/**
 * The first-run seed: `seeds/_hootie-system/<folder>/<name>.md` in the repo, keyed
 * by node id (`nodes/<folder>/<name>`). A default, never the source once the
 * nest exists: code reads the approved document and falls back to the seed
 * only when there is none. A seed's frontmatter (anything but its title)
 * travels into the nest as a ```yaml block at the top of the body, so an
 * admin edits it like the rest.
 */
export const SEEDS: Record<string, { title: string; content: string }> = loadSeeds();

function loadSeeds(): Record<string, { title: string; content: string }> {
  const out: Record<string, { title: string; content: string }> = {};
  const seeds = bundledSeedsDir();
  const root = seeds ? join(seeds, "_hootie-system") : null;
  for (const folder of SYSTEM_FOLDERS) {
    const dir = root ? join(root, folder) : null;
    if (!dir || !existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
      const name = file.slice(0, -3);
      const { meta, body } = parseDoc(readFileSync(join(dir, file), "utf8"));
      const h1 = /^# (.+)\n+/.exec(body);
      const { title, ...rest } = meta as { title?: unknown };
      const text = (h1 ? body.slice(h1[0].length) : body).trim();
      out[`nodes/${folder}/${name}`] = {
        title: typeof title === "string" ? title : h1 ? h1[1].trim() : name,
        content: Object.keys(rest).length ? `\`\`\`yaml\n${yaml.dump(rest).trim()}\n\`\`\`\n\n${text}` : text,
      };
    }
  }
  return out;
}

/** A Hootie document: its settings (frontmatter, or a leading ```yaml
 *  block) and its text. */
export interface SystemDoc {
  meta: Record<string, unknown>;
  body: string;
}

export function parseDoc(text: string): SystemDoc {
  const m = /^(?:---\n([\s\S]*?)\n---|```ya?ml\n([\s\S]*?)\n```)\n?([\s\S]*)$/.exec(text.trimStart());
  if (!m) return { meta: {}, body: text.trim() };
  try {
    return { meta: (yaml.load(m[1] ?? m[2]) as Record<string, unknown>) ?? {}, body: m[3].trim() };
  } catch {
    return { meta: {}, body: text.trim() };
  }
}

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
  docs.clear();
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
  for (const [id, doc] of Object.entries(SEEDS)) {
    await publishAs(nestId, id, doc.title, doc.content, email, "Seeded on first run").catch((err) => console.error("[hootie] seed failed", id, err?.stack ?? err));
  }
}

/**
 * Write a document's new version and make it live: ONE version per call
 * (rollup 6 walk-through W-1). The write publishes directly — submitting and
 * then approving would seal the draft and publish the next number, two
 * versions for one save. `email` writes it; `approvedBy` (default: the same
 * person) is pinned as who made it live.
 */
export async function publishAs(nestId: string, nodeId: string, title: string, content: string, email: string, note: string, approvedBy: string = email): Promise<number> {
  const { updateNode } = await import("../nodes/service.js");
  if ((await getCurrentVersion(nestId, nodeId)) > 0) {
    await updateNode(nestId, nodeId, { title, content, changeNote: note }, email, { publishReason: note });
  } else {
    await createNode(nestId, { id: nodeId, title, content, type: "document" }, email, { creatorReviews: false, publishReason: note });
  }
  const version = await getCurrentVersion(nestId, nodeId);
  if (approvedBy.toLowerCase() !== email.toLowerCase()) await setApprovedVersion(nestId, nodeId, version, approvedBy);
  return version;
}

/**
 * Save a draft of a document: always the version after the published one,
 * however many times it is saved, so the draft an admin publishes keeps its
 * number (W-1). A draft already waiting is replaced, not stacked; one under
 * someone's open review (made from the nest's own document page) is revised
 * through that review instead.
 */
export async function writeDraft(nestId: string, nodeId: string, title: string, content: string, email: string, note: string): Promise<number> {
  if (!(await pendingReview(nestId, nodeId)) && (await hasDraft(nestId, nodeId))) {
    const { discardDraft } = await import("../nodes/service.js");
    await discardDraft(nestId, nodeId, email);
  }
  return writeVersion(nestId, nodeId, title, content, email, note);
}

/**
 * Make the waiting draft live, approved by `approvedBy`, as the number it
 * was saved under (W-1: "Publish" on draft v2 makes v2 live). A draft under
 * an open review is approved through it (a server admin's override).
 */
export async function publishDraft(nestId: string, nodeId: string, approvedBy: string, note: string, baseUrl?: string): Promise<void> {
  if (await pendingReview(nestId, nodeId)) {
    await approve({ nestId, nodeId, approvedBy, override: true, note, baseUrl });
    return;
  }
  const { discardDraft } = await import("../nodes/service.js");
  const draft = await (await engineCache.get(nestId)).storage.readDocument(nodeId);
  const author = (await getVersions(nestId, nodeId))[0]?.editedBy || approvedBy;
  await discardDraft(nestId, nodeId, author);
  await publishAs(nestId, nodeId, String(draft.frontmatter.title || nodeId), draft.body ?? "", author, note, approvedBy);
}

/** Saved and not live: the newest version is past the approved one. */
async function hasDraft(nestId: string, nodeId: string): Promise<boolean> {
  const current = await getCurrentVersion(nestId, nodeId);
  if (current <= 0) return false;
  const approved = await getApprovedVersion(nestId, nodeId);
  return approved == null || current > approved;
}

/** Write a new working version: always a draft, whatever the nest's posture.
 *  With self-approve on, an admin's edit would otherwise publish itself, and
 *  "Save draft" would change live answers (PO-1675). */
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
export async function systemPrompt(nodeId: string): Promise<{ text: string; version: number | null }> {
  const { text, version } = await rawDoc(nodeId);
  const doc = parseDoc(text);
  docs.set(nodeId, doc);
  return { text: doc.body, version };
}

/** The last-read version of every document a turn asked for (refreshSystemDocs). */
const docs = new Map<string, SystemDoc>();

const nodeIdOf = (rel: string) => (rel.startsWith("nodes/") ? rel : `nodes/${rel}`);

/**
 * THE way to read a Hootie document: its approved version in the system
 * nest, else the seed. `rel` is its path ("cards/briefing" or
 * "nodes/cards/briefing").
 */
export async function systemDoc(rel: string): Promise<SystemDoc | null> {
  const { text, version } = await rawDoc(nodeIdOf(rel));
  if (!text && version == null) return null;
  await systemPrompt(nodeIdOf(rel));
  return docs.get(nodeIdOf(rel))!;
}

/**
 * The same, synchronously, for code that renders mid-turn: the version read
 * by the last `refreshSystemDocs()` (each turn calls it first), else the seed.
 */
export function systemDocNow(rel: string): SystemDoc {
  const id = nodeIdOf(rel);
  return docs.get(id) ?? parseDoc(SEEDS[id]?.content ?? "");
}

/**
 * Read every Hootie document: one query for the approved versions, and a
 * rebuild only for a version not read before. What is served afterwards is
 * exactly the approved documents plus the seeds: a document deleted from the
 * nest is gone from the next turn (its seed, if it had one, is back).
 */
export async function refreshSystemDocs(): Promise<void> {
  const nestId = await systemNestId().catch(() => null);
  const approved = nestId ? ((await getDb().all("SELECT node_id, approved_version FROM approved_versions WHERE nest_id = ?", [nestId])) as Array<{ node_id: string; approved_version: number }>) : [];
  const live = new Map(approved.map((r) => [r.node_id, r.approved_version]));
  const ids = new Set([...Object.keys(SEEDS), ...live.keys()]);
  for (const id of [...docs.keys()]) if (!ids.has(id)) docs.delete(id);
  await Promise.all(
    [...ids].map(async (id) => {
      const v = live.get(id);
      const hit = nestId ? prompts.get(`${nestId}:${id}`) : undefined;
      if (v == null) docs.set(id, parseDoc(SEEDS[id]?.content ?? ""));
      else if (hit?.version === v) docs.set(id, parseDoc(hit.text));
      else await systemPrompt(id);
    }),
  );
}

async function rawDoc(nodeId: string): Promise<{ text: string; version: number | null }> {
  const seedText = SEEDS[nodeId]?.content ?? "";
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

/**
 * Every live document in one folder of the system nest — the seed's, and any
 * an admin added and got approved — as this turn's refreshSystemDocs() read
 * them (read now if nothing was read yet). A document whose settings say
 * `disabled: true` is left out: that is how an admin retires a seed (approve
 * a version of it that says so), since deleting it brings the seed back.
 */
export async function systemFolder(folder: (typeof SYSTEM_FOLDERS)[number]): Promise<Array<{ id: string; title: string } & SystemDoc>> {
  if (docs.size === 0) await refreshSystemDocs();
  const prefix = `nodes/${folder}/`;
  return [...docs.entries()]
    .filter(([id, d]) => id.startsWith(prefix) && d.meta.disabled !== true)
    .sort(([a], [b]) => a.localeCompare(b))
    // The title: a ```yaml `title`, else the seed's, else the file name.
    .map(([id, d]) => ({ id, title: typeof d.meta.title === "string" ? d.meta.title : (SEEDS[id]?.title ?? id.slice(prefix.length)), ...d }));
}
