/**
 * Server admins manage templates (PO-1620).
 *
 * Templates are seeds (src/surfaces/core/seed-manifest.ts): the bundled ones
 * shipped with the server ("Built-in") and the ones in governed library nests
 * listed in the Surfaces setting `seed_library_nests` ("Your organization").
 * This module is the admin's view of them and the three things an admin does:
 *
 *  - list every library and its templates, with version, status and what each gives;
 *  - add or remove a library nest (it must exist and have review on);
 *  - retire a template, or bring it back: a `retired: true` line in its
 *    manifest, written as a draft and submitted for review. Approving it in
 *    the library is what takes it off the picker. Nothing in a nest already
 *    made from the template is touched.
 *
 * Publishing stays the library's review queue: this module links to it and
 * never approves anything. `scope: marketplace` is reserved: such templates
 * are listed here, marked, and never offered.
 */
import yaml from "js-yaml";
import { getDb } from "../db/client.js";
import { ForbiddenError, NotFoundError } from "../shared/errors.js";
import { serverAdminAllowed, resolveNestPermission, permissionLevel } from "../shared/access.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { updateNode, listNodesForCaller } from "../nodes/service.js";
import { engineCache } from "../nodes/engine.js";
import { isStewardshipEnabled } from "./service.js";
import { submitForReview } from "../governance/review-service.js";
import { UnprocessableError } from "../surfaces/services/binding-service.js";
import { getSettings } from "../surfaces/services/settings-service.js";
import { updateSettingsWithEffects } from "../surfaces/services/dm-service.js";
import { SettingsError } from "../surfaces/core/settings.js";
import { bundledSeedIds, loadBundled, loadLibrary, type LoadedSeed } from "../surfaces/services/seed-service.js";
import { manifestYaml, parseManifest, SeedInvalidError } from "../surfaces/services/seed-format.js";
import { getsOf, type RecipeView } from "./recipe-service.js";

const SEED_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MANIFEST_RE = /^nodes\/seeds\/([a-z0-9][a-z0-9-]{0,62})\/seed$/;

export type TemplateStatus = "published" | "draft" | "retired" | "marketplace" | "invalid";

export interface TemplateRow {
  id: string;
  /** What create-nest takes as `recipe` (null when it isn't a recipe). */
  recipe_id: string | null;
  title: string;
  description: string | null;
  /** The approved version (what new nests get); null before the first approval. */
  version: number | null;
  source: "bundled" | "library";
  library_nest_id: string | null;
  scope: "org" | "marketplace";
  retired: boolean;
  /**
   * published: approved and offered. draft: saved but never approved.
   * retired: approved with `retired: true` (not offered). marketplace:
   * reserved scope (not offered). invalid: the approved manifest doesn't load.
   */
  status: TemplateStatus;
  /** Open reviews on this template's documents in the library. */
  pending_reviews: number;
  gets: RecipeView["gets"] | null;
  error?: string;
}

export interface TemplateLibrary {
  nest_id: string;
  name: string | null;
  governed: boolean;
  templates: TemplateRow[];
}

export interface TemplateAdminView {
  built_in: TemplateRow[];
  libraries: TemplateLibrary[];
  /** Reserved: the marketplace is not served yet. */
  marketplace: { available: false };
}

async function assertServerAdmin(userId: string): Promise<void> {
  if (!(await serverAdminAllowed(userId))) throw new ForbiddenError("Only a server admin can manage templates.");
}

function rowOf(s: LoadedSeed, pending: number): TemplateRow {
  const m = s.manifest;
  return {
    id: m.id,
    recipe_id: m.recipe ? (s.libraryNestId ? `${s.libraryNestId}:${m.id}` : m.id) : null,
    title: m.recipe?.name ?? m.title,
    description: m.recipe?.purpose ?? m.description,
    version: m.version,
    source: s.source,
    library_nest_id: s.libraryNestId,
    scope: m.scope,
    retired: m.retired,
    status: m.scope === "marketplace" ? "marketplace" : m.retired ? "retired" : "published",
    pending_reviews: pending,
    gets: getsOf(s),
  };
}

/** Every template the server has, grouped as the picker groups them. Server admins only. */
export async function listTemplatesForAdmin(userId: string): Promise<TemplateAdminView> {
  await assertServerAdmin(userId);
  const built_in: TemplateRow[] = [];
  for (const id of bundledSeedIds()) {
    try {
      const s = loadBundled(id);
      if (s) built_in.push(rowOf(s, 0));
    } catch (err) {
      built_in.push({ id, recipe_id: null, title: id, description: null, version: null, source: "bundled", library_nest_id: null, scope: "org", retired: false, status: "invalid", pending_reviews: 0, gets: null, error: err instanceof Error ? err.message : "does not load" });
    }
  }
  const libraries: TemplateLibrary[] = [];
  for (const lib of (await getSettings()).seed_library_nests) {
    const nest = (await getDb().get("SELECT name FROM nests WHERE id = ?", [lib])) as { name: string } | undefined;
    const governed = nest ? await isStewardshipEnabled(lib) : false;
    const templates: TemplateRow[] = [];
    if (nest) {
      const pending = new Map<string, number>();
      for (const r of (await getDb().all("SELECT node_id FROM review_requests WHERE nest_id = ? AND status = 'pending' AND node_id LIKE 'nodes/seeds/%'", [lib])) as Array<{ node_id: string }>) {
        const id = /^nodes\/seeds\/([^/]+)\//.exec(r.node_id)?.[1];
        if (id) pending.set(id, (pending.get(id) ?? 0) + 1);
      }
      // Every manifest in the library, approved or not (the admin reads with their own access).
      const ids = new Map<string, string>();
      try {
        for (const n of await listNodesForCaller(lib, userId, {})) {
          const m = MANIFEST_RE.exec(n.id);
          if (m) ids.set(m[1], n.title ?? m[1]);
        }
      } catch {
        /* unreadable library: listed with no templates */
      }
      for (const [id, title] of [...ids].sort(([a], [b]) => a.localeCompare(b))) {
        try {
          const s = await loadLibrary(lib, id, userId);
          if (s) templates.push(rowOf(s, pending.get(id) ?? 0));
          else templates.push({ id, recipe_id: null, title: title.replace(/^Template: /, ""), description: null, version: null, source: "library", library_nest_id: lib, scope: "org", retired: false, status: "draft", pending_reviews: pending.get(id) ?? 0, gets: null });
        } catch (err) {
          templates.push({ id, recipe_id: null, title, description: null, version: null, source: "library", library_nest_id: lib, scope: "org", retired: false, status: "invalid", pending_reviews: pending.get(id) ?? 0, gets: null, error: err instanceof Error ? err.message : "does not load" });
        }
      }
    }
    libraries.push({ nest_id: lib, name: nest?.name ?? null, governed, templates });
  }
  return { built_in, libraries, marketplace: { available: false } };
}

async function saveLibraries(next: string[], userId: string): Promise<string[]> {
  try {
    return (await updateSettingsWithEffects({ seed_library_nests: next }, userId)).seed_library_nests;
  } catch (err) {
    if (err instanceof SettingsError) throw new UnprocessableError(err.message);
    throw err;
  }
}

/** Add a library nest (it must exist and have review on). Idempotent. */
export async function addTemplateLibrary(nestId: string, userId: string): Promise<string[]> {
  await assertServerAdmin(userId);
  if (!(await getDb().get("SELECT 1 AS x FROM nests WHERE id = ?", [nestId]))) throw new NotFoundError("Nest not found");
  if (!(await isStewardshipEnabled(nestId))) throw new UnprocessableError("A template library must be a nest with review turned on, so its templates are published text.");
  const cur = (await getSettings()).seed_library_nests;
  return cur.includes(nestId) ? cur : saveLibraries([...cur, nestId], userId);
}

/** Stop using a library nest. Its documents stay; nests made from its templates keep everything. */
export async function removeTemplateLibrary(nestId: string, userId: string): Promise<string[]> {
  await assertServerAdmin(userId);
  const cur = (await getSettings()).seed_library_nests;
  if (!cur.includes(nestId)) throw new NotFoundError("That nest is not a template library.");
  return saveLibraries(cur.filter((x) => x !== nestId), userId);
}

export interface RetireResult {
  template_id: string;
  library_nest_id: string;
  retired: boolean;
  /** draft: submitted for review (approve it to take effect). unchanged: the manifest already says so. */
  status: "draft" | "unchanged";
  manifest_id: string;
  review_id: string | null;
}

/** The manifest text with `retired` set (or removed), the rest kept as written. */
export function withRetired(text: string, retired: boolean): string {
  const y = manifestYaml(text);
  const obj = yaml.load(y, { schema: yaml.JSON_SCHEMA }) as Record<string, unknown>;
  if (retired) obj.retired = true;
  else delete obj.retired;
  const dumped = yaml.dump(obj, { schema: yaml.JSON_SCHEMA, lineWidth: 200, noRefs: true }).trimEnd();
  return text.replace(y, dumped);
}

/**
 * Retire a library template (or bring it back): its manifest gets
 * `retired: true` as a draft submitted for review. Server admin, with write
 * on the library. Bundled templates ship with the server and can't be retired here.
 */
export async function setTemplateRetired(input: { libraryNestId: string; templateId: string; retired: boolean; actorUserId: string }): Promise<RetireResult> {
  await assertServerAdmin(input.actorUserId);
  const L = input.libraryNestId;
  if (!(await getSettings()).seed_library_nests.includes(L)) throw new UnprocessableError("That nest is not a template library. Built-in templates ship with the server and can't be retired here.");
  if (permissionLevel(await resolveNestPermission(L, input.actorUserId)) < permissionLevel("write")) throw new ForbiddenError("You need write access to the template library to retire a template.");
  if (!SEED_ID_RE.test(input.templateId)) throw new NotFoundError("Template not found");
  const manifestId = `nodes/seeds/${input.templateId}/seed`;
  let body: string;
  let title: string;
  try {
    const { storage } = await engineCache.get(L);
    const d = await storage.readDocument(manifestId);
    body = String(d.body ?? "");
    title = String(d.frontmatter.title ?? "");
  } catch {
    throw new NotFoundError("Template not found");
  }
  let next: string;
  try {
    const cur = parseManifest(body);
    if (cur.retired === input.retired) {
      return { template_id: input.templateId, library_nest_id: L, retired: input.retired, status: "unchanged", manifest_id: manifestId, review_id: null };
    }
    next = withRetired(body, input.retired);
    parseManifest(next);
  } catch (err) {
    if (err instanceof SeedInvalidError) throw new UnprocessableError(`The template's manifest doesn't load: ${err.message}.`);
    throw err;
  }
  const email = await resolveCallerEmail(input.actorUserId);
  const res = await updateNode(L, manifestId, { title, content: next, client: { agent: "template-admin" } }, email, { alwaysDraft: true, notifyMentions: false });
  let reviewId: string | null = null;
  try {
    reviewId = (await submitForReview({ nestId: L, nodeId: manifestId, version: res.version, requestedBy: email, note: input.retired ? `Retire template ${input.templateId}` : `Bring back template ${input.templateId}` })).id;
  } catch {
    /* already in review: the open review covers the new draft */
  }
  return { template_id: input.templateId, library_nest_id: L, retired: input.retired, status: "draft", manifest_id: manifestId, review_id: reviewId };
}

/** One line for an MCP reply. */
export function templateAdminText(v: TemplateAdminView): string {
  const line = (t: TemplateRow) => `- ${t.title} (${t.id}${t.version ? ` v${t.version}` : ""}): ${t.status}${t.pending_reviews ? `, ${t.pending_reviews} in review` : ""}`;
  return [
    `Built-in (${v.built_in.length}):`,
    ...v.built_in.map(line),
    ...v.libraries.flatMap((l) => [`Library ${l.name ?? l.nest_id} (${l.nest_id})${l.governed ? "" : " — review is off: its templates are not offered"} (${l.templates.length}):`, ...l.templates.map(line)]),
    "Marketplace: coming, not served yet.",
  ].join("\n");
}
