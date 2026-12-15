/**
 * Save a nest as a template (PO-1619).
 *
 * A template is a seed (src/surfaces/core/seed-manifest.ts). This module
 * snapshots ONE nest, read with the caller's own access, into a seed manifest
 * plus one document per item, and writes them into a seed-library nest as
 * DRAFTS submitted for review. Approving them in the library is publishing:
 * the seed engine only ever reads a library's approved text. Nothing here
 * applies a template, and nothing is published around review.
 *
 * What is carried: folders, documents, CONTEXT.md, glossary definitions,
 * stage boards (and the nest's task stages), public channel names and
 * purposes, the agents and tags of the templates the nest itself came from,
 * tables (schema; rows only when asked), views (dashboards and apps) and HTML
 * artifacts. A governed nest gives its APPROVED text only.
 *
 * What is never carried: people (the people folder), access (collaborators,
 * stewards, grants, teams — none are read), chat (channels' messages and
 * conversations), tasks, agents, documents tagged #private, anything that
 * looks like it holds a secret (the outbound-log redactor's patterns), and
 * anything the caller cannot read (the listing is the caller's). Each document
 * left out is named in `left_out` with its reason.
 *
 * Validation is all-or-nothing before any write: the manifest built here is
 * parsed and size-checked by the seed engine's own rules, exactly as an apply
 * would load it.
 */
import yaml from "js-yaml";
import { getDb } from "../db/client.js";
import { ForbiddenError, NotFoundError, AppError } from "../shared/errors.js";
import { resolveNestPermission, permissionLevel } from "../shared/access.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { createNode, updateNode, listNodesForCaller, listNestFolders } from "../nodes/service.js";
import { engineCache } from "../nodes/engine.js";
import { isStewardshipEnabled, nestTaskRules } from "./service.js";
import { getInstructions } from "./instructions-service.js";
import { submitForReview } from "../governance/review-service.js";
import { redact } from "../notify/outbound-log.js";
import { sealedNest } from "../surfaces/sealed.js";
import { hiddenSurfaceDrafts, hiddenSurfaceEdits, isHidden, type HiddenSet } from "../surfaces/draft-visibility.js";
import { canAdministerNest, UnprocessableError } from "../surfaces/services/binding-service.js";
import { getSettings } from "../surfaces/services/settings-service.js";
import {
  appliedSeedsFor,
  approvedNode,
  assertCarried,
  nestListenerSettings,
} from "../surfaces/services/seed-service.js";
import {
  CONTEXT_TARGET,
  SEED_MAX_FOLDERS,
  SEED_MAX_NODES,
  STAGE_NAMESPACE,
  SeedInvalidError,
  assertSeedSize,
  parseManifest,
  templatizeView,
  validFolderPath,
  type SeedNodeContent,
} from "../surfaces/services/seed-format.js";

export const NOT_A_LIBRARY = "is not a template library: a server admin lists library nests (with review on) in the template settings";
const SEED_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{0,60}$/;
/** Folders that hold chat, never a template's content. */
const CHAT_FOLDERS = ["channels", "conversations"];
/** The library area of a nest: templates inside templates are not copied. */
const LIBRARY_FOLDER = "seeds";
/** The instructions document inside a template. */
const INSTRUCTIONS_REL = "instructions";

export type LeftOutReason =
  | "task"
  | "agent"
  | "people"
  | "chat"
  | "private"
  | "secret"
  | "not_approved"
  | "library_area"
  | "unsupported_type"
  | "bad_path"
  | "excluded"
  | "empty"
  | "view_needs_left_out"
  | "invalid"
  | "board_not_stage_board"
  | "definition_too_long";

export interface SaveTemplateInput {
  nestId: string;
  libraryNestId: string;
  templateId: string;
  title: string;
  description?: string | null;
  /** The picker card's name and line (default: the title, and the description or "Started from <nest>"). */
  recipeName?: string | null;
  recipePurpose?: string | null;
  /** Carry tables' rows, not only their header (default false). */
  includeRows?: boolean;
  /** Node ids or folder paths (relative to nodes/) to leave out. */
  exclude?: string[];
  dryRun?: boolean;
  actorUserId: string;
}

export interface SaveTemplateItem {
  kind: "manifest" | "document" | "context" | "table" | "view" | "artifact";
  /** The nest node it was taken from (null for the manifest and CONTEXT.md). */
  source: string | null;
  /** Where it is (or would be) in the library. */
  library_id: string;
  title: string;
  /** dry run: create | update | unchanged; saved: draft (submitted for review) | unchanged | failed. */
  action: "create" | "update" | "unchanged" | "draft" | "failed";
  review_id?: string | null;
  error?: string;
}

export interface SaveTemplateResult {
  status: "saved" | "partial" | "dry_run";
  template: { id: string; version: number; title: string; library_nest_id: string };
  manifest: string;
  items: SaveTemplateItem[];
  left_out: Array<{ id: string; title: string; reason: LeftOutReason }>;
  counts: { folders: number; documents: number; tables: number; views: number; artifacts: number; definitions: number; boards: number; channels: number; agents: number };
}

interface Picked {
  kind: "document" | "table" | "view" | "artifact";
  source: string;
  rel: string;
  title: string;
  body: string;
  view?: unknown;
}

const hasSecret = (s: string) => redact(s) !== s;
const isPrivateTag = (t: string) => t.replace(/^#/, "").toLowerCase() === "private";
const purposeOf = (path: string) => {
  const leaf = path.replace(/\/$/, "").split("/").pop() ?? "folder";
  const slug = leaf.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+/, "").slice(0, 40);
  return slug || "folder";
};
const slugSafe = (rel: string, depth: number) => {
  const parts = rel.split("/");
  return parts.length <= depth && parts.every((p) => SEGMENT_RE.test(p));
};

/** Who may save N into L: owner/admin of N (server admins administer every non-sealed nest), write on L, L a listed governed library. */
async function assertMaySave(input: SaveTemplateInput): Promise<void> {
  if (!(await getDb().get("SELECT 1 AS x FROM nests WHERE id = ?", [input.nestId]))) throw new NotFoundError("Nest not found");
  if (await sealedNest(input.nestId)) throw new ForbiddenError("A private nest is never saved as a template.");
  if (!(await canAdministerNest(input.nestId, input.actorUserId))) throw new ForbiddenError("Only an owner or admin of this nest, or a server admin, can save it as a template.");
  if (input.libraryNestId === input.nestId) throw new UnprocessableError("Save the template into another nest: a library can't hold a template of itself.");
  const settings = await getSettings();
  if (!settings.seed_library_nests.includes(input.libraryNestId) || !(await isStewardshipEnabled(input.libraryNestId))) {
    throw new UnprocessableError(`The nest ${input.libraryNestId} ${NOT_A_LIBRARY}.`);
  }
  if (permissionLevel(await resolveNestPermission(input.libraryNestId, input.actorUserId)) < permissionLevel("write")) {
    throw new ForbiddenError("You need write access to the template library to save a template into it.");
  }
  if (!SEED_ID_RE.test(input.templateId)) throw new UnprocessableError("template_id must be a lowercase slug (letters, digits, dashes), at most 63 characters.");
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 120) throw new UnprocessableError("title must be text of 1–120 characters.");
}

/**
 * A node's text as the template takes it: the approved version on a governed
 * nest, else the current one. A chat-derived (Surfaces) draft that no person
 * has approved yet is hidden from the nest's own readers, so it is never
 * taken: a new one is left out, a pending edit gives the approved text.
 */
async function textOf(
  nestId: string,
  id: string,
  governed: boolean,
  approvedVersion: number | null | undefined,
  hidden: { drafts: HiddenSet; edits: HiddenSet },
): Promise<(SeedNodeContent & { approved: boolean }) | null> {
  if (isHidden(hidden.drafts, id)) return null;
  if (governed || isHidden(hidden.edits, id)) {
    if (governed && approvedVersion == null) return null;
    const c = await approvedNode(nestId, id);
    return c ? { ...c, approved: true } : null;
  }
  try {
    const { storage } = await engineCache.get(nestId);
    const d = await storage.readDocument(id);
    const view = (d.frontmatter as { view?: unknown }).view;
    return { title: String(d.frontmatter.title ?? ""), body: String(d.body ?? "").trim(), ...(view !== undefined ? { view } : {}), approved: false };
  } catch {
    return null;
  }
}

/** A table body with its header (and leading comment lines) only. */
function headerOnly(csv: string): string {
  const lines = csv.split(/\r?\n/);
  const out: string[] = [];
  for (const l of lines) {
    out.push(l);
    if (l.trim() && !l.trim().startsWith("#")) break;
  }
  return out.join("\n").trim();
}

export async function saveNestAsTemplate(input: SaveTemplateInput): Promise<SaveTemplateResult> {
  await assertMaySave(input);
  const tid = input.templateId;
  const nestId = input.nestId;
  const L = input.libraryNestId;
  const email = await resolveCallerEmail(input.actorUserId);
  const governed = await isStewardshipEnabled(nestId);
  const nest = (await getDb().get("SELECT name FROM nests WHERE id = ?", [nestId])) as { name: string };
  const listener = await nestListenerSettings(nestId);
  const people = new Set((listener?.people_folders ?? []).map((f) => f.replace(/\/$/, "")));
  const adminFolders = new Set((listener?.admin_folders ?? []).map((f) => f.replace(/\/$/, "")));
  const exclude = (input.exclude ?? []).map((e) => String(e).replace(/^nodes\//, "").replace(/\/+$/, ""));
  const excluded = (rel: string) => exclude.some((e) => rel === e || rel.startsWith(`${e}/`));
  const under = (rel: string, folders: Iterable<string>) => [...folders].some((f) => rel.startsWith(`${f}/`));

  const left: SaveTemplateResult["left_out"] = [];
  const picked: Picked[] = [];
  const views: Array<Picked & { approved: boolean }> = [];
  const all = await listNodesForCaller(nestId, input.actorUserId, {});
  const hidden = { drafts: await hiddenSurfaceDrafts(nestId), edits: await hiddenSurfaceEdits(nestId) };
  const inNest = new Set(all.filter((n) => n.id.startsWith("nodes/")).map((n) => n.id.slice("nodes/".length)));

  for (const n of all) {
    if (!n.id.startsWith("nodes/")) continue;
    const rel = n.id.slice("nodes/".length);
    const title = n.title ?? rel;
    const out = (reason: LeftOutReason) => left.push({ id: n.id, title, reason });
    const type = String(n.type || "document");
    const top = rel.split("/")[0];
    if (top === LIBRARY_FOLDER) { out("library_area"); continue; }
    if (CHAT_FOLDERS.includes(top) || type === "channel" || type === "conversation") { out("chat"); continue; }
    if (excluded(rel)) { out("excluded"); continue; }
    if (under(rel, people) || type === "person") { out("people"); continue; }
    if (type === "task") { out("task"); continue; }
    if (type === "agent") { out("agent"); continue; }
    const kind = type === "document" ? "document" : type === "table" || type === "view" || type === "artifact" ? type : null;
    if (!kind) { out("unsupported_type"); continue; }
    if ((n.tags ?? []).some(isPrivateTag)) { out("private"); continue; }
    if (!slugSafe(rel, 4) || rel.split("/").pop() === "seed") { out("bad_path"); continue; }
    const text = await textOf(nestId, n.id, governed, n.approvedVersion, hidden);
    if (!text) { out("not_approved"); continue; }
    // A view's block (callout text, options) is carried too, so it is scanned with the body.
    if (hasSecret(`${text.title}\n${text.body}${text.view !== undefined ? `\n${JSON.stringify(text.view)}` : ""}`)) { out("secret"); continue; }
    if (kind !== "view" && !text.body.trim()) { out("empty"); continue; }
    const body = kind === "table" && !input.includeRows ? headerOnly(text.body) : text.body;
    const p: Picked = { kind, source: n.id, rel, title: text.title || title, body, ...(text.view !== undefined ? { view: text.view } : {}) };
    if (kind === "view") views.push({ ...p, approved: text.approved });
    else picked.push(p);
  }
  // Views last: each must show only what the template carries.
  const carriedRels = new Set(picked.map((p) => p.rel));
  for (const v of views) {
    const t = templatizeView(v.view, tid, new Set([...carriedRels, ...views.map((x) => x.rel)]), inNest);
    if ("needs" in t) { left.push({ id: v.source, title: v.title, reason: "view_needs_left_out" }); continue; }
    picked.push({ ...v, view: t.view });
  }

  // CONTEXT.md: the nest's saved instructions (never the init template).
  const ins = await getInstructions(nestId);
  const context = ins.revision && ins.content.trim() && !hasSecret(ins.content) ? ins.content.trim() : null;
  if (ins.revision && ins.content.trim() && !context) left.push({ id: "CONTEXT.md", title: "CONTEXT.md", reason: "secret" });

  // Folders: every readable one, plus every parent a carried item needs.
  const folderSet = new Set<string>();
  for (const f of await listNestFolders(nestId, { caller: { userId: input.actorUserId, userEmail: email } })) folderSet.add(f.path);
  for (const p of picked) {
    const parts = p.rel.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i++) folderSet.add(parts.slice(0, i).join("/"));
  }
  const folders = [...folderSet]
    // A folder inside the people folder is one person's (its name is theirs): never carried.
    .filter((f) => f && !CHAT_FOLDERS.includes(f.split("/")[0]) && f.split("/")[0] !== LIBRARY_FOLDER && !excluded(f) && !under(f, people) && validFolderPath(`${f}/`))
    .sort()
    .map((f) => ({ path: `${f}/`, purpose: people.has(f) ? "people" : purposeOf(f), ...(adminFolders.has(f) ? { admin_only: true } : {}) }));
  if (folders.length > SEED_MAX_FOLDERS) throw new UnprocessableError(`This nest has ${folders.length} folders; a template holds at most ${SEED_MAX_FOLDERS}. Leave some out with exclude.`);

  // Glossary definitions.
  const definitions: Array<{ term: string; definition: string }> = [];
  for (const d of (await getDb().all("SELECT term, definition FROM definitions WHERE nest_id = ? ORDER BY term", [nestId])) as Array<{ term: string; definition: string }>) {
    const term = String(d.term ?? "").trim();
    const def = String(d.definition ?? "").trim();
    if (!term || !def || term.length > 200 || def.length > 2000) { left.push({ id: `definition:${term}`, title: term, reason: "definition_too_long" }); continue; }
    if (hasSecret(`${term}\n${def}`)) { left.push({ id: `definition:${term}`, title: term, reason: "secret" }); continue; }
    definitions.push({ term, definition: def });
  }

  // Boards: shared stage boards only (a seed board is the stage tag's columns).
  const rules = await nestTaskRules(nestId);
  const boards: Array<{ name: string; stages: string[]; task_stages?: true }> = [];
  for (const b of (await getDb().all("SELECT name, config_json FROM boards WHERE nest_id = ? AND private = 0 ORDER BY created_at", [nestId])) as Array<{ name: string; config_json: string }>) {
    let cfg: any = null;
    try { cfg = JSON.parse(b.config_json); } catch { /* not a stage board */ }
    const stages: unknown = cfg?.layouts?.[`tag:${STAGE_NAMESPACE}`]?.columnOrder;
    const ok = cfg?.dimension === "tag" && cfg?.tagNamespace === STAGE_NAMESPACE && Array.isArray(stages) && stages.length >= 2 && stages.length <= 12 && stages.every((s) => typeof s === "string" && SEGMENT_RE.test(s) && s.length <= 41);
    if (!ok || boards.length >= 5) { left.push({ id: `board:${b.name}`, title: b.name, reason: "board_not_stage_board" }); continue; }
    const st = [...new Set(stages as string[])];
    const isTaskStages = !boards.some((x) => x.task_stages) && JSON.stringify(st) === JSON.stringify(rules.stage_order);
    boards.push({ name: b.name.slice(0, 80), stages: st, ...(isTaskStages ? { task_stages: true as const } : {}) });
  }

  // Public channels: names and purposes only, never a message.
  const channels: Array<{ name: string; purpose: string }> = [];
  try {
    const { listChannels } = await import("../channels/channel-service.js");
    const list = await listChannels({ nestId, userId: input.actorUserId, userEmail: email }, { recommendations: false });
    for (const c of list.channels ?? []) {
      if (c.private || c.archived || channels.length >= 10 || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(c.name)) continue;
      const purpose = (c.purpose ?? "").trim() || `The #${c.name} channel.`;
      if (hasSecret(purpose)) continue;
      channels.push({ name: c.name, purpose: purpose.slice(0, 280) });
    }
  } catch {
    /* team chat off or unreadable: no channels */
  }

  // The agents and tags of the templates this nest came from.
  const applied = await appliedSeedsFor(nestId, input.actorUserId);
  const agents = applied.flatMap((s) => s.manifest.agents).filter((a, i, arr) => arr.findIndex((x) => x.handle === a.handle) === i).slice(0, 10)
    .filter((a) => a.kind !== "watcher" || a.channels.every((c) => channels.some((ch) => ch.name === c)));
  const tags = applied.flatMap((s) => s.manifest.tags).filter((t, i, arr) => arr.findIndex((x) => x.tag === t.tag) === i).slice(0, 100);
  const declared = new Set(folders.map((f) => f.path));
  const tagNames = new Set(tags.map((t) => t.tag));
  const listenerOut = listener
    ? {
        propose_folders: listener.propose_folders.filter((f) => f === "/" || (declared.has(f) && f.split("/").length === 2)),
        domain_tags: listener.domain_tags.filter((t) => tagNames.has(t)),
        never_propose: listener.never_propose,
      }
    : null;

  // The manifest. Its version follows whatever the library holds for this id.
  const manifestId = `nodes/seeds/${tid}/seed`;
  const prior = await currentManifestVersion(L, manifestId);
  const version = prior + 1;
  const ids = (kind: Picked["kind"]) => picked.filter((p) => p.kind === kind).map((p) => `seeds/${tid}/${p.rel}`);
  const manifestObj: Record<string, unknown> = {
    id: tid,
    version,
    title: input.title.trim(),
    ...(input.description?.trim() ? { description: input.description.trim().slice(0, 600) } : {}),
    recipe: {
      name: (input.recipeName?.trim() || input.title.trim()).slice(0, 60),
      purpose: (input.recipePurpose?.trim() || input.description?.trim() || `Started from the ${nest.name} nest.`).slice(0, 200),
    },
    layers: ["framework"],
    folders,
    ...(tags.length ? { tags } : {}),
    ...(definitions.length ? { definitions } : {}),
    ...(listenerOut && (listenerOut.propose_folders.length || listenerOut.domain_tags.length || listenerOut.never_propose.length) ? { listener: listenerOut } : {}),
    ...(boards.length ? { boards } : {}),
    ...(channels.length ? { channels } : {}),
    ...(agents.length ? { hire: agents.map((a) => ({ kind: a.kind, handle: a.handle, why: a.why, ...(a.channels.length ? { channels: a.channels } : {}) })) } : {}),
    nodes: [...(context ? [{ id: `seeds/${tid}/${INSTRUCTIONS_REL}`, target: CONTEXT_TARGET }] : []), ...ids("document")],
    ...(ids("table").length ? { tables: ids("table") } : {}),
    ...(ids("artifact").length ? { artifacts: ids("artifact") } : {}),
    ...(ids("view").length ? { views: ids("view") } : {}),
  };
  const yamlText = yaml.dump(manifestObj, { schema: yaml.JSON_SCHEMA, lineWidth: 200, noRefs: true }).trimEnd();
  const manifestText = `The manifest of the template "${input.title.trim()}", saved from the ${nest.name} nest.\n\nApprove this document and every document under seeds/${tid}/ to publish the template.\n\n\`\`\`yaml\n${yamlText}\n\`\`\`\n`;

  // Validate exactly as an apply would load it: all-or-nothing, before any write.
  const contents = new Map<string, SeedNodeContent>();
  if (context) contents.set(`seeds/${tid}/${INSTRUCTIONS_REL}`, { title: "Instructions", body: context });
  for (const p of picked) contents.set(`seeds/${tid}/${p.rel}`, { title: p.title, body: p.body, ...(p.view !== undefined ? { view: p.view } : {}) });
  const total = picked.length + (context ? 1 : 0);
  if (total > SEED_MAX_NODES) throw new UnprocessableError(`This nest has ${total} documents a template would carry; a template holds at most ${SEED_MAX_NODES}. Leave some out with exclude.`);
  try {
    const m = parseManifest(manifestText);
    assertSeedSize(manifestText, m, contents);
    assertCarried(m, contents);
  } catch (err) {
    if (err instanceof SeedInvalidError) throw new UnprocessableError(`This nest can't be saved as a template: ${err.message}.`);
    throw err;
  }

  const items: SaveTemplateItem[] = [];
  const planned: Array<{ item: SaveTemplateItem; type?: string; body: string; view?: unknown }> = [];
  const add = async (kind: SaveTemplateItem["kind"], source: string | null, rel: string, title: string, body: string, view?: unknown) => {
    const library_id = `nodes/seeds/${tid}/${rel}`;
    const cur = await currentOf(L, library_id);
    const same = cur && cur.body.trim() === body.trim() && cur.title === title && JSON.stringify(cur.view ?? null) === JSON.stringify(view ?? null);
    const item: SaveTemplateItem = { kind, source, library_id, title, action: same ? "unchanged" : cur ? "update" : "create" };
    planned.push({ item, type: kind === "table" || kind === "view" || kind === "artifact" ? kind : undefined, body, ...(view !== undefined ? { view } : {}) });
  };
  if (context) await add("context", null, INSTRUCTIONS_REL, "Instructions", context);
  for (const kind of ["document", "table", "artifact", "view"] as const) for (const p of picked.filter((x) => x.kind === kind)) await add(kind, p.source, p.rel, p.title, p.body, p.view);
  await add("manifest", null, "seed", `Template: ${input.title.trim()}`, manifestText);

  const counts = {
    folders: folders.length,
    documents: picked.filter((p) => p.kind === "document").length + (context ? 1 : 0),
    tables: ids("table").length,
    views: ids("view").length,
    artifacts: ids("artifact").length,
    definitions: definitions.length,
    boards: boards.length,
    channels: channels.length,
    agents: agents.length,
  };
  const template = { id: tid, version, title: input.title.trim(), library_nest_id: L };
  if (input.dryRun) return { status: "dry_run", template, manifest: manifestText, items: planned.map((p) => p.item), left_out: left, counts };

  // Write: every changed document a draft, submitted for review (never published here).
  for (const p of planned) {
    const it = p.item;
    if (it.action === "unchanged") { items.push(it); continue; }
    try {
      const res = it.action === "create"
        ? await createNode(L, { id: it.library_id, title: it.title, content: p.body, ...(p.type ? { type: p.type } : {}), ...(p.view !== undefined ? { view: p.view } : {}), client: { agent: "template-save" } }, email, { alwaysDraft: true, creatorReviews: false, notifyMentions: false })
        : await updateNode(L, it.library_id, { title: it.title, content: p.body, ...(p.view !== undefined ? { view: p.view } : {}), client: { agent: "template-save" } }, email, { alwaysDraft: true, notifyMentions: false });
      let reviewId: string | null = null;
      try {
        const review = await submitForReview({ nestId: L, nodeId: it.library_id, version: res.version, requestedBy: email, note: `Template ${tid} v${version}, saved from the ${nest.name} nest` });
        reviewId = review.id;
      } catch {
        /* already in review: the open review covers the new draft */
      }
      items.push({ ...it, action: "draft", review_id: reviewId });
    } catch (err) {
      console.error(`[templates] template item not saved (${err instanceof AppError ? err.statusCode : "error"})`);
      items.push({ ...it, action: "failed", error: err instanceof Error ? err.message : "not saved" });
    }
  }
  return { status: items.some((i) => i.action === "failed") ? "partial" : "saved", template, manifest: manifestText, items, left_out: left, counts };
}

/** The version in the library's current manifest for this template (its head, draft or not); 0 when none. */
async function currentManifestVersion(L: string, manifestId: string): Promise<number> {
  const cur = await currentOf(L, manifestId);
  if (!cur) return 0;
  try {
    return parseManifest(cur.body).version;
  } catch {
    const m = /^\s*version:\s*(\d+)/m.exec(cur.body);
    return m ? Number(m[1]) : 0;
  }
}

async function currentOf(nestId: string, id: string): Promise<{ title: string; body: string; view?: unknown } | null> {
  try {
    const { storage } = await engineCache.get(nestId);
    const d = await storage.readDocument(id);
    return { title: String(d.frontmatter.title ?? ""), body: String(d.body ?? ""), view: (d.frontmatter as { view?: unknown }).view };
  } catch {
    return null;
  }
}

/** One line for an MCP reply. */
export function saveTemplateText(r: SaveTemplateResult): string {
  const c = r.counts;
  const what = [
    `${c.documents} document(s)`,
    c.tables ? `${c.tables} table(s)` : "",
    c.views ? `${c.views} view(s)` : "",
    c.artifacts ? `${c.artifacts} HTML page(s)` : "",
    `${c.folders} folder(s)`,
    c.definitions ? `${c.definitions} definition(s)` : "",
    c.boards ? `${c.boards} board(s)` : "",
    c.channels ? `${c.channels} channel(s)` : "",
  ].filter(Boolean).join(", ");
  const left = r.left_out.length ? ` Left out ${r.left_out.length}: ${r.left_out.slice(0, 8).map((l) => `${l.title} (${l.reason})`).join(", ")}${r.left_out.length > 8 ? ", …" : ""}.` : "";
  if (r.status === "dry_run") return `Dry run: template ${r.template.id} v${r.template.version} would carry ${what}.${left} Nothing was written.`;
  const drafts = r.items.filter((i) => i.action === "draft").length;
  const failed = r.items.filter((i) => i.action === "failed").length;
  return `Template ${r.template.id} v${r.template.version} saved to the library as ${drafts} draft(s) in review${failed ? `, ${failed} failed` : ""}: ${what}.${left} Approve them in the library's review queue to publish it.`;
}

