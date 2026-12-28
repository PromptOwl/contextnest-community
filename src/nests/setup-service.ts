/**
 * One Setup page per nest (PO-1635, One nest shape story 3): what the nest's
 * Setup page shows, read in one call — the template it started from, what
 * fills it (Slack conversations, distills of a site or repo), the agents that
 * keep it current, who can read it and how changes are reviewed, and where it
 * opens. REST `GET /nests/:id/setup` and MCP `context_nest_setup` both call
 * this, so an agent sees exactly what the page shows.
 *
 * Nothing new is stored. Every part is read from the store that already owns
 * it, under the gate that store already has:
 *   - template: surface_seed_applications + the recipe catalog — owner/admin
 *     (seedStatus's rule);
 *   - Slack: surface_bindings — owner/admin (listBindings' rule);
 *   - distills: distill_jobs — owner/admin see every distill of the nest; an
 *     editor sees the ones they ran (a job is a person's, getDistillJob);
 *   - agents: metacognition agents — owner/admin (manage.ts's rule); an
 *     editor learns only that the feature is on and that an owner sets them up;
 *   - access: visibility, how many people, whether review is on — read-only
 *     for an editor, changeable by owner/admin.
 *
 * Who gets Setup at all (the epic's access table): owner and admin get all
 * five sections; an editor gets Sources, Agents and a read-only Who can read
 * it; a read-only member gets no Setup (403); no access is 404, nothing said.
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { resolveNestAccess } from "../shared/access.js";
import { ForbiddenError, NotFoundError } from "../shared/errors.js";
import { isStewardshipEnabled, nestOpensOn, type NestOpensOn } from "./service.js";
import { listNestPeople } from "./people-service.js";
import { listRecipes } from "./recipe-service.js";
import { surfacesEnabled } from "../surfaces/flags.js";
import { metacognitionEnabled, listAgentViews } from "../metacognition/manage.js";
import { slackState } from "../onboarding/service.js";

export const SETUP_SECTIONS = ["template", "sources", "agents", "access", "opens-on"] as const;
export type SetupSectionId = (typeof SETUP_SECTIONS)[number];
/** What an editor (write, not owner or admin) gets: the epic's access table. */
export const EDITOR_SETUP_SECTIONS: SetupSectionId[] = ["sources", "agents", "access"];
export const SETUP_SECTION_TITLES: Record<SetupSectionId, string> = {
  template: "Template",
  sources: "Sources",
  agents: "Memory",
  access: "Who can read it",
  "opens-on": "Where it opens",
};

export const SETUP_READ_ONLY = "Setup is for the nest's owners and editors. Ask an owner or editor of this nest.";
export const SETUP_NOT_FOUND = "Nest not found.";

export interface NestSetupView {
  nest_id: string;
  /** The caller's Setup role: owner (owner or admin) or editor. */
  role: "owner" | "editor";
  sections: SetupSectionId[];
  /** Each section's title, in order (section 3 is Memory: its Learn and Forget rules). */
  section_titles: string[];
  /** Owner/admin only (null for an editor). */
  template: {
    blank: boolean;
    applied: Array<{ id: string; name: string; purpose: string | null; version: number }>;
  } | null;
  sources: {
    /** Owner/admin only (null for an editor, and when Slack is off here). */
    slack: {
      /** A Slack workspace is installed with this nest as its home. */
      connected: boolean;
      /** This person may connect Slack for the nest (the onboarding tile's rule). */
      can_connect: boolean;
      conversations: Array<{ name: string | null; kind: string; status: string }>;
    } | null;
    /** The newest run per address. An editor sees the distills they ran. */
    distills: Array<{ url: string; status: string; at: string; drafts: number; runs: number; mine: boolean }>;
  };
  agents: {
    /** Keep-current (metacognition) agents are on for this server. */
    available: boolean;
    can_manage: boolean;
    /** Owner/admin only (null for an editor, or when the feature is off). */
    list: Array<{ node_id: string; name: string; enabled: boolean; managed_by_slack: boolean }> | null;
  };
  access: {
    visibility: string;
    people: number;
    review_on: boolean;
    can_change: boolean;
  };
  /** Owner/admin only (an editor has no Where it opens section). */
  opens_on: NestOpensOn | null;
}

type Permission = "none" | "read" | "write" | "admin" | "owner";

/**
 * Who gets Setup, and which sections, for a nest-wide permission
 * (resolveNestAccess's). THE rule: this route and its MCP twin refuse by it,
 * and the nest read (`GET /nests/:id`, `setup`) hands the same answer to the
 * app, which shows the Setup entry by it and keeps no rule of its own. Null:
 * no Setup (a read-only member, whatever steward role they hold).
 */
export function setupAccessOf(permission: string): { role: NestSetupView["role"]; sections: SetupSectionId[] } | null {
  // Open mode has one anonymous admin, as on every other nest route.
  const p = config.AUTH_MODE === "open" ? "owner" : permission;
  if (p === "owner" || p === "admin") return { role: "owner", sections: [...SETUP_SECTIONS] };
  if (p === "write") return { role: "editor", sections: [...EDITOR_SETUP_SECTIONS] };
  return null;
}

async function templatePart(nestId: string, userId: string): Promise<NonNullable<NestSetupView["template"]>> {
  const rows = (await getDb()
    .all("SELECT seed_id, seed_version, library_nest_id FROM surface_seed_applications WHERE nest_id = ? ORDER BY applied_at, seed_id", [nestId])
    .catch((err) => {
      console.error(`[setup] could not read the template of nest ${nestId}:`, err);
      return [];
    })) as Array<{ seed_id: string; seed_version: number; library_nest_id: string | null }>;
  if (!rows.length) return { blank: true, applied: [] };
  // Names from the recipe catalog the caller can read; a seed that is not a
  // recipe (or no longer readable) keeps its id as its name.
  const catalog = await listRecipes(userId).catch((err) => {
    console.error(`[setup] could not read the recipe catalog for nest ${nestId}:`, err);
    return [];
  });
  return {
    blank: false,
    applied: rows.map((r) => {
      const ref = r.library_nest_id ? `${r.library_nest_id}:${r.seed_id}` : r.seed_id;
      const known = catalog.find((c) => c.id === ref || c.id === r.seed_id);
      return { id: r.seed_id, name: known?.name ?? r.seed_id, purpose: known?.purpose ?? null, version: Number(r.seed_version) };
    }),
  };
}

async function slackPart(nestId: string, userId: string): Promise<NestSetupView["sources"]["slack"]> {
  if (!surfacesEnabled()) return null;
  const state = await slackState(userId, nestId);
  const rows = (await getDb().all(
    "SELECT conversation_name, conversation_kind, status FROM surface_bindings WHERE nest_id = ? AND status <> 'removed' ORDER BY created_at",
    [nestId],
  )) as Array<{ conversation_name: string | null; conversation_kind: string; status: string }>;
  return {
    connected: state.connected,
    can_connect: state.can_connect,
    conversations: rows.map((r) => ({ name: r.conversation_name, kind: r.conversation_kind, status: r.status })),
  };
}

async function distillPart(nestId: string, userId: string, all: boolean): Promise<NestSetupView["sources"]["distills"]> {
  const rows = (await getDb().all(
    all
      ? "SELECT url, status, user_id, nodes_json, created_at FROM distill_jobs WHERE nest_id = ? ORDER BY created_at DESC"
      : "SELECT url, status, user_id, nodes_json, created_at FROM distill_jobs WHERE nest_id = ? AND user_id = ? ORDER BY created_at DESC",
    all ? [nestId] : [nestId, userId],
  )) as Array<{ url: string; status: string; user_id: string; nodes_json: string; created_at: string }>;
  const byUrl = new Map<string, NestSetupView["sources"]["distills"][number]>();
  for (const r of rows) {
    const seen = byUrl.get(r.url);
    if (seen) {
      seen.runs += 1;
      continue;
    }
    let drafts = 0;
    try {
      const nodes = JSON.parse(r.nodes_json);
      drafts = Array.isArray(nodes) ? nodes.length : 0;
    } catch {
      drafts = 0;
    }
    byUrl.set(r.url, { url: r.url, status: r.status, at: r.created_at, drafts, runs: 1, mine: r.user_id === userId });
  }
  return [...byUrl.values()];
}

async function agentsPart(nestId: string, canManage: boolean): Promise<NestSetupView["agents"]> {
  const available = metacognitionEnabled();
  if (!available || !canManage) return { available, can_manage: canManage, list: null };
  const list = (await listAgentViews(nestId)).map((a: any) => ({
    node_id: String(a.node_id),
    name: String(a.persona?.name ?? a.node_id),
    enabled: a.enabled !== false,
    managed_by_slack: !!a.managed_by,
  }));
  return { available, can_manage: true, list };
}

/** What the nest's Setup page shows, for this caller. Throws 404 / 403 as above. */
export async function nestSetup(nestId: string, userId: string): Promise<NestSetupView> {
  const permission = (await resolveNestAccess(nestId, userId)).permission as Permission;
  const access = setupAccessOf(permission);
  if (!access && permission === "none") throw new NotFoundError(SETUP_NOT_FOUND);
  if (!access) throw new ForbiddenError(SETUP_READ_ONLY);
  const owner = access.role === "owner";
  const nest = (await getDb().get("SELECT visibility FROM nests WHERE id = ?", [nestId])) as { visibility: string } | undefined;
  if (!nest) throw new NotFoundError(SETUP_NOT_FOUND);
  const [template, slack, distills, agents, people, reviewOn, opensOn] = await Promise.all([
    owner ? templatePart(nestId, userId) : Promise.resolve(null),
    owner ? slackPart(nestId, userId) : Promise.resolve(null),
    distillPart(nestId, userId, owner),
    agentsPart(nestId, owner),
    listNestPeople(nestId),
    isStewardshipEnabled(nestId),
    owner ? nestOpensOn(nestId) : Promise.resolve(null),
  ]);
  return {
    nest_id: nestId,
    role: access.role,
    sections: access.sections,
    section_titles: access.sections.map((id) => SETUP_SECTION_TITLES[id]),
    template,
    sources: { slack, distills },
    agents,
    access: { visibility: nest.visibility, people: people.length, review_on: reviewOn, can_change: owner },
    opens_on: opensOn,
  };
}

const VISIBILITY_LABEL: Record<string, string> = { private: "Private", org: "Organization", public: "Public" };
const VIEW_LABEL: Record<string, string> = { chat: "Chat", documents: "Documents", stream: "Stream" };

/** The Setup page as text, section by section, for an agent (context_nest_setup). */
export function nestSetupText(s: NestSetupView): string {
  const lines: string[] = [];
  let n = 0;
  for (const id of s.sections) {
    n += 1;
    const head = `${n}. ${SETUP_SECTION_TITLES[id]}`;
    if (id === "template" && s.template) {
      lines.push(`${head}: ${s.template.blank ? "started blank" : s.template.applied.map((a) => `${a.name}${a.purpose ? ` (${a.purpose})` : ""}`).join(", ")}.`);
    } else if (id === "sources") {
      const parts: string[] = [];
      if (s.sources.slack) {
        const names = s.sources.slack.conversations.map((c) => (c.name ? `#${c.name}` : c.kind));
        parts.push(names.length ? `Slack: ${names.join(", ")}` : "Slack: no conversations bound");
      }
      for (const d of s.sources.distills) parts.push(`distill of ${d.url} (${d.status}, ${d.drafts} draft${d.drafts === 1 ? "" : "s"})`);
      lines.push(`${head}: ${parts.length ? parts.join("; ") : "none yet"}. Add one with context_distill.`);
    } else if (id === "agents") {
      if (!s.agents.available) lines.push(`${head}: keep-current agents are off on this server.`);
      else if (!s.agents.list) lines.push(`${head}: an owner or admin sets up the agents that keep this nest current.`);
      else
        lines.push(
          `${head}: ${s.agents.list.length ? s.agents.list.map((a) => `${a.name}${a.enabled ? "" : " (off)"}`).join(", ") : "none yet"}. Manage with context_metacognition_*.`,
        );
    } else if (id === "access") {
      lines.push(
        `${head}: ${VISIBILITY_LABEL[s.access.visibility] ?? s.access.visibility} · ${s.access.people} ${s.access.people === 1 ? "person" : "people"} · ${s.access.review_on ? "changes need a reviewer" : "review is off"}${s.access.can_change ? "" : " (read-only for you)"}.`,
      );
    } else if (id === "opens-on" && s.opens_on) {
      lines.push(`${head}: ${VIEW_LABEL[s.opens_on]}. Change it with context_opens_on.`);
    }
  }
  return lines.join("\n");
}
