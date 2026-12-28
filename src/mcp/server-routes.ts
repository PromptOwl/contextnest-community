/**
 * Server-level agent entry point — connect ONCE to the server with one key
 * and see everything that key can touch, instead of a connection per nest:
 *
 *   GET  /llms.txt  — public agent manual: endpoints, MCP, selector grammar,
 *                     hop/skip retrieval semantics, npm packages
 *   GET  /index     — the caller's grounded nest index (markdown or json)
 *   ALL  /mcp       — stateless MCP endpoint: nest_index + cross-nest tools
 *                     that take a `nest` (id or name) argument
 *
 * Fan-out reads: `context_search`, `context_list`, `context_query`,
 * `context_overview` accept `nest` as optional — omit to query ALL accessible
 * nests and get combined results. Targeted reads (`context_get`, etc.) and
 * all writes require an explicit `nest` argument.
 *
 * Writes available here: `nest_create`, `context_create`, `context_update`,
 * `context_delete`, `context_move`, `context_submit_review`,
 * `context_request_access`. Each is gated
 * per-call by the same permission checks the per-nest endpoint uses
 * (handleToolCall's canCreateInNest / canUserEdit / canUserApprove).
 *
 * Metacognition (`context_metacognition_*`) is per-nest only: what a run does
 * depends on the agent's saved config, so a tool list can't show it up front,
 * and this is the endpoint the ChatGPT app connects to.
 *
 * Governance tools that manage people or nest settings (`context_approve`,
 * `context_reject`, `context_share_nest`, `context_stewards`, etc.) stay on
 * the per-nest endpoint only.
 */
import { Hono } from "hono";
import { mcpNoStream, readKeyToolView, readOnlyKeyRefusal } from "./routes.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import type { Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { AuthEnv } from "../auth/middleware.js";
import { engineCache } from "../nodes/engine.js";
import { getDb } from "../db/client.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { config } from "../config.js";
import { requestBaseUrl } from "../shared/base-url.js";
import {
  attributeRequest,
  connectionClient,
  type ClientMetadata,
} from "../shared/client-metadata.js";
import {
  resolveNestPermission,
  permissionLevel,
  type NestPermission,
} from "../shared/access.js";
import {
  listNests,
  listSharedNests,
  listPublicNests,
  createNest,
  pinnedNestIds,
  documentCountsByNest,
} from "../nests/service.js";
import { ValidationError, ForbiddenError, NotFoundError } from "../shared/errors.js";
import { applyRecipe, assertRecipe, parseRecipeRef, recipeAppliedText } from "../nests/recipe-service.js";
import {
  handleToolCall,
  normalizeSearchLimit,
  toCallToolResult,
  TOOL_DEFINITIONS,
  headlessToolError,
  MCP_READ_TOOLS,
  toolShape,
  toolError,
  type ToolResult,
} from "./tools.js";
import { isReadAction, toolAnnotations, toolTitle } from "./annotations.js";
import { DISTILL_TOOL_DEFINITIONS, handleDistillTool, isDistillTool, withheldTools, type DistillToolContext } from "./distill-tools.js";
import { STREAM_TOOL, streamToolEnabled, streamToolResult } from "./stream-tool.js";
import { NEST_PIN_TOOL, NEST_PIN_TOOL_DEFINITION, nestPinToolResult } from "./nest-pin-tool.js";
import {
  APP_PIN_TOOL,
  APP_PINS_TOOL,
  APP_PIN_TOOL_DEFINITIONS,
  appPinToolResult,
  appPinsToolResult,
} from "./app-pin-tools.js";
import { resolveNestAccess } from "../shared/access.js";
import { SERVICE_VERSION } from "../shared/version.js";
import type { Nest } from "../shared/types.js";
import { readOnlyMessage } from "../auth/license-copy.js";
import { licensedReadsAllowed, writesAllowed } from "../auth/free-tier.js";
import { AGENT_ORG_TOOL_DEFINITIONS, isAgentOrgTool, runAgentOrgTool } from "./agent-tools.js";
import { HEADLESS_READER_SERVER_TOOLS, isHeadlessIdentity } from "../auth/headless.js";
import { isSystemUser } from "../auth/systems.js";
import { ONBOARDING_READ_TOOL_NAMES, ONBOARDING_TOOL_DEFINITIONS, ONBOARDING_TOOL_NAMES, handleOnboardingTool } from "./onboarding-tools.js";
import { logTraceEvent } from "../telemetry/trace-log.js";
import { HOOTIE_INSTRUCTIONS_TOOL, HOOTIE_INSTRUCTIONS_TOOL_DEFINITIONS, handleHootieInstructionsTool } from "./hootie-instructions-tool.js";
import { APPEARANCE_READ_TOOL_NAMES, APPEARANCE_TOOL_DEFINITIONS, APPEARANCE_TOOL_NAMES, handleAppearanceTool } from "./appearance-tools.js";
import { TEMPLATE_READ_TOOL_NAMES, TEMPLATE_TOOL_DEFINITIONS, TEMPLATE_TOOL_NAMES, handleTemplateTool } from "./template-tools.js";
import { isInitializeRequest, nestConnectInstructions, peekJsonRpc, serverConnectInstructions } from "./connect-instructions.js";
import { ASK_NEST_TOOL, ASK_NEST_TOOL_DEFINITION, askReadOnlyRefusal } from "./nest-agent-tools.js";
import { MY_WORK_TOOL_DEFINITIONS, isMyWorkTool, runMyWorkTool } from "./my-work-tools.js";
import { SERVICE_DESK_READ_TOOL_NAMES, SERVICE_DESK_TOOLS, SERVICE_DESK_TOOL_DEFINITIONS, isServiceDeskTool } from "./service-desk-tools.js";
import { settingsPatchGiven } from "../email-nest/service-desk.js";
import { EMAIL_SETTINGS_TOOL, EMAIL_SETTINGS_TOOL_DEFINITION, NEST_EMAIL_TOOL, NEST_EMAIL_TOOL_DEFINITION, emailToolWrites, runEmailSettingsTool } from "./nest-email-tool.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { nestWebUrl } from "../shared/web-links.js";

// Server-level tools that mutate. The top-level /mcp route carries no
// suspend/license middleware (unlike the per-nest access guard), so the
// kill-switch + license gates that every per-nest write honors must be
// enforced here or these two writes would bypass both. Reads stay open when
// suspended/unlicensed, matching the REST policy. The distill tools are not
// here: their gate goes by action (distill-tools.ts).
export const SERVER_WRITE_TOOLS = new Set([
  "nest_create",
  NEST_PIN_TOOL,
  APP_PIN_TOOL,
  "context_onboarding_update",
  "context_create",
  "context_upload",
  "context_update",
  "context_delete",
  "context_move",
  "context_archive",
  "context_unarchive",
  "context_submit_review",
  "context_request_access",
  "context_task_log",
  "context_bulk_update",
  "context_board_rank",
  // Service desk writes (settings is per call: see serverCallNeedsWrite).
  SERVICE_DESK_TOOLS.set,
  SERVICE_DESK_TOOLS.reply,
  SERVICE_DESK_TOOLS.note,
  SERVICE_DESK_TOOLS.heldAccept,
  SERVICE_DESK_TOOLS.heldDrop,
]);

// Server-level reads REST licenses even on GET (the nestsApp gate's
// isGovernance list and GET /me/stream): version history. The per-nest
// /nests/:id/mcp is a POST behind that gate already; this route is not.
// Keep in step with isGovernance in src/app.ts: a server-level tool that
// serves one of those governance views belongs here.
export const SERVER_LICENSED_READ_TOOLS = new Set<string>([STREAM_TOOL, "context_versions"]);

// Read tools that support fan-out when `nest` is omitted — search/list/query/overview
// across ALL accessible nests. Tools that need an exact target (get, resolve, comments)
// still require nest to be specified.
const FANOUT_READ_TOOLS = new Set([
  "context_search",
  "context_list",
  "context_query",
  "context_overview",
]);

async function getUserEmail(userId: string): Promise<string> {
  const db = getDb();
  const user = (await db.get("SELECT email FROM users WHERE id = ?", [
    userId,
  ])) as { email: string } | undefined;
  return user?.email || "anonymous@localhost";
}

async function canRead(nestId: string, userId: string): Promise<boolean> {
  if (config.AUTH_MODE === "open") return true;
  const perm = await resolveNestPermission(nestId, userId);
  return permissionLevel(perm) >= permissionLevel("read");
}

/**
 * Resolve a `nest` argument — id first, then case-insensitive name/slug.
 *
 * Name/slug are unique only per-owner (UNIQUE(user_id, slug)), so a global
 * name lookup can return several rows once two owners pick the same name.
 * When that happens, disambiguate to the nests THIS caller can actually read:
 * otherwise one user creating a same-named nest would silently break another
 * user's name-based resolution ("Deal Brain" suddenly stops resolving). The
 * final canRead gate in handleServerToolCall still governs the read itself.
 */
export async function resolveNestRef(
  ref: string,
  userId: string,
): Promise<Nest | null> {
  const db = getDb();
  // Archived nests resolve to nothing here, by id or by name: they are absent
  // from the agent index, so serving one to a caller who happens to know the
  // reference would be the one way an archived nest could still feed an agent.
  const byId = (await db.get(
    "SELECT * FROM nests WHERE id = ? AND archived_at IS NULL",
    [ref],
  )) as Nest | undefined;
  if (byId) return byId;
  const byName = (await db.all(
    `SELECT * FROM nests
      WHERE archived_at IS NULL
        AND (LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?))`,
    [ref, ref],
  )) as Nest[];
  if (byName.length <= 1) return byName[0] ?? null;
  // Collision across owners — keep only what the caller can read and require
  // an unambiguous single match among those.
  const readable = (
    await Promise.all(
      byName.map(async (n) => ((await canRead(n.id, userId)) ? n : null)),
    )
  ).filter((n): n is Nest => n !== null);
  return readable.length === 1 ? readable[0] : null;
}

export interface IndexedNest {
  id: string;
  name: string;
  description: string | null;
  visibility: string;
  permission: NestPermission | "owner";
  document_count: number | null;
  /** The caller pinned this nest (PO-1441) — GET /nests `pinned`. */
  pinned: boolean;
  /** The nest's page in the web app — the link for a person (PO-1336).
   *  Absent when the server's public address is unknown. */
  web_url?: string;
}

/** Who a credential speaks for — exactly id, email, name (PO-1983). */
export type CallerIdentity = { id: string; email: string; name: string | null };

/**
 * The person behind the caller's credential, for GET /index and nest_index.
 * Open mode's shared anonymous user is nobody, so it gets none.
 */
export async function callerIdentity(userId: string | undefined): Promise<CallerIdentity | undefined> {
  if (!userId || userId === ANON_USER_ID) return undefined;
  const row = (await getDb().get("SELECT id, email, name FROM users WHERE id = ?", [userId])) as CallerIdentity | undefined;
  return row ? { id: row.id, email: row.email, name: row.name } : undefined;
}

/**
 * The caller's grounded nest index — one entry per nest their credentials
 * can read, deduped, restricted to the key's nest scope when present.
 * Shared by GET /index and the MCP nest_index tool.
 */
export async function buildNestIndex(
  userId: string,
  nestScope: string | null,
  /** Public origin for `web_url`; omitted = no web links. */
  baseUrl?: string,
): Promise<IndexedNest[]> {
  const [owned, shared, publicExtras, pinned] = await Promise.all([
    listNests(userId),
    listSharedNests(userId),
    listPublicNests(userId),
    pinnedNestIds(userId),
  ]);
  const seen = new Set<string>();
  const rows: Nest[] = [];
  for (const n of [...owned, ...shared, ...publicExtras]) {
    if (seen.has(n.id)) continue;
    if (nestScope && n.id !== nestScope) continue;
    seen.add(n.id);
    rows.push(n);
  }
  // Doc counts in one grouped query, the same one the dashboard's GET /nests
  // uses. Counting by a filesystem scan per nest (every document read off the
  // bucket mount) made this index slower with every nest a user could reach,
  // until callers like The Owl's chat page timed out on it. The derived
  // `— Annotations` projections are left out, like every listing does.
  // Scoped to the caller's nests. Best-effort, like the scan it replaced: a
  // failed count reads as unknown (null), never takes the index down.
  let docsByNest: Map<string, number> | null = new Map();
  if (rows.length) {
    try {
      const counts = await documentCountsByNest(rows.map((n) => n.id));
      docsByNest = new Map([...counts].map(([id, v]) => [id, v.count]));
    } catch (err) {
      console.error("[index] document counts unavailable:", err);
      docsByNest = null;
    }
  }
  return Promise.all(
    rows.map(async (n) => {
      let permission: NestPermission = "read";
      try {
        permission =
          config.AUTH_MODE === "open"
            ? "owner"
            : await resolveNestPermission(n.id, userId);
      } catch {
        /* keep the conservative default */
      }
      const webUrl = nestWebUrl(baseUrl, n.id);
      return {
        id: n.id,
        name: n.name,
        description: n.description,
        visibility: n.visibility,
        permission,
        // No version rows = an empty nest, so 0; null only when the count failed.
        document_count: docsByNest ? (docsByNest.get(n.id) ?? 0) : null,
        pinned: pinned.has(n.id),
        ...(webUrl ? { web_url: webUrl } : {}),
      };
    }),
  );
}

export function renderNestIndexMarkdown(
  nests: IndexedNest[],
  baseUrl: string,
): string {
  const lines = [
    "# Nest index",
    "",
    `${nests.length} nest${nests.length === 1 ? "" : "s"} accessible with these credentials. Full interaction manual: ${baseUrl}/llms.txt`,
    "",
    // Which URL is for whom (PO-1336): an agent asked for "the link" used to
    // hand a person the API address, which a browser cannot open.
    `Links: "web" is the link for people — give that one to a person who asks for a link to a nest. A single document is \`<web link>?doc=<node id, URL-encoded>\`. The "retrieve", "mcp" and "export" URLs are for agents and programs only; they do not open in a browser.`,
    "",
  ];
  for (const n of nests) {
    lines.push(`## ${n.name}`);
    lines.push("");
    lines.push(`- id: \`${n.id}\``);
    if (n.pinned) lines.push("- pinned: yes");
    if (n.description) lines.push(`- description: ${n.description}`);
    lines.push(`- permission: ${n.permission} · visibility: ${n.visibility}`);
    if (n.document_count !== null)
      lines.push(`- documents: ${n.document_count}`);
    const web = n.web_url || nestWebUrl(baseUrl, n.id);
    if (web) lines.push(`- web (for people): ${web}`);
    lines.push(
      `- for agents: retrieve: \`POST ${baseUrl}/nests/${n.id}/context\` · mcp: \`${baseUrl}/nests/${n.id}/mcp\` · export: \`${baseUrl}/nests/${n.id}/export?format=markdown\``,
    );
    lines.push("");
  }
  return lines.join("\n");
}

// ─── Server-level MCP ────────────────────────────────────────────────────

const NEST_ARG = {
  nest: {
    type: "string",
    description: "Target nest — id, or exact name/slug (case-insensitive)",
  },
} as const;

// Optional nest argument for fan-out read tools — omit to search/list across all nests
const NEST_ARG_OPTIONAL = {
  nest: {
    type: "string",
    description:
      "Target nest — id or name. Omit to search/list across ALL accessible nests.",
  },
} as const;

/**
 * Per-nest tools the server-level endpoint also serves, with a `nest` arg
 * added. Their schemas and descriptions are the PER-NEST definitions, not
 * copies: the hand-kept subset drifted (no `status`/`approved_only` on list,
 * no context_versions at all) and the SDK silently strips keys a schema
 * doesn't declare, so `ctx` could send a field that vanished while the call
 * reported success.
 */
const SERVER_NEST_TOOLS = [
  // Fan-out reads — `nest` optional: omit it to span every accessible nest.
  ...FANOUT_READ_TOOLS,
  // Targeted reads and writes — `nest` required.
  "context_get",
  "context_resolve",
  "context_comments",
  "context_versions",
  "context_pull_log",
  "context_create",
  "context_upload",
  "context_update",
  "context_delete",
  "context_move",
  "context_archive",
  "context_unarchive",
  "context_submit_review",
  "context_request_access",
  "context_task_log",
  "context_relations",
  "context_add_relation",
  "context_remove_relation",
  "context_boards",
  "context_board_items",
  "context_bulk_update",
  "context_board_rank",
  // po-1214 — `nest` optional: omitted, it is the caller's whole stream (one
  // merged, newest-first feed, not a per-nest fan-out).
  STREAM_TOOL,
  // Email a nest §7.7: a nest's instructions, asking it, and your email switch.
  "context_init",
  ASK_NEST_TOOL,
  NEST_EMAIL_TOOL,
  // Service desk (offered while SERVICE_DESK_ENABLED): `nest` required; the
  // per-nest handler does the same access checks as /nests/:id/mcp.
  ...Object.values(SERVICE_DESK_TOOLS),
];

/** Where a SERVER_NEST_TOOLS entry's per-nest definition lives. */
const PER_NEST_DEFINITIONS: Array<{ name: string; description: string; inputSchema: unknown }> = [
  ...TOOL_DEFINITIONS,
  ...DISTILL_TOOL_DEFINITIONS,
  ASK_NEST_TOOL_DEFINITION,
  NEST_EMAIL_TOOL_DEFINITION,
  ...SERVICE_DESK_TOOL_DEFINITIONS,
];

/** `nest` on a nest deep link (/mcp/nests/<id>): optional, the path's nest. */
const NEST_ARG_SCOPED = {
  nest: {
    type: "string",
    description: "Target nest — id or name. Defaults to this connection's nest.",
  },
} as const;

/**
 * A per-nest tool as the server-level endpoint offers it: with a `nest`
 * argument. `scoped` is the nest deep link, where `nest` defaults to the
 * path's nest. The description is read when a list is built (a getter), so a
 * tool whose description names the branded assistant stays current.
 */
export function withNestArg(tool: { name: string; description: string; inputSchema: unknown }, scoped = false) {
  const fanout = FANOUT_READ_TOOLS.has(tool.name) || tool.name === STREAM_TOOL;
  const schema = tool.inputSchema as { properties?: object; required?: string[] };
  const optional = isDistillTool(tool.name) && tool.name !== "context_distill";
  const nestArg = scoped ? NEST_ARG_SCOPED : fanout ? NEST_ARG_OPTIONAL : NEST_ARG;
  return {
    name: tool.name,
    get description(): string {
      if (scoped) return `${tool.description} On this nest's connection, \`nest\` defaults to this connection's nest.`;
      if (optional) return `${tool.description} On this server-level endpoint, nest (id, name or slug) keeps it to one nest.`;
      return fanout
        ? `${tool.description} On this server-level endpoint, omit \`nest\` to run it across ALL accessible nests (each hit names its nest).`
        : `${tool.description} On this server-level endpoint, \`nest\` (id, name or slug) is required.`;
    },
    inputSchema: {
      ...schema,
      properties: { ...nestArg, ...schema.properties },
      required: [...(fanout || scoped || optional ? [] : ["nest"]), ...(schema.required ?? [])],
    },
  };
}

export const SERVER_TOOL_DEFINITIONS = [
  {
    name: "nest_index",
    description:
      "List every nest these credentials can read, with name, id, permission and document count, and who you are signed in as. Call this FIRST.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "nest_create",
    description:
      "Create a new nest owned by the caller. Returns the new nest's id — target it with the other tools afterwards.",
    inputSchema: {
      type: "object" as const,
      properties: {
        name: { type: "string", description: "Nest name" },
        description: { type: "string", description: "Optional description" },
        recipe: {
          type: "string",
          description:
            "Optional recipe id from context_recipes (product-factory, gtm-factory, operations, ideation): the nest starts with its folders, documents, boards, channels and suggested agents. Default blank.",
        },
      },
      required: ["name"],
    },
  },
  // Pin a nest for the caller (PO-1441); nest_index is the list side.
  NEST_PIN_TOOL_DEFINITION,
  // App tiles on Home and a nest's front (PO-1613).
  ...APP_PIN_TOOL_DEFINITIONS,
  ...SERVER_NEST_TOOLS.map((name) => {
    const tool = PER_NEST_DEFINITIONS.find((t) => t.name === name);
    if (!tool) throw new Error(`server-level tool ${name} has no per-nest definition`);
    return withNestArg(tool);
  }),
  // First-run onboarding (PO-1185): the person's own state, server-level only.
  ...ONBOARDING_TOOL_DEFINITIONS,
  // Distill (PO-1955): a start names its nest; jobs and schedules are the caller's own, in every nest.
  ...DISTILL_TOOL_DEFINITIONS.map((t) => withNestArg(t)),
  // Server appearance (PO-1430): the navigation rail color, server-level only.
  ...APPEARANCE_TOOL_DEFINITIONS,
  // Hootie's instruction layers (PO-1656): the caller's own and the organization's.
  ...HOOTIE_INSTRUCTIONS_TOOL_DEFINITIONS,
  // How often you get email (Email a nest, prd-s4 §12): your account, server level.
  EMAIL_SETTINGS_TOOL_DEFINITION,
  // Your work queue across every nest you read (PO-1180), as Hootie has it
  // (hootie/mcp-provider.ts); a nest-scoped credential sees its nest only.
  ...MY_WORK_TOOL_DEFINITIONS,
  // Nest templates (PO-1619, PO-1620): they name their source nest and library, so server-level.
  ...TEMPLATE_TOOL_DEFINITIONS,
  // Agent control room (po-1186): org-wide ledger + rollups (GET /ledger,
  // GET /rollups twins). Advertised only while the workflow plane is on.
  ...AGENT_ORG_TOOL_DEFINITIONS,
];

/**
 * The tools an OAuth grant may call with only `nests:read`.
 *
 * Deliberately an ALLOW-list of read-only tools rather than a deny-list of
 * writes: a tool added later and forgotten about defaults to requiring
 * `nests:write`, which fails closed. The reverse would silently hand every new
 * write tool to read-only grants.
 *
 * Only OAuth callers are affected. A cnst_ key or an MCP ticket carries no
 * scope and keeps doing whatever the user themselves can do.
 */
const READ_ONLY_SERVER_TOOLS = new Set([
  "nest_index",
  ...ONBOARDING_READ_TOOL_NAMES,
  "context_distill_jobs",
  ...APPEARANCE_READ_TOOL_NAMES,
  ...TEMPLATE_READ_TOOL_NAMES,
  "context_agent_ledger_org",
  "context_agent_rollups_org",
  "context_init",
  "context_query",
  "context_search",
  "context_list",
  "context_overview",
  "context_get",
  "context_resolve",
  "context_comments",
  "context_versions",
  "context_pull_log",
  "context_boards",
  "context_board_items",
  ...SERVICE_DESK_READ_TOOL_NAMES.filter((n) => n !== SERVICE_DESK_TOOLS.settings),
  STREAM_TOOL,
  APP_PINS_TOOL,
  ...MY_WORK_TOOL_DEFINITIONS.map((t) => t.name),
]);

/** Does the tool, or with `args` this call of it, need `nests:write`?
 *  Exported so a test can assert every defined tool is classified. */
export function serverToolNeedsWrite(name: string, args?: Record<string, unknown>): boolean {
  return !READ_ONLY_SERVER_TOOLS.has(name) && !isReadAction(name, args);
}

/**
 * Does this grant reach this tool?
 *
 * `nests:write` implies `nests:read` — a grant that may create documents but
 * not read them is useless, and treating them as disjoint let a write-only
 * grant read everything while its consent screen mentioned only writing.
 * Both directions are checked here so neither can be forgotten again.
 */
export function scopeAllows(granted: string[], toolName: string, args?: Record<string, unknown>): boolean {
  const canWrite = granted.includes("nests:write");
  const canRead = canWrite || granted.includes("nests:read");
  return serverCallNeedsWrite(toolName, args) ? canWrite : canRead;
}

/**
 * Per call, for the one dual tool on the server surface whose read and write
 * differ only by an argument: reading your nest email switch needs
 * `nests:read`; setting it (`subscribed` given) needs `nests:write`.
 */
function serverCallNeedsWrite(toolName: string, args?: Record<string, unknown>): boolean {
  if (toolName === NEST_EMAIL_TOOL || toolName === EMAIL_SETTINGS_TOOL) return emailToolWrites(toolName, args);
  // Desk settings: reading them is a read, changing any of them a write.
  if (toolName === SERVICE_DESK_TOOLS.settings) return settingsPatchGiven(args ?? {});
  return serverToolNeedsWrite(toolName, args);
}

export async function handleServerToolCall(
  toolName: string,
  args: any,
  userId: string,
  userEmail: string,
  nestScope: string | null,
  baseUrl: string,
  apiKeyId: string | null,
  apiKeyLabel: string | null,
  client?: ClientMetadata,
  headless = false,
  capability: "read" | "write" = "write",
  /** A person's own full credential (CU-wdqcq05rz6) — see McpToolContext. */
  contributorCredential = false,
  /** What the /mcp address knows of the call. Without it the caller is Hootie:
   *  the person's own session, or a turn that a key started. */
  via: Pick<DistillToolContext, "surface" | "ownCredential" | "capability" | "nestDefaults"> = { surface: "hootie", ownCredential: contributorCredential, capability },
): Promise<ToolResult> {
  /** A nest the caller reads, by id, name or slug. */
  const readableNest = async (ref: string) => {
    const nest = await resolveNestRef(ref, userId);
    return nest && (await canRead(nest.id, userId)) ? nest : null;
  };
  /** One row on the activity trace, for the tools that don't go through handleToolCall's logger. */
  const traced = async (run: Promise<ToolResult>): Promise<ToolResult> => {
    const started = Date.now();
    const out = await run;
    void logTraceEvent({ kind: "mcp", tool: toolName, nestId: null, userId, userEmail, status: typeof out !== "string" && out.isError ? 400 : 200, durationMs: Date.now() - started, client });
    return out;
  };
  // Headless access keys (CU-wdqcq0314u): nest_create and every other
  // server-only tool are refused here; per-nest tools are re-checked in
  // handleToolCall.
  if (headless && !HEADLESS_READER_SERVER_TOOLS.has(toolName)) {
    return headlessToolError(toolName);
  }
  // Distill (PO-1955): its handler checks the credential, the license and the nest, by action.
  if (isDistillTool(toolName)) {
    return traced(handleDistillTool(toolName, args ?? {}, { userId, userEmail, baseUrl, nestScope, resolveNest: readableNest, ...via }));
  }
  // CAPABILITY GATE (read-only keys) for the server tools handled inline here
  // (nest_index is read; nest_create is a write). The nest-parameterized tools
  // route through handleToolCall → runTool, whose own capability gate covers
  // them (incl. the context_create bootstrap write).
  if (capability === "read" && !MCP_READ_TOOLS.has(toolName)) {
    if (toolName === ASK_NEST_TOOL) return toolError(askReadOnlyRefusal("key"), "UNAUTHORIZED_ACTION");
    return `This API key is read-only and cannot call "${toolName}". Read-only keys may only read, query, search, and export. Mint a read-write key for changes.`;
  }
  if (isAgentOrgTool(toolName)) {
    return runAgentOrgTool(toolName, args, { userId, apiKeyId, nestScope, capability });
  }
  if (toolName === "nest_index") {
    const nests = await buildNestIndex(userId, nestScope, baseUrl);
    const me = await callerIdentity(userId);
    // `data` is what `ctx vault list` reads to list each nest as `<alias>/<nest>`;
    // `me` is the person the credential speaks for (PO-1983, twin of GET /index).
    const data = { nests, ...(me ? { me } : {}) };
    // Some clients pass only the text to the model, so it names the caller too.
    const signedIn = me ? `\n\nSigned in as ${me.name ? `${me.name} <${me.email}>` : me.email}` : "";
    if (!nests.length) return { text: `No nests accessible with these credentials.${signedIn}`, data };
    return { text: `${renderNestIndexMarkdown(nests, baseUrl)}${signedIn}`, data };
  }

  // Kill-switch + license gate for writes — parity with per-nest write path
  // (both ask writesAllowed, so the Free tier applies here too).
  if (SERVER_WRITE_TOOLS.has(toolName) && !(await writesAllowed())) {
    return readOnlyMessage(userId);
  }
  // Licensed reads (po-1375): version history is a governance view REST
  // licenses even on GET — GET /me/stream and GET …/versions answer 503 via
  // readOnlyDenial when the license is not valid and writes are not allowed
  // (past the Free tier, suspended, or offline-locked). Same predicate here.
  if (SERVER_LICENSED_READ_TOOLS.has(toolName) && !(await licensedReadsAllowed())) {
    return readOnlyMessage(userId, "version history is unavailable");
  }

  // Server appearance (PO-1430): reads for anyone, writes for a server admin
  // (checked inside, the same gate as PATCH /admin/settings).
  // The write is audited like PATCH /admin/settings: one MCP row on the
  // activity trace (these tools don't go through handleToolCall's logger).
  if (APPEARANCE_TOOL_NAMES.has(toolName)) {
    const started = Date.now();
    const { result: out, status } = await handleAppearanceTool(toolName, args ?? {}, { userId, nestScope });
    void logTraceEvent({
      kind: "mcp",
      tool: toolName,
      nestId: null,
      userId,
      userEmail,
      status,
      durationMs: Date.now() - started,
      client,
    });
    return out;
  }

  // Your email settings (Email a nest): the same rules as /me/email-settings.
  // A nest-scoped key sees and changes only its nest.
  if (toolName === EMAIL_SETTINGS_TOOL) {
    const started = Date.now();
    const out = await runEmailSettingsTool(args ?? {}, { userId, capability, onlyNestId: nestScope, perNest: false, keyScoped: !!nestScope });
    void logTraceEvent({ kind: "mcp", tool: toolName, nestId: null, userId, userEmail, status: typeof out !== "string" && out.isError ? 400 : 200, durationMs: Date.now() - started, client });
    return out;
  }

  // Hootie's instruction layers (PO-1656): the same rules as /hootie/instructions.
  if (toolName === HOOTIE_INSTRUCTIONS_TOOL) {
    return traced(handleHootieInstructionsTool(args ?? {}, { userId, userEmail, nestScope }));
  }

  if (TEMPLATE_TOOL_NAMES.has(toolName)) {
    return traced(handleTemplateTool(toolName, args ?? {}, { userId, nestScope, contributorCredential: contributorCredential === true }));
  }

  if (ONBOARDING_TOOL_NAMES.has(toolName)) {
    return handleOnboardingTool(toolName, args ?? {}, {
      userId,
      userEmail,
      baseUrl,
      nestScope,
      contributorCredential,
      apiKeyId,
      resolveNest: readableNest,
    });
  }

  if (toolName === "nest_create") {
    if (nestScope) {
      return "This credential is scoped to a single nest and cannot create new ones.";
    }
    // A named system works inside the nests it was granted; it never creates
    // (and so never owns) one (CU-wdqcq0538g).
    if (await isSystemUser(userId)) {
      return "A system key cannot create nests. Ask a nest admin to grant this system the nest it needs.";
    }
    try {
      // A recipe (PO-1411) is checked before the nest exists, as in POST /nests.
      const ref = parseRecipeRef(args.recipe);
      if (ref) await assertRecipe(ref, userId);
      const nest = await createNest(
        userId,
        String(args.name ?? ""),
        args.description ? String(args.description) : undefined,
      );
      const web = nestWebUrl(baseUrl, nest.id);
      const created = `Created nest "${nest.name}" (id: ${nest.id}). Add documents with context_create, retrieve with the other tools.${web ? ` Open in the web app (the link for people): ${web}` : ""}`;
      if (!ref) return created;
      // MCP is an agent surface whatever it authenticated with (S7-R2 M1).
      const recipe = await applyRecipe(nest.id, ref, userId, { keyId: apiKeyId ?? null, agentSurface: true });
      return { text: `${created}\n${recipeAppliedText(recipe)}`, data: { nest: { id: nest.id, name: nest.name }, recipe } } as ToolResult;
    } catch (err) {
      if (err instanceof ValidationError || err instanceof ForbiddenError || err instanceof NotFoundError) return err.message;
      throw err;
    }
  }

  if (toolName === NEST_PIN_TOOL) {
    return nestPinToolResult(args ?? {}, {
      userId,
      nestScope,
      resolveNest: readableNest,
    });
  }

  if (toolName === APP_PINS_TOOL || toolName === APP_PIN_TOOL) {
    const ctx = {
      userId,
      userEmail,
      nestScope,
      baseUrl,
      // A nest the caller reaches at all: a member, or a document/folder grant
      // (the pins read filter then narrows it to the views they can read).
      resolveNest: async (ref: string) => {
        const nest = await resolveNestRef(ref, userId);
        if (!nest) return null;
        if (config.AUTH_MODE === "open") return nest;
        const access = await resolveNestAccess(nest.id, userId);
        return access.exists && (access.permission !== "none" || access.hasGrant) ? nest : null;
      },
    };
    return toolName === APP_PINS_TOOL ? appPinsToolResult(args ?? {}, ctx) : appPinToolResult(args ?? {}, ctx);
  }

  // My Work across nests; a nest-scoped credential sees only its nest.
  if (isMyWorkTool(toolName)) {
    return runMyWorkTool(toolName, args ?? {}, { userId, userEmail, nestId: nestScope ?? "", crossNest: !nestScope, client });
  }

  // ─── The document stream across nests (po-1214) ────────────────────────
  // One merged feed through the same reader GET /me/stream uses. A
  // nest-scoped credential reads only its nest.
  if (toolName === STREAM_TOOL && !args.nest) {
    if (!streamToolEnabled()) return "The document stream is not enabled on this server (EXPERIMENTAL_DOC_STREAM).";
    return streamToolResult(userId, userEmail, args, nestScope ?? undefined);
  }

  // ─── Fan-out reads when nest is omitted ────────────────────────────────
  // For search/list/query/overview: run across ALL accessible nests and combine.
  // A nest-scoped credential or a nest deep link: `nest` defaults to its nest
  // (fan-out reads already span just that nest).
  const nestArg = args.nest || (FANOUT_READ_TOOLS.has(toolName) ? undefined : nestScope);
  if (!nestArg && FANOUT_READ_TOOLS.has(toolName)) {
    const nests = await buildNestIndex(userId, nestScope);
    if (!nests.length) return "No nests accessible with these credentials.";

    // Filter to nests with content (skip empty nests for fan-out)
    const nonEmpty = nests.filter((n) => (n.document_count ?? 0) > 0);

    // Run tool against each nest in parallel, combine results
    const results = await Promise.allSettled(
      nonEmpty.map(async (n) => {
        const engine = await engineCache.get(n.id);
        const result = await handleToolCall(toolName, args, {
          storage: engine.storage,
          queryEngine: engine.query,
          versionManager: engine.versions,
          nestId: n.id,
          userId,
          userEmail,
          baseUrl,
          // Same attribution the single-nest branch below passes (§9.4). A
          // fan-out read is still one call per nest on the trace, and each row
          // has to name the caller — without this the derived agent/session is
          // dropped and only an explicit `client` in the args survives.
          client,
        });
        return { nest: n, result };
      }),
    );

    // Prose for chat clients (one section per nest); `data` for `ctx`, the
    // per-nest payloads merged with every hit naming the nest it came from.
    // Failed or erroring nests are skipped (best-effort, like nest_index) —
    // unless EVERY nest errored: that is the caller's input (a malformed
    // selector, say), not an empty result, so surface the error.
    const parts: string[] = [];
    let firstError: ToolResult | undefined;
    let firstRejection: PromiseRejectedResult | undefined;
    const tag = (n: IndexedNest, items: unknown) =>
      Array.isArray(items) ? items.map((it) => ({ ...it, nest: { id: n.id, name: n.name } })) : [];
    // Per-nest lists, merged below — kept apart so no nest can crowd out the rest.
    const perNestDocs: unknown[][] = [];
    const perNestHits: unknown[][] = [];
    let count = 0;
    let nodesTraversed = 0;
    let hopsUsed = 0;
    let mode: string | undefined;
    for (const r of results) {
      if (r.status !== "fulfilled") {
        firstRejection ??= r;
        continue;
      }
      const { nest: n, result } = r.value;
      if (typeof result !== "string" && result.isError) {
        firstError ??= result;
        continue;
      }
      parts.push(`## ${n.name} (${n.id})\n\n${typeof result === "string" ? result : result.text}`);
      const d = (typeof result === "string" ? undefined : result.data) as any;
      if (!d) continue;
      perNestDocs.push(tag(n, d.documents));
      perNestHits.push(tag(n, d.results));
      count += d.count ?? 0;
      nodesTraversed += d.traversal?.nodes_traversed ?? 0;
      hopsUsed = Math.max(hopsUsed, d.traversal?.hops_used ?? 0);
      mode ??= d.traversal?.mode;
    }
    // Round-robin: each nest's first hit, then each nest's second, … Search
    // carries no relevance score to rank by across nests (per nest it is a
    // term-containment filter, title matches first), and a nest-by-nest concat
    // cut at `limit` would let the first nests fill every slot.
    const interleave = (lists: unknown[][]) => {
      const out: unknown[] = [];
      for (let i = 0; lists.some((l) => i < l.length); i++) {
        for (const l of lists) if (i < l.length) out.push(l[i]);
      }
      return out;
    };
    if (!parts.length && firstError) return firstError;
    // Same as a single-nest call that threw.
    if (!parts.length && firstRejection) throw firstRejection.reason;
    const documents = interleave(perNestDocs);
    // The caps one nest applies, over the merged set (search 20, max 200;
    // list 50) — otherwise N nests hand back N pages.
    const listLimit =
      typeof args.limit === "number" && args.limit >= 1 ? Math.floor(args.limit) : 50;
    const data =
      toolName === "context_search"
        ? { results: interleave(perNestHits).slice(0, normalizeSearchLimit(args.limit)), count }
        : toolName === "context_query"
          ? { documents, traversal: { mode: mode ?? "selector", hops_used: hopsUsed, nodes_traversed: nodesTraversed } }
          : { documents: documents.slice(0, listLimit) };

    // Overview is prose only — an empty `documents` would read as an empty vault.
    const reply = (text: string): ToolResult =>
      toolName === "context_overview" ? text : { text, data };
    if (!nonEmpty.length) {
      return reply("All accessible nests are empty. Use context_create to add documents first.");
    }
    if (!parts.length) return reply("No results found across any accessible nests.");
    return reply(parts.join("\n\n---\n\n"));
  }

  // ─── Single-nest operations (nest required) ────────────────────────────
  // One indistinguishable message for "doesn't exist", "out of key scope",
  // and "no read grant" — no existence oracle.
  const inaccessible = toolError(`Nest not found or not accessible: "${nestArg}". Use nest_index to see what these credentials can read.`, "DOCUMENT_NOT_FOUND");

  if (!nestArg) {
    // Fan-out not supported for this tool — nest is required
    return "This tool requires a `nest` argument. Use nest_index to see available nests.";
  }

  const nest = await resolveNestRef(String(nestArg), userId);
  if (!nest) return inaccessible;
  if (nestScope && nest.id !== nestScope) return inaccessible;
  if (!(await canRead(nest.id, userId))) return inaccessible;

  const engine = await engineCache.get(nest.id);
  return handleToolCall(toolName, args, {
    storage: engine.storage,
    queryEngine: engine.query,
    versionManager: engine.versions,
    nestId: nest.id,
    userId,
    userEmail,
    baseUrl,
    apiKeyId,
    apiKeyLabel,
    client,
    capability,
    contributorCredential,
  });
}

function createServerMcp(
  userId: string,
  userEmail: string,
  nestScope: string | null,
  baseUrl: string,
  apiKeyId: string | null,
  apiKeyLabel: string | null,
  c: Context<AuthEnv>,
  headless = false,
  capability: "read" | "write" = "write",
  /** Returned in the `initialize` result (connect-instructions.ts). */
  instructions?: string,
  /** A nest deep link (/mcp/nests/<id>): `nest` defaults to it, no nest_create. */
  scoped = false,
  /** Tools this identity is not offered. */
  withheld: ReadonlySet<string> = new Set(),
): McpServer {
  const server = new McpServer(
    { name: "contextnest-server", title: "ContextNest", version: SERVICE_VERSION },
    { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) },
  );

  const toolDefs = headless
    ? SERVER_TOOL_DEFINITIONS.filter((t) => HEADLESS_READER_SERVER_TOOLS.has(t.name))
    : SERVER_TOOL_DEFINITIONS;
  for (const listed of toolDefs) {
    // Read-only keys see only the read tools (handleServerToolCall still
    // refuses the writes on its own).
    if (withheld.has(listed.name)) continue;
    if (capability === "read" && !MCP_READ_TOOLS.has(listed.name)) continue;
    if (listed.name === STREAM_TOOL && !streamToolEnabled()) continue;
    if (isAgentOrgTool(listed.name) && !config.FEATURE_WORKFLOW_PLANE) continue;
    if (listed.name === ASK_NEST_TOOL && !config.HOOTIE_ENABLED) continue;
    if (isServiceDeskTool(listed.name) && !config.SERVICE_DESK_ENABLED) continue;
    if (scoped && listed.name === "nest_create") continue;
    // A read-only key sees a dual tool's read part (routes.ts readKeyToolView).
    // Account tools such as email settings and schedules keep their optional `nest`.
    const perNest = SERVER_NEST_TOOLS.includes(listed.name) || (scoped && isDistillTool(listed.name));
    const accountView = capability === "read" && (listed.name === EMAIL_SETTINGS_TOOL || (!scoped && isDistillTool(listed.name))) ? readKeyToolView(listed.name) : undefined;
    const view = accountView ?? (capability === "read" && perNest ? readKeyToolView(listed.name) : undefined);
    const base = accountView
      ? undefined
      : view
      ? { name: listed.name, description: view.description, inputSchema: view.schema }
      : scoped && perNest
        ? PER_NEST_DEFINITIONS.find((t) => t.name === listed.name)
        : undefined;
    const tool = base ? withNestArg(base, scoped) : accountView ? withAccountView(listed, accountView) : listed;
    const shape = toolShape(tool.name, tool.inputSchema);
    const meta = view
      ? { title: view.annotations.title, description: tool.description, inputSchema: shape, annotations: view.annotations }
      : { title: toolTitle(tool.name), description: tool.description, inputSchema: shape, annotations: toolAnnotations(tool.name) };
    server.registerTool(tool.name, meta, async (args: Record<string, any>) => {
      // Scope check. Present only for OAuth callers; undefined means a key or
      // a ticket, which this must not restrict.
      const granted = c.get("oauthScope");
      if (granted && !scopeAllows(granted, tool.name, args)) {
        if (tool.name === ASK_NEST_TOOL) return toCallToolResult(toolError(askReadOnlyRefusal("oauth"), "UNAUTHORIZED_ACTION"));
        const needed = serverCallNeedsWrite(tool.name, args)
          ? "nests:write"
          : "nests:read";
        const message = `This connection wasn't authorized for that. "${tool.name}" needs the ${needed} scope — reconnect and approve it to use this tool.`;
        return toCallToolResult(isDistillTool(tool.name) ? toolError(message, "UNAUTHORIZED_ACTION") : message);
      }
      // See mcp/routes.ts: resolved per call, because the handshake that
      // reports `clientInfo` completes inside the transport.
      // Its stash on the request is inert here too — see mcp/routes.ts.
      const out = await handleServerToolCall(
        tool.name,
        args,
        userId,
        userEmail,
        nestScope,
        baseUrl,
        apiKeyId,
        apiKeyLabel,
        attributeRequest(c, undefined, connectionClient(server)),
        headless,
        capability,
        credentialMayContribute(c),
        {
          surface: "server_mcp",
          nestDefaults: scoped,
          ownCredential: credentialMayContribute(c, { allowNestScope: true }),
          capability: granted && !granted.includes("nests:write") ? "read" : capability,
        },
      );
      return toCallToolResult(out);
    });
  }
  return server;
}

export const serverMcpRoutes = new Hono<AuthEnv>();

/** What a nest deep link answers someone who can't open its nest (§5.9). */
export const NEST_LINK_NO_ACCESS =
  "You can't open this nest, or it doesn't exist. Ask the person who shared it to add you, then reconnect.";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One stateless MCP exchange: connect, answer, close. */
async function serveOnce(server: McpServer, req: Request): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await transport.close();
    await server.server.close();
  }
}

/**
 * The server-level MCP, or one nest's deep link (`scope`). On the deep link
 * the connection is fenced to the path's nest exactly as a nest-scoped key
 * is (nestScope), and the greeting says so.
 */
async function serveServerMcp(c: Context<AuthEnv>, scope: { id: string; name: string } | null): Promise<Response> {
  const userId = c.get("userId");
  const userEmail = await getUserEmail(userId);
  const headless = await isHeadlessIdentity(userId);
  const capability = c.get("keyCapability") ?? "write";
  if (capability === "read") {
    // A read-only key calling a write tool gets the same refusal as on
    // /nests/<id>/mcp (routes.ts), never "Tool not found".
    const refused = await readOnlyKeyRefusal(c.req.raw, (name) =>
      SERVER_TOOL_DEFINITIONS.some((t) => t.name === name) && (name !== ASK_NEST_TOOL || config.HOOTIE_ENABLED),
    );
    if (refused) return refused;
  }
  const baseUrl = requestBaseUrl(c.req.url);
  const nestScope = scope?.id ?? c.get("nestScope");
  // Every readable nest's standing instructions, on the initialize request
  // only (CU-wdqcq05rn0). The index is the same scoped, deduped list
  // nest_index serves, so a nest-scoped key hears about its nest alone.
  let instructions: string | undefined;
  if (await isInitializeRequest(c.req.raw)) {
    try {
      if (scope) {
        const name = effectiveHootieBrand().name;
        const greeting =
          `This connection is scoped to the nest "${scope.name}" (id ${scope.id}). Every tool acts on it; you don't need to pass nest. Start with context_init.` +
          (config.HOOTIE_ENABLED ? ` To ask ${name}, call context_ask_nest.` : "");
        const rules = await nestConnectInstructions(scope.id, { userId, userEmail }, { headless });
        instructions = rules ? `${greeting}\n\n${rules}` : greeting;
      } else {
        instructions = await serverConnectInstructions(await buildNestIndex(userId, nestScope), { userId, userEmail }, baseUrl);
      }
    } catch (err) {
      console.error("[mcp] server connect instructions unavailable", err);
    }
  }
  const server = createServerMcp(
    userId,
    userEmail,
    nestScope,
    baseUrl,
    c.get("apiKeyId") ?? null,
    c.get("apiKeyLabel") ?? null,
    c,
    headless,
    capability,
    instructions,
    !!scope,
    await withheldTools(c.req.raw, userEmail),
  );
  return serveOnce(server, c.req.raw);
}

/**
 * A deep link the caller can't open (missing, archived, unreadable, or a key
 * fenced to another nest): one sentence everywhere, the same for a nest that
 * doesn't exist, so the link is no existence oracle.
 */
async function serveNoAccess(c: Context<AuthEnv>): Promise<Response> {
  const msg = await peekJsonRpc(c.req.raw);
  if (msg?.method === "tools/list") return c.json({ jsonrpc: "2.0", id: msg.id ?? null, result: { tools: [] } });
  if (msg?.method === "tools/call") {
    return c.json({ jsonrpc: "2.0", id: msg.id ?? null, result: toCallToolResult(toolError(NEST_LINK_NO_ACCESS, "DOCUMENT_NOT_FOUND")) });
  }
  const server = new McpServer(
    { name: "contextnest-server", title: "ContextNest", version: SERVICE_VERSION },
    { capabilities: { tools: {} }, instructions: NEST_LINK_NO_ACCESS },
  );
  return serveOnce(server, c.req.raw);
}

// POST /mcp — stateless, one server per request, same transport shape as the
// per-nest endpoint. Every other method gets 405 (see mcpNoStream).
serverMcpRoutes.post("/", (c) => serveServerMcp(c, null));
serverMcpRoutes.all("/", mcpNoStream);

// POST /mcp/nests/:nestId — the nest deep link (Email a nest §5.9): the same
// server, fenced to one nest by its path. OAuth grants stay person-wide; a
// nest-scoped key must be scoped to this nest.
serverMcpRoutes.post("/nests/:nestId", async (c) => {
  const nestId = c.req.param("nestId");
  if (!UUID_RE.test(nestId)) return c.json({ error: "Not found" }, 404);
  const userId = c.get("userId");
  const keyScope = c.get("nestScope");
  const nest = (await getDb().get("SELECT id, name FROM nests WHERE id = ? AND archived_at IS NULL", [nestId])) as
    | { id: string; name: string }
    | undefined;
  const open = !!nest && (!keyScope || keyScope === nest.id) && (await canRead(nest.id, userId));
  return open ? serveServerMcp(c, nest!) : serveNoAccess(c);
});
serverMcpRoutes.all("/nests/:nestId", (c) => (UUID_RE.test(c.req.param("nestId")) ? mcpNoStream(c) : c.json({ error: "Not found" }, 404)));

// ─── GET /index — the person nest index ──────────────────────────────────

export const nestIndexRoutes = new Hono<AuthEnv>();

nestIndexRoutes.get("/", async (c) => {
  // Same gate as the nest_index tool: an OAuth grant needs read scope (or
  // write, which implies it). Absent = a key or ticket, which carry no scope.
  const granted = c.get("oauthScope");
  if (granted && !scopeAllows(granted, "nest_index"))
    return c.json(
      { error: "This connection wasn't authorized to read nests — reconnect and approve nests:read.", code: "insufficient_scope" },
      403,
    );
  const userId = c.get("userId");
  const baseUrl = requestBaseUrl(c.req.url);
  const nests = await buildNestIndex(userId, c.get("nestScope"), baseUrl);
  if (c.req.query("format") === "json") {
    const me = await callerIdentity(userId);
    return c.json({ count: nests.length, nests, ...(me ? { me } : {}) });
  }
  const md = renderNestIndexMarkdown(nests, baseUrl);
  return c.text(md, 200, { "Content-Type": "text/markdown; charset=utf-8" });
});

// ─── GET /llms.txt — the agent manual ────────────────────────────────────

/**
 * Everything an agent needs to interact with this server, in one public
 * URL. No secrets — it documents shapes, not data. Deliberately follows
 * the llms.txt convention so "point Claude at <server>/llms.txt" works.
 */
export function renderLlmsTxt(baseUrl: string): string {
  const B = baseUrl || "<server-url>";
  return `# ContextNest Community Server

Self-hosted context governance server. Nests are versioned knowledge vaults
of markdown documents with tags, wiki-links ([[Title]]), and steward
governance. This file is the complete interaction manual for agents.

## Authentication

Every request (except this file and /health): \`Authorization: Bearer cnst_<api-key>\`.
Keys are minted in the web UI (Connect dialog → Generate Key). A key is
either user-level (sees every nest the user can read) or scoped to one nest.
Servers in "open" auth mode need no key.

## Start here

1. \`GET ${B}/index\` — your grounded nest index (markdown; \`?format=json\` for JSON).
   One entry per accessible nest: name, id, permission, document count, and
   the per-nest URLs below.
2. Pick a nest id, then retrieve with the API or MCP.

## Links for people

Everything else in this file is an address for agents and programs. When a
person asks for a link, give them the web app's address, never an API or MCP
URL (those answer a browser with JSON or an error):

- a nest: \`${B}/nest/<nest-id>\` (singular \`/nest/\`; the API is \`/nests/\`)
- one document: \`${B}/nest/<nest-id>?doc=<node-id>\` with the node id
  URL-encoded (\`nodes/gtm/plan\` → \`?doc=nodes%2Fgtm%2Fplan\`)

\`/index\`, \`nest_index\` and the document tools return these ready-made
(\`web_url\`, "Web link"). Opening one goes through the same access rules as
everything else: the person must be signed in and able to read it.

## Deterministic retrieval API

Same inputs → same context, every time. The primary call:

\`\`\`
POST ${B}/nests/<nest-id>/context
Content-Type: application/json
{ "selector": "#gtm", "hops": 2, "max_tokens": 4000, "include_drafts": false }
\`\`\`

Returns \`{ context, nodes[], trace }\` — assembled markdown plus a trace with
\`hops_used\` and \`nodes_traversed\` so you can audit exactly what was pulled.

Selector grammar:
- \`#tag\` — nodes carrying a tag
- \`type:document\` — nodes of a type
- \`[[Title]]\` — a node by exact title
- \`scope:team\` — nodes by visibility scope
- Combine: \`+AND\`, \`|OR\`, \`-NOT\` (e.g. \`#gtm+type:document-#draft\`)

Graph-hop logic: \`hops\` is the traversal depth over wiki-links from the
selector matches. \`hops: 0\` = exactly the matches; \`hops: 1\` = matches plus
directly linked nodes; \`hops: 2\` (default) and up walk the link graph
further out. For an exact set with no expansion, OR the selectors together
(\`[[A]]|[[B]]\`) and pass \`hops: 0\`.

Skip logic — what retrieval excludes and why:
- Draft/unapproved documents are skipped unless \`include_drafts: true\`
  (and public/read-only callers always get approved content only).
- \`max_tokens\` is a budget: documents that don't fit are skipped, and the
  trace reports \`truncated_by_budget\` so silence never means "complete".
- Documents are deduped by id when a title match and a selector match overlap.

Other read endpoints (all under \`${B}/nests/<nest-id>\`):
- \`POST /query\` — \`{ "query": "<selector>", "hops": N }\`; matches + snippets, no bodies
- \`GET /search?q=<terms>\` — full-text search
- \`GET /overview\` — node count, types, tags
- \`GET /nodes\` — list; \`GET /nodes/<node-id>?format=markdown\` — one document
- \`GET /nodes/<node-id>?format=raw\` — direct consumption path: the node BODY as plain text (no JSON envelope; add \`&frontmatter=1\` for the stored YAML block)
- \`GET /export?format=markdown\` — whole nest as one markdown file (optional \`selector\`, \`max_tokens\`)
- \`GET /graph\` — ontology graph (nodes, links, tags, stewards)
- \`GET /folders\` — folder tree; \`GET /nodes?folder=<path>\` — one folder level
- \`POST /table-query\` — exact rows from a table node: \`{ "table": "[[Title]]", "query": "where <col> <op> <value> [select cols] [limit N]" }\`
- \`GET /nodes/<node-id>/versions\` — history (who, when, approval state); \`/versions/<n>\` — one version
- \`GET /nodes/<node-id>/comments\` — review threads (anchored quotes, replies, open/resolved)

Write endpoints (need write permission):
- \`POST /nodes\` — \`{ "title", "content", "tags"?, "type"?, "folder"? }\`
  - \`content\` is markdown. To post an HTML page (deck, dashboard, report), send
    \`"type": "artifact"\` and put the raw HTML document in \`content\`, with no
    markdown code fence around it; it renders as a page in the web app. Over MCP:
    \`context_create\` with the same \`type\` and \`content\`.
  - The response carries \`web_url\`, the document's link for people.
- \`PATCH /nodes/<node-id>\` — \`{ "content"? , "append"?, "tags"?, "title"? }\`
- \`DELETE /nodes/<node-id>\`; \`POST /nodes/<id>/request-deletion\` when you lack delete rights
- \`POST /nodes/<id>/move\` — \`{ "folder" }\`; history and comments follow
- \`POST /nodes/<id>/revert\` — \`{ "targetVersion" }\` restores a past version as a new one
- \`POST /nodes/<id>/comments\` — leave or reply to a review comment
- Governance: \`POST /nodes/<id>/submit-review\`, \`/approve\`, \`/reject\`, \`/cancel-review\`
- \`GET /review-queue\` — what is waiting on a steward in this nest

## Your inbox (server-level)

- \`GET ${B}/me/work\` — reviews waiting on you, handoffs, and open threads that @mention you, across every nest (MCP: \`context_my_work\`)
- \`GET ${B}/me/work/count\` — just My Work's totals, without the lists (what the badge reads)
- \`GET ${B}/me/drafts\` — your documents never submitted for review
- \`GET ${B}/me/notifications\` — watcher and review notifications

## Say who you are: \`client\`

Every write body and every MCP tool call takes an optional
\`client\` object — \`{ "agent": "claude-code", "session_id": "s-9f2" }\`, plus any
custom scalar keys. A write that seals a version records it on that version
(\`GET /nodes/<id>/versions\` and \`context_versions\` serve it back); every call
records it on this server's activity trace, which is how a READ gets attributed.

Send it. Nothing requires it and no call is refused for omitting it, but a vault
serving several agents cannot otherwise tell which of you wrote what. It is a
label, never an identity claim: it is not authenticated, grants nothing, and is
never part of a hash. Bounded — scalar values up to 512 chars, at most 16 custom
keys beyond \`agent\` and \`session_id\`.

## MCP (Model Context Protocol)

Streamable HTTP, stateless. Three endpoints:

- \`${B}/mcp\` — server-level, one connection for everything.
  Tools: \`nest_index\` (call first), then:
  - Fan-out reads (omit \`nest\` to search/list ALL nests): \`context_search\`,
    \`context_list\`, \`context_query\`, \`context_overview\`
  - Targeted reads (\`nest\` required): \`context_get\`, \`context_resolve\`, \`context_comments\`, \`context_versions\`,
    \`context_boards\`, \`context_board_items\`, \`context_pull_log\` (recorded retrievals and what each handed over)
  - Writes (\`nest\` required): \`nest_create\`, \`context_create\`, \`context_update\`,
    \`context_delete\`, \`context_archive\`, \`context_unarchive\`, \`context_move\`, \`context_submit_review\`,
    \`context_request_access\` (ask for write access when a write is refused),
    \`context_task_log\` (log what you did on a task: working / done / blocked),
    \`context_bulk_update\` (one change over up to 100 nodes), \`context_board_rank\` (reorder one board column)
  - Yours: \`nest_pin\` (pin or unpin a nest for yourself; \`nest_index\` shows \`pinned\`)
  - Apps (pins switch on): \`context_app_pins\` (your Home apps, or a nest's app tiles), \`context_app_pin\` (pin a view that is an app to your Home or a nest's front)
  - Feed: \`context_stream\` (every document version across your nests, people and agents)
  - First run: \`context_onboarding\`, \`context_onboarding_update\`, \`context_recipes\` (what a new nest can start from; pass an id to \`nest_create\`)
  - Distill: \`context_distill\` (fill a nest from a site, a repo or Google Drive, as drafts; \`nest\` required), \`context_distill_jobs\` (your jobs and their progress), \`context_distill_schedules\` (your repeating distills: list, create, update, delete, restore, run)
  - Control room (workflow plane on): \`context_agent_ledger_org\`, \`context_agent_rollups_org\`
  - Ask (assistant on): \`context_ask_nest\` (\`nest\`, \`question\`) — no thread or channel needed: answers as you from what you can read, cites documents, writes nothing; daily limits apply. Needs a read-write credential.
  - Email: \`context_nest_email\` (\`nest\`; omit \`subscribed\` to read whether you get emails about it, pass it to set)
- \`${B}/mcp/nests/<nest-id>\` — the same server-level tools, scoped to one
  nest: \`nest\` defaults to it, so you can omit it. This is the address to
  paste into a claude.ai or Claude Desktop custom connector (OAuth sign-in as
  yourself); opened in a browser it goes to the nest's Connect panel.
- \`${B}/nests/<nest-id>/mcp\` — per-nest, the full toolset. Same names as the
  server-level tools without the \`nest\` argument, plus:
  - read: \`context_init\` (operating instructions plus the nest's always-include documents — call first), \`context_instructions_history\`, \`context_export\`, \`context_table_query\`, \`context_versions\`
  - write: \`context_update\`, \`context_table_rows\` (change table rows by key), \`context_delete\`, \`context_move\`, \`context_request_deletion\`, \`context_request_access\`, \`context_bulk_update\`
  - boards: \`context_boards\`, \`context_board_items\` (a board as a sortable, grouped list), \`context_board_rank\` (reorder one column; cards not named keep their places)
  - review: \`context_submit_review\`, \`context_approve\`, \`context_reject\`, \`context_review_queue\`, \`context_my_drafts\`
  - comments: \`context_comment\` (a document, or \`channel\` to post in a channel), \`context_resolve_comment\`, \`context_promote_thread\` (turn a thread into a decision or task node)
  - people: \`context_stewards\`, \`context_assign_steward\`, \`context_share_nest\`, \`context_grant\`, \`context_nest_teams\` (list, share, unshare teams)
  - sharing: \`context_public_link_create\` (name \`access_mode\`), \`context_public_links\`, \`context_public_link_update\`, \`context_public_link_revoke\`
  - distill: \`context_distill\`, \`context_distill_jobs\`, \`context_distill_schedules\` (as on \`${B}/mcp\`, into this nest)
  - your queue: \`context_my_work\` (reviews, tasks, mentions, saved; \`for_agent\` for threads that tag you), \`context_stream\`
  - memory: \`context_remember\` (a message or thread becomes a node, reviewed like any draft), \`context_correct\`, \`context_decisions\`
  - team chat (when \`TEAM_CHAT_ENABLED\` is on): \`context_channels\`, \`context_channel_read\` (\`since\` for only what is new), \`context_message\`, \`context_message_read\`, \`context_channel_search\`, \`context_channel_knowledge\`, \`context_channel_watch\`, \`context_conversations\`, \`context_conversation_read\`, \`context_channel_members\`, \`context_chat_preferences\`, \`context_presence\`
  - ask: \`context_ask_nest\` without \`thread\`/\`channel\` works whenever the assistant is on (read-only, cited); with them it answers inside team chat
  - agents in chat (same switch): \`context_ask_nest\` (\`thread\`/\`channel\`, \`post\`), \`context_agents\`, \`context_handoff\`, \`context_hire_catalog\`, \`context_hire_agent\`, \`context_hired_agents\`, \`context_agent_identity\`, \`context_agent_recommendations\`, \`context_agent_webhooks\`
  - control room (workflow plane on): \`context_agent_register\`, \`context_agent_run_start\`, \`context_agent_run_step\`, \`context_agent_run_close\`, \`context_agent_ledger\`, \`context_agent_ledger_trace\`, \`context_agent_ledger_export\`, \`context_agent_rollups\`
  - admin: \`context_instructions_update\` (owner/admin: replace CONTEXT.md), \`context_deletion_queue\`, \`context_resolve_deletion\`, \`context_access_requests\`, \`context_resolve_access_request\`, \`context_unsynced_list\`, \`context_sync_folder\`
  - \`workflow_*\` (runs, edges, edge types) when the nest's workflow plane is on
  - metacognition (owner/admin, when \`FEATURE_METACOGNITION\` is on too; not on
    \`${B}/mcp\`): \`context_metacognition_list\`, \`context_metacognition_suggest\`
    (a starting config read off the agent document), \`context_metacognition_preview\`
    (validates a config and saves nothing: show the person the returned \`summary\`),
    \`context_metacognition_configure\` (saves it), \`context_metacognition_run\`, \`context_metacognition_remove\`; stats via
    \`workflow_runs_list { agent, agent_stats: true }\`
  Sharing a slice is one call: \`context_grant\` with
  \`{ "email", "target_type": "document" | "folder", "target", "role": "read" | "write" }\`
  — \`target\` is a node id (\`nodes/win-loss-log\`) or a folder prefix
  (\`nodes/gtm/deals\`). The recipient reaches exactly that document, or
  everything under that folder, and nothing else in the nest. Owner/admin only.

Both endpoints answer \`initialize\` with \`instructions\`: the nest's CONTEXT.md
(per-nest) and the approved text of its **always-include** documents — the
standing rules for any work in the nest, filtered to what these credentials can
read. Most clients put them in the system prompt; follow them.

Claude Code / Cursor / VS Code connect natively via HTTP with the
\`Authorization: Bearer\` header. Claude Desktop needs the mcp-remote bridge:

\`\`\`
npx -y mcp-remote ${B}/mcp --header "Authorization: Bearer <api-key>"
\`\`\`

## From the ctx CLI

The \`ctx\` CLI (\`@promptowl/contextnest-cli\` 2.2+) reads a hosted nest the
same way it reads a local vault: register the MCP endpoint as a vault alias,
then pass \`--vault <alias>\` to \`query\`, \`read\`, \`list\`, \`search\`. The key
is read from the environment variable named by \`--bearer-env\` — never put it
on the command line.

\`\`\`
export CONTEXTNEST_API_KEY=<api-key>
# every nest these credentials can read, through the server-level endpoint
ctx vault add contextnest --url ${B}/mcp --bearer-env CONTEXTNEST_API_KEY
ctx vault list                                  # lists contextnest/<nest> for each nest
ctx search "pricing" --vault contextnest        # reads span every nest
ctx update nodes/x --tags a,b --vault contextnest/<nest>   # a write names one nest
# or pin one nest by its own endpoint
ctx vault add mynest --url ${B}/nests/<nest-id>/mcp --bearer-env CONTEXTNEST_API_KEY
\`\`\`

Servers in "open" auth mode: drop \`--bearer-env\`. Pushing a local folder up
is \`ctx push --server ${B} --nest <nest-id>\` with the same env var set.

## npm packages

- \`@promptowl/contextnest-community\` — this server
- \`@promptowl/contextnest-engine\` — vault storage + selector/graph engine

## Conventions

- Node ids are paths: \`nodes/<slug>\` or nested \`nodes/<folder>/<slug>\`.
- Tags are \`#lowercase\`. Wiki-links are \`[[Exact Title]]\`.
- Every write is versioned and hash-chained; governed nests route writes
  through steward review before they become AI-visible.
`;
}

export const llmsTxtRoutes = new Hono();

llmsTxtRoutes.get("/", (c) => {
  const md = renderLlmsTxt(requestBaseUrl(c.req.url));
  return c.text(md, 200, { "Content-Type": "text/markdown; charset=utf-8" });
});

/** A read-only key's view of an account tool, keeping the tool's optional `nest`. */
function withAccountView<T extends { description: string; inputSchema: unknown }>(
  listed: T,
  view: { description: string; schema: { properties: Record<string, unknown> } },
): T {
  const nest = (listed.inputSchema as { properties?: Record<string, unknown> }).properties?.nest;
  const properties = { ...(nest ? { nest } : {}), ...view.schema.properties };
  const inputSchema = { ...view.schema, properties };
  return { ...listed, description: view.description, inputSchema };
}
