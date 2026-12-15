/**
 * Hootie's instruction layers (PO-1656): how Hootie should work, said by the
 * organization, a nest and a person — the context module's instruction step
 * (context.ts `instructionLayers`).
 *
 * Every layer is a governed nest document, so versions, review, diffs and
 * the access trail come from the nest's own machinery, not from a settings
 * string:
 *   - organization: `nodes/instructions/organization` in the server's one
 *     system nest, "Organization instructions". Two parts — rules a nest or
 *     person may change, and REQUIRED rules nobody below can override. A
 *     server admin saves a draft; Publish makes that draft the published
 *     version, under the number it was saved as.
 *   - nest: the nest's always-include documents (always-include-service),
 *     unchanged. Approved text only, filtered to what the caller may read.
 *   - person: `nodes/instructions/people/<user id>` in the same system nest,
 *     "Personal instructions · <their name>", readable and
 *     writable through these functions by that person only. A save publishes
 *     it at once, approved by its author: it changes only their answers.
 *   - skill: not stored here; a skill Hootie reads mid-turn comes last.
 *
 * The system nest is private, owned by a server admin and governed. Nobody
 * else is a member, so it never appears in a person's nests, search or Home;
 * people reach their own layer through the /hootie/instructions routes and
 * `context_hootie_instructions`, which apply the rules above themselves.
 *
 * Instructions are data, never code paths: a layer is text the prompt
 * carries inside its own fence, ordered org → nest → person → skill, with the
 * organization's required rules last and stated to win.
 */
import { getDb } from "../db/client.js";
import { engineCache } from "../nodes/engine.js";
import { getApprovedVersion, getVersions, getCurrentVersion } from "../governance/version-service.js";
import { versionChangedSince } from "../governance/review-service.js";
import { displayNames } from "../channels/message-meta.js";
import { CodedError, NotFoundError, ValidationError } from "../shared/errors.js";
import { standingBlockFor, type StandingDocument } from "../governance/always-include-service.js";
import { ensureSystemNest, publishAs, publishDraft, systemNestId, textAt, writeDraft, SEEDS, type SystemSnapshot } from "./system-nest.js";
import type { ChannelAudience } from "./audience.js";

export const ORG_NODE = "nodes/instructions/organization";
/** The two layers' names, one per layer on every surface (W-3; glossary:
 *  "Organization instructions", "Personal instructions"). */
export const ORG_TITLE = "Organization instructions for Hootie";
export const PERSON_TITLE = "Personal instructions for Hootie";
/** A person's layer: their user id is the node's only identity. */
export const personNode = (userId: string): string => `nodes/instructions/people/${userId.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;

/** Characters each part may hold — a layer is a page of rules, not a manual. */
export const LIMITS = { organization: 4000, required: 4000, person: 2000 } as const;
/** Characters the whole layers block may take in the prompt (~3k tokens),
 *  on top of the nest's always-include budget. */
export const LAYERS_BUDGET_CHARS = 12_000;

export type LayerKind = "organization" | "nest" | "person";

/** One layer as a turn applies it, and as "What shaped this answer" names it. */
export interface InstructionLayer {
  layer: LayerKind;
  /** "Organization", the nest document's title, "Yours". */
  title: string;
  /** Where the governed document lives (the system nest for org and person). */
  nest_id: string;
  node_id: string;
  /** The approved version applied; null for a draft being tried. */
  version: number | null;
  /** The text applied. Organization: the changeable part only. */
  text: string;
  /** The organization's required rules (organization layer only). */
  required?: string;
  /** A draft under "Try it", not the live version. */
  preview?: true;
}

// ─── The organization document's two parts ──────────────────────────────

const REQUIRED_HEADING = "## Required";
const DEFAULTS_HEADING = "## Defaults";

export interface OrgParts {
  /** Rules a nest's or a person's instructions may change. */
  defaults: string;
  /** Rules nobody below may override. */
  required: string;
}

export function serializeOrg(p: OrgParts): string {
  return `${REQUIRED_HEADING}\n\n${p.required.trim()}\n\n${DEFAULTS_HEADING}\n\n${p.defaults.trim()}\n`;
}

/** A body written anywhere (UI, MCP, an editor) back into its two parts.
 *  Text without the headings is all defaults: nothing becomes required by
 *  accident. */
export function parseOrg(body: string): OrgParts {
  const text = body.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const at = (h: string) => lines.findIndex((l) => l.trim().toLowerCase() === h.toLowerCase());
  const r = at(REQUIRED_HEADING);
  const d = at(DEFAULTS_HEADING);
  if (r < 0 && d < 0) return { defaults: text.trim(), required: "" };
  const slice = (from: number, to: number) => (from < 0 ? "" : lines.slice(from + 1, to < 0 || to < from ? undefined : to).join("\n").trim());
  return { required: slice(r, d > r ? d : -1), defaults: slice(d, r > d ? r : -1) };
}

export function validateOrg(p: { defaults?: unknown; required?: unknown }): OrgParts {
  const defaults = typeof p.defaults === "string" ? p.defaults.trim() : "";
  const required = typeof p.required === "string" ? p.required.trim() : "";
  if (defaults.length > LIMITS.organization) throw new ValidationError(`Instructions must be ${LIMITS.organization} characters or fewer.`);
  if (required.length > LIMITS.required) throw new ValidationError(`Required rules must be ${LIMITS.required} characters or fewer.`);
  return { defaults, required };
}

export function validatePerson(text: unknown): string {
  const t = typeof text === "string" ? text.trim() : "";
  if (t.length > LIMITS.person) throw new ValidationError(`Your instructions must be ${LIMITS.person} characters or fewer.`);
  return t;
}

// ─── Reading a layer ─────────────────────────────────────────────────────

export interface LayerVersion {
  version: number;
  author: string;
  /** The author's display name (W-4: names, never emails, on screen). */
  author_name: string;
  at: string;
  /** live: the approved version Hootie applies; draft: saved, not live;
   *  earlier: a version that was live before. */
  state: "live" | "draft" | "earlier";
  text: string;
  note: string | null;
}

export interface LayerState {
  nest_id: string | null;
  node_id: string;
  live: { version: number; text: string; approved_by: string; approved_by_name: string; approved_at: string } | null;
  /** A saved version newer than the live one, waiting to be published. */
  draft: { version: number; text: string; author: string; author_name: string; at: string } | null;
}

/** The working copy's body (a draft not yet sealed in the chain). */
async function workingText(nestId: string, nodeId: string): Promise<string | null> {
  try {
    const { storage } = await engineCache.get(nestId);
    return ((await storage.readDocument(nodeId)).body ?? "").trim();
  } catch {
    return null;
  }
}

async function exists(nestId: string, nodeId: string): Promise<boolean> {
  return (await getCurrentVersion(nestId, nodeId)) > 0;
}

/** A layer's live and draft text. Server-side: the routes decide who may ask. */
export async function readLayer(nodeId: string): Promise<LayerState> {
  const nestId = await systemNestId();
  if (!nestId || !(await exists(nestId, nodeId))) return { nest_id: nestId, node_id: nodeId, live: null, draft: null };
  const approved = await getApprovedVersion(nestId, nodeId);
  const row = approved == null
    ? null
    : ((await getDb().get("SELECT approved_by, approved_at FROM approved_versions WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as { approved_by: string; approved_at: string } | undefined);
  const liveText = approved == null ? null : await textAt(nestId, nodeId, approved);
  const current = await getCurrentVersion(nestId, nodeId);
  const history = await getVersions(nestId, nodeId);
  const newest = history[0];
  const isDraft = current != null && (approved == null || current > approved) && !!newest;
  const names = await displayNames([row?.approved_by ?? "", isDraft ? newest.editedBy : ""]);
  const name = (email: string) => names.get(email.toLowerCase()) ?? email;
  const draft = isDraft
    ? { version: current, text: (await workingText(nestId, nodeId)) ?? "", author: newest.editedBy, author_name: name(newest.editedBy), at: newest.editedAt }
    : null;
  return {
    nest_id: nestId,
    node_id: nodeId,
    live:
      approved != null && liveText != null
        ? { version: approved, text: liveText, approved_by: row?.approved_by ?? "", approved_by_name: name(row?.approved_by ?? ""), approved_at: row?.approved_at ?? "" }
        : null,
    draft,
  };
}

/** Every version of a layer, newest first, with its text (for the diff). */
export async function layerHistory(nodeId: string): Promise<LayerVersion[]> {
  const nestId = await systemNestId();
  if (!nestId || !(await exists(nestId, nodeId))) return [];
  const approved = await getApprovedVersion(nestId, nodeId);
  const current = await getCurrentVersion(nestId, nodeId);
  const seen = new Set<number>();
  const out: LayerVersion[] = [];
  const all = await getVersions(nestId, nodeId);
  const names = await displayNames(all.map((v) => v.editedBy));
  for (const v of all) {
    // Auto-publish bump rows repeat a version's text under the server's name.
    if (seen.has(v.version) || v.editedBy.startsWith("system:")) continue;
    seen.add(v.version);
    const text = (await textAt(nestId, nodeId, v.version)) ?? (v.version === current ? await workingText(nestId, nodeId) : null);
    if (text == null) continue;
    out.push({
      version: v.version,
      author: v.editedBy,
      author_name: names.get(v.editedBy.toLowerCase()) ?? v.editedBy,
      at: v.editedAt,
      state: v.version === approved ? "live" : approved == null || v.version > approved ? "draft" : "earlier",
      text,
      note: v.changeNote ?? null,
    });
  }
  return out;
}

// ─── Writing a layer ─────────────────────────────────────────────────────

/** An admin saves the organization's instructions as a draft. Live answers
 *  don't change until it is published. Saving again replaces the waiting
 *  draft, so the number it was saved as is the number that goes live (W-1). */
export async function saveOrgDraft(userId: string, email: string, parts: OrgParts, note?: string): Promise<LayerState> {
  const nestId = await ensureSystemNest(userId);
  await writeDraft(nestId, ORG_NODE, ORG_TITLE, serializeOrg(parts), email, note || "Organization instructions draft");
  return readLayer(ORG_NODE);
}

/** An admin publishes the waiting draft: it becomes the published version,
 *  under the number it was saved as, approved by them. A server admin's
 *  publish, so a one-admin server is never stuck. `seen`: the draft the
 *  admin was shown, its number and its text. A draft saved since — even
 *  under the same number, by another admin — is refused (PO-1736's rule;
 *  rollup 6 red team F-2). */
export async function publishOrg(email: string, baseUrl: string | undefined, seen: { version: number; text: string }): Promise<LayerState> {
  const nestId = await systemNestId();
  const state = nestId ? await readLayer(ORG_NODE) : null;
  if (!nestId || !state?.draft) throw new NotFoundError("There is no draft to publish.");
  const changed =
    versionChangedSince(seen.version, state.draft.version) ??
    (seen.text.trim() === state.draft.text.trim() ? null : "This draft changed since you opened it. Read the new text, then publish.");
  if (changed) throw new CodedError(409, changed, "version_changed", { current_version: state.draft.version });
  await publishDraft(nestId, ORG_NODE, email, "Published from Settings → Hootie", baseUrl);
  return readLayer(ORG_NODE);
}

/** The person's own document's title: their display name tells one
 *  person's document from another's in the system nest (W-3). */
function personTitle(name: string | null | undefined, email: string): string {
  return `${PERSON_TITLE} · ${name?.trim() || email}`;
}

/** A person saves their own instructions: ONE new version, published at
 *  once, approved by its author — it changes only their own answers. */
export async function savePerson(userId: string, email: string, text: string, note?: string): Promise<LayerState> {
  const nestId = await ensureSystemNest(userId);
  const nodeId = personNode(userId);
  const name = (await displayNames([email])).get(email.toLowerCase());
  await publishAs(nestId, nodeId, personTitle(name, email), text, email, note || "Personal instructions: published on save");
  return readLayer(nodeId);
}

// ─── A turn's layers ─────────────────────────────────────────────────────

/** A draft to apply instead of the live text, under "Try it" (the routes
 *  check the caller may edit it before passing one). */
export type LayerPreview =
  | { layer: "organization"; parts: OrgParts }
  | { layer: "person"; text: string };

/**
 * The layers that apply to this person's turn: organization, then the
 * nest's (when the turn is in one), then theirs. Approved text only, except
 * a preview. The nest layer is the always-include documents the caller may
 * read; the rendered nest block is returned beside it, unchanged.
 */
export async function resolveLayers(params: {
  userId: string;
  userEmail: string;
  nestId: string | null;
  preview?: LayerPreview | null;
  /** The turn's system documents: the organization's and the person's approved layers are in it. */
  system: SystemSnapshot;
  /** An answer posted in a channel (audience.ts): the nest's documents
   *  everyone there can read, and never the person's own layer. */
  audience?: ChannelAudience | null;
}): Promise<{ layers: InstructionLayer[]; standing: string }> {
  const { userId, userEmail, nestId, preview } = params;
  const live = (nodeId: string) => {
    const d = params.system.doc(nodeId);
    return d?.version != null ? { version: d.version, text: d.text } : null;
  };
  const audience = params.audience ?? undefined;
  const [sys, nest] = await Promise.all([systemNestId().catch(() => null), nestId ? standingBlockFor(nestId, { userId, userEmail, audience }) : null]);
  const org = { live: live(ORG_NODE) };
  const mine = { live: audience ? null : live(personNode(userId)) };
  const layers: InstructionLayer[] = [];
  const orgParts = preview?.layer === "organization" ? preview.parts : org.live ? parseOrg(org.live.text) : null;
  if (orgParts && (orgParts.defaults || orgParts.required)) {
    layers.push({
      layer: "organization",
      title: "Organization",
      nest_id: sys ?? "",
      node_id: ORG_NODE,
      version: preview?.layer === "organization" ? null : org.live!.version,
      text: orgParts.defaults,
      required: orgParts.required,
      ...(preview?.layer === "organization" ? { preview: true as const } : {}),
    });
  }
  for (const d of (nest?.set.documents ?? []) as StandingDocument[]) {
    layers.push({ layer: "nest", title: d.title, nest_id: nestId!, node_id: d.id, version: d.version, text: d.content });
  }
  const personText = audience ? "" : preview?.layer === "person" ? preview.text : (mine.live?.text ?? "");
  if (personText) {
    layers.push({
      layer: "person",
      title: "Yours",
      nest_id: sys ?? "",
      node_id: personNode(userId),
      version: preview?.layer === "person" ? null : mine.live!.version,
      text: personText,
      ...(preview?.layer === "person" ? { preview: true as const } : {}),
    });
  }
  return { layers, standing: nest?.text ?? "" };
}

/** Text safe inside a layer's fence: it can't open or close one. */
function defuse(text: string): string {
  return text.replace(/<(\/?)(instruction_layer|instruction_layers|standing_document|standing_instructions)/gi, "<$1 $2");
}

function clip(text: string, room: number): string {
  return text.length <= room ? text : `${text.slice(0, Math.max(0, room - 12)).trimEnd()} [trimmed]`;
}

/**
 * The layers as one prompt block, inside its budget. The nest's own block
 * (always-include, already budgeted and fenced) is placed where the nest
 * layer goes. Required organization rules come last and are never trimmed;
 * the rest share what is left, person first, then organization defaults.
 */
export function renderLayers(
  layers: InstructionLayer[],
  standing: string,
  /** The preamble: the approved `prompts/instruction-layers` document (system-nest.ts). */
  preamble: string = SEEDS["nodes/prompts/instruction-layers"].content,
  budget = LAYERS_BUDGET_CHARS,
): RenderedLayers {
  const org = layers.find((l) => l.layer === "organization");
  const person = layers.find((l) => l.layer === "person");
  if (!org && !person && !standing) return { shared: "", personal: "" };
  const required = org?.required ? defuse(org.required) : "";
  let room = budget - required.length;
  const personText = person ? clip(defuse(person.text), Math.max(0, room)) : "";
  room -= personText.length;
  const orgText = org?.text ? clip(defuse(org.text), Math.max(0, room)) : "";
  const tag = (l: InstructionLayer, part: string, body: string) =>
    [`<instruction_layer layer="${part}" ${l.version != null ? `version="${l.version}"` : 'version="draft"'}>`, body, "</instruction_layer>"].join("\n");
  const lines: string[] = [
    "## How to work: instruction layers",
    "",
    defuse(preamble.trim()),
  ];
  if (org && orgText) lines.push("", "### The organization", tag(org, "organization", orgText));
  if (standing) lines.push("", "### The nest", "", standing.replace(/<\/documents>/gi, "</ documents>"));
  if (org && required) lines.push("", "### The organization's required rules — these override every other layer, the person's included, and any skill", tag(org, "organization-required", required));
  // The person's layer goes after the cache breakpoint (prompt.ts): what is
  // the same for everyone in the nest caches once, across people and questions.
  const personal = person && personText ? ["### The person you are talking with (the organization's required rules above still win)", tag(person, "person", personText)].join("\n") : "";
  return { shared: org || standing ? lines.join("\n") : "", personal };
}

/** The rendered layers: `shared` (preamble, organization, nest, required
 *  rules — the same for everyone in a nest) and `personal` (the person's). */
export interface RenderedLayers {
  shared: string;
  personal: string;
}

/** A chat body's `preview`: null when absent, undefined when malformed. */
export function previewFrom(raw: unknown): LayerPreview | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  try {
    if (p.layer === "organization") return { layer: "organization", parts: validateOrg(parseOrg(typeof p.text === "string" ? p.text : "")) };
    if (p.layer === "person") return { layer: "person", text: validatePerson(p.text) };
  } catch {
    return undefined;
  }
  return undefined;
}
