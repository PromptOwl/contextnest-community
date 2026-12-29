import { viewAppInfo, viewAppLine } from "../views/app-mode.js";
import { isPersonaEmail } from "../metacognition/managed.js";
import type {
  NestStorage,
  GraphQueryEngine,
  VersionManager,
  ContextNode,
} from "@promptowl/contextnest-engine";
import { getDb } from "../db/client.js";
import { isHidden as isSurfaceHidden } from "../surfaces/draft-visibility.js";
import { approvedReadableBody } from "../nodes/readable-body.js";
import { parseDocument, isArchived } from "@promptowl/contextnest-engine";
import * as stewardship from "../governance/stewardship-service.js";
import * as reviews from "../governance/review-service.js";
import * as teams from "../governance/teams-service.js";
import { isLicenseAdminUserId } from "../auth/license.js";
import * as versions from "../governance/version-service.js";
import { standingBlockFor } from "../governance/always-include-service.js";
import { loadStewardsConfig } from "../governance/stewards-parser.js";
import {
  canReadNode,
  canSeeToDecide,
  canRequestDeletion,
  filterAccessible,
  chatContainerIds,
  readableDeletionRequests,
  versionHistoryScope,
  versionVisible,
  approvedOnlyIdsFor,
} from "../governance/access-guard.js";
import {
  matchDocuments,
  discoverForSearch,
} from "../nodes/search.js";
import {
  resolveNestPermission,
  permissionLevel,
} from "../shared/access.js";
import { isStewardshipEnabled } from "../nests/service.js";
import {
  VaultBusyError,
  isVaultLockTimeout,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  ConflictError,
  LockedError,
} from "../shared/errors.js";
import {
  assertContributorCreate,
  assertContributorPatch,
  assertNotPushGated,
  contributeDocument,
  isOrgContribution,
  submitReviewVerdict,
  proposeEdit,
} from "../governance/org-contribution.js";
import { listBoards, rankColumn } from "../nests/board-service.js";
import { listBoardItems } from "../nests/board-items.js";
import { bulkUpdateNodes } from "../nodes/bulk-update.js";
import { bulkMoveNodes, bulkDeleteNodes, type BulkActionResult } from "../nodes/bulk-actions.js";
import {
  addRelation,
  callerCanRead,
  listRelations,
  relationsProse,
  removeRelation,
} from "../nodes/relations.js";
import { engineApi, opContext } from "../nodes/engine.js";
import { htmlWriteGuard, htmlWriteNotice } from "../nodes/html-artifact.js";
import { documentWebUrl } from "../shared/web-links.js";
import { inputJsonSchema } from "@promptowl/contextnest-engine/api";
import { addCollaborator } from "../nests/sharing-service.js";
import { parseNote, shareEmailLine } from "../email-nest/share.js";
import { holdWriteIfGated } from "../nests/push-confirmation-service.js";
import {
  getInstructionsRevision,
  listInstructionsRevisions,
  validateInstructions,
  writeInstructions,
  type InstructionsRevision,
} from "../nests/instructions-service.js";
import { queryTableNode } from "../tables/query.js";
import { writeTableRows } from "../tables/row-routes.js";
import { tableRefProse, tableRefReport } from "../tables/refs.js";
import {
  addComment,
  createThread,
  getThread,
  setThreadStatus,
  syncAnnotationsNode,
} from "../annotations/service.js";
import { anchorForQuote } from "../annotations/projection.js";
import {
  listUnsyncedFolders,
  syncUnsyncedFolder,
} from "../nests/unsynced-service.js";
import { isServerAdminUserId, isPublicReader } from "../shared/access.js";
import { config } from "../config.js";
import {
  createNode,
  updateNode,
  metadataOfRaw,
  runnableKeys,
  storedConstruct,
  deleteNode,
  deleteFolder,
  moveNode,
  moveFolder,
  listNodesForCallerByEmail,
  getNodeForCaller,
  archiveNode,
  unarchiveNode,
  canArchiveNode,
  isArchivedForCaller,
  isIdUnderFolder,
  isDerivedAnnotationsNode,
  fieldsOfRaw,
  canSeeEditors,
} from "../nodes/service.js";
import { deleteNest, archiveNest, listVisibleNests } from "../nests/service.js";
import { agentSummaryProse } from "../views/deps.js";
import {
  addComputedFields,
  createFieldDefinition,
  deleteFieldDefinition,
  describeFields,
  listFieldDefinitionEvents,
  listFieldDefinitions,
  nodesWithInvalidValues,
  storedFieldsOf,
  updateFieldDefinition,
  type FieldDefinition,
} from "../nodes/custom-fields.js";
import { readIndexedNodes } from "../nodes/node-index.js";
import { AppError, BillingConfirmError, PlanLimitError, VersionConflictError } from "../shared/errors.js";
import { billingConfirmed, confirmBillingToolField, planLimitText, BILLING_CONFIRM_TOOLS } from "../auth/seats.js";
import { listCommentThreads, resolveComment as resolveFlatComment } from "../governance/comment-service.js";
import { flatThreadRoot, postFlatComment, threadNodeId } from "../annotations/node-comments.js";
import { withNodeWriteLock, nodeWriteKey } from "../shared/node-write-lock.js";
import {
  parseTaskFieldsFilter,
  settableTaskFields,
  taskFieldsFromInput,
  type TaskFieldsPatch,
} from "../nodes/task-fields.js";
import { logTaskInteraction } from "../nodes/task-log.js";
import { describeTaskActivity } from "../nodes/task-activity.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import * as uploads from "../nodes/upload-service.js";
import { logTraceEvent } from "../telemetry/trace-log.js";
import { directHits, flushAccessLog, recordNodeAccess, type AccessAction } from "../governance/access-log.js";
import { describePull, describeStep, getPull, listPulls, pullViewer } from "../governance/pull-log-service.js";
import {
  clientToolField,
  mergeClient,
  parseClientMetadata,
  type ClientMetadata,
} from "../shared/client-metadata.js";
import { z } from "zod";
import { isWorkflowTool, runWorkflowTool } from "./workflow-tools.js";
import { AGENT_ADMIN_TOOL_NAMES, AGENT_READ_TOOL_NAMES, isAgentTool, runAgentTool } from "./agent-tools.js";
import { isMetacognitionTool, runMetacognitionTool } from "./metacognition-tools.js";
import { SURFACES_ADMIN_TOOL_NAMES, SURFACES_READ_TOOL_NAMES, isSurfacesTool, runSurfacesTool } from "./surfaces-tools.js";
import { PUBLIC_LINK_TOOL_DEFINITIONS, PUBLIC_LINK_TOOL_NAMES, isPublicLinkTool, runPublicLinkTool } from "./public-link-tools.js";
import { TOOL_CLASSIFICATION } from "./annotations.js";
import { handleDistillTool, isDistillTool } from "./distill-tools.js";
import { MODEL_ROUTE_TOOL_DEFINITIONS, MODEL_ROUTE_TOOL_NAMES, isModelRouteTool, runModelRouteTool } from "./model-route-tools.js";
import { isChannelTool, runChannelTool } from "./channel-tools.js";
import { CHAT_READ_TOOL_NAMES, isChatTool, runChatTool } from "./chat-tools.js";
import { conversationIdOf, isConversationDoc, isConversationId } from "../chat/containers.js";
import { nestChatEnabled } from "../chat/settings.js";
import { isMyWorkTool, runMyWorkTool } from "./my-work-tools.js";
import { isStreamTool, runStreamTool } from "./stream-tools.js";
import { OPENS_ON_TOOL, runOpensOnTool } from "./opens-on-tool.js";
import { EMAIL_SETTINGS_TOOL, NEST_EMAIL_TOOL, runEmailSettingsTool, runNestEmailTool } from "./nest-email-tool.js";
import { isServiceDeskTool, runServiceDeskTool } from "./service-desk-tools.js";
import { isNestStreamTool, runNestStreamTool } from "./nest-stream-tool.js";
import { NEST_SETUP_TOOL, runNestSetupTool } from "./nest-setup-tool.js";
import { MEMORY_RULE_TOOL_NAMES, runMemoryTool as runMemoryRulesTool } from "./memory-rules-tool.js";
import { CONVERT_TOOL, CONVERT_TOOL_DEFINITION, runConvertTool } from "./convert-tool.js";
import { linkedNodes, linkedNodesProse } from "../nodes/wiki-embeds.js";
import { batchedBodyGate, linkedReader, resolveLlmBody, servedBodyFor } from "../nodes/served-body.js";
import { maskUnopenableLinks } from "../site/markdown.js";
import { isMessageTool, runMessageTool } from "./message-tools.js";
import { messageHitsForDocumentSearch } from "../channels/message-search.js";
import { isMemoryTool, runMemoryTool } from "./memory-tools.js";
import { ASK_NEST_TOOL, askReadOnlyRefusal, isNestAgentTool, runNestAgentTool } from "./nest-agent-tools.js";
import { dropReservedAgent } from "../agents/reserved.js";
import { isHireTool, runHireTool } from "./hire-tools.js";
import { channelsHint } from "./channel-tools.js";
import { channelIdFor, channelPostRefusal, isChannelDoc, isNestMember, parseChannelName } from "../channels/channel-service.js";
import { messageClient } from "../channels/message-meta.js";
import { fanOutPostedMessage, mentionsLine } from "../channels/post-message.js";
import { inviteFields, inviteOfferLine } from "../mentions/invite-offer.js";
import { actingAgentHandle, markMentionDone } from "../mentions/mention-index.js";
import { HEADLESS_READER_TOOLS, headlessToolRefusal, isHeadlessIdentity } from "../auth/headless.js";
import * as headless from "../auth/headless.js";
import { setNestVisibility } from "../nests/visibility-service.js";
import { StreamToolInput, streamToolEnabled, streamToolResult } from "./stream-tool.js";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import * as systems from "../auth/systems.js";
import { APP_RECIPE, APP_RECIPE_UPDATE_HINT, TASK_APP_RECIPE, appFilesOfView } from "../views/app-recipe.js";
import {
  accessRequestHint,
  accessTargetTitle,
  canDecideAccessRequests,
  createAccessRequest,
  createInviteRequest,
  decideAccessRequest,
  listAccessRequests,
  type AccessTarget,
} from "../governance/access-request-service.js";

/** Upper bound on caller-set traversal depth — real graphs terminate long
 *  before this; the cap just fences a misbehaving client from a runaway query. */
const MAX_HOPS = 10;
/** context_review_queue: rows read-checked per call, and rows listed. */
const REVIEW_QUEUE_SCAN = 200;
const REVIEW_QUEUE_PAGE = 50;

/** Caller-supplied traversal depth → integer in [0, MAX_HOPS], default 2.
 *  null/undefined/non-numeric all fall through to the default (some tool-calling
 *  clients serialize an unset optional arg as JSON `null` rather than omitting). */
/** `limit` for context_search: a positive integer, defaulting to
 *  SEARCH_DEFAULT_LIMIT and capped at SEARCH_MAX_LIMIT. External LLM callers
 *  set this directly, so junk (NaN, negative, fractional) normalizes rather
 *  than throwing. */
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 200;
export function normalizeSearchLimit(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return SEARCH_DEFAULT_LIMIT;
  return Math.min(n, SEARCH_MAX_LIMIT);
}

export function normalizeHops(raw: unknown): number {
  if (raw == null) return 2;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 2;
  return Math.max(0, Math.min(MAX_HOPS, Math.floor(n)));
}

/**
 * What a tool handler returns.
 *
 * A bare string is prose only — the historical shape, and still what most
 * tools return. The object form carries the SAME prose plus the operation
 * catalog's JSON payload, which the route emits as MCP `structuredContent`
 * next to an unchanged `content` block. Chat clients keep reading the prose;
 * machine callers (`ctx` over MCP, which JSON.parses the catalog shapes) read
 * the structured half.
 *
 * Only the operations `ctx` actually drives return the object form:
 * context_list / get / search / query / versions / create / update / delete,
 * plus context_submit_review — which is where `ctx publish` lands on a nest
 * that publishes through review rather than exposing context_publish.
 *
 * `isError` marks a denial or a not-found. Without it a refusal is a bare
 * prose sentence with no signal at all — indistinguishable, to a machine
 * caller, from a successful empty result ("denied" reads as "no documents").
 * Set it via `toolError`, never by hand.
 */
export type ToolResult = string | { text: string; data: unknown; isError?: true };

/**
 * A denial / not-found / failure from one of the converted tools.
 *
 * The prose is passed through UNCHANGED — `isError` is the only thing added,
 * and `data` carries the engine's `{code, message}` error shape (the codes are
 * `ERROR_CODES` in `@promptowl/contextnest-engine/api`) so `ctx` can map the
 * result back to a typed engine error instead of string-matching the sentence.
 */
/** One history line: "r3 · 2026-10-20 14:02 · ana@x.com (ui) — add citation rule". */
function describeRevision(r: InstructionsRevision): string {
  const who = r.authorEmail ?? "unknown";
  return `r${r.seq} · ${r.createdAt} · ${who} (${r.source})${r.note ? ` — ${r.note}` : ""}`;
}

export function toolError(
  text: string,
  code:
    | "DOCUMENT_NOT_FOUND"
    | "DOCUMENT_ALREADY_EXISTS"
    | "UNAUTHORIZED_ACTION"
    | "VERSION_NOT_FOUND"
    | "VALIDATION_FAILED"
    | "VAULT_BUSY"
    | "PENDING_CONFIRMATION"
    | "BILLING_CONFIRMATION_REQUIRED"
    // PromptOwl's gateway is out of the owner's credits (PO-1865); community-only, like the billing code.
    | "OUT_OF_CREDITS"
    | "PLAN_LIMIT"
    | "INTERNAL",
  /** Extra machine-readable fields beside {code, message} — e.g. the access
   *  request hint a refused write carries. */
  extra?: Record<string, unknown>,
): ToolResult {
  return { text, isError: true, data: { ...extra, code, message: text } };
}

/** A field definition write's AppError → a typed tool error. */
function fieldToolError(err: unknown): ToolResult {
  if (!(err instanceof AppError)) throw err;
  const code =
    err.statusCode === 403
      ? "UNAUTHORIZED_ACTION"
      : err.statusCode === 404
        ? "DOCUMENT_NOT_FOUND"
        : "VALIDATION_FAILED";
  return toolError(err.message, code);
}

/** A board named by id or name, as the caller sees it. Board names aren't
 *  unique (a shared and a private board can share one), so a name that
 *  matches several boards is refused, not guessed. */
async function boardByRef(
  nestId: string,
  userId: string,
  raw: unknown,
): Promise<{ board: Awaited<ReturnType<typeof listBoards>>[number] } | { error: ToolResult }> {
  const ref = String(raw ?? "").trim();
  if (!ref) return { error: toolError("board is required — an id or name from context_boards.", "VALIDATION_FAILED") };
  const boards = await listBoards(nestId, userId);
  const byName = boards.filter((b) => b.name.toLowerCase() === ref.toLowerCase());
  if (!boards.some((b) => b.id === ref) && byName.length > 1) {
    return {
      error: toolError(
        `Several boards are named "${ref}": ${byName.map((b) => `\`${b.id}\``).join(", ")}. Pass the board id.`,
        "VALIDATION_FAILED",
      ),
    };
  }
  const board = boards.find((b) => b.id === ref) ?? byName[0];
  return board ? { board } : { error: toolError(`Board not found: ${ref}`, "DOCUMENT_NOT_FOUND") };
}

/** A field definition, for prose. */
function describeDefinition(d: FieldDefinition): string {
  const bits = [d.type + (d.unit ? ` (${d.unit})` : "")];
  if (d.options.length) bits.push(`options: ${d.options.join(", ")}`);
  if (d.required) bits.push("required");
  if (d.default_value !== null && d.default_value !== undefined) {
    bits.push(`default: ${Array.isArray(d.default_value) ? d.default_value.join(", ") : String(d.default_value)}`);
  }
  bits.push(`applies to: ${d.applies_to.join(", ")}`);
  if (d.type === "time_in_status") bits.push("computed, read-only");
  return `- **${d.label}** \`${d.key}\` — ${bits.join(" · ")}`;
}

/** Stored + computed field values for a node, or undefined when it has none. */
function nodeFieldValues(
  node: { type?: string; metadata?: unknown; moved_at?: string; created_at?: string },
  defs: FieldDefinition[],
): Record<string, unknown> | undefined {
  const stored = storedFieldsOf(node.metadata);
  const [withComputed] = addComputedFields(
    [{ type: node.type, fields: stored, moved_at: node.moved_at, created_at: node.created_at }],
    defs,
  );
  const known = Object.fromEntries(
    Object.entries(withComputed.fields ?? {}).filter(([k]) => defs.some((d) => d.key === k)),
  );
  return Object.keys(known).length > 0 ? known : undefined;
}

/**
 * A refused write the caller could ask about instead (CU-wdqcq041jn). The
 * prose names context_request_access (or says the ask is already waiting),
 * and `data` carries the same fields the REST 403 does — can_request_access,
 * target, level, and the caller's pending/denied request — so an agent can
 * file the ask without parsing the sentence. Falls back to the plain refusal
 * for callers who can't ask (no account, read-only access keys) and for a
 * document the caller can't read: naming it would say it exists.
 */
async function writeRefusal(
  ctx: McpToolContext,
  text: string,
  target: AccessTarget,
): Promise<ToolResult> {
  if (
    target.type === "node" &&
    !(await canReadNode(ctx.nestId, target.id, ctx.userId, ctx.userEmail))
  ) {
    return toolError(text, "UNAUTHORIZED_ACTION");
  }
  const hint = await accessRequestHint({ nestId: ctx.nestId, userId: ctx.userId, target });
  if (!hint) return toolError(text, "UNAUTHORIZED_ACTION");
  // The REST hint's `code: "forbidden"` would shadow the engine error code.
  const { code: _restCode, ...fields } = hint;
  const pending = (fields.access_request as { status?: string; id?: string } | undefined);
  const next =
    pending?.status === "pending"
      ? `You already asked for this access (request ${pending.id}); it is waiting on a nest owner or admin.`
      : `Use context_request_access to ask a nest owner or admin for write access${target.type === "node" ? " to it" : ""} — say why in \`note\`.`;
  return toolError(`${text}\n\n${next}`, "UNAUTHORIZED_ACTION", fields);
}

/** Reply for a multi-document move/delete: a line per document that wasn't
 *  done, the per-document results as structured data. */
async function bulkActionReply(
  ctx: McpToolContext,
  verb: "Moved" | "Deleted",
  run: () => Promise<BulkActionResult>,
): Promise<ToolResult> {
  try {
    const res = await run();
    const notDone = res.results
      .filter((r) => r.outcome === "skipped" || r.outcome === "failed")
      .map((r) => `- ${r.title ?? r.id}: ${r.outcome} (${r.code}) — ${r.reason}`);
    const text =
      `${verb} ${res.done} of ${res.requested}: ${res.unchanged} unchanged, ${res.skipped} skipped, ${res.failed} failed.` +
      (notDone.length ? `\n\n${notDone.join("\n")}` : "");
    return { text, data: res };
  } catch (err) {
    if (err instanceof ForbiddenError) return writeRefusal(ctx, err.message, { type: "nest", id: ctx.nestId });
    if (err instanceof ValidationError) return toolError(err.message, "VALIDATION_FAILED");
    throw err;
  }
}

/** What a headless access key gets for a tool it may not call (CU-wdqcq0314u)
 *  — the same shape on both MCP surfaces. */
export function headlessToolError(toolName: string): ToolResult {
  return toolError(headlessToolRefusal(toolName), "UNAUTHORIZED_ACTION");
}

/**
 * Tool return value → MCP CallToolResult. Used by both MCP endpoints
 * (per-nest routes.ts and server-level server-routes.ts).
 *
 * `content` is the prose, byte-identical to what this server has always
 * emitted — chat clients read nothing else. A handler that also returned a
 * catalog payload gets it attached as `structuredContent`, which is where a
 * machine caller looks.
 */
export function toCallToolResult(out: ToolResult) {
  if (typeof out === "string") {
    return { content: [{ type: "text" as const, text: out }] };
  }
  return {
    content: [{ type: "text" as const, text: out.text }],
    structuredContent: out.data as Record<string, unknown>,
    ...(out.isError ? { isError: true } : {}),
  };
}

/**
 * A ContextNode plus its ALREADY-GATED body → the catalog's `nodeSummary`
 * (engine api/core.ts). Callers MUST pass the body that `resolveLlmBody`
 * returned for this node, never `node.body` — that is the ungated on-disk
 * text, which under stewardship is the unapproved draft.
 */
function summarizeNode(node: ContextNode, body: string | null) {
  return {
    id: node.id,
    title: node.frontmatter.title,
    description: node.frontmatter.description,
    type: node.frontmatter.type || "document",
    status: node.frontmatter.status || "draft",
    tags: node.frontmatter.tags,
    body: body ?? undefined,
  };
}

/**
 * `**Source file:** PDF, N pages[, no text layer]` for a pdf node — tells an
 * agent the body is text extracted from a PDF, and when it is empty because
 * the PDF is a scan rather than because the document says nothing.
 *
 * Describes the version whose body is being returned: under stewardship
 * `body` is the APPROVED snapshot (frontmatter included), whose `pdf:` block
 * can differ from the live draft's, so it is read from there when present.
 */
function pdfSourceLine(node: ContextNode, body: string | null): string | null {
  if ((node.frontmatter.type || "document") !== "pdf") return null;
  let pdf = node.frontmatter.pdf;
  if (body && body.startsWith("---")) {
    try {
      pdf = parseDocument(`${node.id}.md`, body, node.id).frontmatter.pdf ?? pdf;
    } catch {
      // Unparseable snapshot: fall back to the live block.
    }
  }
  if (!pdf) return "**Source file:** PDF";
  const pages = `${pdf.pages} page${pdf.pages === 1 ? "" : "s"}`;
  return `**Source file:** PDF, ${pages}${pdf.text_layer ? "" : ", no text layer"}`;
}

export interface McpToolContext {
  storage: NestStorage;
  queryEngine: GraphQueryEngine;
  versionManager: VersionManager;
  nestId: string;
  userId: string;
  userEmail: string;
  /** Request origin, so review actions taken via MCP produce notification
   *  emails with a working "Open document" link (no PUBLIC_BASE_URL needed). */
  baseUrl?: string;
  /** The API key this call arrived on — what the agent-write gate holds and
   *  what "always allow" whitelists. Null for a cookie-authenticated call. */
  apiKeyId?: string | null;
  apiKeyLabel?: string | null;
  /**
   * Caller attribution for this call (spec §9.4) — what the TRANSPORT could
   * derive, already merged with whatever the tool call itself sent (caller
   * wins, per key). Set by handleToolCall; a tool never reads `args.client`.
   *
   * A label, never an identity: no gate below may branch on it.
   */
  client?: ClientMetadata;
  /**
   * The version each document body was served at during this call, filled in
   * by resolveLlmBody (the one place a body is chosen) and read back by the
   * activity log so a read records exactly what the agent got. Set fresh per
   * call by handleToolCall.
   */
  servedVersions?: Map<string, number>;
  /** Bytes of each document body handed over during this call, filled in
   *  next to servedVersions — the size the pull replay shows (po-1252). */
  servedBytes?: Map<string, number>;
  /** Capability of the credential driving this call. 'read' (a read-only key)
   *  is blocked from every tool not in MCP_READ_TOOLS. Defaults to full write
   *  when unset (cookie sessions, unscoped legacy keys, open mode). */
  capability?: "read" | "write";
  /**
   * The call arrived on a person's own full credential — a session, an
   * unscoped personal key or an OAuth grant — which is the only kind an org
   * contributor may contribute with (CU-wdqcq05rz6;
   * governance/org-contribution.ts credentialMayContribute). Unset is false:
   * any other caller of handleToolCall gets no contributor reach.
   */
  contributorCredential?: boolean;
  /** The same, a person's own key for this one nest included: what the distill
   *  tools ask, whose work stays in the nest. Unset is false. */
  ownCredential?: boolean;
  /** Where the call came in; it changes only the words of an answer. */
  surface?: "nest_mcp" | "hootie";
  /**
   * The credential is not fenced to one nest (no API-key nest scope): the
   * cross-nest reads GET /me/* serve may be answered from this endpoint too
   * (context_my_work). Unset is false — the call sees this nest only.
   */
  crossNest?: boolean;
}

/**
 * The ALLOWLIST of MCP tools a read-only key may call — everything that only
 * reads/queries the vault. A read-only key is DENIED any tool not listed here.
 *
 * Allowlist, not blocklist, on purpose: it matches the "new mutating tools MUST
 * self-gate" invariant on runTool. A newly added tool is write-blocked for
 * read-only keys by DEFAULT until someone deliberately adds it here, so a
 * forgotten classification fails safe (denied) rather than open (writable).
 * Covers per-nest tools, the nest-parameterized server tools, and the
 * read-tier workflow-plane tools.
 */
export const MCP_READ_TOOLS = new Set<string>([
  // Server appearance (PO-1430): the navigation rail color.
  "context_appearance",
  // App pins (PO-1613): listing the app tiles on Home or a nest's front.
  "context_app_pins",
  // Surfaces read models (S2b): My pending, proposals, the commit audit, budget.
  ...SURFACES_READ_TOOL_NAMES,
  // Agent control room reads (po-1186): ledger, trace, export, rollups.
  ...AGENT_READ_TOOL_NAMES,
  // Email a nest: reading your own email settings (setting them refuses a read key).
  "context_nest_email",
  "context_email_settings",
  // Service desk: the reads (settings refuses a change to a read key itself).
  "context_service_desk_list",
  "context_service_desk_get",
  "context_service_desk_held_list",
  "context_service_desk_settings",
  // per-nest read tools
  "context_init",
  "context_instructions_history",
  "context_overview",
  "context_search",
  "context_query",
  "context_table_query",
  "context_get",
  "context_list",
  // Setup › Memory: list and get read; every other action refuses a read-only key itself.
  "context_memory_rules",
  "context_resolve",
  "context_export",
  "context_comments",
  // Channels (PO-1179, experimental): reading a timeline or thread.
  "context_channel_read",
  // Team chat C2 (PO-1197): the read actions; the write actions of the same
  // tools are refused inside (chat-tools.ts), and a read-only key is offered
  // a read-only view of each (CHAT_READ_KEY_TOOL_VIEWS).
  ...CHAT_READ_TOOL_NAMES,
  // …and listing them (PO-1190, AC-AX-06). The tool also creates and
  // archives; a read-only key is OFFERED a list-only view of it (mcp/routes.ts
  // readKeyToolView) and runChannelTool refuses every other action.
  "context_channels",
  // Agent profiles (team chat C7): a read; setting a description is refused
  // for a read-only key inside the tool.
  "context_agents",
  // Channel messages (PO-1196): the permalink lookup and search read only;
  // context_message (react, edit, …) writes and is not here.
  "context_message_read",
  "context_channel_search",
  "context_stewards",
  "context_review_queue",
  "context_my_drafts",
  "context_stream",
  // The nest's Stream (PO-1629): what waits on a decision, decisions, changes.
  "context_nest_stream",
  // My Work (PO-1180): the caller's own queue, read-only.
  "context_my_work",
  // The nest's Setup page (PO-1635): a read; gates inside (viewer refused).
  "context_nest_setup",
  // Hire (PO-1201): the catalog, the hired list, and the recommendations
  // list (a read-only key is offered a list-only view; dismiss is refused).
  "context_hire_catalog",
  "context_hired_agents",
  "context_agent_identity",
  "context_agent_recommendations",
  "context_versions",
  "context_pull_log",
  "context_deletion_queue",
  "context_unsynced_list",
  "context_relations",
  // Memory snowball (team chat C6, PO-1199): the decision ledger and the
  // channel knowledge view are reads (members only, checked in the service).
  "context_decisions",
  "context_channel_knowledge",
  "context_boards",
  "context_board_items",
  "context_fields",
  "context_access_requests",
  "context_verify",
  // server-level read tools
  "nest_index",
  // first-run onboarding reads (PO-1185)
  "context_onboarding",
  // Distill (PO-1955): the jobs read, and the schedules' list; the handler
  // refuses its other actions to a read-only key (DISTILL_READ_KEY_TOOL_VIEWS).
  "context_distill_jobs",
  "context_distill_schedules",
  // the recipe catalog (PO-1411)
  "context_recipes",
  // workflow-plane read tools (only advertised when the feature flag is on)
  "workflow_run_get",
  "workflow_runs_list",
  "workflow_edges_list",
  "workflow_edge_types_list",
]);

/** The zod field for an `array` property in a tool's JSON schema. A list of
 *  objects (metacognition feeds, MCP servers): each item must be an object, its
 *  fields are the handler's parser's to check. Everything else is strings. */
function arrayToolField(def: { items?: { type?: string } }): z.ZodTypeAny {
  return def.items?.type === "object" ? z.array(z.object({}).passthrough()) : z.array(z.string());
}

/** A tool's JSON schema as its MCP zod shape, shared by the per-nest
 *  (routes.ts) and server-level (server-routes.ts) surfaces. Caller attribution
 *  (spec §9.4) rides on every tool; billing confirm only on the tools that can
 *  raise a bill (BILLING_CONFIRM_TOOLS). Both are declared once here. */
export function toolShape(toolName: string, inputSchema: unknown): Record<string, z.ZodTypeAny> {
  const props = (inputSchema as any)?.properties || {};
  const required: string[] = (inputSchema as any)?.required || [];
  const shape: Record<string, z.ZodTypeAny> = {};
  const checksArgs = Object.hasOwn(TOOL_CLASSIFICATION, toolName) && TOOL_CLASSIFICATION[toolName].checksArgs;
  for (const [key, def] of Object.entries(props) as Array<[string, any]>) {
    if (checksArgs) {
      // Advertised as declared, required fields too, and never refused here:
      // the handler answers a wrong or missing value in its own words.
      shape[key] = (required.includes(key) ? z.any().catch(undefined) : z.any().optional()).meta(def);
      continue;
    }
    let field: z.ZodTypeAny;
    // A string enum validates and advertises its values; a list of
    // non-strings (or an empty one) falls back to a plain string.
    // An open enum ("x-open-enum") advertises its values but leaves an unknown
    // one to the tool, which answers it in its own words (context_memory_rules: invalid_action).
    if (def.type === "string" && Array.isArray(def.enum) && def["x-open-enum"] === true) field = z.string().meta({ enum: def.enum });
    else if (def.type === "string" && Array.isArray(def.enum) && def.enum.length > 0 && def.enum.every((v: unknown) => typeof v === "string"))
      field = z.enum(def.enum as [string, ...string[]]);
    else if (def.type === "string") field = z.string();
    else if (def.type === "number") field = z.number();
    else if (def.type === "array") field = arrayToolField(def);
    else field = z.any();
    if (!required.includes(key)) field = field.optional();
    // Carried into tools/list: without it a client sees the bare parameter name.
    if (typeof def.description === "string") field = field.describe(def.description);
    shape[key] = field;
  }
  return Object.assign(shape, clientToolField, BILLING_CONFIRM_TOOLS.has(toolName) ? confirmBillingToolField : {});
}

/** Nest-admin tools (CU-wdqcq0538g): headless publishing and named systems at
 *  UI/REST parity. Advertised only to a person who owns/administers the nest
 *  and holds a full credential (mcp/routes.ts), and re-checked on every call
 *  by the same service layer the REST routes use. Not in MCP_READ_TOOLS or
 *  HEADLESS_READER_TOOLS, so read-only and access keys can never call them. */
export const MCP_ADMIN_TOOLS = new Set<string>([
  "context_headless",
  // Nest visibility — the REST PATCH /nests/:id/visibility twin, same service.
  "context_set_visibility",
  // Team sharing — the REST /nests/:id/teams twin, same service.
  "context_nest_teams",
  "context_systems",
  "context_instructions_update",
  // Metacognition agents (CU-wdqcq05rqq) are an owner/admin feature for every
  // action; only advertised while both feature flags are on (mcp/routes.ts).
  "context_metacognition_list",
  "context_metacognition_suggest",
  "context_metacognition_preview",
  "context_metacognition_configure",
  "context_metacognition_run",
  "context_metacognition_schedule",
  "context_metacognition_remove",
  // The channel watcher (team chat C6, PO-1199) is NOT listed here since cold
  // start story 2 (PO-1550): any member reads its state and may turn it off
  // (D4, PROPOSED); the handler refuses everything else below owner/admin.
  // Surfaces (bindings, identity links): only advertised while
  // FEATURE_SURFACES is on (mcp/routes.ts); re-checked per call.
  ...SURFACES_ADMIN_TOOL_NAMES,
  // Registering an agent (po-1186) mints a governed agent node: owner/admin.
  ...AGENT_ADMIN_TOOL_NAMES,
  // Public links (PO-1365) — the REST /nests/:id/publications twins.
  ...PUBLIC_LINK_TOOL_NAMES,
  // The model route (po-1419): a server setting, server admins only.
  ...MODEL_ROUTE_TOOL_NAMES,
]);
/** 
 * The board fields a task carries (src/nodes/task-fields.ts), as tool
 * properties. Shared by context_create and context_update so both advertise
 * the same contract REST enforces: assignee must be on the roster, due is a
 * calendar date, priority is one of four levels, parent is a node in this nest.
 * `null` (or "") clears a field on update. Typed as string|null, which the
 * shape builders in routes.ts / server-routes.ts read as "any" — the handler
 * validates with the same parser REST uses.
 */
const TASK_FIELD_PROPERTIES = {
  assignee: {
    type: ["string", "null"],
    description:
      "Email of the person this is assigned to. Must already be on the nest's roster (owner or collaborator) — share the nest first. null or \"\" unassigns.",
  },
  due: {
    type: ["string", "null"],
    description: 'Due date, YYYY-MM-DD (e.g. "2026-10-31"). null or "" clears it.',
  },
  priority: {
    type: ["string", "null"],
    description: 'One of the nest\'s priority keys (default: "urgent", "high", "medium", "low"; a nest can define its own). null or "" clears it.',
  },
  parent: {
    type: ["string", "null"],
    description:
      'Id of the parent node in this nest (e.g. "nodes/launch") — makes this a sub-item. Cycles are refused. null or "" clears it.',
  },
};

const CONSTRUCT_PROPERTY = {
  type: "object",
  description:
    "Agent and skill nodes only: their Claude Code frontmatter keys, stored as metadata.construct. Keys: name, tools, allowed-tools, reads, writes, mode, drive, source, runs; each a string or a list of strings. drive is one of communication, organization, delegation, observation, setup; runs is local or cloud. At most 4 KB as JSON.",
} as const;

/** A tool's input schema from the engine catalog, for tools that mirror an op. */
function engineToolSchema(op: string) {
  const desc = engineApi.getOperation(op);
  if (!desc) throw new Error(`The engine has no "${op}" operation. Check the engine version.`);
  const schema = inputJsonSchema(desc) as { type: "object"; properties?: Record<string, unknown> };
  const { uri: _uri, ...properties } = schema.properties ?? {};
  return { ...schema, properties };
}

/**
 * The `view` argument of context_create / context_update (§1.12), taken from
 * the engine's own operation descriptor rather than written out here — the
 * engine owns the view block's shape (see the Engine Logic Boundary). Throws
 * at module load when the engine lacks the operation or the property, so an
 * engine downgrade fails loudly instead of silently dropping the argument
 * (test/views-mcp-schema.test.ts).
 */
export function engineViewProperty(
  op: "context_create" | "context_update",
  api: Pick<typeof engineApi, "getOperation"> = engineApi,
): Record<string, unknown> {
  const desc = api.getOperation(op);
  if (!desc) {
    throw new Error(
      `The engine has no "${op}" operation, so its view argument cannot be advertised over MCP. Check the @promptowl/contextnest-engine version.`,
    );
  }
  let props: Record<string, unknown> = {};
  try {
    props = (inputJsonSchema(desc) as { properties?: Record<string, unknown> }).properties ?? {};
  } catch {
    props = {};
  }
  if (!props.view) {
    throw new Error(
      `The engine's "${op}" operation has no view property (§1.12), so view nodes cannot be authored over MCP. Check the @promptowl/contextnest-engine version.`,
    );
  }
  return { view: props.view };
}

export const TOOL_DEFINITIONS = [
  {
    name: "context_init",
    description:
      "Load the vault's CONTEXT.md which contains operating instructions and behavioral guidelines, followed by the nest's always-include documents (standing instructions, approved versions). Call this FIRST in every conversation.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "context_instructions_history",
    description:
      "List past revisions of this nest's operating instructions (CONTEXT.md, what context_init returns): who changed them, when, and why, newest first. Pass `revision` for that revision's full text and the text it replaced.",
    inputSchema: {
      type: "object" as const,
      properties: {
        revision: { type: "number", description: "Revision number, from the list." },
      },
    },
  },
  {
    name: "context_instructions_update",
    description:
      "Replace this nest's operating instructions (CONTEXT.md — what every agent reads first via context_init). Nest owners/admins only. Send the WHOLE file as `content`: read it with context_init, edit, send it back. Recorded in context_instructions_history. On a nest that holds agent writes, the change waits for a reviewer to confirm it.",
    inputSchema: {
      type: "object" as const,
      properties: {
        content: { type: "string", description: "The complete new CONTEXT.md (markdown)." },
        note: { type: "string", description: "Why it changed — shown in the history." },
        base_revision: {
          type: "number",
          description:
            "The latest revision number when you read it (0 if none). If someone changed the instructions since, the update is refused instead of overwriting them.",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "context_overview",
    description:
      "Get a complete map of the vault: total node count, types, tags, and a title+snippet for every node.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "context_search",
    description:
      "Search all documents by keyword, across content, titles, tags and metadata — the same index-backed match as REST GET /search. Returns `count` (everything found) and the first `limit` hits, title matches first.",
    inputSchema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "Search terms" },
        limit: {
          type: "number",
          description: "Max hits to return (default 20, max 200)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "context_query",
    description:
      "Find documents with a selector, a small query language over tags, types, titles and scopes. Supports: #tag, type:X, [[Title]], scope:X. Combine with +AND, |OR, -NOT.",
    inputSchema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "Selector query" },
        hops: {
          type: "number",
          description:
            "Graph traversal depth from the matched nodes (default: 2). Use 1 for just the matches + direct links, higher to pull in more of the neighborhood.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "context_table_query",
    description:
      "Look up exact rows in a table node (a CSV fact store) instead of reading the whole table: where <col> <op> <value> [and …] [select cols] [limit N]. Ops: = != > >= < <= contains. Same query + same version = same rows, always.",
    inputSchema: {
      type: "object" as const,
      properties: {
        table: {
          type: "string",
          description: 'The table node — "[[Title]]" or a node id like nodes/price-list',
        },
        query: {
          type: "string",
          description:
            'e.g. where region = "EU" and price > 100 select sku, price limit 5. Empty = all rows.',
        },
      },
      required: ["table"],
    },
  },
  {
    name: "context_table_rows",
    description:
      "Change rows of a TABLE node by its :key column: append, update or delete. Typed against the header and all-or-nothing. Lands as a draft on a governed nest (submit_review to send it for review), published otherwise. Twin of REST POST …/rows.",
    inputSchema: {
      type: "object" as const,
      properties: {
        table: { type: "string", description: 'The table node — "[[Title]]" or a node id like nodes/pipeline' },
        ops: {
          type: "array",
          description:
            'Up to 100 ops, applied in order: {"op":"append","row":{col:value}} | {"op":"update","key":"<key>","set":{col:value}} | {"op":"delete","key":"<key>"}',
          items: { type: "object" },
          maxItems: 100,
        },
        base_version: { type: "integer", description: "The head version you read; a different head is refused as a conflict." },
        submit_review: { type: "boolean", description: "On a governed nest, submit the draft for review." },
        change_note: { type: "string", description: "Version note (max 500 chars)." },
      },
      required: ["table", "ops"],
    },
  },
  {
    name: "context_get",
    description:
      "Read the full content of one document, by title or ID. The result includes the document's web app link — the one to hand a person who asks for a link.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the node" },
        id: { type: "string", description: "ID of the node" },
        node_id: { type: "string", description: "Same as id" },
        include_links: {
          type: "boolean",
          description:
            "Also return each node this document [[links]] to that you may read (title, type, status, assignee, due, text; one level deep), and hidden_count for the links you can't open, which are never named: the text shows them as \"1 item you can't open\", so don't write that text back with context_update.",
        },
      },
    },
  },
  {
    name: "context_list",
    description:
      "Browse vault contents with optional type, tag, status, assignee, priority, due_before, or limit filters. Tasks report assignee / due / priority / parent.",
    inputSchema: {
      type: "object" as const,
      properties: {
        type: { type: "string", description: "Filter by node type" },
        tag: {
          type: "string",
          description: "Filter by tag (leading # optional, case-insensitive)",
        },
        status: {
          type: "string",
          description:
            "Filter by status: draft | pending_review | approved | published | rejected. Aliases normalized. Unlike the CLI and the OSS server, retired nodes stay in this listing whether or not you ask — here they are unpublished documents their stewards may still act on.",
        },
        approved_only: {
          type: "boolean",
          description:
            "Return only nodes with an approved version, each served at that version rather than the live file — the view a public nest gives a stranger.",
        },
        assignee: {
          type: "string",
          description:
            'Only nodes assigned to this email ("none" = unassigned). Each listed node reports its assignee, due, priority and parent when set.',
        },
        priority: {
          type: "string",
          description: "Only nodes with this priority key (default levels: urgent | high | medium | low), or 'none'.",
        },
        due_before: {
          type: "string",
          description: "Only nodes due on or before this date (YYYY-MM-DD). Nodes with no due date are left out.",
        },
        limit: { type: "number", description: "Max nodes to return" },
        fields: {
          type: "object",
          description:
            'Filter by custom fields, field key → value; every entry must match. select/user/date/url/number match exactly (case-insensitive), multi_select matches when the option is one of its values, text matches a substring, checkbox takes true/false (unset counts as false), and "none" matches an unset field. E.g. {"severity": "high", "blocked": true}.',
        },
      },
    },
  },
  {
    name: "context_resolve",
    description:
      "Fetch the full text of the documents a selector matches, plus documents linked to them up to `hops` away (hops 0 for matches only). Stops at the first document past the token budget. Use context_query when you don't need the text.",
    inputSchema: {
      type: "object" as const,
      properties: {
        selector: {
          type: "string",
          description: "Selector query string",
        },
        max_tokens: {
          type: "number",
          description: "Approximate token budget (default: 8000)",
        },
        hops: {
          type: "number",
          description:
            "Graph traversal depth from the matched nodes (default: 2)",
        },
      },
      required: ["selector"],
    },
  },
  {
    name: "context_export",
    description:
      "Export the ENTIRE nest as one markdown bundle — every accessible document's FULL content. Use when you need the whole nest as context rather than a targeted query. Respects an optional token budget.",
    inputSchema: {
      type: "object" as const,
      properties: {
        max_tokens: {
          type: "number",
          description:
            "Approximate token budget; documents are included until it's reached (omit for no cap).",
        },
      },
    },
  },
  {
    name: "context_comments",
    description:
      "Get the review comments/annotations on a document — anchored quotes, threaded replies, and open/resolved status — by title or ID. Use to pull human feedback into context. Pass `thread` to get that one thread (with or without the document's id): what a wake-up's `read` call asks for.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the node" },
        id: { type: "string", description: "ID of the node" },
        thread: { type: "string", description: "A thread id: return only that thread. The node is found from the thread when no title or id is given." },
      },
    },
  },
  {
    name: "context_comment",
    description:
      "Leave a comment on a document, or post in a channel — the same threads the web UI shows. Omit `thread` to open a new one; pass a thread id to reply (the document or channel is then found from the thread, so `thread` and `body` are enough). Anyone who can read a document may comment on it. In a channel (when the server has channels on) pass `channel`: its name, `#name` or node id; people added to the nest may post there. `@name` in the body notifies that person, or wakes that agent. The result carries `thread_id`, `comment_id` and `mentions`: for each @name, whether it reached a person, is a known agent (and whether a wake-up was sent), or matched nobody. To pin a new thread on a passage of a document, pass `quote`: text copied exactly from the document that occurs in it only once (refused when it is missing or repeats). To show as an agent rather than as the person behind the key, pass `client: { agent: \"<your name>\" }`.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the node" },
        id: { type: "string", description: "ID of the node" },
        channel: { type: "string", description: 'A channel to post in: its name ("ops"), "#ops" or its node id. From context_channels.' },
        body: { type: "string", description: "The comment text" },
        thread: {
          type: "string",
          description:
            "Thread id to reply to (from context_comments or context_channel_read). Omit to open a new thread.",
        },
        quote: {
          type: "string",
          description:
            "A new thread on a document only: pin it to this exact text, which must occur once in the document. Plain text within one paragraph, without markdown marks.",
        },
      },
      required: ["body"],
    },
  },
  {
    name: "context_resolve_comment",
    description:
      "Mark a comment thread resolved once you have addressed it, or reopen one that was closed too early. Records you as the resolver, exactly as the web UI does. Resolve only threads you actually acted on. The thread id alone is enough. With `mention_done: true` the thread is left as it is and only YOUR mention of it is cleared from context_my_work (it comes back if you are mentioned there again).",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the node" },
        id: { type: "string", description: "ID of the node" },
        channel: { type: "string", description: "The channel the thread is in (optional; the thread id is enough)." },
        thread: {
          type: "string",
          description: "Thread id, from context_comments, context_channel_read or context_my_work",
        },
        reopen: {
          type: "boolean",
          description: "Reopen the thread instead of resolving it",
        },
        mention_done: {
          type: "boolean",
          description: "Clear your own mention of this thread from My Work without resolving the thread.",
        },
      },
      required: ["thread"],
    },
  },
  // Task relations (src/nodes/relations.ts) — the MCP half of the task
  // Relations panel. Not engine operations: they live in this repo's edges
  // table, like comments live in its annotation store.
  {
    name: "context_relations",
    description:
      "List a task's relations — what it blocks, what blocks it (blocked_by), related tasks (relates_to), and duplicates — by title or ID. Says whether the task is blocked (an open blocker is one not in a done column). Related documents you can't read are counted as hidden, never named.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the task" },
        id: { type: "string", description: "ID of the task" },
      },
    },
  },
  {
    name: "context_add_relation",
    description:
      "Relate a task to another document in the same nest. `type` is blocks | blocked_by | relates_to | duplicates | duplicated_by, read from the task's side (\"this task blocks <node>\"). blocked_by is the inverse view of blocks, not a separate link. Refuses self-relations, duplicates, and a blocks link that would make a loop. Needs edit access to the task.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the task" },
        id: { type: "string", description: "ID of the task" },
        type: {
          type: "string",
          description: "blocks | blocked_by | relates_to | duplicates | duplicated_by",
        },
        node: {
          type: "string",
          description: 'ID of the other document (e.g. "nodes/ship-the-api")',
        },
      },
      required: ["type", "node"],
    },
  },
  {
    name: "context_remove_relation",
    description:
      "Remove one of a task's relations by its relation id (from context_relations or context_get). Needs edit access to the task.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the task" },
        id: { type: "string", description: "ID of the task" },
        relation: { type: "string", description: "Relation id" },
      },
      required: ["relation"],
    },
  },
  {
    name: "context_create",
    description:
      "Create a new knowledge node in the vault (type \"task\" for a board task; any node may carry assignee/due/priority/parent). To post an HTML page (a deck, dashboard, report or any web page), set type \"artifact\" and put the raw HTML document in `content` — it renders as a page in the web app. The title must not already be in use — these tools resolve documents by title, so a duplicate is refused rather than filed as an unreachable twin. To change an existing document use context_update; to refile it use context_move. The result gives the document's web app link: that is the link to hand a person. " +
      APP_RECIPE + " " + TASK_APP_RECIPE,
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Descriptive title" },
        content: {
          type: "string",
          description:
            "The body. Markdown for a document. For type \"artifact\": the raw HTML document itself (starting at <!DOCTYPE html> or <html>), with no markdown code fence around it — a fenced body would show as code instead of rendering.",
        },
        type: {
          type: "string",
          description:
            "Node type (default: document, a markdown page). Use \"artifact\" for an HTML page: the content is raw HTML and it renders as a page in the web app, where people can open and comment on it. Note: artifact and table can be disabled server-wide by an admin — creating a disabled type is rejected; existing nodes of that type stay readable.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Tags",
        },
        scope: { type: "string", description: "Visibility scope" },
        folder: {
          type: "string",
          description:
            'Folder path under nodes/ (e.g. "gtm/deals"); segments are slugified. A leading "nodes/" is accepted and not doubled, so "nodes/gtm/deals" and "gtm/deals" mean the same folder.',
        },
        publish: {
          type: "boolean",
          description:
            "false: write a draft that a person reviews, whatever the review rules of the nest. Use it for text from outside the nest (a distill, an import). Omitted or true: the review rules of the nest decide.",
        },
        ...TASK_FIELD_PROPERTIES,
        fields: {
          type: "object",
          description:
            "Custom field values, field key → value (see context_fields for this nest's fields and their types). Validated against the definitions: select takes one option, multi_select a list of options, user an email on the nest, date YYYY-MM-DD, url an http(s) URL, checkbox true/false, number a number. null clears a field. Computed fields (time in status) can't be set.",
        },
        description: {
          type: "string",
          maxLength: 500,
          description: "One-line summary stored in frontmatter (at most 500 characters).",
        },
        construct: CONSTRUCT_PROPERTY,
        ...engineViewProperty("context_create"),
      },
      required: ["title", "content"],
    },
  },
  {
    name: "context_upload",
    // NOT an engine operation: it fronts this server's own upload routes
    // (src/nodes/upload-service.ts — the asset store, POST /nodes/pdf and
    // POST /nodes/office) so an agent can attach a file without multipart.
    // Mirrors their JSON body 1:1; adopt an engine descriptor if one ships.
    description:
      "Upload a file into the nest by URL or as base64 — no multipart. Routed by the file's extension: images (png, jpg, jpeg, gif, webp; 10 MB) and video (mp4, webm; VIDEO_MAX_MB, default 30 MB) go to the nest's asset store and come back as ready-to-paste `markdown` (an image reference, or a video URL on its own line) to put in a document with context_create/context_update; a PDF (PDF_MAX_MB, default 25 MB) becomes a governed pdf document with its text extracted; a .pptx, .docx or .xlsx (OFFICE_MAX_MB, default 25 MB) becomes a governed markdown document (a section per slide with speaker notes, the Word document's headings, lists and tables, or a table per spreadsheet sheet) with the original kept as a download. Documents follow the nest's review rules like context_create (a draft in a governed nest). SVG and other types are refused. Send exactly one of `content_base64` (with `filename`) or `url` (https only, fetched by the server; private and internal addresses are refused and redirects are not followed). base64 travels inside this MCP request, which the server caps (MAX_BODY_BYTES, default 10 MB, so about 7.5 MB of file) — use `url` for anything bigger.",
    inputSchema: {
      type: "object" as const,
      properties: {
        filename: {
          type: "string",
          description:
            'File name with its extension, e.g. "q3-deck.pptx" — the extension decides where the file goes. Required with content_base64; with url, defaults to the URL\'s file name.',
        },
        content_base64: {
          type: "string",
          description: "The file's bytes, base64-encoded (a data: URL prefix is accepted). Use this OR url.",
        },
        url: {
          type: "string",
          description: "An https:// URL the server downloads the file from. Use this OR content_base64.",
        },
        title: {
          type: "string",
          description: "Documents only: the document title (default: the file name without its extension).",
        },
        folder: {
          type: "string",
          description: 'Documents only: folder path under nodes/ (e.g. "gtm/decks").',
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Documents only: tags for the new document.",
        },
        as: {
          type: "string",
          description:
            'Optional check on where the file should land: "asset" (images and video) or "document" (pdf, pptx, docx, xlsx). A file of the other kind is refused rather than rerouted.',
        },
        node_id: {
          type: "string",
          description:
            "Office files only: the id of the document an earlier .pptx/.docx/.xlsx upload created. The file becomes that document's new version (same kind of file required) instead of a new document; the earlier file stays downloadable from its version. In a governed nest it lands as a draft for review.",
        },
      },
    },
  },
  {
    name: "context_update",
    description:
      "Update an existing node — replace or append content, set tags, set task fields (assignee, due, priority, parent), move it through its lifecycle. Whether the edit publishes is decided by this nest's stewardship rules, not by the caller. The result gives the document's web app link: that is the link to hand a person. " +
      APP_RECIPE_UPDATE_HINT,
    inputSchema: {
      type: "object" as const,
      properties: {
        title: {
          // Selects the node; it does NOT rename it. Titles are unique here
          // precisely so MCP callers can address a document this way. Renaming
          // is not reachable from this tool.
          type: "string",
          description: "Title of node to update (selects it; does not rename)",
        },
        id: {
          type: "string",
          description:
            'Node id / path (e.g. "nodes/gtm/deals/win-loss-log"). Use instead of title when two nodes share a title or the title is unknown.',
        },
        node_id: { type: "string", description: "Same as id" },
        content: {
          type: "string",
          description:
            "New content (replaces). Markdown for a document. For an artifact (an HTML page): the raw HTML document itself, with no markdown code fence around it.",
        },
        description: {
          type: "string",
          maxLength: 500,
          description:
            "One-line summary stored in frontmatter (at most 500 characters) — the public docs site uses it as the page's meta description. An empty string removes it.",
        },
        append: { type: "string", description: "Content to append" },
        tags: {
          type: "array",
          items: { type: "string" },
          description:
            "The node's full tag set — REPLACES the existing tags (same as the engine catalog). To add one, send the current tags plus the new one; to remove one, send the set without it.",
        },
        status: {
          type: "string",
          description:
            "New lifecycle status: draft | pending_review | approved | published | rejected. Aliases are normalized. \"archived\" archives the document (as context_archive; changeNote is the reason) and takes no other changes.",
        },
        type: {
          type: "string",
          description:
            "Re-type the node in place (e.g. document → glossary). Same accepted set as context_create; unknown types are rejected. Version history and review state are kept.",
        },
        changeNote: {
          type: "string",
          description: "Why this changed — recorded in version history",
        },
        ...TASK_FIELD_PROPERTIES,
        fields: {
          type: "object",
          description:
            "Custom field values, field key → value (see context_fields for this nest's fields and their types). Validated against the definitions: select takes one option, multi_select a list of options, user an email on the nest, date YYYY-MM-DD, url an http(s) URL, checkbox true/false, number a number. null clears a field; keys you leave out are untouched. Computed fields (time in status) can't be set.",
        },
        stage: {
          type: "string",
          description:
            'Tasks: move to this stage (e.g. "doing"). Sets the task\'s stage tag in place; other tags are kept.',
        },
        base_version: {
          type: "integer",
          description:
            "The version you last read. The update is refused (conflict: true, current_version) if the document has changed since; read it again and retry.",
        },
        construct: { ...CONSTRUCT_PROPERTY, type: ["object", "null"], description: `${CONSTRUCT_PROPERTY.description} Replaces the block whole; null removes it.` },
        ...engineViewProperty("context_update"),
      },
      // Neither is required alone — one of them is (the engine catalog's
      // `.refine(id || title)`, which JSON Schema can't express here).
      // `title` was required, which made this tool unreachable for `ctx`:
      // it addresses nodes by id and never sends a title.
    },
  },
  {
    name: "context_delete",
    // Mirrors the engine's canonical `context_delete` operation (core
    // namespace, alias delete_document): same name, same {id, title} input,
    // same "deleted" semantics. The engine's `uri` field is omitted — this
    // repo has no contextnest:// resolver on any surface, so accepting one
    // would promise a resolution it can't do.
    description:
      "Delete a node from the vault by title or id. Removes everything keyed to it: version history, review state, annotations, comments, watchers, schedules, trigger hooks, workflow edges, document grants, and any steward assignments scoped to it. Irreversible — the node must be recreated to come back, and it comes back clean: no history, no stewards, no shares. A node under open review is frozen unless you can approve it (owner, admin, or its reviewer).",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of node to delete" },
        id: {
          type: "string",
          description:
            'Node id / path (e.g. "nodes/gtm/deals/win-loss-log"). Use instead of title when two nodes share a title or the title is unknown.',
        },
        ids: {
          type: "array",
          items: { type: "string" },
          description:
            "Delete several nodes at once (max 100 ids) instead of title/id. Each is its own governed delete; one you can't delete or that is under review is skipped and reported, and the rest still go. Returns a result per node.",
        },
      },
    },
  },
  {
    // Schema straight from the engine's catalog, less `uri`: no resolver here.
    name: "context_archive",
    description:
      "Archive a node: out of lists and retrieval with its history kept, until context_unarchive brings it back. Use this rather than context_delete when it might be wanted again. Stewards only; refused while a review is pending.",
    inputSchema: engineToolSchema("context_archive"),
  },
  {
    name: "context_unarchive",
    description: "Bring an archived node back in the status it was archived from. Name it by id. Stewards only.",
    inputSchema: engineToolSchema("context_unarchive"),
  },
  {
    name: "context_move",
    // NOT in the engine's operation catalog — `move` is a community-edition
    // concern (the id rewrite spans governance tables the engine doesn't own).
    // This mirrors the existing REST POST /nodes/:id/move rather than adding a
    // new concept, so the surfaces agree. If move is ever promoted to a core
    // operation upstream, adopt that descriptor and drop this schema.
    description:
      "Move a node to a different folder — or, with from_folder, rename or move a whole folder (owner/admin only; sub-folders and every document under it follow, ids change, history and review state survive). Moving a node: the id changes; version history, review state, annotations, comments, watchers, schedules, links, and document grants all follow. The title and its [[wiki-link]] stay valid. A node under open review is frozen unless you can approve it (owner, admin, or its reviewer).",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of node to move" },
        id: {
          type: "string",
          description:
            'Node id / path (e.g. "nodes/gtm/deals/win-loss-log"). Use instead of title when two nodes share a title or the title is unknown.',
        },
        folder: {
          type: "string",
          description:
            'Destination folder under nodes/ (e.g. "gtm/deals"); segments are slugified. Use "" to move to the nest root. With from_folder: the folder\'s NEW full path ("archive/acme" to move projects/acme there, "projects/acme-2" to rename it).',
        },
        ids: {
          type: "array",
          items: { type: "string" },
          description:
            "Move several nodes into `folder` at once (max 100 ids) instead of title/id. Each is its own governed move; one you can't edit or that is under review is skipped and reported, and the rest still move. Returns a result per node.",
        },
        from_folder: {
          type: "string",
          description:
            'Rename or move a whole folder instead of a node: the folder\'s current path (e.g. "projects/acme"). Leave title and id unset.',
        },
      },
      required: ["folder"],
    },
  },

  // ─── Boards & bulk edit ─────────────────────────────────────────────
  // NOT engine operations: saved boards and their list view are this repo's
  // tables (src/nests/board-service.ts), and a bulk edit is a loop over the
  // existing governed update, so there is no upstream descriptor to import.
  // They mirror REST GET /boards, GET /boards/:id/items and
  // POST /nodes/bulk-update 1:1.

  {
    name: "context_boards",
    description:
      "List this nest's saved boards (shared ones plus your private ones): id, name, what the columns are (folder, status, tag, assignee or priority), swimlanes and the board's filters. Use an id with context_board_items or context_bulk_update.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "context_board_items",
    description:
      "List a saved board's items — the same rows the board shows (its tasks-only, tag and completed filters), grouped into the board's columns in board order. Each row has title, column(s), status, assignee, priority, due, parent, tags and timestamps. Sortable and paged.",
    inputSchema: {
      type: "object" as const,
      properties: {
        board: { type: "string", description: "Board id or name (see context_boards)" },
        sort: {
          type: "string",
          description:
            "rank (board order, default) | title | status | assignee | priority | due | parent | updated | created",
        },
        dir: { type: "string", description: "asc (default) | desc" },
        assignee: {
          type: "array",
          items: { type: "string" },
          description: 'Only rows assigned to these emails; "unassigned" for nobody',
        },
        q: { type: "string", description: "Only rows whose title contains this" },
        limit: { type: "number", description: "Rows per page (default 100, max 500)" },
        offset: { type: "number", description: "Rows to skip" },
      },
      required: ["board"],
    },
  },
  {
    name: "context_board_rank",
    description:
      "Reorder cards in one column of a saved board: the same merge a live view's drag uses. Name the column by its rank key (\"tag:stage::todo\") and give the ids in the order you want; cards you leave out keep their places, new ones go last. Needs write access.",
    inputSchema: {
      type: "object" as const,
      properties: {
        board: { type: "string", description: "Board id or name (see context_boards)" },
        key: { type: "string", description: 'The column\'s rank key, e.g. "tag:stage::todo"' },
        order: { type: "array", items: { type: "string" }, description: "Card ids in the new order" },
      },
      required: ["board", "key", "order"],
    },
  },
  {
    name: "context_bulk_update",
    description:
      "Apply one change to up to 100 nodes: move them into a board column (a done column completes tasks), add or remove tags, set priority, assignee or due date. Each node is its own governed edit with its own version. A node whose change would need review (prime, or governed without a bypass) or that you can't edit is skipped and reported, never saved as a draft. Returns a result per node. If your client times out, the batch still finishes on the server; re-running the same call is safe, since nodes it would not change are reported unchanged and not written again.",
    inputSchema: {
      type: "object" as const,
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Node ids to update" },
        selector: {
          type: "string",
          description: "Instead of ids: a selector like #sprint-12 or type:task — every node it resolves to",
        },
        patch: {
          type: "object",
          description:
            "What to change. board_id + column: move into that board column. add_tags / remove_tags: tag lists. priority: one of the nest\'s priority keys (default urgent|high|medium|low), or null. assignee: email|null. due: YYYY-MM-DD|null. fields: custom field values by key (null clears). change_note: recorded in each version.",
          properties: {
            board_id: { type: "string" },
            column: { type: "string" },
            add_tags: { type: "array", items: { type: "string" } },
            remove_tags: { type: "array", items: { type: "string" } },
            priority: { type: ["string", "null"] },
            assignee: { type: ["string", "null"] },
            due: { type: ["string", "null"] },
            fields: { type: "object" },
            change_note: { type: "string" },
          },
        },
      },
      required: ["patch"],
    },
  },

  // ─── Custom fields ──────────────────────────────────────────────────
  // Nest configuration, not engine operations: definitions live in this
  // repo's field_definitions table; VALUES live in each node's frontmatter
  // (metadata.fields) and travel through context_create/update/get/list.

  {
    name: "context_fields",
    description:
      "List this nest's custom field definitions — key, label, type, options, required/default, which node types each applies to, and the scale label of a number. Use before setting `fields` on context_create / context_update or filtering context_list by them. Pass `history: true` for the audit trail of definition changes instead.",
    inputSchema: {
      type: "object" as const,
      properties: {
        history: {
          type: "boolean",
          description: "Return who changed which definition and how (newest first) instead of the definitions",
        },
      },
    },
  },
  {
    name: "context_create_field",
    description:
      "Define a custom field on this nest (nest admins, the owner, and nest-wide reviewer stewards only). Types: text, number, select, multi_select, date, user (a person on the nest), url, checkbox — plus the computed time_in_status. Presets: `estimate` (a number with a points/hours scale) and `time_in_status` (read-only, how long a task has sat in its current board column).",
    inputSchema: {
      type: "object" as const,
      properties: {
        key: {
          type: "string",
          description:
            "Stable key values are stored under — lowercase letters, digits and _, starting with a letter. Can't change later. Optional with a preset.",
        },
        type: {
          type: "string",
          description:
            "text | number | select | multi_select | date | user | url | checkbox | time_in_status. Optional with a preset.",
        },
        preset: {
          type: "string",
          description: "estimate | time_in_status — fills key, label and type",
        },
        label: { type: "string", description: "Display name, e.g. Severity" },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Allowed values, in display order — select and multi_select only",
        },
        required: {
          type: "boolean",
          description: "New documents must carry a value (defaults fill it when set)",
        },
        default_value: {
          description: "Value filled in on create when none is sent; must be valid for the type",
        },
        applies_to: {
          type: "array",
          items: { type: "string" },
          description: 'Node types the field applies to. Default ["task"]; ["*"] for every type.',
        },
        unit: {
          type: "string",
          description: "Scale label for a number field, e.g. points or hours",
        },
      },
    },
  },
  {
    name: "context_update_field",
    description:
      "Change a custom field's label, options, required/default, node types or unit (nest admins, the owner, and nest-wide reviewer stewards only). The key and type are fixed: values on documents are stored under them.",
    inputSchema: {
      type: "object" as const,
      properties: {
        field: { type: "string", description: "The field's key (or id)" },
        label: { type: "string", description: "Display name, e.g. Severity" },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Allowed values, in display order — select and multi_select only",
        },
        required: {
          type: "boolean",
          description: "New documents must carry a value (defaults fill it when set)",
        },
        default_value: {
          description: "Value filled in on create when none is sent; must be valid for the type",
        },
        applies_to: {
          type: "array",
          items: { type: "string" },
          description: 'Node types the field applies to. Default ["task"]; ["*"] for every type.',
        },
        unit: {
          type: "string",
          description: "Scale label for a number field, e.g. points or hours",
        },
        position: { type: "number", description: "Display order, 0 first" },
      },
      required: ["field"],
    },
  },
  {
    name: "context_delete_field",
    description:
      "Remove a custom field definition (nest admins, the owner, and nest-wide reviewer stewards only). Values already on documents stay in their frontmatter and version history; they stop being shown, and defining the same key again brings them back.",
    inputSchema: {
      type: "object" as const,
      properties: {
        field: { type: "string", description: "The field's key (or id)" },
      },
      required: ["field"],
    },
  },

  // ─── Governance Tools ───────────────────────────────────────────────

  {
    name: "context_stewards",
    description:
      "Show who the data stewards are for a specific node, or list all stewards for the vault. Stewards are the people who approve or reject changes before they go live.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: {
          type: "string",
          description: "Title of node to resolve stewards for (optional — omit for all stewards)",
        },
      },
    },
  },
  {
    // Deletion requests, mirroring the REST + UI flow: anyone who can READ a
    // thing may ask for it to be deleted; only an owner/admin resolves it.
    // Not in the engine catalog (1.2.1) — deletion requests live in this
    // repo's governance tables, which the engine doesn't own. Adopt an engine
    // descriptor here if the operation is ever promoted upstream.
    name: "context_request_deletion",
    description:
      "Ask for something to be deleted when you can't delete it yourself. Flags a document, a folder (with everything in it), or the whole nest for a nest owner/admin to action. Nothing is removed by this call — it opens a request, and the person who resolves it either deletes the target or rejects it with a note. Use this instead of context_delete when that returns a permission error, or when the document belongs to someone else.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the document to flag" },
        id: {
          type: "string",
          description:
            'Document id / path (e.g. "nodes/gtm/deals/win-loss-log"). Use instead of title when two documents share a title.',
        },
        folder: {
          type: "string",
          description:
            'Flag a whole folder instead of a document — the path, e.g. "gtm/deals". Every document under it goes if the request is honoured.',
        },
        nest: {
          type: "boolean",
          description:
            "Flag the ENTIRE nest for deletion. Only an owner/admin can honour it.",
        },
        reason: {
          type: "string",
          description:
            "Why it should be deleted. Required — this is what the admin judges.",
        },
      },
      required: ["reason"],
    },
  },
  {
    name: "context_deletion_queue",
    description:
      "Show deletion requests waiting on a nest owner/admin: what was flagged, who asked, and why. Use the request id with context_resolve_deletion to action one.",
    inputSchema: {
      type: "object" as const,
      properties: {
        status: {
          type: "string",
          description:
            '"pending" (default) or "declined" — past rejections and their notes.',
        },
      },
    },
  },
  {
    name: "context_resolve_deletion",
    description:
      "Action a deletion request: delete the flagged document/folder/nest, or reject it with a note explaining why it stays. Owner/admin only. Rejecting tells the requester the verdict; deleting is irreversible.",
    inputSchema: {
      type: "object" as const,
      properties: {
        request_id: {
          type: "string",
          description: "Request id from context_deletion_queue",
        },
        action: {
          type: "string",
          description:
            '"delete" to honour it, "decline" to reject it and keep the target',
        },
        note: {
          type: "string",
          description: 'Why you rejected it. Required when action is "decline".',
        },
      },
      required: ["request_id", "action"],
    },
  },
  {
    // Access requests (CU-wdqcq041jn), mirroring the REST surface 1:1. Like
    // the deletion trio, not an engine operation: the rows live in this repo's
    // governance tables, so there is no upstream descriptor to import.
    name: "context_request_access",
    description:
      "Ask a nest owner/admin for write access when a write was refused — to one document, a folder, or the whole nest. Nothing changes until someone approves it; you're told the verdict. Use this when context_update / context_create / context_delete / context_move return a permission error that mentions it. Asking twice for the same thing returns the pending request instead of a second one. With `invite`, ask an owner about someone a write of yours reported under needs_access when you cannot share yourself: someone outside the nest is asked into the nest (read); someone already in the nest, with `id` set to the document, is asked edit access to it. That returns a receipt with no request id.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the document you need to edit" },
        id: {
          type: "string",
          description: 'Document id (e.g. "nodes/gtm/pricing"). Use instead of title when two documents share a title.',
        },
        folder: {
          type: "string",
          description: 'Ask for a whole folder instead of one document, e.g. "gtm/deals".',
        },
        nest: {
          type: "boolean",
          description: "Ask for write access to the entire nest (needed to create documents).",
        },
        note: {
          type: "string",
          description: "Why you need it — this is what the owner/admin judges.",
        },
        invite: {
          type: "string",
          description:
            "Instead of asking for yourself: the email of someone a write reported under needs_access, when you cannot share. Outside the nest: an invite (read). In the nest (in_nest true): pass `id` too, to ask that they may edit that document.",
        },
      },
    },
  },
  {
    name: "context_access_requests",
    description:
      "Show access requests. A nest owner/admin sees everyone's (who wants what, and why); anyone else sees only their own.",
    inputSchema: {
      type: "object" as const,
      properties: {
        status: {
          type: "string",
          description: '"pending" (default), "approved", "denied" or "all"',
        },
      },
    },
  },
  {
    name: "context_resolve_access_request",
    description:
      "Approve or deny an access request. Owner/admin only. Approving grants the access (a write share on the document or folder, or nest write) and tells the requester; denying tells them why.",
    inputSchema: {
      type: "object" as const,
      properties: {
        request_id: { type: "string", description: "Request id from context_access_requests" },
        decision: { type: "string", description: '"approve" or "deny"' },
        note: { type: "string", description: "Optional note sent to the requester" },
      },
      required: ["request_id", "decision"],
    },
  },
  {
    name: "context_review_queue",
    description:
      "Show documents pending review. These need a steward to approve or reject them before they become available to AI.",
    inputSchema: {
      type: "object" as const,
      properties: {
        status: {
          type: "string",
          description: "Filter by status: pending (default), approved, rejected, cancelled",
        },
      },
    },
  },
  {
    name: "context_my_drafts",
    description:
      "List YOUR unsubmitted drafts in this nest — documents you wrote that were never submitted for review (plus any that came back rejected). These are invisible to the review queue and unreadable by AI queries until submitted and approved — pass an id here to read one back and fix it. Use context_submit_review to hand one to a steward.",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: {
          type: "string",
          description:
            "Read one of YOUR drafts: returns its unapproved working copy (by node id) so you can fix it. Omit to list.",
        },
        title: { type: "string", description: "Same as id, by title." },
      },
    },
  },
  {
    // po-1214: the document stream a person sees on /stream, for agents.
    // Only advertised while EXPERIMENTAL_DOC_STREAM is on (streamToolEnabled).
    name: "context_stream",
    description:
      "Read the document stream: recent versions, newest first — who changed what (the person, and the agent they wrote through), the change note, an excerpt, open comment count, and whether you may review it. Reply to a post with context_comment (pass the post's id as `id`), approve or reject one in review with context_approve / context_reject. Pass `since` (the newest `at` you have seen) to get only what is new.",
    // Generated from the shared zod schema: no inline literal (lint:mcp-schemas).
    inputSchema: mcpInputSchema(StreamToolInput),
  },
  {
    name: "context_submit_review",
    description:
      "Submit a node for steward review. The node will be marked as pending review and stewards will be notified.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the node to submit" },
        id: {
          type: "string",
          description:
            'Node id / path (e.g. "nodes/gtm/deals/win-loss-log"). Use instead of title when two nodes share a title or the title is unknown.',
        },
        note: { type: "string", description: "Optional note for the reviewer" },
        priority: { type: "string", description: "Priority: low, normal (default), high, urgent" },
      },
      // One of id or title — see context_update.
    },
  },
  {
    name: "context_approve",
    description:
      "Approve a node that is pending review. Only stewards with approval permission can do this. The approved version becomes available to AI queries. Approve publishes the document's current version, which an author may have revised since you read it: pass `base_version` (the version you read) and a newer one is refused instead of published unread. Without it the current version is approved; the answer names which.",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: 'Node id (e.g. "nodes/projects/launch-plan"). Prefer it: titles can repeat' },
        title: { type: "string", description: "Title of the node to approve (when you have no id)" },
        note: { type: "string", description: "Optional approval note" },
        base_version: { type: "integer", description: "The version you read; a different current version is refused as a conflict." },
      },
      required: [],
    },
  },
  {
    name: "context_reject",
    description:
      "Reject a node that is pending review with a required note explaining what needs to change. Only stewards can reject.",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: 'Node id (e.g. "nodes/projects/launch-plan"). Prefer it: titles can repeat' },
        title: { type: "string", description: "Title of the node to reject (when you have no id)" },
        note: { type: "string", description: "Required: explain what needs to change" },
      },
      required: ["note"],
    },
  },
  {
    name: "context_task_log",
    description:
      "Register what you did on a task — one line in its activity timeline, attributed to you (and to the API key and agent you connected with). Use it to say you picked a task up (status \"working\"), finished it (\"done\") or are stuck (\"blocked\"). `claim: true` also makes you the assignee if nobody is. Needs edit access to the task; it does not change the task's content or version.",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: 'Task id (e.g. "nodes/ship-email")' },
        title: { type: "string", description: "Task title — use id when titles repeat" },
        note: { type: "string", description: "What you did or found, in a sentence or two (max 2000 chars)" },
        status: { type: "string", description: "working | done | blocked (optional)" },
        claim: {
          type: "boolean",
          description: "Assign the task to yourself if it is unassigned (never takes it from someone else)",
        },
      },
      required: ["note"],
    },
  },
  {
    name: "context_pull_log",
    description:
      "Lists the context pull log: each retrieval made in this nest (context_get, context_search, context_query, context_resolve, REST search / query / context, Hootie), newest first, with the documents it handed over in order — version served, size, and where the server walked the graph, the hop and the document each was reached from. Pass `pull_id` for one pull's full trace. Who pulled (the person and the agent) is shown only to callers with write access or above. Use it to see what context an agent actually got.",
    inputSchema: {
      type: "object" as const,
      properties: {
        pull_id: { type: "string", description: "One pull's id (from a listing) — returns that pull's trace" },
        limit: { type: "number", description: "Pulls per page, 1-50 (default 20)" },
        before: { type: "string", description: "The `nextBefore` cursor from the previous page" },
        agent: { type: "string", description: "Only pulls made through this agent (case-insensitive)" },
      },
    },
  },
  {
    name: "context_versions",
    description:
      "Show the version history of a node — all edits, who made them, their approval status, and which version is currently approved for AI use.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Title of the node" },
        id: {
          type: "string",
          description:
            'Node id / path (e.g. "nodes/gtm/deals/win-loss-log"). Use instead of title when two nodes share a title or the title is unknown.',
        },
      },
      // One of id or title — see context_update.
    },
  },
  {
    name: "context_assign_steward",
    description:
      "Assign a data steward to govern a scope (nest, tag, or specific document). Stewards review and approve changes before they go live.",
    inputSchema: {
      type: "object" as const,
      properties: {
        email: { type: "string", description: "Email of the person to assign as steward" },
        scope: { type: "string", description: "Scope: nest (all docs), tag, or document" },
        target: { type: "string", description: "Scope target: tag name (e.g. #architecture) or document title" },
        role: { type: "string", description: "Role: reviewer (default), editor, or viewer" },
      },
      required: ["email", "scope"],
    },
  },
  {
    name: "context_share_nest",
    description:
      "Share this nest with another person by granting them access. This is plain access sharing (not a steward role): viewer = read, editor = read+edit, admin = full access except deleting the nest.",
    inputSchema: {
      type: "object" as const,
      properties: {
        email: { type: "string", description: "Email of the person to share with" },
        permission: {
          type: "string",
          description: "Access level: read (viewer, default), write (editor), or admin",
        },
        welcome_email: {
          type: "boolean",
          description:
            "Send the welcome email to a person new to ContextNest (default true). Ignored for people who already use it; they see the nest in the app and in their next email digest.",
        },
        note: { type: "string", description: "A note for the welcome email (at most 500 characters). Used only when a welcome email goes out." },
      },
      required: ["email"],
    },
  },
  {
    name: "context_grant",
    description:
      "Share a SINGLE document or a FOLDER with a person (not the whole nest). The recipient can reach exactly that document (or everything under that folder) and nothing else. read = view, write = view+edit. Owner/admin only.",
    inputSchema: {
      type: "object" as const,
      properties: {
        email: { type: "string", description: "Email of the person to share with" },
        target_type: {
          type: "string",
          description: "'document' to share one node, or 'folder' to share a path prefix",
        },
        target: {
          type: "string",
          description:
            "Node id (e.g. nodes/win-loss-log) for a document, or a folder prefix (e.g. nodes/gtm/deals) for a folder",
        },
        role: { type: "string", description: "read (default) or write" },
      },
      required: ["email", "target_type", "target"],
    },
  },

  // ─── Unsynced Folder Tools ─────────────────────────────────────────

  {
    name: "context_unsynced_list",
    description:
      "List folders under the data root that are sync candidates — dropped in by the starter CLI or copied in manually, not yet converted into a nest. Server-admin only in non-open mode.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  {
    name: "context_sync_folder",
    description:
      "Convert a sibling folder under the data root into a real nest. Imports its markdown, seeds governance, and removes the source folder. Use context_unsynced_list to discover folder names. Server-admin only in non-open mode.",
    inputSchema: {
      type: "object" as const,
      properties: {
        name: {
          type: "string",
          description:
            "Folder path relative to the data root (e.g. 'nodes/architecture'), as returned by context_unsynced_list.",
        },
      },
      required: ["name"],
    },
  },

  // ─── Nest admin: headless publishing + named systems (CU-wdqcq0538g) ───

  {
    name: "context_headless",
    description:
      "Manage headless publishing for this nest. Nest owners/admins only. Headless means the nest is handed out API-only through read-only access keys that read its approved content (never drafts, history or people) over ctx / MCP / the read API. Only a private nest can be headless. action: status | enable | disable (pauses every key) | create_key (label) | revoke_key (key_id). The access key's token is returned once, on create_key.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["status", "enable", "disable", "create_key", "revoke_key"],
          description: "What to do.",
        },
        label: { type: "string", description: "Who the key is for (create_key), e.g. the buyer." },
        key_id: { type: "string", description: "Access key id (revoke_key), from status." },
      },
      required: ["action"],
    },
  },
  {
    name: "context_set_visibility",
    description:
      "Set who can read this whole nest. Nest owners/admins only. private = only people added to it; org = every signed-in account on this server; public = anyone on the internet. Widening to org or public needs acknowledge: true (public always; org on a shared server) — confirm with the user first. A server admin may restrict widening to server admins only; narrowing is always allowed. Mirrors PATCH /nests/:id/visibility.",
    inputSchema: {
      type: "object" as const,
      properties: {
        visibility: {
          type: "string",
          enum: ["private", "org", "public"],
          description: "The new tier.",
        },
        acknowledge: {
          type: "boolean",
          description: "The user confirmed who the nest will reach (needed to widen to public, and to org on a shared server).",
        },
      },
      required: ["visibility"],
    },
  },
  {
    name: "context_nest_teams",
    description:
      "Share this nest with whole teams. Nest owners/admins only. action: list (the teams shared with this nest, with their members, plus the teams you can share) | share (team_id) | unshare (team_id) | create (name, members: emails of people already in this nest — makes the team, each person keeping their nest role, and shares it here in one step). Each member gets the role they hold on the team. On a server that hosts several organizations, you can share only a team you are an editor, admin or owner of; on a single-organization server, any team. Prefer this to visibility 'org' when the nest is for one group of people. Mirrors GET/POST/DELETE /nests/:id/teams.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["list", "share", "unshare", "create"],
          description: "What to do.",
        },
        team_id: { type: "string", description: "Team id (share, unshare), from list." },
        name: { type: "string", description: "The new team's name (create)." },
        members: { type: "array", items: { type: "string" }, description: "Emails of people already in this nest (create)." },
        welcome_email: {
          type: "boolean",
          description:
            "share: send the welcome email to members new to ContextNest (default true). Ignored for people who already use it; they see the nest in the app and in their next email digest.",
        },
        note: { type: "string", description: "share: a note for the welcome emails (at most 500 characters)." },
      },
      required: ["action"],
    },
  },
  {
    name: "context_systems",
    description:
      'Manage named systems (machine identities such as "GitHub sync"). Nest owners/admins only. Systems are non-human principals with a cnst_sys_ key that read or write the nests you grant. Their writes are attributed to the system and go through the same review/approval rules as an editor. action: list | create (name, capability read|write, nest_ids — defaults to this nest) | rotate (system_id) | revoke (system_id) | add_nest (system_id, nest_id) | remove_nest (system_id, nest_id). Rotate/revoke need admin on every nest the system works in. The plaintext key is returned once, on create/rotate.',
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["list", "create", "rotate", "revoke", "add_nest", "remove_nest"],
          description: "What to do.",
        },
        name: { type: "string", description: 'System name (create), e.g. "GitHub sync".' },
        capability: {
          type: "string",
          enum: ["read", "write"],
          description: "read = viewer, write = editor (create). Default read.",
        },
        nest_ids: {
          type: "array",
          items: { type: "string" },
          description: "Nests to grant (create). Defaults to this nest. You must admin each.",
        },
        system_id: { type: "string", description: "System id, from list." },
        nest_id: { type: "string", description: "Nest to add/remove (add_nest / remove_nest)." },
      },
      required: ["action"],
    },
  },
  // Public links (PO-1365), defined in public-link-tools.ts.
  ...PUBLIC_LINK_TOOL_DEFINITIONS,
  // The model route (po-1419), defined in model-route-tools.ts.
  ...MODEL_ROUTE_TOOL_DEFINITIONS,
  // Make tasks / a document from part of a document (PO-1854), defined in convert-tool.ts.
  CONVERT_TOOL_DEFINITION,
];

/** context_update { status: "archived" }: the context_archive operation, same
 *  gate and result. Other changes in the same call are refused, not dropped. */
async function archiveOverUpdate(
  ctx: McpToolContext,
  node: ContextNode,
  args: Record<string, any>,
): Promise<ToolResult> {
  const extra = Object.keys(args).filter(
    // `nest` names where, not a change: the server-level dispatcher passes it
    // through (#773 red team RT-F2).
    (k) => args[k] !== undefined && !["id", "title", "status", "changeNote", "client", "nest"].includes(k),
  );
  if (extra.length) {
    return toolError(
      `Archiving takes no other changes (${extra.join(", ")}). Save them first, then archive.`,
      "VALIDATION_FAILED",
    );
  }
  if (!(await canArchiveNode(ctx.nestId, node.id, ctx.userEmail))) {
    return writeRefusal(
      ctx,
      `You don't have permission to archive "${node.frontmatter.title}": only a steward of this document can.`,
      { type: "node", id: node.id },
    );
  }
  if (node.frontmatter.archived) {
    return toolError(`"${node.frontmatter.title}" is already archived.`, "VALIDATION_FAILED");
  }
  let archived: Awaited<ReturnType<typeof archiveNode>>;
  try {
    archived = await archiveNode(ctx.nestId, node.id, ctx.userEmail, {
      ...(typeof args.changeNote === "string" ? { reason: args.changeNote } : {}),
      client: ctx.client,
    });
  } catch (err) {
    if (err instanceof AppError && err.statusCode < 500) return toolError(err.message, "VALIDATION_FAILED");
    throw err;
  }
  return {
    text: `Archived **${node.frontmatter.title}** (${node.id}). It is out of lists, search and AI retrieval; nothing was deleted, and context_unarchive brings it back.`,
    // context_archive's catalog shape: an archived node's engine status is rejected.
    data: { id: node.id, status: "rejected", archived },
  };
}

/**
 * The document's address in the web app, for the PERSON the agent is working
 * for (PO-1336). Results used to carry no link at all, so an agent asked for
 * one built it from the API or MCP URL, which a browser cannot open. Prose
 * only: the catalog payloads of these tools have no link field, and
 * test/mcp-catalog-conformance.test.ts refuses an added key. "" when the
 * server's public address is unknown.
 */
function webLinkProse(ctx: McpToolContext, nodeId: string): string {
  const url = documentWebUrl(ctx.baseUrl, ctx.nestId, nodeId);
  return url ? `\nOpen in the web app (the link for people — share this one, not an API or MCP URL): ${url}` : "";
}

/** The same, for a listing: one pattern instead of a link per row. */
function webLinkPatternProse(ctx: McpToolContext): string {
  const url = documentWebUrl(ctx.baseUrl, ctx.nestId, "");
  return url
    ? `\n\nTo link a person to one of these, use the web app address (not an API or MCP URL): ${url}<node id, URL-encoded>`
    : "";
}

/** " · assignee x · due 2026-10-31 · high" — empty for a node with none. */
function taskFieldsProse(n: object): string {
  const f = n as { assignee?: string; due?: string; priority?: string; parent?: string };
  const parts = [
    f.assignee ? `assignee ${f.assignee}` : null,
    f.due ? `due ${f.due}` : null,
    f.priority ? `priority ${f.priority}` : null,
    f.parent ? `parent ${f.parent}` : null,
  ].filter(Boolean);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

/** context_get's header lines for the board fields, or null when none set. */
function taskFieldLines(f: { assignee?: string; due?: string; priority?: string; parent?: string }): string | null {
  const lines = [
    f.assignee ? `**Assignee:** ${f.assignee}` : null,
    f.due ? `**Due:** ${f.due}` : null,
    f.priority ? `**Priority:** ${f.priority}` : null,
    f.parent ? `**Parent:** ${f.parent}` : null,
  ].filter(Boolean);
  return lines.length ? lines.join("\n") : null;
}

/**
 * Attach board fields to context_query hits. The engine's query result carries
 * no metadata, so each visible hit's frontmatter is read once — only the hits
 * that survived the visibility gate, and an unreadable one just goes without.
 */
async function withTaskFields<T extends { doc: { id: string } }>(
  storage: NestStorage,
  entries: T[],
): Promise<T[]> {
  return Promise.all(
    entries.map(async (e) => {
      try {
        const n = await storage.readDocument(e.doc.id);
        return { ...e, doc: { ...e.doc, ...settableTaskFields(n.frontmatter.metadata) } };
      } catch {
        return e;
      }
    }),
  );
}

/**
 * The caller's OWN unapproved working copy — context_my_drafts with an id.
 *
 * Under stewardship an unapproved body never reaches AI, which left an author
 * fixing a draft through an agent editing blind: context_get refuses a
 * never-approved draft and serves the older approved text otherwise. The
 * author wrote these bytes and can open them in the UI, so handing them back
 * on an explicit ask discloses nothing new.
 *
 * Explicit on purpose, never folded into context_get: agents run on personal
 * keys (a support bot on the author's key must keep answering from the
 * approved policy, not the author's half-finished rewrite), and search /
 * query / export stay approved-only.
 *
 * "Own" means the caller authored the current (unapproved) version, or
 * submitted its open review, and still holds edit rights on the node.
 */
async function resolveOwnDraft(
  ctx: McpToolContext,
  node: ContextNode,
): Promise<{ body: string; version: number; status: string; approved: number | null } | null> {
  if (!ctx.userEmail || !(await isStewardshipEnabled(ctx.nestId))) return null;
  const [current, approved, pending] = await Promise.all([
    versions.getCurrentVersion(ctx.nestId, node.id),
    versions.getApprovedVersion(ctx.nestId, node.id),
    reviews.getPendingReview(ctx.nestId, node.id),
  ]);
  if (current === 0 || (approved != null && current <= approved)) return null;
  // node was read before these lookups: a write in between would pair one
  // version's bytes with another version's label and author check.
  if (Number(node.frontmatter?.version) !== current) return null;
  const row = await versions.getVersion(ctx.nestId, node.id, current);
  if (!row || !["draft", "rejected", "pending_review"].includes(row.status)) return null;
  const me = ctx.userEmail.toLowerCase();
  // The submitter counts only while their review covers the CURRENT version —
  // otherwise these bytes may be someone else's later write.
  const mine =
    row.editedBy.toLowerCase() === me ||
    (pending?.version === current && pending.requestedBy.toLowerCase() === me);
  if (!mine) return null;
  if (!(await stewardship.canUserEdit(ctx.nestId, node.id, ctx.userEmail)).allowed) {
    return null;
  }
  ctx.servedVersions?.set(node.id, current);
  ctx.servedBytes?.set(node.id, Buffer.byteLength(node.body || "", "utf8"));
  return {
    body: node.body || "",
    version: current,
    status: pending ? "pending_review" : row.status,
    approved,
  };
}

/** Read tools whose `data` names the documents they handed over, and what
 *  that counts as in the admin activity log. context_resolve and
 *  context_export return prose only, so they record from inside their cases. */
const ACCESS_BY_TOOL: Record<string, AccessAction> = {
  context_get: "read",
  context_query: "retrieve",
  context_search: "retrieve",
};

/** Read tools whose every document is a direct hit (hop 0) for the pull replay. */
const DIRECT_HIT_TOOLS = new Set(["context_get", "context_search"]);

function recordToolAccess(toolName: string, result: ToolResult, ctx: McpToolContext): void {
  const action = ACCESS_BY_TOOL[toolName];
  if (!action || typeof result === "string" || result.isError || !ctx.nestId) return;
  // context_get names one document (`id`), context_query a list
  // (`documents`), context_search its page (`results`). Missing `results`
  // meant an agent's search — the most common read — was never recorded.
  const data = result.data as
    | { id?: unknown; documents?: Array<{ id?: unknown }>; results?: Array<{ id?: unknown }> }
    | undefined;
  const listed = (xs: unknown) =>
    Array.isArray(xs)
      ? xs.map((d) => (d as { id?: unknown })?.id).filter((id): id is string => typeof id === "string")
      : [];
  const ids = [
    ...(typeof data?.id === "string" ? [data.id] : []),
    ...listed(data?.documents),
    ...listed(data?.results),
  ];
  if (!ids.length) return;
  recordNodeAccess({
    nestId: ctx.nestId,
    nodeIds: ids,
    action,
    surface: "mcp",
    userId: ctx.userId,
    userEmail: ctx.userEmail,
    client: ctx.client,
    ...(ctx.servedVersions?.size ? { versions: Object.fromEntries(ctx.servedVersions) } : {}),
    ...(ctx.servedBytes?.size ? { sizes: Object.fromEntries(ctx.servedBytes) } : {}),
    // A get or a search hands over direct hits (an allowlist, so a tool that
    // walks the graph is never recorded as "matched"). context_query walks in
    // the engine, which reports no per-document hop — left unknown.
    ...(DIRECT_HIT_TOOLS.has(toolName) ? { hops: directHits(ids) } : {}),
    detail: toolName,
  });
}

/**
 * Public entry for every MCP tool call. Logging lives HERE (not in the route
 * wrapper) so it covers per-nest AND server-level MCP, and so a tool that
 * throws still produces an audit row (status 500). Best-effort:
 * `logTraceEvent` swallows its own errors and never alters tool behavior.
 */
export async function handleToolCall(
  toolName: string,
  args: Record<string, any>,
  ctx: McpToolContext,
): Promise<ToolResult> {
  const started = Date.now();
  let status = 200;
  // Caller attribution, resolved once for the whole call: what the caller sent
  // wins per KEY over what the transport derived, so a call naming its agent
  // but no session still gains a session id (§9.4.2). Validated here rather
  // than in each tool — an out-of-bounds `client` is a refusal, not a 500, and
  // never a partial write.
  let client: ClientMetadata | undefined;
  try {
    // The caller's own `client` may not claim a reserved agent handle (team
    // chat C7); the transport's part was cleaned by attributeRequest, and a
    // server-internal caller (Hootie's reads) keeps its own attribution.
    client = mergeClient(ctx.client, dropReservedAgent(parseClientMetadata(args.client)));
  } catch (err) {
    void logTraceEvent({
      kind: "mcp",
      tool: toolName,
      nestId: ctx.nestId,
      userId: ctx.userId,
      userEmail: ctx.userEmail,
      status: 400,
      durationMs: Date.now() - started,
    });
    return toolError((err as Error).message, "VALIDATION_FAILED");
  }
  const attributed: McpToolContext = { ...ctx, client, servedVersions: new Map(), servedBytes: new Map() };
  // Headless access keys (CU-wdqcq0314u) read and nothing else. Checked here,
  // the one seam both MCP surfaces share, so no tool — including one added
  // later — is reachable with an access key unless it is on the read list.
  if (!HEADLESS_READER_TOOLS.has(toolName) && (await isHeadlessIdentity(ctx.userId))) {
    void logTraceEvent({
      kind: "mcp",
      tool: toolName,
      nestId: ctx.nestId,
      userId: ctx.userId,
      userEmail: ctx.userEmail,
      status: 403,
      durationMs: Date.now() - started,
    });
    return headlessToolError(toolName);
  }
  // An agent that sends a whole file (frontmatter + body) as `content` used to
  // get a second, dead frontmatter block stored inside the body. Refuse and say
  // where those fields go instead.
  if (
    (toolName === "context_create" || toolName === "context_update") &&
    typeof args.content === "string" &&
    /^\s*---\r?\n[\w-]+:/.test(args.content)
  ) {
    return toolError(
      "`content` is the markdown body only — it starts with a YAML frontmatter block, which would be stored as body text. Drop the `---` block and pass tags/status as parameters; the server owns the frontmatter.",
      "VALIDATION_FAILED",
    );
  }
  try {
    // confirm_billing is the agent's X-Confirm-Billing: the user agreed to the raise.
    const result =
      args.confirm_billing === true
        ? await billingConfirmed.run(true, () => runTool(toolName, args, attributed))
        : await runTool(toolName, args, attributed);
    recordToolAccess(toolName, result, attributed);
    return result;
  } catch (err) {
    // REST's 402 plan_limit: its own code, so an agent can tell a full plan from bad input (po-1885).
    if (err instanceof PlanLimitError) {
      status = 402;
      return toolError(await planLimitText(err, attributed.userId), "PLAN_LIMIT", { limit: err.limit, max: err.max });
    }
    if (err instanceof BillingConfirmError) {
      status = 409;
      // Same words as Settings → License and the UI dialog.
      const label: Record<string, string> = { viewer: "viewer", user: "seat" };
      const who = err.changes
        .map((c) => `${c.everyone ? "everyone else on this server" : (c.email ?? "a new person")} (${label[c.from]} → ${label[c.to]})`)
        .join(", ");
      return toolError(
        `This gives ${who} a billed role (each person is billed once, at their highest role, so someone who already holds it is not billed again). Ask the user to confirm, then call this tool again with confirm_billing: true.`,
        "BILLING_CONFIRMATION_REQUIRED",
        { changes: err.changes },
      );
    }
    // Vault write-lock timeout: map to a typed, retryable tool error HERE —
    // one seam covering both MCP surfaces — before the SDK flattens the throw
    // into prose and loses the code. Everything else keeps rethrowing.
    if (isVaultLockTimeout(err) || err instanceof VaultBusyError) {
      status = 503;
      return toolError(
        "The vault is busy with another write. Retry in a few seconds.",
        "VAULT_BUSY",
      );
    }
    status = 500;
    throw err;
  } finally {
    if (config.METRICS_ENABLED) {
      const ms = Date.now() - started;
      void import("../ops/metrics.js").then((m) => m.recordToolCall(toolName, status, ms));
    }
    void logTraceEvent({
      kind: "mcp",
      tool: toolName,
      nestId: ctx.nestId,
      userId: ctx.userId,
      userEmail: ctx.userEmail,
      status,
      durationMs: Date.now() - started,
      // Reads record attribution HERE — the activity trace is this edition's
      // §9.2 access trace, and a read seals no version to carry it.
      client,
    });
  }
}

/**
 * Resolve the node a title-or-id tool is aimed at. Returns the node, or the
 * message to hand back to the caller when it can't be resolved — the tools
 * here answer in prose, not exceptions, so a miss reads as an answer rather
 * than a JSON-RPC error. Shared by every node-addressing tool (delete, move,
 * update, versions) so they all accept the same two ways of naming a document
 * — which is also what the engine's operation catalog specifies (`id | title`,
 * `api/index.js`), and what `ctx` sends: it addresses nodes by id.
 *
 * An ambiguous title REFUSES rather than picking one. Titles are not unique —
 * the same title in two folders is two different documents. Guessing would
 * mean an agent silently acting on the wrong document with no error to notice.
 * (context_update used to guess here, on the grounds that a wrong edit is
 * recoverable from history. It now refuses like the rest: the message names
 * the candidate ids, which is a better answer than a coin flip.)
 */
async function resolveTargetNode(
  ctx: Pick<McpToolContext, "storage" | "nestId" | "userId" | "userEmail">,
  args: Record<string, any>,
  /** For approve and send back: someone party to the document's open review
   *  resolves it too (canSeeToDecide). */
  opts: { toDecide?: boolean } = {},
): Promise<ContextNode | string> {
  if (!args.id && !args.title) return "Provide a title or an id.";
  const { storage } = ctx;
  // A document the caller can't read is, to them, not there: the same words
  // as a miss, by id and by title, so no tool built on this tells a caller
  // that a private channel, a DM or someone's unpublished draft exists
  // (PO-1722).
  const readable = (node: ContextNode) =>
    (opts.toDecide ? canSeeToDecide : canReadNode)(ctx.nestId, node.id, ctx.userId, ctx.userEmail).catch((err) => {
      // Fail closed, but never silently: an outage must show in the logs.
      console.error("[mcp] read gate failed", ctx.nestId, node.id, err);
      return false;
    });

  // An id IS the storage key, so read it directly. Ambiguity is impossible
  // here and a discoverDocuments() scan would parse every document in the
  // vault to find one the caller already named.
  if (args.id) {
    try {
      // SECURITY: readDocument is join(nestRoot, id + ".md") with NO
      // containment, so an id is a filesystem path — `../otherNest/nodes/x`
      // reads (and for the write tools below, edits or deletes) another
      // tenant's file. REST funnels every :nodeId through this same guard in
      // app.ts; MCP never did, so the id branch was uncontained for
      // context_delete/context_move too. Inside the try on purpose: a bad id
      // answers "Node not found" in prose like every other miss here.
      const node = await storage.readDocument(assertSafeNodeId(args.id));
      if (await readable(node)) return node;
    } catch {
      /* a miss, below */
    }
    return `Node not found: ${args.id}`;
  }

  // Titles have no index, so this branch has to scan.
  const docs = await storage.discoverDocuments();
  const titled = docs.filter(
    (n) => n.frontmatter.title.toLowerCase() === args.title.toLowerCase(),
  );
  const matches: ContextNode[] = [];
  for (const n of titled) if (await readable(n)) matches.push(n);
  if (matches.length > 1) {
    return `${matches.length} nodes share the title "${args.title}". Re-run with one of these ids instead: ${matches
      .map((n) => n.id)
      .join(", ")}`;
  }
  return matches[0] ?? `Node not found: ${args.title}`;
}

/**
 * context_upload — the MCP face of src/nodes/upload-service.ts. Same type
 * allowlist, caps, URL fence and write paths as the REST upload routes; the
 * gates REST gets from its middleware are applied here: the create gate (the
 * /mcp middleware admits read-tier callers), and for documents the agent-write
 * hold, which can't queue a binary and so refuses instead.
 */
async function runUploadTool(args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  const { nestId, userId, userEmail, storage } = ctx;
  if (!(await stewardship.canCreateInNest(nestId, userEmail))) {
    return writeRefusal(ctx, "You don't have permission to upload files to this nest.", {
      type: "nest",
      id: nestId,
    });
  }
  if (args.as !== undefined && args.as !== "asset" && args.as !== "document") {
    return toolError('as must be "asset" or "document".', "VALIDATION_FAILED");
  }
  if (args.tags !== undefined && !(Array.isArray(args.tags) && args.tags.every((t: unknown) => typeof t === "string"))) {
    return toolError("tags must be a list of strings.", "VALIDATION_FAILED");
  }
  for (const k of ["title", "folder"] as const) {
    if (args[k] !== undefined && typeof args[k] !== "string") {
      return toolError(`${k} must be a string.`, "VALIDATION_FAILED");
    }
  }
  const refusal = (err: unknown): ToolResult => {
    if (err instanceof ForbiddenError) return toolError(err.message, "UNAUTHORIZED_ACTION");
    if (err instanceof ConflictError) return toolError(err.message, "DOCUMENT_ALREADY_EXISTS");
    if (err instanceof AppError && err.statusCode < 500) return toolError(err.message, "VALIDATION_FAILED");
    throw err;
  };
  try {
    // Fetch/decode first (outside any lock — a URL can take a while); the
    // type and size refusals inside happen before bytes are fetched or
    // decoded wherever they can — and so does the agent-write hold, as on REST.
    const upload = await uploads.resolveUpload(args, args.as === "asset" ? "asset" : "any", async (kind) => {
      if (kind !== "pdf" && kind !== "office") return;
      await uploads.assertDocumentUploadNotGated({
        nestId,
        userId,
        keyId: ctx.apiKeyId ?? null,
        agentSurface: true,
      });
    });
    const isDocument = upload.kind === "pdf" || upload.kind === "office";
    if (args.as === "document" && !isDocument) {
      return toolError(
        `"${upload.filename}" is ${upload.kind === "image" ? "an image" : "a video"}, which uploads as an asset, not a document. Leave out as, or pass as: "asset".`,
        "VALIDATION_FAILED",
      );
    }
    if (args.node_id && upload.kind !== "office") {
      return toolError("node_id replaces an Office document's file; it only works with a .pptx, .docx or .xlsx.", "VALIDATION_FAILED");
    }
    if (!isDocument) {
      const asset = await uploads.storeAsset(nestId, upload);
      return {
        text: `Uploaded ${upload.kind} **${upload.filename}**. Put this in a document to show it:\n\n${asset.markdown}`,
        data: { kind: upload.kind, ...asset },
      };
    }
    if (args.node_id) {
      const saved = await uploads.saveOfficeUpload(
        nestId,
        upload,
        { nodeId: String(args.node_id), ...(args.title?.trim() ? { title: args.title.trim() } : {}), ...(args.tags ? { tags: args.tags as string[] } : {}) },
        userEmail,
        ctx.client,
      );
      const { node, version } = saved;
      const url = `/nests/${nestId}/originals/${saved.original!.file}`;
      return {
        text:
          `Replaced the file of **${node.frontmatter.title}** (${node.id}) with ${upload.filename} — version ${version}, status: ${node.frontmatter.status}. The new original is at ${url}.` +
          (saved.warnings?.length ? ` Note: ${saved.warnings.join(" ")}` : "") +
          webLinkProse(ctx, node.id),
        data: {
          kind: upload.kind,
          id: node.id,
          title: String(node.frontmatter.title ?? ""),
          type: node.frontmatter.type || "document",
          version,
          status: node.frontmatter.status,
          original: { ...saved.original, url },
          ...(saved.warnings?.length ? { warnings: saved.warnings } : {}),
        },
      };
    }
    const fields = {
      ...(args.title?.trim() ? { title: args.title.trim() } : {}),
      ...(args.folder?.trim() ? { folder: args.folder.trim() } : {}),
      ...(args.tags ? { tags: args.tags as string[] } : {}),
    };
    const title = fields.title || uploads.titleFromUploadFilename(upload.filename);
    // Same rule and lock as context_create: a title already used anywhere in
    // the vault would be unreachable for the title-addressed tools.
    return await withNodeWriteLock(nodeWriteKey(nestId, "*create*"), async () => {
      const wanted = title.toLowerCase();
      const twin = (await storage.discoverDocuments()).find(
        (n) => String(n.frontmatter.title ?? "").toLowerCase() === wanted,
      );
      if (twin) {
        return toolError(
          `A node titled "${twin.frontmatter.title}" already exists (${twin.id}). Titles must be unique — pass a different title.`,
          "DOCUMENT_ALREADY_EXISTS",
        );
      }
      const saved =
        upload.kind === "pdf"
          ? await uploads.savePdfUpload(nestId, upload, fields, userEmail, ctx.client)
          : await uploads.saveOfficeUpload(nestId, upload, fields, userEmail, ctx.client);
      const { node, version } = saved;
      const docTitle = String(node.frontmatter.title ?? title);
      return {
        text:
          `Created ${upload.kind === "pdf" ? "PDF" : "document"}: **${docTitle}** (${node.id}) from ${upload.filename} — status: ${node.frontmatter.status}` +
          (saved.original ? `. The original is linked from the document at /nests/${nestId}/originals/${saved.original.file}.` : ".") +
          webLinkProse(ctx, node.id),
        data: {
          kind: upload.kind,
          id: node.id,
          title: docTitle,
          type: node.frontmatter.type || "document",
          version,
          status: node.frontmatter.status,
          markdown: `[[${docTitle}]]`,
          ...(saved.original
            ? { original: { ...saved.original, url: `/nests/${nestId}/originals/${saved.original.file}` } }
            : {}),
        },
      };
    });
  } catch (err) {
    return refusal(err);
  }
}

/** Service result → MCP tool result (prose + structuredContent). */
function serviceToTool<T extends object>(
  r: { ok: true } & T | { ok: false; status: number; error: string },
  text: (ok: T) => string,
  data: (ok: T) => unknown,
): ToolResult {
  if (!r.ok) {
    return toolError(
      r.error,
      r.status === 404 ? "DOCUMENT_NOT_FOUND" : r.status === 400 || r.status === 409 ? "VALIDATION_FAILED" : "UNAUTHORIZED_ACTION",
    );
  }
  const ok = r as unknown as T;
  return { text: text(ok), data: data(ok) };
}

/** The gate every admin tool call passes, whatever was advertised: a person,
 *  on a full credential, who owns or administers this nest. */
async function nestAdminRefusal(ctx: McpToolContext): Promise<ToolResult | null> {
  const bad = await systems.checkActor(ctx.userId, ctx.capability);
  if (bad) return toolError(bad.error, "UNAUTHORIZED_ACTION");
  if (!(await systems.isNestAdmin(ctx.nestId, ctx.userId))) {
    return toolError("Only a nest owner or admin can manage this.", "UNAUTHORIZED_ACTION");
  }
  return null;
}

/** context_nest_teams — list / share / unshare a nest's teams, the MCP twin
 *  of /nests/:id/teams (nest-team-routes.ts), on the same service. */
async function runNestTeamsTool(
  args: Record<string, any>,
  ctx: McpToolContext,
): Promise<ToolResult> {
  const refused = await nestAdminRefusal(ctx);
  if (refused) return refused;
  const action = String(args.action || "");
  const teamId = typeof args.team_id === "string" ? args.team_id.trim() : "";
  try {
    if (action === "list") {
      const refs = await teams.listNestTeams(ctx.nestId);
      const shared = [];
      for (const ref of refs) {
        const team = await teams.getTeam(ref.teamId).catch(() => null);
        shared.push({
          team_id: ref.teamId,
          name: team?.name ?? ref.teamName,
          members: (team?.members ?? []).map((m) => ({ email: m.email, role: m.role })),
        });
      }
      const sharedIds = new Set(shared.map((t) => t.team_id));
      const available = (await teams.listVisibleTeams(ctx.userId))
        .filter((t) => !sharedIds.has(t.id))
        .map((t) => ({ team_id: t.id, name: t.name, member_count: t.members.length }));
      const lines = [
        shared.length
          ? `Shared with: ${shared.map((t) => `${t.name} (${t.members.length})`).join(", ")}.`
          : "No teams are shared with this nest.",
        available.length
          ? `Can share: ${available.map((t) => `${t.name} [${t.team_id}]`).join(", ")}.`
          : "No other teams to share.",
      ];
      return { text: lines.join("\n"), data: { shared, available } };
    }
    if (action !== "share" && action !== "unshare" && action !== "create") {
      return toolError("action must be list, share, unshare or create.", "VALIDATION_FAILED");
    }
    if (!teamId && action !== "create") return toolError("team_id is required.", "VALIDATION_FAILED");
    if (action === "share" || action === "create") {
      // Same refusal as REST (re-review R3-L1): a sealed personal nest stays private.
      const { sealedNest } = await import("../surfaces/sealed.js");
      if (await sealedNest(ctx.nestId)) {
        return toolError("Private nests can't be shared with a team.", "UNAUTHORIZED_ACTION");
      }
    }
    if (action === "create") {
      const made = await teams.createTeamFromNest({
        nestId: ctx.nestId,
        name: String(args.name ?? ""),
        members: args.members,
        callerUserId: ctx.userId,
        allowAdmin: await isLicenseAdminUserId(ctx.userId),
        baseUrl: ctx.baseUrl,
      });
      return { text: `Made the team "${made.team.name}" (${made.team.members.length} people) and shared this nest with it.`, data: made };
    }
    if (action === "share") {
      const note = parseNote(args.note);
      if ("error" in note) return toolError(note.error, "VALIDATION_FAILED");
      const { teams: refs, email } = await teams.shareTeamWithNest({
        nestId: ctx.nestId,
        teamId,
        callerUserId: ctx.userId,
        allowAdmin: await isLicenseAdminUserId(ctx.userId),
        baseUrl: ctx.baseUrl,
        welcome: args.welcome_email !== false,
        note: note.note,
      });
      const name = refs.find((r) => r.teamId === teamId)?.teamName ?? teamId;
      return { text: `Shared this nest with the team "${name}".`, data: { teams: refs, email } };
    }
    const refs = await teams.unshareTeamFromNest({ nestId: ctx.nestId, teamId });
    return { text: "Unshared the team from this nest.", data: { teams: refs } };
  } catch (err: any) {
    if (err instanceof BillingConfirmError || err instanceof PlanLimitError) throw err;
    const status = err instanceof AppError ? err.statusCode : undefined;
    const code =
      status === 404 ? "DOCUMENT_NOT_FOUND" : status === 403 ? "UNAUTHORIZED_ACTION" : "VALIDATION_FAILED";
    return toolError(err?.message || "Team sharing failed.", code);
  }
}

async function runHeadlessTool(
  args: Record<string, any>,
  ctx: McpToolContext,
): Promise<ToolResult> {
  const refused = await nestAdminRefusal(ctx);
  if (refused) return refused;
  const nestId = ctx.nestId;
  switch (args.action) {
    case "status": {
      const enabled = await headless.isNestHeadless(nestId);
      const keys = await headless.listHeadlessKeys(nestId);
      const shared_with = await headless.headlessSharedWith(nestId);
      const lines = keys.map(
        (k) => `- **${k.label}** (id: ${k.id}, ${k.key_prefix}) — created ${k.created_at}; last used ${k.last_used_at ?? "never"}`,
      );
      return {
        text: `Headless publishing is ${enabled ? "ON" : "OFF"} for this nest.${
          keys.length ? `\n\nAccess keys:\n${lines.join("\n")}` : "\n\nNo access keys."
        }`,
        data: { enabled, keys, shared_with },
      };
    }
    case "enable":
    case "disable":
      return serviceToTool(
        await headless.setNestHeadless(nestId, args.action === "enable"),
        (r) =>
          r.enabled
            ? "This nest is now published API-only. Mint access keys with create_key."
            : "Headless publishing is off. Every access key is paused until you turn it back on.",
        (r) => ({ enabled: r.enabled }),
      );
    case "create_key":
      return serviceToTool(
        await headless.createHeadlessKey(nestId, args.label, ctx.userId),
        (r) =>
          `Created access key "${r.key.label}" (id: ${r.key.id}). It reads only this nest's approved content. Copy it now — it is not shown again:\n\n${r.apiKey}`,
        (r) => ({ key: r.key, api_key: r.apiKey }),
      );
    case "revoke_key": {
      const ok = await headless.revokeHeadlessKey(nestId, String(args.key_id ?? ""));
      if (!ok) return toolError("Access key not found", "DOCUMENT_NOT_FOUND");
      return { text: "Access key revoked. It stopped working immediately.", data: { revoked: true } };
    }
    default:
      return toolError(
        "action must be one of: status, enable, disable, create_key, revoke_key.",
        "VALIDATION_FAILED",
      );
  }
}

async function runSystemsTool(
  args: Record<string, any>,
  ctx: McpToolContext,
): Promise<ToolResult> {
  const actor = { actorId: ctx.userId, actorCapability: ctx.capability };
  const describe = (s: systems.SystemInfo) =>
    `**${s.name}** (id: ${s.id}, ${s.capability}, ${s.key_prefix ?? "no key"}) — nests: ${
      s.nests.map((n) => n.name).join(", ") || "none you admin"
    }${s.other_nest_count ? ` (+${s.other_nest_count} other)` : ""}; created by ${
      s.created_by_email ?? s.created_by ?? "unknown"
    }; last used ${s.last_used_at ?? "never"}`;
  switch (args.action) {
    case "list":
      // Same admin gate as the REST nest listing: this nest's systems.
      return serviceToTool(
        await systems.listSystems({ actorId: ctx.userId, capability: ctx.capability, nestId: ctx.nestId }),
        (r) =>
          r.systems.length
            ? `Systems working in this nest:\n\n${r.systems.map((s) => `- ${describe(s)}`).join("\n")}`
            : "No systems work in this nest.",
        (r) => ({ systems: r.systems }),
      );
    case "create": {
      const nestIds =
        Array.isArray(args.nest_ids) && args.nest_ids.length ? args.nest_ids : [ctx.nestId];
      return serviceToTool(
        await systems.createSystem({ ...actor, name: args.name, capability: args.capability, nestIds }),
        (r) => `Created system ${describe(r.system)}. Copy its key now — it is not shown again:\n\n${r.api_key}`,
        (r) => ({ ...r.system, api_key: r.api_key }),
      );
    }
    case "rotate":
      return serviceToTool(
        await systems.rotateSystem({ ...actor, systemId: String(args.system_id ?? "") }),
        (r) => `Rotated ${r.system.name}. The old key stopped working. New key (shown once):\n\n${r.api_key}`,
        (r) => ({ ...r.system, api_key: r.api_key }),
      );
    case "revoke":
      return serviceToTool(
        await systems.revokeSystem({ ...actor, systemId: String(args.system_id ?? "") }),
        () => "System revoked. Its key stopped working immediately.",
        () => ({ deleted: true }),
      );
    case "add_nest":
      return serviceToTool(
        await systems.addSystemNest({ ...actor, systemId: String(args.system_id ?? ""), nestId: args.nest_id }),
        (r) => `Added. ${describe(r.system)}`,
        (r) => r.system,
      );
    case "remove_nest":
      return serviceToTool(
        await systems.removeSystemNest({
          ...actor,
          systemId: String(args.system_id ?? ""),
          nestId: String(args.nest_id ?? ""),
        }),
        (r) =>
          r.system_deleted
            ? "Removed — that was its last nest, so the system was retired and its key revoked."
            : "Removed from that nest.",
        (r) => ({ removed: true, system_deleted: r.system_deleted }),
      );
    default:
      return toolError(
        "action must be one of: list, create, rotate, revoke, add_nest, remove_nest.",
        "VALIDATION_FAILED",
      );
  }
}

/**
 * Org contributors over MCP (CU-wdqcq05rz6) — the same service functions the
 * REST create / PATCH call, so an agent acting for a contributor gets exactly
 * what the web app gets: a draft sent to review, never a publish. Reached only
 * after the ordinary write check refused AND isOrgContribution said yes for a
 * person's own full credential (ctx.contributorCredential).
 */
const MCP_TRANSPORT_FIELDS = new Set(["client", "confirm_billing"]);

function contributorFields(args: Record<string, any>, drop: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (MCP_TRANSPORT_FIELDS.has(k) || drop.includes(k)) continue;
    out[k] = v;
  }
  return out;
}

function contributorError(err: unknown): ToolResult {
  if (err instanceof ForbiddenError) return toolError(err.message, "UNAUTHORIZED_ACTION");
  // The suggestion cap (429) and size bound (413).
  if (err instanceof AppError && (err.statusCode === 429 || err.statusCode === 413)) {
    return toolError(err.message, "VALIDATION_FAILED");
  }
  if (err instanceof NotFoundError) return toolError(err.message, "DOCUMENT_NOT_FOUND");
  if (err instanceof ValidationError || err instanceof ConflictError || err instanceof LockedError) {
    return toolError(err.message, "VALIDATION_FAILED");
  }
  throw err;
}

async function contributeOverMcp(ctx: McpToolContext, args: Record<string, any>): Promise<ToolResult> {
  const { nestId, userId, userEmail, storage } = ctx;
  try {
    assertContributorCreate(contributorFields(args));
    await assertNotPushGated({ nestId, userId, keyId: ctx.apiKeyId ?? null, agentSurface: true });
  } catch (err) {
    return contributorError(err);
  }
  const wanted = String(args.title ?? "").toLowerCase();
  return withNodeWriteLock(nodeWriteKey(nestId, "*create*"), async () => {
    // Titles stay unique, as for every create. The message names no document:
    // the twin may be someone else's draft, which a contributor can't see.
    const existing = await storage.discoverDocuments();
    if (existing.some((n) => String(n.frontmatter.title ?? "").toLowerCase() === wanted)) {
      return toolError(
        `That title is already used in this nest. Suggest it under a different title, or propose an edit to the existing document with context_update.`,
        "DOCUMENT_ALREADY_EXISTS",
      );
    }
    let made: Awaited<ReturnType<typeof contributeDocument>>;
    try {
      made = await contributeDocument(
        nestId,
        { title: args.title, content: args.content, tags: args.tags, folder: args.folder, client: ctx.client },
        userEmail,
        { baseUrl: ctx.baseUrl },
      );
    } catch (err) {
      return contributorError(err);
    }
    return {
      text: `Suggested **${args.title}** (${made.node.id}) as an org contributor. It is a draft waiting for review${made.review ? ` (review ${made.review.id})` : ""} — not published until a reviewer approves it.`,
      data: {
        id: made.node.id,
        version: made.version,
        status: "draft",
        checkpoint: null,
        org_contribution: true,
        review: made.review ? { id: made.review.id, status: made.review.status } : null,
      },
    };
  });
}

async function proposeOverMcp(
  ctx: McpToolContext,
  nodeId: string,
  args: Record<string, any>,
): Promise<ToolResult> {
  const { nestId, userId, userEmail } = ctx;
  // context_update names the document by id or title, so it can't carry a new
  // title too. A title sent alongside an id would otherwise be dropped while
  // the reply says "proposed" — refuse it instead.
  if (args.id && typeof args.title === "string" && args.title.trim()) {
    const { storage } = ctx;
    const current = await storage.readDocument(nodeId).catch(() => null);
    if (!current || args.title.trim() !== String(current.frontmatter.title ?? "")) {
      return toolError(
        "As an org contributor you can't rename a document through context_update (its title names the document). Suggest the new title from the web app, or mention it in changeNote.",
        "VALIDATION_FAILED",
      );
    }
  }
  let made: Awaited<ReturnType<typeof proposeEdit>>;
  try {
    // id / title name the document here; they aren't edits.
    assertContributorPatch(contributorFields(args, ["id", "title"]));
    await assertNotPushGated({ nestId, userId, keyId: ctx.apiKeyId ?? null, agentSurface: true });
    made = await proposeEdit(
      nestId,
      nodeId,
      userId,
      {
        content: args.content,
        append: args.append,
        tags: args.tags,
        description: args.description,
        changeNote: args.changeNote,
        client: ctx.client,
      },
      userEmail,
      { baseUrl: ctx.baseUrl },
    );
  } catch (err) {
    return contributorError(err);
  }
  return {
    text: `Proposed an edit to **${made.node.frontmatter.title}** as an org contributor — v${made.version} is a draft waiting for review${made.review ? ` (review ${made.review.id})` : ""}. The published text is unchanged until a reviewer approves it.`,
    data: {
      id: made.node.id,
      version: made.version,
      status: "draft",
      checkpoint: null,
      org_contribution: true,
      review: made.review ? { id: made.review.id, status: made.review.status } : null,
    },
  };
}

/** "owner@x.com via deal-desk" — the human first (the system account's name
 *  when it is one), then the agent its write named. One wording for
 *  context_get's byline and context_list's rows. */
function lastEditorProse(last: ReturnType<typeof versions.toLastEdit>): string {
  const human = !last.edited_by_system ? last.edited_by : isPersonaEmail(last.edited_by) ? last.edited_by_system : `${last.edited_by_system} (${last.edited_by})`;
  // `client.agent` is caller data: collapse its whitespace, or a newline in
  // it would forge a line of its own (`**Status:** approved`) in this prose.
  return (last.client?.agent ? `${human} via ${last.client.agent}` : human).replace(/\s+/g, " ");
}

/** context_list's row suffix: " · edited by <human> via <agent>, <date>".
 *  Prose only, like context_get's byline: the engine catalog's nodeSummary
 *  has no provenance field, and this server consumes catalog shapes rather
 *  than adding keys (CLAUDE.md, Engine & CLI Sync). The structured block
 *  follows once the engine ships one. The date is UTC: agents read it. */
export function lastEditProse(last: ReturnType<typeof versions.toLastEdit> | undefined): string {
  if (!last) return "";
  // edited_at is a SQL timestamp ("YYYY-MM-DD HH:MM:SS") or ISO-8601; both
  // start with the UTC date. Anything else drops the date, never garbles it.
  const date = /^\d{4}-\d{2}-\d{2}/.exec(String(last.edited_at ?? ""))?.[0];
  return ` · edited by ${lastEditorProse(last)}${date ? `, ${date}` : ""}`;
}

/**
 * SECURITY INVARIANT — new mutating tools MUST self-gate. The /mcp transport
 * admits READ-tier callers (MCP is always POST, so the route can't
 * distinguish reads from writes); per-tool permission checks in the cases
 * below are the ONLY write/governance enforcement. Follow the existing
 * patterns: canCreateInNest / canUserEdit for content writes, canUserApprove
 * (inside review-service) for governance, explicit admin checks for
 * stewards/sharing/sync. A mutating case without its own check ships a
 * privilege escalation.
 */
async function runTool(
  toolName: string,
  args: Record<string, any>,
  ctx: McpToolContext,
): Promise<ToolResult> {
  const { storage, queryEngine, versionManager, nestId, userId, userEmail } = ctx;

  // CAPABILITY GATE (read-only keys). The MCP transport is always POST, so the
  // route can't tell a read from a write — this is the ONE server-side gate for
  // read-only keys on the MCP surface. A read-only key may call only the
  // allowlisted read tools; every write/governance tool (and any unrecognised
  // one, fail-safe) is refused in prose, before the tool does any work.
  if (ctx.capability === "read" && !MCP_READ_TOOLS.has(toolName)) {
    if (toolName === ASK_NEST_TOOL) return toolError(askReadOnlyRefusal("key"), "UNAUTHORIZED_ACTION");
    return `This API key is read-only and cannot call "${toolName}". Read-only keys may only read, query, search, and export. Mint a read-write key for changes.`;
  }

  switch (toolName) {
    case "context_headless":
      return runHeadlessTool(args, ctx);
    case "context_nest_teams":
      return runNestTeamsTool(args, ctx);
    case "context_set_visibility": {
      const refused = await nestAdminRefusal(ctx);
      if (refused) return refused;
      const r = await setNestVisibility(
        nestId,
        ctx.userId,
        args.visibility,
        args.acknowledge === true,
      );
      if (!r.ok) {
        // Same refusal as REST; the acknowledgement case carries the warning
        // the agent should put to the user before retrying with acknowledge.
        // The other 409s (headless, a concurrent change) are state conflicts,
        // flagged as such so an agent re-reads instead of re-sending blindly.
        const conflict = r.status === 409 && !r.requires_acknowledgement;
        const msg = r.requires_acknowledgement
          ? `${r.error} ${r.warning} Confirm with the user, then call again with acknowledge: true.`
          : conflict
            ? `${r.error} Re-read the nest (context_overview) before trying again.`
            : r.error;
        const code =
          r.status === 404
            ? "DOCUMENT_NOT_FOUND"
            : r.status === 403
              ? "UNAUTHORIZED_ACTION"
              : "VALIDATION_FAILED";
        // Machine-readable twins of the REST body, so an agent can branch on
        // the cause without parsing text: the cap's `visibility_restricted`,
        // the acknowledgement prompt, or a state conflict.
        const extra: Record<string, unknown> = {};
        if (r.code) extra.reason = r.code;
        if (r.requires_acknowledgement) extra.requires_acknowledgement = true;
        if (conflict) extra.conflict = true;
        return toolError(msg, code, Object.keys(extra).length ? extra : undefined);
      }
      return { text: `This nest is now ${r.visibility}.`, data: { visibility: r.visibility } };
    }
    case "context_systems":
      return runSystemsTool(args, ctx);

    case "context_init": {
      const { context_md } = await engineApi.run<{ context_md: string | null }>(
        "context_init",
        {},
        await opContext(nestId, userEmail),
      );
      // The nest's always-include documents follow CONTEXT.md (CU-wdqcq05rn0):
      // the same approved, access-filtered set the connect message carries.
      const { text: standing } = await standingBlockFor(nestId, { userId, userEmail });
      const head = context_md
        ? `# Vault Instructions (CONTEXT.md)\n\n${context_md}`
        : "No CONTEXT.md found. Use context_overview to see what's available.";
      return standing ? `${head}\n\n${standing}` : head;
    }

    case "context_instructions_history": {
      if (args.revision !== undefined && args.revision !== null) {
        const seq = Number(args.revision);
        if (!Number.isInteger(seq) || seq < 1) {
          return toolError("revision must be a revision number from the list", "VALIDATION_FAILED");
        }
        try {
          const r = await getInstructionsRevision(nestId, seq);
          return {
            text:
              `# Instructions revision ${seq}\n\n${describeRevision(r.revision)}\n\n## Text\n\n${r.content}` +
              (r.previousContent !== null ? `\n\n## Replaced (revision ${seq - 1})\n\n${r.previousContent}` : ""),
            data: r,
          };
        } catch (err) {
          if (err instanceof NotFoundError) return toolError(err.message, "VERSION_NOT_FOUND");
          throw err;
        }
      }
      const revisions = await listInstructionsRevisions(nestId);
      if (revisions.length === 0) {
        return {
          text: "No recorded changes yet — the instructions are as the nest was created or last pushed. Read them with context_init.",
          data: { revisions },
        };
      }
      return {
        text: revisions.map((r) => `- ${describeRevision(r)}`).join("\n"),
        data: { revisions },
      };
    }

    case "context_instructions_update": {
      // Owner/admin, the same tier as the REST PUT /instructions (app.ts).
      const callerPermission =
        config.AUTH_MODE === "open"
          ? ("owner" as const)
          : await resolveNestPermission(nestId, userId);
      if (permissionLevel(callerPermission) < permissionLevel("admin")) {
        return toolError(
          "Only the nest owner or a nest admin can change the instructions. Suggest the change to them instead.",
          "UNAUTHORIZED_ACTION",
        );
      }
      let content: string;
      try {
        content = validateInstructions(args.content);
      } catch (err) {
        return toolError((err as Error).message, "VALIDATION_FAILED");
      }
      // MCP is an agent surface whatever it authenticated with, so — like
      // context_create — a gated nest holds a cookie call too.
      const held = await holdWriteIfGated({
        nestId,
        userId,
        keyId: ctx.apiKeyId ?? null,
        keyLabel: ctx.apiKeyLabel ?? null,
        userEmail,
        payload: { context_md: content },
      });
      if (held) {
        return toolError(
          `This nest holds agent writes for review. Your instructions change is queued as ${held.id} and takes effect only when a reviewer confirms it in ${held.nest_name}. Until then context_init returns the current text.`,
          "PENDING_CONFIRMATION",
        );
      }
      try {
        const revision = await writeInstructions(nestId, content, {
          authorEmail: userEmail,
          note: typeof args.note === "string" ? args.note : null,
          source: "mcp",
          baseSeq:
            args.base_revision === undefined || args.base_revision === null
              ? undefined
              : Number(args.base_revision),
        });
        return {
          text: `Instructions updated (revision ${revision.seq}). Agents get the new text from context_init.`,
          data: { revision },
        };
      } catch (err) {
        if (err instanceof ConflictError) return toolError(err.message, "VALIDATION_FAILED");
        throw err;
      }
    }

    case "context_overview": {
      // Counts come from the engine, which sees the whole vault; the NODE LIST
      // must not. This tool used to dump every node's title, tags and a body
      // excerpt straight from discoverDocuments with no gate at all — the same
      // hole resolveLlmBody closed for context_get and context_search, still
      // open here. Route the listing through the caller-gated path instead.
      const { total } = await engineApi.run<{ total: number }>(
        "context_init",
        {},
        await opContext(nestId, userEmail),
      );

      // `withContent` for the body previews below. An explicit whole-vault
      // call, so paying for the crawl here is honest; the document tree and
      // context_list do not, and read from the index instead.
      const visible = await listNodesForCallerByEmail(nestId, userEmail, {
        withContent: true,
      });
      const types: Record<string, number> = {};
      const tags: Record<string, number> = {};
      for (const n of visible) {
        types[n.type] = (types[n.type] || 0) + 1;
        for (const tag of n.tags || []) tags[tag] = (tags[tag] || 0) + 1;
      }
      const fmt = (counts: Record<string, number>) =>
        Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .map(([k, c]) => `  ${k}: ${c}`)
          .join("\n");
      const nodeList = visible
        .map(
          (n, i) =>
            `${i + 1}. **${n.title}** [${n.type}] ${(n.tags || []).slice(0, 4).join(" ")}\n   ${(n.content || "").slice(0, 120).replace(/\n/g, " ")}`,
        )
        .join("\n\n");
      // Say so when governance is hiding things, rather than quietly reporting
      // a smaller vault than the one that exists.
      // …but a DM or a private channel the caller is not in is never counted,
      // whoever asks: the number would tell how many such chats exist (PO-1636).
      const shown = new Set(visible.map((n) => n.id));
      const unseenChat = (await chatContainerIds(nestId)).filter((id) => !shown.has(id)).length;
      const withheld = total - visible.length - unseenChat;
      const note = withheld > 0 ? `\n_${withheld} node(s) not visible to you._\n` : "";
      return `# Vault Overview\n**Total nodes:** ${visible.length}\n${note}\n## Types\n${fmt(types)}\n\n## Tags\n${fmt(tags)}\n\n## All Nodes\n\n${nodeList}`;
    }

    case "context_search": {
      const query = String(args.query ?? "");
      const limit = normalizeSearchLimit(args.limit);
      // Same path as REST GET /nests/:id/search, in the same order:
      //   1. match terms against the cached discovery set (title, body,
      //      type, tags — matchDocuments), title hits ranked first;
      //   2. gate the HITS with filterAccessible (public reader →
      //      approved-only; governed nest → steward coverage or a share
      //      grant; ungoverned → members see all, grantees their grants);
      //   3. resolve the LLM-visible body for the page only.
      // It used to run step 3 over EVERY document in the nest before matching
      // anything — per node, a permission lookup plus an approved-version
      // read plus a version-chain reconstruction, all in one Promise.all —
      // which is what pushed `ctx search --vault <remote>` past the CLI's 30s
      // timeout on a 444-node governed nest while REST answered at once.
      const matches = matchDocuments(await discoverForSearch(storage), query)
        .filter((n) => !isDerivedAnnotationsNode(n.id));
      let accessible = await filterAccessible(
        nestId,
        userId,
        userEmail,
        matches,
      );
      // A hit on a pending Surfaces edit must not reveal it matched only the
      // chat-derived draft: re-match those on the approved body (round 2, M1d).
      const surfaceEdits = await approvedOnlyIdsFor(nestId, userId);
      if (accessible.some((n) => isSurfaceHidden(surfaceEdits, n.id))) {
        const rebodied = await Promise.all(
          accessible.map(async (n) =>
            isSurfaceHidden(surfaceEdits, n.id) ? { ...n, body: await approvedReadableBody(nestId, n.id) } : n,
          ),
        );
        accessible = matchDocuments(rebodied, query).filter((n) => !isDerivedAnnotationsNode(n.id));
      }
      const count = accessible.length;
      // Channel messages that match (PO-1196): the same matcher over the
      // channels this member can read; [] while channels are off.
      const messageHits = await messageHitsForDocumentSearch(
        { userId, userEmail },
        new Map([[nestId, nestId]]),
        query,
        limit,
      );
      const messagesText = messageHits?.length
        ? `\n\nChannel messages matching "${query}" (${messageHits.length}):\n${messageHits
            .map((m) => `- **${m.actor.label}** in #${m.channel} (${m.created_at}) [thread ${m.thread_id}; message ${m.message_id}]: ${m.excerpt}`)
            .join("\n")}`
        : "";
      if (count === 0)
        return {
          text: `No nodes matched search: "${query}"${messagesText}`,
          data: { results: [], count, ...(messageHits ? { messages: messageHits } : {}) },
        };
      // Bodies stay gated exactly as before: under stewardship the LLM only
      // ever sees the approved version, and a hit with no approved version
      // yet is listed (REST lists it) but carries no body. The hits are
      // already access-checked (filterAccessible, above), so the page shares
      // one gate — nest flag + approved-version map — instead of re-running
      // canReadNode and getApprovedVersion per returned node.
      const gate = await batchedBodyGate(nestId);
      const page = await Promise.all(
        accessible.slice(0, limit).map(async (node) => ({
          node,
          body: await resolveLlmBody(ctx, node, gate),
        })),
      );
      const results = page
        .map(({ node: n, body }, i) => {
          const head = `${i + 1}. **${n.frontmatter.title}** [${n.frontmatter.type || "document"}] ${(n.frontmatter.tags || []).join(" ")}`;
          const preview =
            body === null
              ? "_(no approved version yet — body withheld)_"
              : body.slice(0, 200).replace(/\n/g, " ");
          return `${head}\n   ${preview}`;
        })
        .join("\n\n");
      const more =
        count > page.length
          ? ` (showing the first ${page.length}; pass \`limit\` for more)`
          : "";
      return {
        text: `Found ${count} node(s) matching "${query}"${more}:\n\n${results}${messagesText}${webLinkPatternProse(ctx)}`,
        // `count` is everything found (like REST); `results` is the page.
        // Bodies are the gated ones the prose is built from. No `score`:
        // this is a term-containment filter with title-first ordering, not
        // a ranked search. `messages` are the channel hits (PO-1196).
        data: {
          results: page.map(({ node: n, body }) => summarizeNode(n, body)),
          count,
          ...(messageHits ? { messages: messageHits } : {}),
        },
      };
    }

    case "context_table_query": {
      // Same read as every other MCP body read (resolveLlmBody): gated by
      // canReadNode, and approved rows only on a governed nest or for a
      // public reader — never the unapproved working copy.
      const result = await queryTableNode(
        nestId,
        String(args.table ?? ""),
        String(args.query ?? ""),
        false,
        {
          userId: ctx.userId,
          userEmail: ctx.userEmail,
          approvedOnly:
            (await isStewardshipEnabled(nestId)) ||
            (await isPublicReader(nestId, ctx.userId)),
        },
      );
      // Admin activity log: the table the rows came from, at the version
      // queried. Prose-only result, so it records here rather than through
      // recordToolAccess.
      recordNodeAccess({
        nestId,
        nodeIds: [result.table],
        action: "retrieve",
        surface: "mcp",
        userId: ctx.userId,
        userEmail: ctx.userEmail,
        client: ctx.client,
        ...(result.version ? { versions: { [result.table]: result.version } } : {}),
        detail: "context_table_query",
      });
      // Compact CSV back out — models read it fine and it round-trips.
      const lines = [
        result.columns.join(","),
        ...result.rows.map((r: string[]) => r.join(",")),
      ];
      return `${result.returned} of ${result.matched} matching rows (table ${result.table} v${result.version}, ${result.total} total):\n${lines.join("\n")}`;
    }

    case "context_query": {
      // hops mirrors REST POST /context — caller-controlled traversal depth.
      // External LLM callers set this directly, so normalize junk values
      // (negative, fractional, NaN) to a sane non-negative integer.
      // Traversal stats describe the engine's walk and are true regardless of
      // which documents survive the visibility filter below.
      const { documents, traversal } = await engineApi.run<{
        documents: Array<{
          id: string;
          title: string;
          description?: string;
          type: string;
          status?: string;
          tags?: string[];
          body?: string;
        }>;
        traversal?: { mode: string; hops_used: number; nodes_traversed: number };
      }>(
        "context_query",
        { query: args.query, hops: normalizeHops(args.hops) },
        await opContext(nestId, userEmail),
      );
      // Hide nodes the caller can't see (approved-only under stewardship) so the
      // listing doesn't leak restricted titles — same gate as context_search.
      const visibility = await Promise.all(
        documents.map(async (d) => ({
          doc: d,
          body: await resolveLlmBody(ctx, {
            id: d.id,
            body: d.body ?? "",
            frontmatter: { title: d.title },
          } as ContextNode),
        })),
      );
      const visible = await withTaskFields(
        storage,
        visibility.filter((e) => e.body !== null),
      );
      const nodes = visible.map((e) => e.doc);
      if (!nodes.length)
        return {
          text: `No nodes matched: ${args.query}`,
          data: { documents: [], traversal },
        };
      // Field values from the index mirror (frontmatter only, no file reads).
      // Under stewardship resolveLlmBody served the approved version's raw
      // markdown, so the values come from IT, never the live (draft) file.
      const queryDefs = await listFieldDefinitions(nestId);
      const queryGoverned = queryDefs.length > 0 && (await isStewardshipEnabled(nestId));
      const fmById = new Map<string, ContextNode["frontmatter"]>();
      if (queryDefs.length > 0) {
        for (const n of await readIndexedNodes(nestId)) fmById.set(n.id, n.frontmatter);
      }
      const bodyById = new Map(visible.map((e) => [e.doc.id, e.body ?? ""]));
      const queryValues = (id: string) => {
        const fm = fmById.get(id);
        if (!fm) return undefined;
        return nodeFieldValues(
          {
            type: fm.type,
            metadata: queryGoverned
              ? { fields: fieldsOfRaw(id, bodyById.get(id) ?? "") }
              : fm.metadata,
            moved_at: (fm.metadata as any)?.moved_at,
            created_at: fm.created_at == null ? undefined : String(fm.created_at),
          },
          queryDefs,
        );
      };
      const list = nodes
        .map((n, i) => {
          const f = describeFields(queryValues(n.id), queryDefs);
          return `${i + 1}. **${n.title}** [${n.type}] ${(n.tags || []).join(" ")}${taskFieldsProse(n)}${f.length ? `\n   ${f.join(" · ")}` : ""}`;
        })
        .join("\n\n");
      return {
        text: `Found ${nodes.length} node(s) for \`${args.query}\`:\n\n${list}`,
        // The engine already hands back catalog `nodeSummary` shapes — only
        // `body` is swapped for the gated one resolveLlmBody returned.
        // `source_nodes` is deliberately absent: this handler never gates
        // them, so serving them would hand out content the prose refuses.
        data: {
          documents: visible.map((e) => {
            const values = queryValues(e.doc.id);
            return {
              ...e.doc,
              body: e.body ?? undefined,
              ...(values ? { frontmatter: { title: e.doc.title, metadata: { fields: values } } } : {}),
            };
          }),
          traversal,
        },
      };
    }

    case "context_get": {
      // Shared read. This used to load and parse EVERY file in the vault to
      // find one node — an id lookup is a direct read, and only a title needs
      // to search.
      let node: ContextNode;
      // node_id is accepted as id's alias (the name the Memory tools use).
      const getId = args.id ?? args.node_id;
      try {
        node = await getNodeForCaller(
          nestId,
          args.title ? { title: args.title } : { id: getId },
          ctx.userId,
          userEmail,
        );
      } catch {
        // A retired (archived) note the caller may read says so, without its
        // body (Memory §11.13: retrieval excludes archived notes).
        if (!args.title && getId) {
          const archived = await getNodeForCaller(nestId, { id: getId }, ctx.userId, userEmail, { includeArchived: true }).catch(() => null);
          if (archived && isArchived(archived)) {
            return toolError(`Node ${getId} not found: it is archived (retired). Restore it to read it.`, "DOCUMENT_NOT_FOUND", { archived: true });
          }
        }
        // getNodeForCaller THROWS on a miss and on a denied id alike — both
        // answer "Node not found" so probing ids can't map a governed nest.
        // Flagging here is the only place it can be flagged: the call never
        // returns a falsy node, so a post-call guard would be dead code.
        return toolError(
          `Node not found: ${args.title || getId}`,
          "DOCUMENT_NOT_FOUND",
        );
      }
      const served = await servedBodyFor(ctx, node);
      let body = served?.raw ?? null;
      const draftBody = served?.draft ? body : null;
      // `whole`: the approved version's raw file is served, so its keys are too.
      const servedMetadata = served?.whole ? metadataOfRaw(node.id, served.raw) : node.frontmatter.metadata;
      const construct = storedConstruct(servedMetadata);
      // Board fields describe the task as it stands now, not a body version —
      // tasks skip review, so the live frontmatter is the answer.
      const fields = settableTaskFields(node.frontmatter.metadata);
      if (body === null) {
        // Covers both halves of resolveLlmBody's null: the caller may not read
        // this node, or it has no approved version. Either way the content is
        // withheld — UNAUTHORIZED_ACTION is the catalog code for "refused",
        // and telling the two apart would leak which one it was.
        return toolError(
          `Node "${node.frontmatter.title}" has no approved version yet — not available to AI.`,
          "UNAUTHORIZED_ACTION",
        );
      }
      // Relations ride along so an agent sees what blocks a task without a
      // second call — gated per related node like the relations tool. Not for
      // a headless access key: it reads approved content only, and a related
      // node's title could name a draft (context_relations is closed to it too).
      const headless = await isHeadlessIdentity(ctx.userId);
      const relations = headless
        ? null
        : await listRelations({ nestId, userId: ctx.userId, userEmail }, node.id).catch(
            (err) => {
              // Not found = no relations to show; anything else is a real fault.
              if (!(err instanceof NotFoundError)) {
                console.error("context_get relations failed", node.id, err);
              }
              return null;
            },
          );
      const hasRelations =
        !!relations && (relations.relations.length > 0 || relations.hidden_count > 0);
      // Who sealed the version being served: the human first, then the agent
      // its write named (spec §9.4) — the same two names the UI byline shows.
      // The served version, not the latest row: under stewardship the body is
      // the approved snapshot, and a draft's author would misdescribe it.
      // Not for a headless key or a public/org reader: it names the nest's
      // people, which the REST node detail withholds from them too.
      const servedVersion = ctx.servedVersions?.get(node.id);
      const lastEdit =
        servedVersion === undefined || !(await canSeeEditors(nestId, ctx.userId))
          ? null
          : await versions.getVersionAttribution(nestId, node.id, servedVersion).catch((err) => {
              console.error("[context_get] last-edit attribution failed:", node.id, err);
              return null;
            });
      const lastEditLine = lastEdit
        ? `**Last edited by:** ${lastEditorProse(versions.toLastEdit(lastEdit))} (v${lastEdit.version})`
        : null;
      const fieldDefs = await listFieldDefinitions(nestId);
      // Under stewardship `body` is the approved version's raw markdown: its
      // field values, never the live (draft) file's.
      const fieldGoverned = fieldDefs.length > 0 && (await isStewardshipEnabled(nestId));
      const fieldValues = nodeFieldValues(
        {
          type: node.frontmatter.type,
          metadata: fieldGoverned && draftBody === null ? { fields: fieldsOfRaw(node.id, body) } : node.frontmatter.metadata,
          moved_at: (node.frontmatter.metadata as any)?.moved_at,
          created_at: node.frontmatter.created_at == null ? undefined : String(node.frontmatter.created_at),
        },
        fieldDefs,
      );
      const metadata = { ...(fieldValues ? { fields: fieldValues } : {}), ...runnableKeys(node.frontmatter.type, servedMetadata) };
      const webUrl = documentWebUrl(ctx.baseUrl, nestId, node.id);
      // A view's app files (PO-1653): the table and page its blocks bind, so
      // an agent can read and edit an app file by file. Prose only, like the
      // lines below; an id this caller can't read is never named.
      let appFilesLine: string | null = null;
      if (node.frontmatter.type === "view") {
        const f = appFilesOfView(node.frontmatter.view);
        const readable = async (id: string | null) => (id && (await canReadNode(nestId, id, ctx.userId, userEmail).catch(() => false)) ? id : null);
        const [table, page] = [await readable(f.data), await readable(f.page)];
        if (table || page) appFilesLine = `**App files:** ${[table ? `table ${table}` : null, page ? `page ${page}` : null].filter(Boolean).join(" · ")}`;
      }
      const meta = [
        `**Title:** ${node.frontmatter.title}`,
        `**Type:** ${node.frontmatter.type || "document"}`,
        draftBody !== null ? "**Status:** draft — not approved yet; other agents and search do not see it" : null,
        node.frontmatter.tags?.length
          ? `**Tags:** ${node.frontmatter.tags.join(" ")}`
          : null,
        pdfSourceLine(node, body),
        // Prose only: the catalog's context_get payload has no provenance
        // field yet, and test/mcp-catalog-conformance.test.ts refuses an
        // added key. A structured field needs the engine catalog first.
        lastEditLine,
        // Prose only, for the same reason (PO-1336).
        webUrl ? `**Web link (for people):** ${webUrl}` : null,
        // App mode (prose only, like the lines above): whether the view has
        // an app and how it opens; the author sets it with the view:app tag.
        node.frontmatter.type === "view" ? viewAppLine(viewAppInfo(node.frontmatter.view, node.frontmatter.tags)) : null,
        appFilesLine,
        construct ? `**Construct (metadata.construct):** ${JSON.stringify(construct)}` : null,
        taskFieldLines(fields),
        ...describeFields(fieldValues, fieldDefs).map((l) => `**${l.replace(": ", ":** ")}`),
        hasRelations ? `**Relations:**\n${relationsProse(relations!)}` : null,
      ]
        .filter(Boolean)
        .join("\n");
      // Prose only: the catalog's context_get payload has no field for it yet.
      const summaries =
        node.frontmatter.type === "view"
          ? await agentSummaryProse(nestId, node.id, ctx.userId).catch(() => "")
          : "";
      // Open the links in place (PO-1855): the same answer as the page's embeds.
      const linked = args.include_links === true ? await linkedNodes(nestId, body, ctx, linkedReader(ctx)) : null;
      // A link to what the caller can't open says so, never its label.
      const mask = (s: string) => (linked?.hidden.size ? maskUnopenableLinks(s, (t) => !linked.hidden.has(t)) : s);
      body = mask(body);
      return {
        text: `${meta}\n\n---\n\n${body || "(no content)"}${summaries && `\n\n---\n\n${summaries}`}${linked ? `\n\n---\n\n${linkedNodesProse(linked)}` : ""}`,
        // `body` is the served one, not node.body — under stewardship that is
        // the APPROVED snapshot, which can be older than the live draft this
        // frontmatter came from. So the payload carries only the fields the
        // prose above already reports, none of which claim to describe a
        // specific version. `version`, `status`, `checksum` and the
        // timestamps are deliberately absent: they describe the draft, and
        // pairing them with an approved body would misdescribe it (checksum
        // would also be a draft hash — see context_versions). `raw` is absent
        // too: no include_raw input here (Phase 2).
        data: {
          id: node.id,
          frontmatter: {
            title: node.frontmatter.title,
            description: node.frontmatter.description,
            type: node.frontmatter.type || "document",
            tags: node.frontmatter.tags,
            // Custom field values, where they are stored (metadata.fields),
            // plus computed ones, and an agent or skill's keys from the version
            // served. The catalog's frontmatter carries metadata.
            ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
          },
          // The body alone: the text above carries an approved version's whole
          // stored file, and `ctx pull` writes this one into a document.
          body: mask(served!.body),
          ...fields,
          ...(hasRelations
            ? {
                relations: relations!.relations,
                relations_hidden: relations!.hidden_count,
                blocked: relations!.blocked,
                open_blockers: relations!.open_blockers,
              }
            : {}),
          ...(linked ? { links: linked.links, hidden_count: linked.hidden_count } : {}),
        },
      };
    }

    case "context_list": {
      // Same per-caller gating REST/UI use: steward access, public-reader
      // approved-only, pending/status resolution.
      let task: ReturnType<typeof parseTaskFieldsFilter>;
      try {
        task = parseTaskFieldsFilter({
          assignee: args.assignee,
          priority: args.priority,
          due_before: args.due_before,
        });
      } catch (err) {
        return toolError((err as Error).message, "VALIDATION_FAILED");
      }
      const nodes = await listNodesForCallerByEmail(nestId, userEmail, {
        type: args.type,
        tag: args.tag,
        status: args.status,
        approvedOnly: args.approved_only === true,
        // Under stewardship an agent sees approved content only — field
        // values and field filters included, never the live draft's.
        approvedFields: await isStewardshipEnabled(nestId),
        limit: args.limit || 50,
        task,
        ...(args.fields && typeof args.fields === "object" && !Array.isArray(args.fields)
          ? { fields: args.fields }
          : {}),
      }).catch((err) => {
        if (err instanceof ValidationError) return err;
        throw err;
      });
      if (nodes instanceof ValidationError) return toolError(nodes.message, "VALIDATION_FAILED");
      const listDefs = await listFieldDefinitions(nestId);
      const valuesOf = (n: (typeof nodes)[number]) => {
        const known = Object.fromEntries(
          Object.entries(n.fields ?? {}).filter(([k]) => listDefs.some((d) => d.key === k)),
        );
        return Object.keys(known).length > 0 ? known : undefined;
      };
      // No `body`: listNodesForCaller gates WHICH documents come back, but
      // the `content` it carries is the latest on-disk text — under
      // stewardship that is the unapproved draft resolveLlmBody would refuse.
      // The catalog makes body optional; omitting it is the honest read.
      const documents = nodes.map((n) => ({
        id: n.id,
        title: n.title,
        description: n.description,
        type: n.type || "document",
        status: n.status || "draft",
        tags: n.tags,
        // Board fields when set — a task listing is useless without them.
        ...(n.assignee ? { assignee: n.assignee } : {}),
        ...(n.due ? { due: n.due } : {}),
        ...(n.priority ? { priority: n.priority } : {}),
        ...(n.parent ? { parent: n.parent } : {}),
        // Custom field values ride in the catalog's optional `frontmatter`,
        // where they are stored (metadata.fields).
        ...(valuesOf(n) ? { frontmatter: { title: n.title, metadata: { fields: valuesOf(n) } } } : {}),
      }));
      if (!nodes.length)
        return { text: "No nodes found with the given filters.", data: { documents } };
      const list = nodes
        .map((n, i) => {
          const f = describeFields(valuesOf(n), listDefs);
          return `${i + 1}. **${n.title}** [${n.type}]${taskFieldsProse(n)}${f.length ? ` — ${f.join(" · ")}` : ""}${lastEditProse(n.last_edit)}`;
        })
        .join("\n");
      return { text: `${nodes.length} node(s):\n\n${list}${webLinkPatternProse(ctx)}`, data: { documents } };
    }

    case "context_resolve": {
      const result = await queryEngine.query(args.selector, {
        hops: normalizeHops(args.hops),
      });
      const maxTokens = args.max_tokens || 8000;
      const approxChars = maxTokens * 4;
      // Gate bodies the same way context_get/search/export do — approved-only
      // under stewardship. Raw `n.body` here would leak draft/unapproved text,
      // and caller-set hops now widens the neighborhood pulled through this path.
      const resolvedBodies = await Promise.all(
        result.documents.map(async (n) => ({
          node: n,
          body: await resolveLlmBody(ctx, n),
        })),
      );
      let total = 0;
      const resolved: string[] = [];
      const handed: string[] = [];
      const handedBytes: Record<string, number> = {};
      for (const { node: n, body } of resolvedBodies) {
        if (body === null) continue; // not visible / no approved version yet
        const entry = `## ${n.frontmatter.title}\n\n${body}`;
        if (total + entry.length > approxChars) break;
        resolved.push(entry);
        handed.push(n.id);
        handedBytes[n.id] = Buffer.byteLength(entry, "utf8");
        total += entry.length;
      }
      recordNodeAccess({
        nestId,
        nodeIds: handed,
        action: "retrieve",
        surface: "mcp",
        userId: ctx.userId,
        userEmail,
        client: ctx.client,
        sizes: handedBytes,
        detail: "context_resolve",
      });
      return resolved.join("\n\n---\n\n") || "No nodes resolved.";
    }

    case "context_export": {
      // Whole-nest bundle: every accessible document's full body, gated the
      // same way context_get is (approved-only under stewardship). Optional
      // token budget; include in discovery order until it's reached.
      const docs = await storage.discoverDocuments();
      const approxChars = args.max_tokens ? args.max_tokens * 4 : Infinity;
      // Resolve every approved body up front (concurrent), matching
      // context_search, then apply the token budget over the resolved list in
      // discovery order.
      const resolved = await Promise.all(
        docs.map(async (n) => ({ node: n, body: await resolveLlmBody(ctx, n) })),
      );
      let total = 0;
      let budgetHit = false;
      const parts: string[] = [];
      for (const { node: n, body } of resolved) {
        if (body === null) continue; // not visible / no approved version yet
        const meta = [
          `**Title:** ${n.frontmatter.title}`,
          `**Type:** ${n.frontmatter.type || "document"}`,
          n.frontmatter.tags?.length
            ? `**Tags:** ${n.frontmatter.tags.join(" ")}`
            : null,
        ]
          .filter(Boolean)
          .join("\n");
        const entry = `${meta}\n\n${body || "(no content)"}`;
        if (total + entry.length > approxChars) {
          budgetHit = true;
          break;
        }
        parts.push(entry);
        total += entry.length;
      }
      if (parts.length) {
        // Whole nest unless the token budget cut it short — then the documents
        // that actually left.
        const sent = resolved.filter((r) => r.body !== null).slice(0, parts.length);
        recordNodeAccess({
          nestId,
          ...(budgetHit ? { nodeIds: sent.map((r) => r.node.id) } : { wholeNest: true }),
          action: "export",
          surface: "mcp",
          userId: ctx.userId,
          userEmail,
          client: ctx.client,
          detail: `context_export (${parts.length} documents)`,
        });
      }
      if (!parts.length) {
        return budgetHit
          ? "Token budget reached before any document fit — raise max_tokens, or use context_query/context_resolve to target."
          : "No documents available to export.";
      }
      const note = budgetHit
        ? `\n\n_(Token budget reached — ${parts.length} of ${docs.length} documents included. Raise max_tokens, or use context_query/context_resolve to target.)_`
        : "";
      return `# Nest export — ${parts.length} document(s)\n\n${parts.join(
        "\n\n---\n\n",
      )}${note}`;
    }

    // ── Task relations ────────────────────────────────────────────────────
    // PRIMARY permission gate (the /mcp transport admits read-tier callers):
    // listing needs read access to the task; adding/removing needs edit access
    // to it — canUserEdit, the same per-node rule context_update applies. The
    // relations service then requires read access to the OTHER end and hides
    // any related node the caller can't read.
    case "context_relations":
    case "context_add_relation":
    case "context_remove_relation": {
      const target = await resolveTargetNode(ctx, args);
      const caller = { nestId, userId: ctx.userId, userEmail };
      if (
        typeof target === "string" ||
        !(await callerCanRead(caller, target.id)) ||
        (toolName === "context_relations" && (await isArchivedForCaller(nestId, target.id, userEmail)))
      ) {
        return toolError(
          typeof target === "string" ? target : `Node not found: ${args.id || args.title}`,
          "DOCUMENT_NOT_FOUND",
        );
      }
      if (toolName !== "context_relations") {
        const editCheck = await stewardship.canUserEdit(nestId, target.id, userEmail);
        if (!editCheck.allowed) {
          return writeRefusal(
            ctx,
            `You don't have permission to change the relations of "${target.frontmatter.title}": ${editCheck.reason}`,
            { type: "node", id: target.id },
          );
        }
      }
      try {
        if (toolName === "context_relations") {
          const r = await listRelations(caller, target.id);
          return {
            text: `# Relations of "${target.frontmatter.title}"\n\n${relationsProse(r)}`,
            data: r,
          };
        }
        if (toolName === "context_add_relation") {
          const { relation, relations } = await addRelation(caller, target.id, args.type, args.node);
          return {
            text: `Added: "${target.frontmatter.title}" ${relation.type.replace(/_/g, " ")} "${relation.node.title}" (relation ${relation.id}).\n\n${relationsProse(relations)}`,
            data: { relation, ...relations },
          };
        }
        const r = await removeRelation(caller, target.id, args.relation);
        return {
          text: `Removed relation ${args.relation}.\n\n${relationsProse(r)}`,
          data: r,
        };
      } catch (err) {
        if (err instanceof NotFoundError) return toolError(err.message, "DOCUMENT_NOT_FOUND");
        if (err instanceof ValidationError || err instanceof ConflictError) {
          return toolError(err.message, "VALIDATION_FAILED");
        }
        throw err;
      }
    }

    case "context_comments": {
      const docs = await storage.discoverDocuments();
      let node: ContextNode | undefined;
      if (args.title) {
        node = docs.find(
          (n) =>
            n.frontmatter.title.toLowerCase() === args.title.toLowerCase(),
        );
      } else if (args.id) {
        node = docs.find((n) => n.id === args.id);
      }
      // One thread by id (PO-1190, AC-AX-07): the node comes from the thread
      // when neither title nor id was given. The access gate below is the
      // same either way, so a thread id is no way around it.
      const oneThread = args.thread ? String(args.thread) : "";
      if (!node && oneThread && !args.title && !args.id) {
        const at = await threadNodeId(nestId, oneThread);
        if (at) node = docs.find((n) => n.id === at);
      }
      if (!node) return oneThread ? toolError("Thread not found", "DOCUMENT_NOT_FOUND") : `Node not found: ${args.title || args.id}`;
      // Gate by per-node read access. Collaborators/stewards who can read the
      // node in the UI may also read its comment threads over MCP even when the
      // document is not yet approved. Public readers remain blocked by
      // canReadNode until approval. This preserves privacy while letting
      // collaborators address feedback and resubmit.
      if (
        !(await canReadNode(nestId, node.id, ctx.userId, userEmail)) ||
        (await isArchivedForCaller(nestId, node.id, userEmail))
      ) {
        return oneThread ? toolError("Thread not found", "DOCUMENT_NOT_FOUND") : `Node not found: ${args.title || args.id}`;
      }
      // A channel or a conversation while the nest's chat is off (C2): the
      // same answer REST gives, not found.
      if ((isChannelDoc(node) || isConversationDoc(node)) && !(await nestChatEnabled(nestId))) {
        return oneThread ? toolError("Thread not found", "DOCUMENT_NOT_FOUND") : `Node not found: ${args.title || args.id}`;
      }
      // Which view an app comment came through: for people added to the nest.
      const viaView = await isNestMember(nestId, ctx.userId);
      if (oneThread) {
        const t = (await listCommentThreads(nestId, node.id, { viaView })).find((x) => x.id === oneThread);
        if (!t) return toolError("Thread not found", "DOCUMENT_NOT_FOUND");
        const lines = t.comments.map((c) => `- **${c.author}** (${c.createdAt}): ${c.body}`).join("\n");
        const quote = t.anchor?.quote ? `> ${t.anchor.quote.replace(/\n/g, " ")}\n\n` : "";
        return {
          text: `# Thread ${t.id} on "${node.frontmatter.title}" [${t.status}]\n\n${quote}${lines}\n\nReply with context_comment { thread: "${t.id}", body }.`,
          data: { node_id: node.id, title: node.frontmatter.title, thread: t },
        };
      }
      // Both stores: annotation threads and the flat REST comments.
      const threads = await listCommentThreads(nestId, node.id, { viaView });
      if (!threads.length)
        return `No comments on "${node.frontmatter.title}".`;
      const openCount = threads.filter((t) => t.status === "open").length;
      const sections = threads
        .map((t, i) => {
          const quote = t.anchor?.quote
            ? `> ${t.anchor.quote.replace(/\n/g, " ")}\n\n`
            : "";
          const head = `### ${i + 1}. [${t.status}]${t.anchor?.quote ? "" : " (whole-document)"
            }`;
          const comments = t.comments
            .map((c) => `- **${c.author}** (${c.createdAt}): ${c.body}`)
            .join("\n");
          return `${head}\n${quote}${comments}`;
        })
        .join("\n\n");
      return {
        text: `# Comments on "${node.frontmatter.title}" — ${threads.length} thread(s), ${openCount} open\n\n${sections}`,
        // The threads as REST lists them (GET …/annotations), for the same reader.
        data: { node_id: node.id, title: node.frontmatter.title, threads },
      };
    }

    // ── Comments: write half of context_comments ──────────────────────────
    //
    // Both cases target the annotation store the UI's comments panel uses, so
    // an agent's comment and a human's are the same object, and both carry the
    // side effects the REST routes carry: the @mention fan-out and the derived
    // `— Annotations` projection an artifact's agents read back.
    //
    // PRIMARY permission gate, like context_create's: the /mcp middleware
    // admits read-tier callers (the transport is always POST), so the check
    // here is the real one. Commenting is READ-tier — the same rule REST
    // applies in app.ts (isAnnotationAction) — so canReadNode is the bar, not
    // write access. Deliberately NOT gated on an approved version: a reviewer
    // comments on a draft, and unlike reading a thread, writing one discloses
    // nothing (the caller supplies the text).
    case "context_comment":
    case "context_resolve_comment": {
      const body = String(args.body ?? "");
      const isResolve = toolName === "context_resolve_comment";
      // Plain strings, like every other missing-argument answer in this file
      // (`folder is required — …`, `reason is required — …`): a toolError
      // envelope carries a machine-readable `code`, and every code in that
      // union describes a state of the vault, not a malformed call.
      if (!isResolve && !body.trim()) {
        return "body is required — the comment text.";
      }
      const threadId = args.thread ? String(args.thread) : "";
      if (isResolve && !threadId) {
        return "thread is required — the id from context_comments.";
      }

      // "Mark done" (PO-1189, AC-UX-09): clear the caller's own mention of
      // this thread from My Work and touch nothing else. Their own mention
      // first; failing that, the mention of the agent this call acts as.
      if (isResolve && args.mention_done === true) {
        const nestNames = new Map<string, string>();
        for (const n of await listVisibleNests(ctx.userId)) {
          if (ctx.crossNest === true || n.id === nestId) nestNames.set(n.id, n.name ?? n.id);
        }
        const actingAs = actingAgentHandle(ctx.client);
        const mark = (forAgent: string | null) =>
          markMentionDone({ userId: ctx.userId, email: userEmail, nestNames, threadId, forAgent, actingAs });
        try {
          const done = await mark(null).catch((err) => {
            if (err instanceof NotFoundError && actingAs) return mark(actingAs);
            throw err;
          });
          return {
            text: `Cleared ${done.for_agent ? `@${done.for_agent}'s` : "your"} mention in thread ${threadId} from My Work. The thread itself is unchanged; a later mention there brings it back.`,
            data: done,
          };
        } catch (err) {
          if (err instanceof NotFoundError) return toolError(err.message, "DOCUMENT_NOT_FOUND");
          throw err;
        }
      }

      // Which node. One of: `channel` (a name, #name or node id), `title`,
      // `id` — which also takes a channel's name, since that is what agents
      // try first — or nothing but `thread`, when the node is the thread's own
      // (AC-AX-03). Whatever names it, the access checks below are the same.
      const docs = await storage.discoverDocuments();
      const streamOn = config.EXPERIMENTAL_AGENT_STREAM;
      const channelDoc = (raw: unknown): ContextNode | undefined => {
        try {
          const id = channelIdFor(parseChannelName(raw));
          const hit = docs.find((n) => n.id === id);
          return hit && isChannelDoc(hit) ? hit : undefined;
        } catch {
          return undefined;
        }
      };
      let node: ContextNode | undefined;
      if (args.channel !== undefined && args.channel !== null && args.channel !== "") {
        node = streamOn ? channelDoc(args.channel) : undefined;
      } else if (args.title) {
        node = docs.find(
          (n) =>
            n.frontmatter.title.toLowerCase() ===
            String(args.title).toLowerCase(),
        );
      } else if (args.id) {
        node = docs.find((n) => n.id === String(args.id)) ?? (streamOn ? channelDoc(args.id) : undefined);
      } else if (threadId) {
        const at = await threadNodeId(nestId, threadId);
        if (at) node = docs.find((n) => n.id === at);
      }
      // A direct or group conversation (team chat C2) has no document: a
      // virtual node, so the same read, posting and thread checks run on it.
      if (!node && config.TEAM_CHAT_ENABLED && !args.channel && !args.title) {
        let cid = conversationIdOf(args.id);
        if (!cid && !args.id && threadId) {
          const t = await getThread(threadId);
          if (t && t.nestId === nestId && isConversationId(t.nodeId)) cid = t.nodeId;
        }
        if (cid) node = { id: cid, frontmatter: { title: "Conversation" } } as unknown as ContextNode;
      }
      const named = args.channel || args.title || args.id;
      const notFound = async () =>
        toolError(
          (named
            ? `${args.channel ? "Channel" : "Node"} not found: ${named}.`
            : threadId
              ? `Thread not found: ${threadId}.`
              : "Say where: pass `channel` (a channel's name), `id` or `title` (a document), or `thread` to reply.") +
            (streamOn && !args.title ? await channelsHint(ctx) : ""),
          "DOCUMENT_NOT_FOUND",
        );
      if (!node) return notFound();
      if (!(await canReadNode(nestId, node.id, ctx.userId, userEmail))) {
        // Same shape as the not-found above, and it never repeats the resolved
        // title — otherwise the refusal confirms what the caller guessed.
        return notFound();
      }
      // Archived for this caller: not found, as in context_comments.
      if (await isArchivedForCaller(nestId, node.id, userEmail)) return notFound();
      // A channel or a conversation while the nest's chat is off (C2): not found, as on REST.
      if ((isChannelDoc(node) || isConversationDoc(node)) && !(await nestChatEnabled(nestId))) return notFound();
      const label = node.frontmatter.title || node.id;

      // A channel takes posts — and resolves — from people added to the nest
      // only; the same rule the REST comment routes apply.
      const channelRefusal = await channelPostRefusal(nestId, node.id, ctx.userId, userEmail, isResolve ? undefined : body);
      if (channelRefusal) {
        return toolError(
          channelRefusal.error,
          channelRefusal.status === 403 ? "UNAUTHORIZED_ACTION" : "VALIDATION_FAILED",
        );
      }

      // A thread id has to belong to THIS node: the services scope their own
      // lookups, but saying so here turns an opaque failure into an
      // instruction the agent can act on.
      let flatRoot: Awaited<ReturnType<typeof flatThreadRoot>> = null;
      if (threadId) {
        const existing = await getThread(threadId);
        if (!existing || existing.nodeId !== node.id || existing.nestId !== nestId) {
          flatRoot = await flatThreadRoot(nestId, node.id, threadId);
          if (!flatRoot) {
            return toolError(
              `Thread ${threadId} is not a thread on "${label}". Call context_comments to list its threads.`,
              "DOCUMENT_NOT_FOUND",
            );
          }
        }
      }

      // A flat comment's thread (REST POST …/comments): replied to and
      // resolved in that store, as REST does (PO-2076).
      if (flatRoot) {
        if (isResolve) {
          if (args.reopen === true) return toolError("A comment left over REST can't be reopened; leave a new comment instead.", "VALIDATION_FAILED");
          if (flatRoot.status === "resolved") return `That thread on "${label}" is already resolved.`;
          const done = await resolveFlatComment({ nestId, nodeId: node.id, commentId: flatRoot.id, resolvedBy: userEmail });
          return `Resolved the thread on "${label}", recorded against ${done.resolvedBy}.`;
        }
        if (args.quote !== undefined && args.quote !== null && args.quote !== "") {
          return toolError("quote pins a new thread — leave out `thread`, or leave out `quote` to reply.", "VALIDATION_FAILED");
        }
        const reply = await postFlatComment({ nestId, nodeId: node.id, author: userEmail, body, parentId: flatRoot.id, baseUrl: ctx.baseUrl });
        return {
          text: `Replied on "${label}", in thread ${flatRoot.id}.`,
          data: { node_id: node.id, thread_id: flatRoot.id, comment_id: reply.id, mentions: [] },
        };
      }

      if (isResolve) {
        const reopen = args.reopen === true;
        const thread = await setThreadStatus(
          nestId,
          node.id,
          threadId,
          reopen ? "open" : "resolved",
          userEmail,
        );
        await syncAnnotationsNode(nestId, node.id, userEmail);
        return reopen
          ? `Reopened the thread on "${label}". It is back in the open list for whoever picks it up.`
          : `Resolved the thread on "${label}", recorded against ${thread.resolvedBy}.`;
      }

      // addComment reopens a resolved thread. Not echoed in the confirmation,
      // for the reason below: it would report the thread's state.
      // The stored attribution names an agent only when the caller declared
      // one; a bare key label is kept beside it (channels/message-meta.ts).
      // A quote pins a NEW thread on a document passage (PO-1899).
      let anchor = null;
      if (args.quote !== undefined && args.quote !== null && args.quote !== "") {
        if (threadId) return toolError("quote pins a new thread — leave out `thread`, or leave out `quote` to reply.", "VALIDATION_FAILED");
        if (isChannelDoc(node) || isConversationDoc(node)) return toolError("quote works on a document, not in a channel or conversation.", "VALIDATION_FAILED");
        const built = anchorForQuote(String(node.body ?? ""), String(args.quote));
        if (typeof built === "string") return toolError(built, "VALIDATION_FAILED");
        anchor = built;
      }
      const written = messageClient(ctx.client, args.client, ctx.apiKeyLabel);
      const thread = threadId
        ? await addComment(nestId, node.id, threadId, userEmail, body, written)
        : await createThread(nestId, node.id, { body, anchor }, userEmail, written);
      // The confirmation deliberately doesn't report the thread's comment
      // count: writing is admitted on a node whose threads the caller may not
      // be allowed to READ (the approval gate applies to context_comments, not
      // here), so the reply should tell them what THEY did and nothing about
      // what is already in the thread.
      // The fan-out is the REST routes' own (channels/post-message.ts): the
      // @mentions, on a document the thread's earlier participants and its
      // followers, the mention index, agent wake-ups, the annotations
      // projection. baseUrl: without it a notification's "Open document" link
      // falls back to PUBLIC_BASE_URL and comes out empty when that isn't set.
      const posted = await fanOutPostedMessage({
        nestId,
        nodeId: node.id,
        thread,
        isReply: !!threadId,
        body,
        authorEmail: userEmail,
        authorUserId: ctx.userId,
        baseUrl: ctx.baseUrl,
      });
      const said = threadId
        ? `Replied on "${label}", in thread ${thread.id}.`
        : `Commented on "${label}"${anchor ? `, pinned to "${anchor.quote.slice(0, 60)}"` : ""} — opened thread ${thread.id}. Reply to it by passing that id as \`thread\`.`;
      const reached = mentionsLine(posted.mentions);
      const invite = inviteOfferLine(posted.invite);
      const { invite: offer, ...rest } = posted;
      return { text: [said, reached, invite].filter(Boolean).join("\n"), data: { ...rest, ...inviteFields(offer) } };
    }

    case "context_create": {
      // PRIMARY write gate: the /mcp middleware admits read-tier callers
      // (the MCP transport is always POST), so this per-tool check is what
      // keeps creation locked to write+ collaborators and nest-scope editors.
      if (!(await stewardship.canCreateInNest(nestId, userEmail))) {
        if (await isOrgContribution(nestId, userId, ctx.contributorCredential === true)) {
          return contributeOverMcp(ctx, args);
        }
        return writeRefusal(
          ctx,
          "You don't have permission to create documents in this nest.",
          { type: "nest", id: nestId },
        );
      }
      // Refuse a title already used ANYWHERE in the vault, not just in the
      // requested folder: every title-addressed tool here resolves by title, so
      // a twin filed elsewhere is unreachable for all of them (CU-wdqcpzxcg8).
      // Scan and create under one nest-wide key — createNode's own lock is per
      // id, and two twins land on DIFFERENT ids, so only a shared key stops
      // both from passing the scan before either writes.
      // Same parser REST uses: a non-string is refused, null/"" clears. Roster,
      // date and priority rules run inside createNode (applyTaskFields).
      let taskFields: TaskFieldsPatch;
      try {
        taskFields = taskFieldsFromInput(args);
      } catch (err) {
        return toolError((err as Error).message, "VALIDATION_FAILED");
      }
      // An HTML page sent as a document (usually inside a code fence) is
      // stored as the artifact it is — see nodes/html-artifact.ts (PO-1336).
      // Decided before the agent-write hold, so a queued write is the same one.
      const html = htmlWriteGuard({ type: args.type, content: args.content });
      const createContent = html ? html.content : args.content;
      const createType = html?.type ?? args.type;
      const wanted = String(args.title ?? "").toLowerCase();
      return withNodeWriteLock(nodeWriteKey(nestId, "*create*"), async () => {
        const existingDocs = await storage.discoverDocuments();
        const twin = existingDocs.find(
          (n) => String(n.frontmatter.title ?? "").toLowerCase() === wanted,
        );
        if (twin) {
          // A twin with no version rows is invisible to the tools that would
          // normally resolve it: under stewardship it has no approved version,
          // so context_get reads "not found" and no draft list carries it. Say
          // so rather than sending the caller after something they cannot see.
          // The cause is NOT certain — an interrupted create leaves this state,
          // and so does a staged import whose registration never finished — so
          // the message offers writing into it before removing it.
          const twinVersions = await versions.getVersions(nestId, twin.id);
          if (twinVersions.length === 0) {
            return toolError(
              `A node titled "${twin.frontmatter.title}" already exists (${twin.id}) but has no version history, which is why it doesn't show up in a read or a draft list. It may be an interrupted create or a document whose import never finished. Write into it with context_update "${twin.id}" to keep whatever is there, or remove it with context_delete "${twin.id}" and create again — check its content first.`,
              "DOCUMENT_ALREADY_EXISTS",
            );
          }
          return toolError(
            `A node titled "${twin.frontmatter.title}" already exists (${twin.id}). Titles must be unique — MCP tools resolve documents by title, so a second one would be unreachable. Use context_update to change it, context_move to refile it, or create this one under a different title.`,
            "DOCUMENT_ALREADY_EXISTS",
          );
        }
        // Agent-write gate: on a gated nest a non-whitelisted credential does
        // not write, it queues. MCP is an agent surface whatever it
        // authenticated with, so unlike the REST create this holds a cookie
        // call too.
        const held = await holdWriteIfGated({
          nestId,
          userId,
          keyId: ctx.apiKeyId ?? null,
          keyLabel: ctx.apiKeyLabel ?? null,
          userEmail,
          payload: {
            documents: [
              {
                title: args.title,
                content: createContent,
                type: createType,
                tags: args.tags,
                scope: args.scope,
                folder: args.folder,
                ...(args.fields !== undefined ? { fields: args.fields } : {}),
                ...(args.view !== undefined ? { view: args.view } : {}),
                ...(args.construct !== undefined ? { construct: args.construct } : {}),
                ...(args.description !== undefined ? { description: args.description } : {}),
              },
            ],
          },
        });
        if (held) {
          // An error, not a success with a caveat: nothing was created, and an
          // agent that reads this as "done" will go on to update or link a
          // document that does not exist yet.
          return toolError(
            `This nest holds agent writes for review. "${args.title}" is queued as ${held.id} and will be created only when a reviewer confirms it in ${held.nest_name} — it does not exist yet, so do not reference it. Nothing else is needed from you.`,
            "PENDING_CONFIRMATION",
          );
        }

        let made: Awaited<ReturnType<typeof createNode>>;
        try {
          made = await createNode(
          nestId,
          {
            title: args.title,
            content: createContent,
            type: createType,
            tags: args.tags,
            scope: args.scope,
            folder: args.folder,
            client: ctx.client,
            ...taskFields,
            ...(args.fields !== undefined ? { fields: args.fields } : {}),
            ...(args.view !== undefined ? { view: args.view } : {}),
            ...(args.construct !== undefined ? { construct: args.construct } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
          },
          userEmail,
          // publish: false only makes the write stricter (a draft), never looser.
          args.publish === false ? { alwaysDraft: true } : {},
        );
        } catch (err) {
          if (err instanceof ValidationError) {
            return toolError(err.message, "VALIDATION_FAILED");
          }
          throw err;
        }
        const { node, version, inviteOffer } = made;
        const created = settableTaskFields(node.frontmatter.metadata);
        const tableRefs = await tableRefReport(nestId, node, ctx.userId, ctx.userEmail);
        const invite = inviteOfferLine(inviteOffer);
        return {
          text: `Created node: **${args.title}** (${node.id}) — status: ${node.frontmatter.status}${taskFieldsProse(created)}${tableRefProse(tableRefs)}${html ? `\n${htmlWriteNotice(html)}` : ""}${webLinkProse(ctx, node.id)}${invite ? `\n${invite}` : ""}`,
          // checkpoint is null by construction: this server seals nothing —
          // a write becomes live through steward review, not a checkpoint.
          data: {
            id: node.id,
            version,
            status: node.frontmatter.status,
            checkpoint: null,
            ...created,
            ...(tableRefs ? { table_refs: tableRefs } : {}),
            ...(inviteOffer ?? {}),
          },
        };
      });
    }

    case "context_upload":
      return runUploadTool(args, ctx);

    case "context_update": {
      // node_id is accepted as id's alias (the name the Memory tools use).
      if (args.id === undefined && typeof args.node_id === "string") args.id = args.node_id;
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
      // What the caller called it. Mirrors resolveTargetNode's precedence: an
      // id wins, so a title sent alongside one was ignored and must not be
      // echoed back as if it named the document. Title-only echoes verbatim.
      const label = args.id ? node.frontmatter.title : args.title;
      // The engine reads status "archived" as an alias of rejected, which left
      // the document live to AI (PO-1493). Archive it for real instead.
      if (typeof args.status === "string" && args.status.trim().toLowerCase() === "archived") {
        return archiveOverUpdate(ctx, node, args);
      }
      // Defense-in-depth: same per-node edit check REST resolves, so editing
      // stays gated regardless of the /mcp middleware. Unchanged by accepting
      // an id: resolution reaches the same nest-scoped documents either way,
      // and this gate runs on the resolved node, not on how it was named.
      const editCheck = await stewardship.canUserEdit(nestId, node.id, userEmail);
      if (!editCheck.allowed) {
        if (await isOrgContribution(nestId, userId, ctx.contributorCredential === true)) {
          return proposeOverMcp(ctx, node.id, args);
        }
        return writeRefusal(
          ctx,
          `You don't have permission to edit "${label}": ${editCheck.reason}`,
          { type: "node", id: node.id },
        );
      }
      if (args.base_version !== undefined && !(Number.isInteger(args.base_version) && args.base_version >= 0)) {
        return toolError("base_version must be the whole-number version you read (e.g. 4).", "VALIDATION_FAILED");
      }
      let taskFields: TaskFieldsPatch;
      try {
        taskFields = taskFieldsFromInput(args);
      } catch (err) {
        return toolError((err as Error).message, "VALIDATION_FAILED");
      }
      // A replaced body that is an HTML page: unwrap a fenced artifact, and
      // re-type a document to the artifact it now is (nodes/html-artifact.ts,
      // PO-1336). `append` is never looked at.
      const html = htmlWriteGuard({
        type: args.type,
        storedType: node.frontmatter.type,
        content: args.content,
      });
      const updateType = html?.type ?? args.type;
      // Tags REPLACE, per the engine catalog's context_update. This used to
      // merge ("Tags to add"), which left no way to remove a tag over MCP.
      let result: Awaited<ReturnType<typeof updateNode>>;
      try {
        result = await updateNode(
          nestId,
          node.id,
          {
            ...(typeof args.stage === "string" ? { stage: args.stage } : {}),
            content: html ? html.content : args.content,
            append: args.append,
            tags: args.tags,
            ...(args.description !== undefined ? { description: args.description } : {}),
            status: args.status,
            ...(updateType !== undefined ? { type: updateType } : {}),
            changeNote: args.changeNote,
            client: ctx.client,
            ...taskFields,
            ...(args.fields !== undefined ? { fields: args.fields } : {}),
            ...(args.view !== undefined ? { view: args.view } : {}),
            ...(args.construct !== undefined ? { construct: args.construct } : {}),
          },
          userEmail,
          args.base_version !== undefined ? { expectHead: args.base_version } : {},
        );
      } catch (err) {
        if (err instanceof VersionConflictError) {
          return toolError(
            versions.conflictMessage(label, args.base_version, err.currentVersion),
            "VALIDATION_FAILED",
            { conflict: true, current_version: err.currentVersion },
          );
        }
        // Roster / date / priority / parent refusals: a typed tool error the
        // agent can read, the same sentence REST answers 400 with.
        if (err instanceof ValidationError) {
          return toolError(err.message, "VALIDATION_FAILED");
        }
        throw err;
      }
      const { node: updated, version, inviteOffer } = result;
      const fields = settableTaskFields(updated.frontmatter.metadata);
      const tableRefs = await tableRefReport(nestId, updated, ctx.userId, ctx.userEmail);
      const invite = inviteOfferLine(inviteOffer);
      return {
        text: `Updated node: **${updated.frontmatter.title}** — v${version}, status: ${updated.frontmatter.status}${taskFieldsProse(fields)}${tableRefProse(tableRefs)}${html ? `\n${htmlWriteNotice(html)}` : ""}${webLinkProse(ctx, updated.id)}${invite ? `\n${invite}` : ""}`,
        // checkpoint null — see context_create.
        data: {
          id: updated.id,
          version,
          status: updated.frontmatter.status,
          checkpoint: null,
          ...fields,
          ...(tableRefs ? { table_refs: tableRefs } : {}),
          ...(inviteOffer ?? {}),
        },
      };
    }

    case "context_table_rows": {
      const ref = typeof args.table === "string" ? args.table.trim() : "";
      if (!ref) return toolError('table is required: "[[Title]]" or a node id', "VALIDATION_FAILED");
      const title = /^\[\[(.+)\]\]$/.exec(ref)?.[1];
      const node = await resolveTargetNode(ctx, title ? { title } : { id: ref });
      if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
      // PRIMARY write gate, as context_update: the /mcp transport admits read-tier callers.
      const editCheck = await stewardship.canUserEdit(nestId, node.id, userEmail);
      if (!editCheck.allowed) {
        return writeRefusal(
          ctx,
          `You don't have permission to edit "${node.frontmatter.title}": ${editCheck.reason}`,
          { type: "node", id: node.id },
        );
      }
      let out: Awaited<ReturnType<typeof writeTableRows>>;
      try {
        const { ops, base_version, submit_review, change_note } = args;
        out = await writeTableRows(
          nestId,
          node.id,
          { ops, base_version, submit_review, change_note },
          { userId, client: ctx.client, baseUrl: ctx.baseUrl },
        );
      } catch (err) {
        return contributorError(err);
      }
      const r = out.body as Record<string, any>;
      if (out.status === 409) {
        const text = String(r.message ?? r.error);
        return toolError(text, "VALIDATION_FAILED", { conflict: true, current_version: r.current_version, ...(r.code ? { reason: r.code } : {}) });
      }
      const a = r.applied;
      return {
        text: r.unchanged
          ? `No change: ${node.frontmatter.title} already has those values (v${r.version}).`
          : `Rows updated in **${node.frontmatter.title}** — ${a.appended} added, ${a.updated} updated, ${a.deleted} deleted; v${r.version}, ${r.state}${r.review_id ? `, review ${r.review_id}` : ""}${r.review_error ? ` (review not submitted: ${r.review_error})` : ""}`,
        data: r,
      };
    }

    case "context_pull_log": {
      // Read model over the access log (po-1252) — the same service and the
      // same who-sees-whom rule as GET /nests/:id/pulls.
      const viewer = await pullViewer(nestId, userId, userEmail, { readOnlyKey: ctx.capability === "read" });
      await flushAccessLog(nestId);
      if (args.pull_id !== undefined) {
        if (typeof args.pull_id !== "string" || !args.pull_id.trim()) {
          return toolError("pull_id must be a non-empty string", "VALIDATION_FAILED");
        }
        const pull = await getPull({ nestId, viewer, pullId: args.pull_id.trim() });
        if (!pull) return toolError(`No pull "${args.pull_id}" here that you can see.`, "DOCUMENT_NOT_FOUND");
        return {
          text: [describePull(pull), "", ...pull.steps.map(describeStep)].join("\n"),
          data: { pull },
        };
      }
      if (args.agent !== undefined && (typeof args.agent !== "string" || args.agent.length > 200)) {
        return toolError("agent must be a string of at most 200 characters", "VALIDATION_FAILED");
      }
      if (args.before !== undefined && typeof args.before !== "string") {
        return toolError("before must be the nextBefore string from a previous page", "VALIDATION_FAILED");
      }
      const page = await listPulls({
        nestId,
        viewer,
        limit: args.limit === undefined ? undefined : Number(args.limit),
        before: args.before,
        agent: args.agent,
      });
      const lines = page.pulls.map(describePull);
      const head = !page.accessLogEnabled
        ? "The access log is off for this nest, so no new pulls are recorded."
        : page.pulls.length
          ? `${page.pulls.length} pull(s), newest first${page.hasMore ? ` (more: pass before="${page.nextBefore}")` : ""}:`
          : "No pulls recorded yet.";
      return { text: [head, ...lines].join("\n"), data: page as unknown as Record<string, unknown> };
    }

    case "context_task_log": {
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
      // PRIMARY write gate — logging is a write. The same per-node edit check
      // context_update applies; the /mcp transport admits read-tier callers.
      const editCheck = await stewardship.canUserEdit(nestId, node.id, userEmail);
      if (!editCheck.allowed) {
        return writeRefusal(
          ctx,
          `You don't have permission to log activity on "${node.frontmatter.title}": ${editCheck.reason}`,
          { type: "node", id: node.id },
        );
      }
      if (args.claim !== undefined && typeof args.claim !== "boolean") {
        return toolError("claim must be true or false", "VALIDATION_FAILED");
      }
      let logged: Awaited<ReturnType<typeof logTaskInteraction>>;
      try {
        logged = await logTaskInteraction({
          nestId,
          nodeId: node.id,
          userEmail,
          userId,
          note: args.note,
          status: args.status,
          claim: args.claim === true,
          surface: "mcp",
          apiKeyId: ctx.apiKeyId ?? null,
          client: ctx.client,
        });
      } catch (err) {
        if (err instanceof ValidationError) return toolError(err.message, "VALIDATION_FAILED");
        throw err;
      }
      const claimLine =
        logged.claim === "assigned"
          ? " You are now the assignee."
          : logged.claim === "assigned_to_other"
            ? ` Not claimed — it is assigned to ${logged.assignee}.`
            : "";
      return {
        text: `Logged on **${node.frontmatter.title}**: ${describeTaskActivity(logged.entry)}.${claimLine}`,
        data: {
          id: node.id,
          entry: logged.entry,
          ...(logged.claim ? { claim: logged.claim } : {}),
          ...(logged.assignee ? { assignee: logged.assignee } : {}),
        },
      };
    }

    case "context_fields": {
      if (args.history === true) {
        const events = await listFieldDefinitionEvents(nestId);
        if (events.length === 0) return { text: "No field definition changes recorded yet.", data: { events } };
        const lines = events.map(
          (e) =>
            `- ${e.at} — ${e.actor_email ?? e.actor_id ?? "unknown"} ${e.action}d \`${e.field_key}\``,
        );
        return { text: `${events.length} definition change(s):\n\n${lines.join("\n")}`, data: { events } };
      }
      const defs = await listFieldDefinitions(nestId);
      if (defs.length === 0) {
        return {
          text: "This nest defines no custom fields yet. A nest admin can add some with context_create_field.",
          data: { fields: [] },
        };
      }
      return {
        text: `${defs.length} custom field(s):\n\n${defs.map(describeDefinition).join("\n")}`,
        data: { fields: defs },
      };
    }

    // PRIMARY gate for the three definition writes is assertCanManageFields
    // inside the service (owner / nest admin / license admin / nest-wide
    // reviewer steward, never on an archived nest) — the same function the
    // REST routes call, so the two surfaces can't disagree.
    case "context_create_field": {
      try {
        const field = await createFieldDefinition(nestId, userId, {
          key: args.key,
          label: args.label,
          type: args.type,
          options: args.options,
          required: args.required,
          default_value: args.default_value,
          applies_to: args.applies_to,
          unit: args.unit,
          preset: args.preset,
        });
        return {
          text: `Defined field:\n${describeDefinition(field)}`,
          data: { field },
        };
      } catch (err) {
        return fieldToolError(err);
      }
    }

    case "context_update_field": {
      try {
        const patch: Record<string, unknown> = {};
        for (const k of [
          "label",
          "options",
          "required",
          "default_value",
          "applies_to",
          "unit",
          "position",
          "key",
          "type",
        ]) {
          if (args[k] !== undefined) patch[k] = args[k];
        }
        const field = await updateFieldDefinition(nestId, String(args.field ?? ""), userId, patch);
        const invalid = await nodesWithInvalidValues(nestId, field);
        return {
          text: `Updated field:\n${describeDefinition(field)}${
            invalid.length
              ? `\n\n${invalid.length} document(s) keep a value that no longer fits this definition (it stays in their history; the next edit of that field must fix it): ${invalid.slice(0, 10).join(", ")}`
              : ""
          }`,
          data: { field, invalid_values: invalid.length, invalid_nodes: invalid.slice(0, 50) },
        };
      } catch (err) {
        return fieldToolError(err);
      }
    }

    case "context_delete_field": {
      try {
        const field = await deleteFieldDefinition(nestId, String(args.field ?? ""), userId);
        return {
          text: `Removed field **${field.label}** (\`${field.key}\`). Values already on documents stay in their history.`,
          data: { deleted: true, field },
        };
      } catch (err) {
        return fieldToolError(err);
      }
    }

    case "context_delete": {
      if (Array.isArray(args.ids)) {
        return bulkActionReply(ctx, "Deleted", () =>
          bulkDeleteNodes(nestId, { userId, userEmail }, { ids: args.ids }, { client: ctx.client }),
        );
      }
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
      // PRIMARY write gate — the /mcp transport admits read-tier callers, so
      // this per-tool check is the only thing standing between a viewer and a
      // deleted document. Delete is at least as privileged as edit, so it
      // takes the same per-node check context_update does.
      const deleteCheck = await stewardship.canUserEdit(nestId, node.id, userEmail);
      if (!deleteCheck.allowed) {
        // Point at the request path only for someone who may take it: a
        // viewer is refused there too (po-1761).
        const canRequest = await canRequestDeletion({ nestId, userId, userEmail, nodeId: node.id });
        return writeRefusal(
          ctx,
          `You don't have permission to delete "${node.frontmatter.title}": ${deleteCheck.reason}` +
            (canRequest ? "\n\nUse context_request_deletion to ask a nest owner/admin to delete it, with a reason." : ""),
          { type: "node", id: node.id },
        );
      }
      await deleteNode(nestId, node.id, userEmail, { client: ctx.client });
      return {
        text: `Deleted node: **${node.frontmatter.title}** (${node.id})`,
        data: {
          id: node.id,
          title: node.frontmatter.title,
          deleted: true as const,
        },
      };
    }

    case "context_archive":
    case "context_unarchive": {
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
      const verb = toolName === "context_archive" ? "archive" : "unarchive";
      if (!(await canArchiveNode(nestId, node.id, userEmail))) {
        return writeRefusal(
          ctx,
          `You don't have permission to ${verb} "${node.frontmatter.title}": only a steward of this document can.`,
          { type: "node", id: node.id },
        );
      }
      if (verb === "unarchive") {
        const { status, title_clash } = await unarchiveNode(nestId, node.id, userEmail, { client: ctx.client });
        const clash = title_clash
          ? `\n\nWarning: another document in the same folder is also called "${title_clash.title}". Rename this one with context_update { title }.`
          : "";
        return { text: `Unarchived **${node.frontmatter.title}** (${node.id}), back as ${status}.${clash}`, data: { id: node.id, status, ...(title_clash ? { title_clash } : {}) } };
      }
      const archived = await archiveNode(nestId, node.id, userEmail, {
        ...(typeof args.reason === "string" ? { reason: args.reason } : {}),
        client: ctx.client,
      });
      return {
        text: `Archived **${node.frontmatter.title}** (${node.id}). Nothing was deleted: context_unarchive brings it back.`,
        data: { id: node.id, status: "rejected", archived },
      };
    }

    case "context_move": {
      if (typeof args.folder !== "string") {
        return 'folder is required — a path like "gtm/deals", or "" for the nest root.';
      }
      if (Array.isArray(args.ids)) {
        return bulkActionReply(ctx, "Moved", () =>
          bulkMoveNodes(nestId, { userId, userEmail }, { ids: args.ids, folder: args.folder }),
        );
      }
      if (typeof args.from_folder === "string" && args.from_folder.trim()) {
        // Owner/admin, like the REST route and deleting a folder: many ids change at once.
        const roles = await stewardship.resolveUserRoles(nestId, userEmail);
        if (!roles.includes("owner") && !roles.includes("admin")) {
          return writeRefusal(
            ctx,
            "You don't have permission to rename or move a folder — only a nest owner or admin can.",
            { type: "nest", id: nestId },
          );
        }
        const { folder, moved } = await moveFolder(nestId, args.from_folder, args.folder, userEmail);
        const data = { folder, previous_folder: args.from_folder, moved };
        return {
          text: moved.length
            ? `Moved folder \`${args.from_folder}\` → \`${folder}\` (${moved.length} document(s) followed).`
            : `Folder \`${args.from_folder}\` is now \`${folder}\`.`,
          data,
        };
      }
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return node;
      // PRIMARY write gate, same reasoning as context_delete: a move rewrites
      // the node's id across every governance table, so it is at least as
      // privileged as an edit.
      const moveCheck = await stewardship.canUserEdit(nestId, node.id, userEmail);
      if (!moveCheck.allowed) {
        return writeRefusal(
          ctx,
          `You don't have permission to move "${node.frontmatter.title}": ${moveCheck.reason}`,
          { type: "node", id: node.id },
        );
      }
      const { node: moved, previousId } = await moveNode(
        nestId,
        node.id,
        args.folder,
        userEmail,
      );
      // `data` is what `ctx move` reads; the prose is for chat clients.
      const data = { id: moved.id, previous_id: previousId, title: moved.frontmatter.title };
      if (previousId === moved.id) {
        return { text: `**${moved.frontmatter.title}** is already at \`${moved.id}\` — nothing to move.`, data };
      }
      return { text: `Moved **${moved.frontmatter.title}**: \`${previousId}\` → \`${moved.id}\``, data };
    }

    // ─── Boards & bulk edit ────────────────────────────────────────────

    case "context_boards": {
      const boards = await listBoards(nestId, userId);
      const data = boards.map((b) => ({
        id: b.id,
        name: b.name,
        private: b.private,
        dimension: b.config.dimension,
        tag_namespace: b.config.tagNamespace || undefined,
        field_key: b.config.fieldKey,
        swimlane: b.config.swimlane,
        tasks_only: b.config.tasksOnly === true,
        filter_tags: b.config.filterTags ?? [],
        filter_fields: b.config.filterFields,
        hide_done_after_days: b.config.hideDoneAfterDays,
      }));
      if (data.length === 0) {
        return { text: "No saved boards in this nest yet.", data: { boards: [] } };
      }
      const list = data
        .map(
          (b, i) =>
            `${i + 1}. **${b.name}** (\`${b.id}\`) — columns by ${b.dimension}${b.tag_namespace ? ` \`${b.tag_namespace}:\`` : ""}${b.field_key ? ` \`${b.field_key}\`` : ""}${b.private ? ", private" : ""}${b.filter_tags.length ? `, filtered to ${b.filter_tags.map((t) => `#${t}`).join(" ")}` : ""}`,
        )
        .join("\n");
      return { text: `# Boards\n\n${list}`, data: { boards: data } };
    }

    case "context_board_rank": {
      const found = await boardByRef(nestId, userId, args.board);
      if ("error" in found) return found.error;
      const permission = config.AUTH_MODE === "open" ? ("owner" as const) : await resolveNestPermission(nestId, userId);
      if (permissionLevel(permission) < permissionLevel("write")) {
        return toolError("You need write access to rank this board.", "UNAUTHORIZED_ACTION");
      }
      try {
        const board = await rankColumn(nestId, found.board.id, userId, { key: args.key, order: args.order });
        const order = board.config.ranks?.[String(args.key)] ?? [];
        return {
          text: `Ranked **${board.name}** column \`${args.key}\`: ${order.length} card${order.length === 1 ? "" : "s"} in order.`,
          data: { board: board.id, key: args.key, order },
        };
      } catch (err) {
        return fieldToolError(err);
      }
    }

    case "context_board_items": {
      const found = await boardByRef(nestId, userId, args.board);
      if ("error" in found) return found.error;
      const board = found.board;
      try {
        const res = await listBoardItems(nestId, board.id, userId, {
          sort: args.sort ?? undefined,
          dir: args.dir ?? undefined,
          limit: args.limit ?? undefined,
          offset: args.offset ?? undefined,
          q: args.q ?? undefined,
          assignee: Array.isArray(args.assignee) ? args.assignee.join(",") : args.assignee,
        });
        const label = new Map(res.groups.map((g) => [g.key, g.label]));
        const count = new Map(res.groups.map((g) => [g.key, g.count]));
        let lastGroup: string | null = null;
        const lines: string[] = [];
        for (const r of res.items) {
          if (r.group !== lastGroup) {
            lastGroup = r.group;
            lines.push(`\n## ${label.get(r.group)} (${count.get(r.group)})`);
          }
          const bits = [
            r.priority,
            r.assignee,
            r.due ? `due ${r.due}` : null,
            r.completed_at ? "done" : null,
          ].filter(Boolean);
          lines.push(`- **${r.title}** \`${r.id}\`${bits.length ? ` — ${bits.join(", ")}` : ""}`);
        }
        const more =
          res.offset + res.items.length < res.total
            ? `\n\n_Rows ${res.offset + 1}–${res.offset + res.items.length} of ${res.total}; pass offset=${res.offset + res.items.length} for more._`
            : "";
        return {
          text: `# ${board.name} — ${res.total} row(s)${lines.join("\n")}${more}`,
          data: res,
        };
      } catch (err) {
        if (err instanceof ValidationError) return toolError(err.message, "VALIDATION_FAILED");
        throw err;
      }
    }

    case "context_bulk_update": {
      try {
        const res = await bulkUpdateNodes(
          nestId,
          { userId, userEmail },
          { ids: args.ids ?? undefined, selector: args.selector ?? undefined, patch: args.patch },
          { client: ctx.client },
        );
        const notDone = res.results
          .filter((r) => r.outcome === "skipped" || r.outcome === "failed")
          .map((r) => `- ${r.title ?? r.id}: ${r.outcome} (${r.code}) — ${r.reason}`);
        const text =
          `Bulk update: ${res.updated} updated, ${res.unchanged} unchanged, ${res.skipped} skipped, ${res.failed} failed.` +
          (notDone.length ? `\n\n${notDone.join("\n")}` : "");
        return { text, data: res };
      } catch (err) {
        if (err instanceof ForbiddenError) {
          return writeRefusal(ctx, err.message, { type: "nest", id: nestId });
        }
        if (err instanceof ValidationError) return toolError(err.message, "VALIDATION_FAILED");
        if (err instanceof NotFoundError) return toolError(err.message, "DOCUMENT_NOT_FOUND");
        throw err;
      }
    }

    // ─── Governance Tool Handlers ──────────────────────────────────────

    case "context_stewards": {
      if (args.title) {
        // Resolve stewards for a specific node
        const docs = await storage.discoverDocuments();
        const node = docs.find(
          (n) => n.frontmatter.title.toLowerCase() === args.title.toLowerCase(),
        );
        // A title the caller cannot open resolves exactly like one that does
        // not exist — otherwise its document-scoped stewards (and so the
        // document itself) leak through the lookup.
        const readable =
          node !== undefined &&
          (await canReadNode(ctx.nestId, node.id, ctx.userId, ctx.userEmail));
        const nodeId = readable ? node.id : "";
        const resolved = await stewardship.resolveStewardsForNode(ctx.nestId, nodeId);

        if (resolved.length === 0) {
          return `No stewards configured for "${args.title}". Changes are auto-approved.`;
        }

        // Members see who reviews their work; a public reader is an outsider
        // and gets the roles without the people's email addresses.
        const hideEmails = await isPublicReader(ctx.nestId, ctx.userId);
        const list = resolved
          .map(
            (r, i) =>
              `${i + 1}. **${hideEmails ? "a steward" : r.steward.userEmail}** — ${r.steward.role} (${hideEmails ? r.steward.scope : r.source})${r.steward.role === "reviewer" ? " ✓ can approve" : ""}`,
          )
          .join("\n");
        return `# Stewards for "${args.title}"\n\n${list}`;
      }

      // Listing the full roster is admin-only (same as REST GET /stewards).
      // Resolving stewards for a specific node above stays open so callers
      // can see who'd review their work.
      if (!(await stewardship.canManageStewards(ctx.nestId, ctx.userId))) {
        return toolError("You don't have permission to list stewards. Only a nest admin, the nest owner, or the server admin can do this.", "UNAUTHORIZED_ACTION");
      }

      // List all stewards for the nest
      const allStewards = await stewardship.getStewardsForNest(ctx.nestId);
      if (allStewards.length === 0) {
        return "No stewards configured. All changes are auto-approved.\n\nTo configure stewards, add a `stewards.yaml` file to the vault root, or use `context_assign_steward`.";
      }

      const byScope: Record<string, typeof allStewards> = {};
      for (const s of allStewards) {
        const key = s.scope === "nest"
          ? "Nest-level"
          : s.scope === "tag"
            ? `Tag: ${s.tagName}`
            : `Document: ${s.nodeTitle || s.nodePattern}`;
        (byScope[key] = byScope[key] || []).push(s);
      }

      const sections = Object.entries(byScope)
        .map(
          ([scope, stewards]) =>
            `## ${scope}\n${stewards.map((s) => `- **${s.userEmail}** (${s.role})${s.role === "reviewer" ? " — can approve" : ""}`).join("\n")}`,
        )
        .join("\n\n");

      return `# Data Stewards\n\n${sections}`;
    }

    case "context_request_deletion": {
      const reason = typeof args.reason === "string" ? args.reason.trim() : "";
      if (!reason) {
        return "reason is required — say why it should be deleted; that is what the admin judges.";
      }

      // Whole nest.
      if (args.nest === true) {
        if (
          !(await canRequestDeletion({ nestId, userId, userEmail, nodeId: "" }))
        ) {
          return "Only an editor, a nest admin, or the nest owner can request the deletion of a nest.";
        }
        const request = await reviews.requestDeletion({
          nestId,
          nodeId: nestId,
          targetType: "nest",
          requestedBy: userEmail,
          reason,
          baseUrl: ctx.baseUrl,
        });
        return `Requested deletion of the **entire nest**. A nest owner or admin will delete it or reject the request.\nRequest id: \`${request.id}\``;
      }

      // Folder — normalized the same way the REST route does, so two people
      // flagging "gtm/deals" and "/nodes/gtm/deals/" collide on one request.
      if (typeof args.folder === "string" && args.folder.trim()) {
        if (
          !(await canRequestDeletion({ nestId, userId, userEmail, nodeId: "" }))
        ) {
          return "Only an editor, a nest admin, or the nest owner can request the deletion of a folder.";
        }
        const folder = args.folder
          .trim()
          .replace(/^\/+|\/+$/g, "")
          .replace(/^nodes\//, "");
        // Rejected documents too: deleteFolder deletes them (PO-2024).
        const docs = await storage.discoverDocuments({ includeRetired: true });
        const inside = docs.filter((d) => isIdUnderFolder(d.id, folder));
        if (inside.length === 0) {
          return `No folder "${folder}" — nothing is filed under it. Use context_list to see what exists.`;
        }
        const request = await reviews.requestDeletion({
          nestId,
          nodeId: folder,
          targetType: "folder",
          requestedBy: userEmail,
          reason,
          baseUrl: ctx.baseUrl,
        });
        return `Requested deletion of folder **${folder}** (${inside.length} document(s) inside). A nest owner or admin will delete it or reject the request.\nRequest id: \`${request.id}\``;
      }

      // Document — resolved by title or id like every other node tool.
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return node;
      // Read gate first, so a caller who can't see the node learns nothing
      // beyond "not found"; then the editor gate (see canRequestDeletion —
      // proposing a deletion is an editor's act, not a reader's).
      if (!(await canReadNode(nestId, node.id, userId, userEmail))) {
        return `Node not found: ${node.id}`;
      }
      if (
        !(await canRequestDeletion({
          nestId,
          userId,
          userEmail,
          nodeId: node.id,
        }))
      ) {
        return "Only an editor, a nest admin, or the nest owner can request the deletion of a document.";
      }
      const request = await reviews.requestDeletion({
        nestId,
        nodeId: node.id,
        targetType: "document",
        requestedBy: userEmail,
        reason,
        baseUrl: ctx.baseUrl,
      });
      return `Requested deletion of **${node.frontmatter.title}**. A nest owner or admin will delete it or reject the request — nothing is removed yet.\nRequest id: \`${request.id}\``;
    }

    case "context_deletion_queue": {
      const status = args.status === "declined" ? "declined" : "pending";
      // Same narrowing as GET /nests/:id/deletion-requests (PO-1192).
      const requests = await readableDeletionRequests(
        nestId,
        userId,
        userEmail,
        await reviews.listDeletionRequests({ nestId, status }),
      );
      if (requests.length === 0) {
        return status === "pending"
          ? "No deletion requests waiting. All caught up!"
          : "No rejected deletion requests.";
      }
      const list = requests
        .map((r, i) => {
          const kind = r.targetType === "document" ? "" : `${r.targetType}: `;
          const verdict =
            r.status === "declined"
              ? `\n   Rejected by ${r.resolvedBy}: "${r.resolutionNote}"`
              : "";
          return `${i + 1}. **${kind}${r.title || r.nodeId}**\n   Asked by ${r.requestedBy}: "${r.reason}"\n   Request id: \`${r.id}\`${verdict}`;
        })
        .join("\n\n");
      return `# Deletion requests (${status})\n**${requests.length} item(s)**\n\n${list}`;
    }

    case "context_resolve_deletion": {
      const requestId = typeof args.request_id === "string" ? args.request_id : "";
      const action = args.action === "delete" ? "delete" : args.action === "decline" ? "decline" : null;
      if (!requestId || !action) {
        return 'request_id and action are required — action is "delete" or "decline". Use context_deletion_queue to list request ids.';
      }
      const request = await reviews.getDeletionRequest(requestId);
      if (!request || request.nestId !== nestId || request.status !== "pending") {
        return `No pending deletion request with id ${requestId}.`;
      }

      // Resolving is the owner/admin call the UI and REST both gate on — the
      // /mcp transport admits read-tier callers, so this per-tool check is the
      // only thing between a viewer and a deleted nest.
      const roles = await stewardship.resolveUserRoles(nestId, userEmail);
      if (!roles.includes("owner") && !roles.includes("admin")) {
        return toolError(`You don't have permission to resolve deletion requests in this nest — only a nest owner or admin can. You can add to the discussion, but the verdict is theirs.`, "UNAUTHORIZED_ACTION");
      }

      const label = await reviews.deletionTargetTitle(request);
      if (action === "decline") {
        const note = typeof args.note === "string" ? args.note.trim() : "";
        if (!note) {
          return "note is required when rejecting — the requester is told why it stays.";
        }
        await reviews.declineDeletion({
          nestId,
          id: requestId,
          declinedBy: userEmail,
          note,
          baseUrl: ctx.baseUrl,
        });
        return `Rejected the deletion request for **${label}**. It stays, and ${request.requestedBy} has been told why.`;
      }

      // Same branch set as the REST honour route (governance/routes.ts) — this
      // is a parallel implementation of the same verdict, so a target type
      // missing here doesn't fall through to a sensible default: it reaches
      // deleteNode with a nodeId that is really a NEST id and throws
      // "Node not found".
      if (request.targetType === "nest_archive") {
        // archiveNest clears the pending nest_archive row itself.
        await archiveNest(nestId);
      } else if (request.targetType === "nest") {
        await deleteNest(nestId);
      } else if (request.targetType === "folder") {
        await deleteFolder(nestId, request.nodeId, userEmail);
        await reviews.dropDeletionRequest(request.id);
      } else {
        await deleteNode(nestId, request.nodeId, userEmail);
      }
      await reviews.notifyDeletionResolved({
        nestId,
        nodeId: request.nodeId,
        docTitle: label,
        outcome: "deleted",
        requestedBy: request.requestedBy,
        resolvedBy: userEmail,
        requestId: request.id,
        targetType: request.targetType,
        baseUrl: ctx.baseUrl,
      });
      return request.targetType === "nest_archive"
        ? `Archived **${label}** — ${request.requestedBy}'s request was honoured. Nothing was deleted: the nest is read-only and hidden until someone restores it.`
        : `Deleted **${label}** — ${request.requestedBy}'s request was honoured. Irreversible.`;
    }

    case "context_request_access": {
      // PO-1625: ask an owner to invite someone a mention reported as not in the nest.
      if (typeof args.invite === "string" && args.invite.trim()) {
        try {
          // The same answer whether or not the address has an account (see createInviteRequest).
          const receipt = await createInviteRequest({
            nestId,
            askerId: userId,
            askerEmail: userEmail,
            inviteEmail: args.invite,
            nodeId: args.id,
            note: args.note,
            baseUrl: ctx.baseUrl,
          });
          return {
            text:
              receipt.target_type === "node"
                ? `Asked a nest owner or admin to let **${receipt.requested_by}** edit ${receipt.target_id}. Nothing changes until one of them approves.`
                : `Asked a nest owner or admin to invite **${receipt.requested_by}** (read access). Nothing changes until one of them approves.`,
            data: receipt,
          };
        } catch (err) {
          const e = err as { statusCode?: number; message?: string };
          if (e.statusCode === 404) return toolError(e.message ?? "Not found", "DOCUMENT_NOT_FOUND");
          if (e.statusCode === 400 || e.statusCode === 409 || e.statusCode === 429) {
            return toolError(e.message ?? "Invalid request", "VALIDATION_FAILED");
          }
          throw err;
        }
      }
      let targetType: "node" | "folder" | "nest";
      let targetId: string | undefined;
      if (args.nest === true) {
        targetType = "nest";
      } else if (typeof args.folder === "string" && args.folder.trim()) {
        targetType = "folder";
        targetId = args.folder;
      } else {
        const node = await resolveTargetNode(ctx, args);
        if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
        targetType = "node";
        targetId = node.id;
      }
      try {
        const { request, created } = await createAccessRequest({
          nestId,
          requesterId: userId,
          requesterEmail: userEmail,
          targetType,
          targetId,
          level: "write",
          note: args.note,
          baseUrl: ctx.baseUrl,
        });
        const label = await accessTargetTitle(nestId, {
          type: request.target_type,
          id: request.target_id,
        });
        return {
          text: created
            ? `Asked for write access to **${label}**. A nest owner or admin will approve or deny it; you'll be notified.\nRequest id: \`${request.id}\``
            : `You already asked for write access to **${label}** — it is still waiting on a nest owner or admin.\nRequest id: \`${request.id}\``,
          data: { ...request, title: label, created },
        };
      } catch (err) {
        const e = err as { statusCode?: number; message?: string };
        if (e.statusCode === 404) return toolError(e.message ?? "Not found", "DOCUMENT_NOT_FOUND");
        // 400: already held / archived / not signed in; 429: denied recently.
        if (e.statusCode === 400 || e.statusCode === 429) {
          return toolError(e.message ?? "Invalid request", "VALIDATION_FAILED");
        }
        throw err;
      }
    }

    case "context_access_requests": {
      const status = ["pending", "approved", "denied", "all"].includes(args.status)
        ? args.status
        : "pending";
      const decider = await canDecideAccessRequests(nestId, userId);
      const requests = await listAccessRequests({
        nestId,
        status,
        ...(decider ? {} : { requesterId: userId }),
      });
      if (requests.length === 0) {
        return status === "pending" ? "No access requests waiting." : `No ${status} access requests.`;
      }
      const list = requests
        .map((r, i) => {
          const kind = r.target_type === "node" ? "" : `${r.target_type}: `;
          const why = r.note ? `: "${r.note}"` : "";
          const verdict =
            r.status === "pending"
              ? ""
              : `\n   ${r.status === "approved" ? "Approved" : "Denied"} by ${r.resolved_by}${r.resolution_note ? `: "${r.resolution_note}"` : ""}`;
          return `${i + 1}. **${kind}${r.title || r.target_id}** — ${r.level}\n   Asked by ${r.requested_by}${why}\n   Request id: \`${r.id}\`${verdict}`;
        })
        .join("\n\n");
      return {
        text: `# Access requests (${status})\n**${requests.length} item(s)**\n\n${list}`,
        data: { requests },
      };
    }

    case "context_resolve_access_request": {
      const requestId = typeof args.request_id === "string" ? args.request_id : "";
      const decision =
        args.decision === "approve" ? "approve" : args.decision === "deny" ? "deny" : null;
      if (!requestId || !decision) {
        return toolError(
          'request_id and decision are required — decision is "approve" or "deny". Use context_access_requests to list request ids.',
          "VALIDATION_FAILED",
        );
      }
      // The /mcp transport admits read-tier callers, so this is the gate.
      if (!(await canDecideAccessRequests(nestId, userId))) {
        return toolError(
          "Only the nest owner, a nest admin, or the server admin can decide access requests.",
          "UNAUTHORIZED_ACTION",
        );
      }
      let decided;
      try {
        decided = await decideAccessRequest({
          nestId,
          id: requestId,
          decision,
          decidedById: userId,
          decidedByEmail: userEmail,
          note: typeof args.note === "string" ? args.note : undefined,
          baseUrl: ctx.baseUrl,
        });
      } catch (err) {
        // Archived nest (400) or a plan with no seat for it (402): the request
        // stays pending and the decider is told why.
        const e = err as { statusCode?: number; message?: string };
        if (e.statusCode === 400 || e.statusCode === 402) {
          return toolError(e.message ?? "Couldn't grant the access", "VALIDATION_FAILED");
        }
        throw err;
      }
      if (!decided) {
        return toolError(`No pending access request with id ${requestId}.`, "DOCUMENT_NOT_FOUND");
      }
      const label = await accessTargetTitle(nestId, {
        type: decided.target_type,
        id: decided.target_id,
      });
      return {
        text:
          decision === "approve"
            ? `Approved — ${decided.requested_by} now has ${decided.level} access to **${label}**, and has been told.`
            : `Denied ${decided.requested_by}'s request for **${label}**. They have been told${decided.resolution_note ? " why" : ""}.`,
        data: decided,
      };
    }

    case "context_review_queue": {
      const status = args.status || "pending";
      // The same gate as REST /review-queue (CU-wdqcq05rz6): a visibility-only
      // reader sees their OWN requests, not everyone's — a request names an
      // unapproved draft. Everyone else sees only the rows whose document
      // they can read (a share-only caller, for one). Enforced here, in the
      // op, so every MCP caller and Hootie get the same answer.
      const ownOnly = await isPublicReader(nestId, ctx.userId);
      // Own-only is filtered in SQL, so its total is exact. Otherwise the
      // readability filter runs over a bounded window BEFORE paging, and the
      // total counts only readable rows in it — never a row this caller may
      // not see (security r2 N2), never stuck at one page either.
      const result = await reviews.getReviewQueue({
        nestId: ctx.nestId,
        status: status as any,
        ...(ownOnly ? { requestedByEmail: userEmail.toLowerCase() } : { limit: REVIEW_QUEUE_SCAN }),
      });
      let readableRows = result.requests;
      let total = result.total;
      if (!ownOnly) {
        const readable = new Set(
          (
            await filterAccessible(
              nestId,
              ctx.userId,
              userEmail,
              readableRows.map((r) => ({ id: r.nodeId })),
            )
          ).map((n) => n.id),
        );
        // ponytail: past REVIEW_QUEUE_SCAN rows the count is a floor; page in SQL if queues get that big.
        readableRows = readableRows.filter((r) => readable.has(r.nodeId));
        total = readableRows.length;
      }
      const requests = readableRows.slice(0, REVIEW_QUEUE_PAGE);

      if (requests.length === 0) {
        return status === "pending"
          ? "No documents pending review. All caught up!"
          : `No reviews with status "${status}".`;
      }

      const list = requests
        .map(
          (r, i) =>
            `${i + 1}. **${r.title || r.nodeId}** v${r.version} — ${r.priority} priority\n   Submitted by: ${r.requestedBy} at ${r.requestedAt}${r.requestNote ? `\n   Note: "${r.requestNote}"` : ""}`,
        )
        .join("\n\n");

      const more = total > requests.length ? `\n\nShowing the first ${requests.length}.` : "";
      return {
        text: `# Review Queue (${status})\n**${total} item(s)**\n\n${list}${more}`,
        // The rows the prose lists, by node id — only rows this caller may
        // see (above), so a caller can act on them without parsing prose.
        data: {
          total,
          requests: requests.map((r) => ({
            nodeId: r.nodeId,
            title: r.title ?? null,
            version: r.version,
            priority: r.priority,
            requestedBy: r.requestedBy,
            requestedAt: r.requestedAt,
            ...(r.requestNote ? { requestNote: r.requestNote } : {}),
          })),
        },
      };
    }

    case "context_my_drafts": {
      if (args.id || args.title) {
        // Read one draft back. getNodeForCaller is context_get's gate: a miss
        // and a denied id answer alike, so this is no existence oracle.
        let node: ContextNode;
        try {
          node = await getNodeForCaller(
            nestId,
            args.title ? { title: args.title } : { id: args.id },
            ctx.userId,
            userEmail,
          );
        } catch {
          return toolError(`Node not found: ${args.title || args.id}`, "DOCUMENT_NOT_FOUND");
        }
        const draft = await resolveOwnDraft(ctx, node);
        if (!draft) {
          return toolError(
            `"${node.frontmatter.title}" has no unapproved draft of yours — use context_get for its approved text.`,
            "UNAUTHORIZED_ACTION",
          );
        }
        const meta = [
          `**Title:** ${node.frontmatter.title}`,
          `**Type:** ${node.frontmatter.type || "document"}`,
          node.frontmatter.tags?.length
            ? `**Tags:** ${node.frontmatter.tags.join(" ")}`
            : null,
          `**Status:** your unapproved draft v${draft.version} (${draft.status}) — ` +
            (draft.approved != null
              ? `AI readers still get approved v${draft.approved}.`
              : `not available to AI readers until approved.`),
        ]
          .filter(Boolean)
          .join("\n");
        return `${meta}\n\n---\n\n${draft.body || "(no content)"}\n\n_Fix it with \`context_update\`; it stays a draft until approved._`;
      }
      // Self-scoped by construction — only rows this caller authored, in a nest
      // they already hold read on, so no extra permission gate.
      const { drafts, total } = await versions.listMyDrafts({
        authorEmail: userEmail,
        nestIds: [ctx.nestId],
        limit: 100,
      });
      if (total === 0) {
        return "No unsubmitted drafts — everything you've written here is in review or approved.";
      }
      const list = drafts
        .map(
          (d, i) =>
            `${i + 1}. **${d.title}** v${d.version} — ${d.sentBack ? "sent back" : d.status}\n   Path: ${d.nodeId}\n   Last edited: ${d.updatedAt}`,
        )
        .join("\n\n");
      // Say when the list is cut off rather than letting an agent read a capped
      // page as the whole set.
      const more =
        total > drafts.length
          ? `\n\n_Showing the ${drafts.length} most recent of ${total}._`
          : "";
      return `# My Drafts\n**${total} unsubmitted document(s)**\n\n${list}${more}\n\nRead one back with \`context_my_drafts\` + its id; submit with \`context_submit_review\`.`;
    }

    case "context_stream": {
      if (!streamToolEnabled()) {
        return toolError("The document stream is not enabled on this server (EXPERIMENTAL_DOC_STREAM).", "UNAUTHORIZED_ACTION");
      }
      return streamToolResult(ctx.userId, userEmail, args, ctx.nestId);
    }

    case "context_submit_review": {
      const resolved = await resolveTargetNode(ctx, args);
      if (typeof resolved === "string") return toolError(resolved, "DOCUMENT_NOT_FOUND");
      const node = resolved;
      const nodeLabel = args.title || args.id;

      // Submitting is an edit-level action: the one question the REST route
      // asks too (an editor, or an org contributor's own draft), before
      // submitForReview writes anything.
      const submitCheck = await submitReviewVerdict({
        nestId: ctx.nestId,
        nodeId: node.id,
        userId,
        userEmail,
        contributorCredential: ctx.contributorCredential === true,
      });
      if (!submitCheck.allowed) {
        return toolError(
          `You don't have permission to submit "${nodeLabel}" for review: ${submitCheck.reason}`,
          "UNAUTHORIZED_ACTION",
        );
      }

      const currentVersion = await versions.getCurrentVersion(ctx.nestId, node.id);
      if (currentVersion === 0)
        return toolError(`No versions found for "${nodeLabel}"`, "VERSION_NOT_FOUND");

      try {
        const request = await reviews.submitForReview({
          nestId: ctx.nestId,
          nodeId: node.id,
          version: currentVersion,
          requestedBy: ctx.userEmail,
          note: args.note,
          priority: args.priority as any,
          baseUrl: ctx.baseUrl,
          client: ctx.client,
        });

        const resolved = await stewardship.resolveStewardsForNode(
          ctx.nestId,
          node.id,
        );

        const stewardList = resolved.length > 0
          ? `\n\n**Stewards who can review:**\n${resolved.map((r) => `- ${r.steward.userEmail} (${r.source})`).join("\n")}`
          : "";

        return {
          text: `Submitted "${nodeLabel}" v${currentVersion} for review (${request.priority} priority).${stewardList}`,
          // No catalog shape to conform to — `context_submit_review` is a
          // governance-namespace operation and that namespace is declared but
          // unimplemented in the engine (`api/index.ts`, NAMESPACES). So this
          // is the review state the handler already computed, and nothing
          // more: no `version`/`checkpoint` at the top level, because this
          // operation writes no new version and seals no checkpoint — it
          // points a review request at the version that already existed.
          // Built from the same gated values the prose above is built from
          // (`request`, `resolved`), never re-read past the permission check.
          data: {
            id: node.id,
            submitted: true as const,
            review: {
              id: request.id,
              version: request.version,
              status: request.status,
              priority: request.priority,
              requested_by: request.requestedBy,
              requested_at: request.requestedAt,
            },
            reviewers: resolved.map((r) => r.steward.userEmail),
          },
        };
      } catch (err: any) {
        // A submit that threw (most often "a review is already pending") is a
        // failure, not an answer. Without isError the client would parse this
        // sentence as a payload and report a contract mismatch instead of the
        // reason. INTERNAL is the catalog's code for an uncoded throw.
        return toolError(`Failed to submit: ${err.message}`, "INTERNAL");
      }
    }

    case "context_approve": {
      // By id (one read), or by a title only one document has: picking the
      // first of two same-titled documents approved — or refused, "no pending
      // review" — the wrong one.
      const node = await resolveTargetNode(ctx, args, { toDecide: true });
      if (typeof node === "string") return node;
      const label = args.title ?? node.frontmatter.title;
      // Same rule as REST: a version that is not an integer is bad input, not
      // "the document changed since you opened it".
      if (args.base_version !== undefined && !Number.isInteger(args.base_version)) {
        return toolError("base_version must be the integer version you read.", "VALIDATION_FAILED");
      }

      try {
        // Report the version the resolution actually landed on (request.version),
        // not a pre-read — an author revising their pending submission can bump
        // it between here and the lock-protected approve.
        const request = await reviews.approve({
          nestId: ctx.nestId,
          nodeId: node.id,
          approvedBy: ctx.userEmail,
          deciderKeyId: ctx.apiKeyId ?? null,
          note: args.note,
          baseVersion: args.base_version,
          baseUrl: ctx.baseUrl,
          client: ctx.client,
        });

        return `Approved "${label}" v${request.version}. This version is now live for AI queries.${args.note ? `\nNote: ${args.note}` : ""}`;
      } catch (err: any) {
        return toolError(`Cannot approve: ${err.message}`, "VALIDATION_FAILED");
      }
    }

    case "context_reject": {
      const node = await resolveTargetNode(ctx, args, { toDecide: true });
      if (typeof node === "string") return node;
      const label = args.title ?? node.frontmatter.title;

      try {
        const request = await reviews.reject({
          nestId: ctx.nestId,
          nodeId: node.id,
          rejectedBy: ctx.userEmail,
          deciderKeyId: ctx.apiKeyId ?? null,
          note: args.note,
          baseUrl: ctx.baseUrl,
        });

        return `Rejected "${label}" v${request.version}.\nReason: ${args.note}`;
      } catch (err: any) {
        return toolError(`Cannot reject: ${err.message}`, "VALIDATION_FAILED");
      }
    }

    case "context_versions": {
      const node = await resolveTargetNode(ctx, args);
      if (typeof node === "string") return toolError(node, "DOCUMENT_NOT_FOUND");
      // Version history is a node read, gated like REST GET .../versions: a
      // caller who cannot open the node does not get its editors, statuses and
      // change notes either. Answered as a miss, so it is no existence oracle.
      if (
        !(await canReadNode(ctx.nestId, node.id, ctx.userId, ctx.userEmail)) ||
        (await isArchivedForCaller(ctx.nestId, node.id, ctx.userEmail))
      ) {
        return toolError(
          `Node not found: ${args.id ?? args.title}`,
          "DOCUMENT_NOT_FOUND",
        );
      }
      // See context_update: an id wins over a title sent with it.
      const label = args.id ? node.frontmatter.title : args.title;

      // Same scope as REST GET .../versions (PO-1465): a visibility-only
      // reader lists approved versions only (plus their own draft), and a
      // read-only credential never learns who wrote or reviewed them.
      const scope = await versionHistoryScope(ctx.nestId, node.id, ctx.userId, ctx.userEmail, {
        readOnlyKey: ctx.capability === "read",
        liveVersion: node.frontmatter.version ?? 1,
      });
      const allVersions = (await versions.getVersions(ctx.nestId, node.id)).filter((v) =>
        versionVisible(scope, v),
      );
      const approved = await versions.getApprovedVersion(ctx.nestId, node.id);
      // Who approved or rejected a version, and why (PO-1493). Prose only: the
      // catalog's VersionEntry has no field for it. Same gates as REST.
      const decisions = await reviews.versionResolutions(ctx.nestId, node.id);
      const decisionProse = (n: number): string => {
        const r = decisions.get(n);
        if (!r || r.status !== "rejected") return "";
        const by = scope.identities ? ` by ${r.resolvedBy}` : "";
        const why = !scope.approvedOnly && r.resolutionNote ? `: "${r.resolutionNote.replace(/\s+/g, " ")}"` : "";
        return ` — ${r.resolutionKind === "reject" ? "rejected" : "changes requested"}${by}${why}`;
      };

      if (allVersions.length === 0) {
        return {
          text: `No version history for "${label}".`,
          data: { id: node.id, approved_version: approved ?? null, versions: [] },
        };
      }

      const list = allVersions
        .map(
          (v) =>
            `- **v${v.version}** ${v.status}${v.version === approved ? " (AI-active)" : ""} — ${scope.identities ? `by ${v.editedBy} ` : ""}at ${v.editedAt}${v.changeNote ? ` "${v.changeNote}"` : ""}${
              // §9.4: which agent wrote it. In the prose as well as the
              // structured payload — a chat client reads only this half.
              scope.identities && v.client?.agent ? ` [via ${v.client.agent}]` : ""
            }${decisionProse(v.version)}`,
        )
        .join("\n");

      return {
        text: `# Version History: ${label}\n**Current:** v${allVersions[0]?.version || 0} | **AI-active:** ${approved ? `v${approved}` : "none"}\n\n${list}`,
        // Five catalog fields have no equivalent here and are omitted rather
        // than faked: `keyframe_interval` and `keyframe` (content lives on
        // disk — there is no keyframe+diff model), `chain_hash` (integrity is
        // server-side, not a per-version chain), `content_hash` (the column
        // exists but is conflict-detection state this tool has never served,
        // and it is ungated), and `published_at` (a version carries a
        // lifecycle status, not a publish timestamp). `status` and
        // `approved_version` are the community equivalent — the same two
        // facts the prose above reports.
        data: {
          id: node.id,
          approved_version: approved ?? null,
          versions: allVersions.map((v) => ({
            version: v.version,
            status: v.status,
            ...(scope.identities ? { edited_by: v.editedBy } : {}),
            edited_at: v.editedAt,
            note: v.changeNote,
            // §9.4: which agent wrote this version, in which session. Omitted
            // (not `{}`) when the write carried no attribution — "not
            // attributed" and "attributed to nobody" are different claims.
            ...(scope.identities && v.client ? { client: v.client } : {}),
          })),
        },
      };
    }

    case "context_assign_steward": {
      const scope = args.scope as "nest" | "tag" | "document";
      if (!["nest", "tag", "document"].includes(scope)) {
        return `Invalid scope "${args.scope}". Use: nest, tag, or document.`;
      }

      // Same authority as REST/UI — server admin or nest owner/admin manages
      // stewards. MCP calls don't pass through the /stewards HTTP middleware,
      // so gate here with the shared helper.
      if (!(await stewardship.canManageStewards(ctx.nestId, ctx.userId))) {
        return toolError("You don't have permission to manage stewards. Only a nest admin, the nest owner, or the server admin can do this.", "UNAUTHORIZED_ACTION");
      }

      try {
        // Use createStewardRecord (not raw assignSteward) so MCP gets the
        // same conflict check, email/tag normalization, and governed-mode
        // flip the REST route uses.
        await stewardship.createStewardRecord({
          nestId: ctx.nestId,
          scope,
          documentId: scope === "document" ? args.target : undefined,
          tagName: scope === "tag" ? args.target : undefined,
          users: [{ email: args.email, role: (args.role as any) || "reviewer" }],
          assignedBy: ctx.userEmail,
        });

        const targetDesc = scope === "nest"
          ? "all documents"
          : `${scope}: ${args.target}`;

        return `Assigned **${args.email}** as ${args.role || "reviewer"} for ${targetDesc}.`;
      } catch (err: any) {
        if (err instanceof BillingConfirmError || err instanceof PlanLimitError) throw err;
        return toolError(`Failed to assign steward: ${err.message}`, "VALIDATION_FAILED");
      }
    }

    case "context_share_nest": {
      // Parity with REST POST /collaborators (CU-wdqcpzudw5 follow-up):
      // write+ may invite; the escalation cap in addCollaborator stops
      // anyone granting above their own level, so only admin/owner can
      // hand out admin.
      const callerPermission =
        config.AUTH_MODE === "open"
          ? ("owner" as const)
          : await resolveNestPermission(ctx.nestId, ctx.userId);
      if (permissionLevel(callerPermission) < permissionLevel("write")) {
        return toolError("You don't have permission to share this nest. Sharing needs write access — ask a nest admin or the owner.", "UNAUTHORIZED_ACTION");
      }
      const permission = (args.permission as string) || "read";
      const note = parseNote(args.note);
      if ("error" in note) return toolError(note.error, "VALIDATION_FAILED");
      try {
        const { email } = await addCollaborator({
          nestId: ctx.nestId,
          email: args.email,
          permission,
          grantedByEmail: ctx.userEmail,
          callerPermission,
          baseUrl: ctx.baseUrl,
          welcome: args.welcome_email !== false,
          note: note.note,
        });
        const label =
          permission === "admin"
            ? "admin"
            : permission === "write"
              ? "editor"
              : "viewer";
        return { text: `Shared this nest with **${args.email}** as ${label}.${shareEmailLine(email)}`, data: { email } };
      } catch (err: any) {
        if (err instanceof BillingConfirmError || err instanceof PlanLimitError) throw err;
        return toolError(`Failed to share nest: ${err.message}`, "VALIDATION_FAILED");
      }
    }

    case "context_grant": {
      // Owner/admin only — same authority as steward/sharing management.
      if (!(await stewardship.canManageStewards(ctx.nestId, ctx.userId))) {
        return toolError("You don't have permission to share documents in this nest (owner/admin only).", "UNAUTHORIZED_ACTION");
      }
      const targetType = String(args.target_type || "");
      const target = String(args.target || "").trim();
      const role = (String(args.role || "read")) as "read" | "write";
      if (!["document", "folder"].includes(targetType)) {
        return "target_type must be 'document' or 'folder'.";
      }
      if (!target) return "target is required (a node id or folder prefix).";
      if (!["read", "write"].includes(role)) return "role must be read or write.";
      try {
        const { createGrant } = await import("../governance/grants-service.js");
        // Resolve the grantee — mint a placeholder invited user if unknown,
        // same as collaborator/document sharing.
        const { normalizeEmail } = await import("../shared/email.js");
        const e = normalizeEmail(String(args.email || ""));
        if (!e) return "email is required.";
        // Confirm a billed grant before minting anyone (PO-1637): an unconfirmed
        // share leaves no placeholder behind and answers the same for every address.
        const { assertCanGrant, permissionClass } = await import("../auth/seats.js");
        const known = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = ?", [e])) as
          | { id: string }
          | undefined;
        if (!known) await assertCanGrant([{ userId: null, next: permissionClass(role), email: e, nestId: ctx.nestId }]);
        const { findOrCreateInvitedUser } = await import("../auth/invited-user.js");
        const row = await findOrCreateInvitedUser(e, { invitedBy: ctx.userEmail });
        await createGrant({
          nestId: ctx.nestId,
          targetType: targetType as any,
          target,
          userId: row.id,
          role,
          grantedBy: ctx.userEmail,
          email: e,
        });
        return `Shared ${targetType} \`${target}\` with **${args.email}** as ${role}.`;
      } catch (err: any) {
        if (err instanceof BillingConfirmError || err instanceof PlanLimitError) throw err;
        return toolError(`Failed to share: ${err.message}`, "VALIDATION_FAILED");
      }
    }

    case "context_unsynced_list": {
      // Same admin gate as REST GET /nests/unsynced — listing reflects
      // server-side filesystem state, so non-admins shouldn't probe it.
      if (config.AUTH_MODE !== "open" && !(await isServerAdminUserId(userId))) {
        return toolError("You don't have permission to list unsynced folders. Server admin only.", "UNAUTHORIZED_ACTION");
      }
      const folders = listUnsyncedFolders();
      if (!folders.length) return "No unsynced folders found.";
      const list = folders
        .map(
          (f, i) =>
            `${i + 1}. **${f.label}** \`${f.name}\` — ${f.mdCount} md file(s), ${f.sizeBytes} bytes`,
        )
        .join("\n");
      return `# Unsynced Folders (${folders.length})\n\n${list}`;
    }

    case "context_sync_folder": {
      // Same admin gate as REST POST /nests/unsynced/sync.
      if (config.AUTH_MODE !== "open" && !(await isServerAdminUserId(userId))) {
        return toolError("You don't have permission to sync folders. Server admin only.", "UNAUTHORIZED_ACTION");
      }
      try {
        const { nest, documents } = await syncUnsyncedFolder(
          userId,
          args.name,
          userEmail,
          ctx.client,
        );
        return `Synced folder "${args.name}" → nest **${nest.name}** (${nest.id}) with ${documents} document(s).`;
      } catch (err: any) {
        return toolError(`Failed to sync folder: ${err.message}`, "VALIDATION_FAILED");
      }
    }

    default:
      // Workflow-plane tools are registered only when FEATURE_WORKFLOW_PLANE
      // is on (mcp/routes.ts); they share the run/edge service layer with the
      // REST routes. Delegate here so trace logging in handleToolCall still
      // wraps them.
      if (isWorkflowTool(toolName)) {
        return runWorkflowTool(toolName, args, ctx);
      }
      // Agent control room (po-1186): registered with the workflow tools.
      if (isAgentTool(toolName) && config.FEATURE_WORKFLOW_PLANE) {
        return runAgentTool(toolName, args, ctx);
      }
      // Metacognition tools: same deal, behind both flags; each call re-checks
      // owner/admin and refuses system keys in metacognition/manage.ts.
      if (isMetacognitionTool(toolName)) {
        return runMetacognitionTool(toolName, args, ctx);
      }
      if (isSurfacesTool(toolName)) {
        return runSurfacesTool(toolName, args, ctx);
      }
      // Channels (PO-1179): only registered while EXPERIMENTAL_AGENT_STREAM is
      // on (mcp/routes.ts); runChannelTool re-checks the switch.
      if (isChannelTool(toolName)) {
        return runChannelTool(toolName, args, ctx);
      }
      // Channel messages (PO-1196): same switch, re-checked in runMessageTool.
      if (isMessageTool(toolName)) {
        return runMessageTool(toolName, args, ctx);
      }
      // Team chat C2 (PO-1197): registered while TEAM_CHAT_ENABLED is on.
      if (isChatTool(toolName)) {
        return runChatTool(toolName, args, ctx);
      }
      // My Work (PO-1180): always registered (mcp/routes.ts).
      if (isMyWorkTool(toolName)) {
        return runMyWorkTool(toolName, args, ctx);
      }
      // Promote a thread (PO-1181): always registered (mcp/routes.ts).
      if (isStreamTool(toolName)) {
        return runStreamTool(toolName, args, ctx);
      }
      // Where the nest opens (PO-1627): always registered (mcp/routes.ts).
      if (toolName === OPENS_ON_TOOL) {
        return runOpensOnTool(args, ctx);
      }
      // A person's own nest-email switch (Email a nest): always registered.
      if (toolName === NEST_EMAIL_TOOL) {
        return runNestEmailTool(args, ctx);
      }
      // Service desk: registered while SERVICE_DESK_ENABLED is on (mcp/routes.ts).
      if (isServiceDeskTool(toolName) && config.SERVICE_DESK_ENABLED) {
        return runServiceDeskTool(toolName, args, ctx);
      }
      if (toolName === EMAIL_SETTINGS_TOOL) {
        return runEmailSettingsTool(args, { userId: ctx.userId, capability: ctx.capability, onlyNestId: ctx.nestId, perNest: true, keyScoped: ctx.crossNest === false });
      }
      // The nest's Stream (PO-1629): always registered (mcp/routes.ts).
      if (isNestStreamTool(toolName)) {
        return runNestStreamTool(toolName, args, ctx);
      }
      // The nest's Setup page, read (PO-1635): always registered.
      // Setup › Memory (Memory story 5): rules, and the retire / merge / new proposals.
      if (MEMORY_RULE_TOOL_NAMES.has(toolName)) {
        return runMemoryRulesTool(toolName, args, ctx);
      }
      if (toolName === NEST_SETUP_TOOL) {
        return runNestSetupTool(args, ctx);
      }
      // Make tasks / a document from part of a document (PO-1854).
      if (toolName === CONVERT_TOOL) {
        const doc = await resolveTargetNode(ctx, args);
        if (typeof doc === "string") return toolError(doc, "DOCUMENT_NOT_FOUND");
        return runConvertTool(doc, args, ctx);
      }
      // Distill (PO-1955): always registered (mcp/routes.ts).
      if (isDistillTool(toolName)) {
        return handleDistillTool(toolName, args, ctx);
      }
      if (isModelRouteTool(toolName)) {
        return runModelRouteTool(toolName, args, ctx);
      }
      if (isPublicLinkTool(toolName)) {
        return runPublicLinkTool(toolName, args, ctx);
      }
      // Memory snowball (team chat C6): remember / correct / decisions always;
      // the channel tools re-check the switch.
      if (isMemoryTool(toolName)) {
        return runMemoryTool(toolName, args, ctx);
      }
      // The nest in the conversation (team chat C7): registered with the
      // channel tools (mcp/routes.ts); runNestAgentTool re-checks the switch.
      if (isNestAgentTool(toolName)) {
        return runNestAgentTool(toolName, args, ctx);
      }
      // Hire agents and recommendations (PO-1201): registered while
      // EXPERIMENTAL_AGENT_STREAM is on; runHireTool re-checks the switch.
      if (isHireTool(toolName)) {
        return runHireTool(toolName, args, ctx);
      }
      return `Unknown tool: ${toolName}`;
  }
}
