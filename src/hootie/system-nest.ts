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
import { createNest, getNest, setStewardshipEnabled } from "../nests/service.js";
import { storedSystemNestId, SYSTEM_NEST_SETTING as SETTING } from "../nests/system-nest-guard.js";
import { getApprovedVersion, getCurrentVersion, getVersions, setApprovedVersion } from "../governance/version-service.js";
import { approve } from "../governance/review-service.js";
import { isServerAdminUserId } from "../shared/access.js";
import { ValidationError } from "../shared/errors.js";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import yaml from "js-yaml";
import { bundledSeedsDir } from "../surfaces/services/seed-service.js";
import { helperAgent, type HelperAgent } from "./helper-agent.js";

/** The link in Settings → Hootie says the same words (W-6). */
export const SYSTEM_NEST_NAME = "Hootie's prompts and tools";
const SYSTEM_FOLDERS = ["instructions", "prompts", "tools", "agents", "skills", "cards"] as const;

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
  // CRLF (a Windows checkout of the seeds, or a pasted edit) must not hide the settings.
  text = text.replace(/\r\n/g, "\n");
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
  const stored = await storedSystemNestId();
  if (stored && (await getNest(stored).catch(() => null))) known = stored;
  return known;
}

/** Tests: forget the cached id (each suite has its own database). */
export function _resetSystemNest(): void {
  known = null;
  current = null;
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
    const nest = await createNest(owner, SYSTEM_NEST_NAME, "What Hootie is told, as governed documents: instructions, prompts, tools, agents, skills and cards.", { general: false });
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
    await discardDraft(nestId, nodeId, email, { replacing: true });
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
  await discardDraft(nestId, nodeId, author, { replacing: true });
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

/** A Hootie document as a turn reads it: the approved version (`version`),
 *  else the seed (null); `text` is the whole body, settings and all. */
type LiveDoc = SystemDoc & { version: number | null; text: string };

/** A tool document (tool-docs.ts binds it). */
export interface ToolDoc {
  name: string;
  binds_to: string;
  writes: boolean;
  input_schema?: Record<string, unknown>;
  /** Fixed arguments for the bound op (mcp only), over the model's. */
  args?: Record<string, unknown>;
  description: string;
}

/** Prompt lines added when the turn has every tool in `requires`. */
export interface PromptDoc {
  requires: string[];
  lines: string[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const nodeIdOf = (rel: string) => (rel.startsWith("nodes/") ? rel : `nodes/${rel}`);

/**
 * THE way to read Hootie's documents: every one of them at once, as one
 * snapshot — the approved version in the system nest, else the seed —
 * parsed once. A turn takes one (prepare.ts) and everything in it reads
 * that: the rules, the instruction layers and their preamble, the tool
 * documents, the helpers and the prompt lines. Exactly the approved documents plus the
 * seeds: a document deleted from the nest is gone (its seed, if it had one,
 * is back); a document whose settings say `disabled: true` is left out of
 * its folder (how an admin retires a seed, since deleting it brings the seed
 * back).
 */
export class SystemSnapshot {
  readonly tools: ToolDoc[];
  readonly helpers: HelperAgent[];
  readonly prompts: PromptDoc[];

  constructor(
    /** The approved versions it was read at: a new one makes a new snapshot. */
    readonly key: string,
    readonly docs: ReadonlyMap<string, LiveDoc>,
  ) {
    this.tools = this.folder("tools").flatMap(({ meta, body }) =>
      typeof meta.name === "string" && typeof meta.binds_to === "string" && (body || meta.binds_to.startsWith("mcp:"))
        ? [{ name: meta.name, binds_to: meta.binds_to, writes: meta.writes === true, description: body, ...(meta.input_schema && typeof meta.input_schema === "object" ? { input_schema: meta.input_schema as Record<string, unknown> } : {}), ...(meta.args && typeof meta.args === "object" && !Array.isArray(meta.args) ? { args: meta.args as Record<string, unknown> } : {}) }]
        : [],
    );
    this.helpers = this.folder("agents").flatMap(({ meta, body, title }) => (body ? [helperAgent({ nestId: null, id: null, title, description: meta.description, instructions: body, tools: strings(meta.tools), steps: meta.steps })] : []));
    // A prompt without `requires` is read by name (the rules), not added here.
    this.prompts = this.folder("prompts")
      .filter(({ meta }) => strings(meta.requires).length > 0)
      .map(({ meta, body }) => ({ requires: strings(meta.requires), lines: body.split(/\r?\n/).filter((l) => l.trim()) }));
  }

  /** One document by path ("cards/briefing" or "nodes/cards/briefing"); null: there is none. */
  doc(rel: string): LiveDoc | null {
    return this.docs.get(nodeIdOf(rel)) ?? null;
  }

  /** Every live document in one folder, by id, retired ones left out. */
  folder(folder: (typeof SYSTEM_FOLDERS)[number]): Array<{ id: string; title: string } & LiveDoc> {
    const prefix = `nodes/${folder}/`;
    return [...this.docs.entries()]
      .filter(([id, d]) => id.startsWith(prefix) && d.meta.disabled !== true)
      .sort(([a], [b]) => a.localeCompare(b))
      // The title: a ```yaml `title`, else the seed's, else the file name.
      .map(([id, d]) => ({ id, title: typeof d.meta.title === "string" ? d.meta.title : (SEEDS[id]?.title ?? id.slice(prefix.length)), ...d }));
  }
}

const liveDoc = (text: string, version: number | null): LiveDoc => ({ ...parseDoc(text), version, text });
const seedDocs = (): Map<string, LiveDoc> => new Map(Object.entries(SEEDS).map(([id, s]) => [id, liveDoc(s.content, null)]));

let seedsOnly: SystemSnapshot | null = null;
/** The seeds alone: what a prompt is built from when no snapshot is given. */
export function seedSnapshot(): SystemSnapshot {
  return (seedsOnly ??= new SystemSnapshot("seed", seedDocs()));
}

/** One wording from a card document's settings:
 *  `words("cards/briefing", "why", "review", { who })`, `{name}` filled
 *  from `vars` (a missing one stays empty). */
export function words(rel: string, group: string, key: string, vars: Record<string, string | number | null | undefined> = {}): string {
  // The last snapshot a turn read (systemSnapshot), else the seeds.
  const g = (current?.snap ?? seedSnapshot()).doc(rel)?.meta[group] as Record<string, unknown> | undefined;
  return String(g?.[key] ?? "").replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

let current: { nestId: string | null; snap: SystemSnapshot } | null = null;

/**
 * This turn's snapshot: one query for the system nest's approved versions;
 * the last snapshot again when none changed (nothing re-read, nothing
 * re-parsed), else a new one that rebuilds only the versions it hasn't read.
 */
export async function systemSnapshot(): Promise<SystemSnapshot> {
  const nestId = await systemNestId().catch(() => null);
  const approved = nestId ? ((await getDb().all("SELECT node_id, approved_version FROM approved_versions WHERE nest_id = ?", [nestId])) as Array<{ node_id: string; approved_version: number }>) : [];
  const live = new Map(approved.map((r) => [r.node_id, r.approved_version]));
  const key = `${nestId ?? "seed"}|${[...live].map(([id, v]) => `${id}@${v}`).sort().join(",")}`;
  if (current?.snap.key === key) return current.snap;
  const before = current?.nestId === nestId ? current.snap.docs : new Map<string, LiveDoc>();
  const docs = seedDocs();
  let whole = true;
  await Promise.all(
    [...live].map(async ([id, v]) => {
      const had = before.get(id);
      if (had?.version === v) return void docs.set(id, had);
      const text = await textAt(nestId!, id, v);
      // A version that won't rebuild: the seed for now, and asked again next turn.
      if (text == null) whole = false;
      else docs.set(id, liveDoc(text, v));
    }),
  );
  const snap = new SystemSnapshot(key, docs);
  if (whole) current = { nestId, snap };
  return snap;
}
