/**
 * The nest's Stream over MCP (PO-1629, One nest shape story 2), at parity
 * with the web app:
 *
 *   context_nest_stream           GET /nests/:id/stream                   (read)
 *   context_external_edit_decide  POST …/external-edits/:sid/approve|reject (write)
 *
 * The read answers from nestDecisions, the service the REST route calls, so
 * an agent gets exactly the list, filters and count a person sees. Publishing
 * or rejecting a draft in review stays with context_approve / context_reject;
 * accepting or rejecting an edit made outside the app had no tool, and Stream
 * offers it inline, so it gets one here, through the same gate and service
 * as the REST routes (canDecideExternalEdit, approve/rejectExternalEdit).
 *
 * Community-only (the review queue and external-edit staging are this
 * edition's), so no engine descriptor exists; schemas are generated from zod
 * (no inline literal, lint:mcp-schemas).
 */
import { fieldChangeDetail, fieldChangeVerb } from "../governance/stream-phrase.js";
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { canReadNode } from "../governance/access-guard.js";
import { adminFolderRefusal } from "../surfaces/admin-folders.js";
import * as externalEdits from "../governance/external-edit-service.js";
import {
  ACTIVITY_PAGE,
  DECISION_FILTERS,
  PENDING_PAGE,
  nestDecisions,
  parseDecisionFilter,
  parseDecisionPaging,
  type DecisionItem,
  type DecisionPaging,
} from "../governance/decision-service.js";
import { toolError, type McpToolContext, type ToolResult } from "./tools.js";

export const NEST_STREAM_TOOL = "context_nest_stream";
export const EXTERNAL_EDIT_DECIDE_TOOL = "context_external_edit_decide";

export const NestStreamInput = z.object({
  filter: z
    .enum(DECISION_FILTERS)
    .optional()
    .describe(
      '"needs" (what waits on your decision), "everything" (default), "documents", "apps" (apps and tables), "agents", "outside" (edits made outside the app) or "people".',
    ),
  limit: z.number().optional().describe(`Recent changes per page (default ${ACTIVITY_PAGE}, at most 100).`),
  offset: z.number().optional().describe("Where the page of recent changes starts: the previous answer's activity_next_offset."),
  pending_limit: z.number().optional().describe(`Pending items per page (default ${PENDING_PAGE}, at most 100).`),
  pending_offset: z.number().optional().describe("Pending items to skip (pending_total says how many there are)."),
});

export const ExternalEditDecideInput = z.object({
  id: z.string().describe("The document's node id (document_id in context_nest_stream)."),
  suggestion_id: z.string().describe("The edit's suggestion_id from context_nest_stream."),
  decision: z.enum(["accept", "reject"]).describe('"accept" commits the edit as a new version; "reject" discards it.'),
  reason: z.string().optional().describe("Required to reject: why. On accept, an optional comment."),
});

export const NEST_STREAM_TOOL_DEFINITIONS = [
  {
    name: NEST_STREAM_TOOL,
    description:
      "Lists this nest's Stream: drafts in review and edits made outside the app (GitHub, disk, ctx) with a few changed lines and whether you may decide each, " +
      "the deletion and access requests you decide, the latest decisions with who made them, and recent changes to documents. `needs_decision` counts what waits on you. " +
      "Pages: pending_limit / pending_offset over what is pending (`pending_total`), limit / offset over recent changes (`activity_next_offset`). " +
      "Decide a draft with context_approve / context_reject, an outside edit with context_external_edit_decide. Mirrors GET /nests/:id/stream.",
    inputSchema: mcpInputSchema(NestStreamInput),
  },
  {
    name: EXTERNAL_EDIT_DECIDE_TOOL,
    description:
      "Accept or reject an edit made outside the app (a file changed on disk, in GitHub or with ctx) that waits in this nest's Stream. " +
      "Accept commits it as a new version; reject needs a reason. Same rule as the web app: you need to be able to decide it.",
    inputSchema: mcpInputSchema(ExternalEditDecideInput),
  },
];

export function isNestStreamTool(name: string): boolean {
  return name === NEST_STREAM_TOOL || name === EXTERNAL_EDIT_DECIDE_TOOL;
}

const KIND_LABEL: Record<DecisionItem["kind"], string> = {
  review: "Draft",
  external_edit: "Made outside the app",
  deletion: "Deletion request",
  access: "Access request",
};

function line(i: DecisionItem): string {
  const label = KIND_LABEL[i.kind];
  const who = i.by_name || i.by || "someone";
  if (i.decided) {
    const verdict = i.decided.status === "approved" ? (i.kind === "review" ? "published" : "accepted") : "rejected";
    return `- ${label}: ${i.title} (${i.document_id}), ${verdict} by ${i.decided.by_name || i.decided.by || "someone"}`;
  }
  return `- ${label}: ${i.title} (${i.document_id}) by ${who}${i.can_decide ? ", waits on you" : ""}${
    i.suggestion_id ? ` [suggestion_id ${i.suggestion_id}]` : ""
  }${i.request_id ? ` [request_id ${i.request_id}]` : ""}`;
}

export async function runNestStreamTool(name: string, args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  if (name === NEST_STREAM_TOOL) {
    const filter = args.filter === undefined || args.filter === null ? "everything" : parseDecisionFilter(args.filter);
    if (!filter) return toolError(`filter must be one of ${DECISION_FILTERS.join(", ")}.`, "VALIDATION_FAILED");
    let paging: DecisionPaging;
    try {
      paging = parseDecisionPaging(args);
    } catch (err) {
      return toolError(`${(err as Error).message}.`, "VALIDATION_FAILED");
    }
    const out = await nestDecisions({ nestId: ctx.nestId, userId: ctx.userId, userEmail: ctx.userEmail, filter, paging });
    const parts = [`${out.needs_decision} waiting on your decision.`];
    if (out.pending.length) parts.push("Waiting:", ...out.pending.map(line));
    const pendingRead = out.pending_offset + out.pending.length;
    if (out.pending_total > pendingRead) parts.push(`${out.pending_total - pendingRead} more pending: pending_offset ${pendingRead}.`);
    if (out.decided.length) parts.push("Earlier, already decided:", ...out.decided.map(line));
    if (out.activity.length)
      parts.push(
        "Recent changes:",
        ...out.activity.slice(0, args.limit ? out.activity.length : 10).map((a) => `- ${a.by_name || a.by || "someone"} ${a.kind === "fields" ? fieldChangeVerb(a.fields) : a.kind} ${a.title}${a.kind === "fields" && fieldChangeDetail(a.fields) ? ` ${fieldChangeDetail(a.fields)}` : ""} (${a.document_id}) v${a.version}`),
      );
    if (out.activity_next_offset !== null) parts.push(`More changes: offset ${out.activity_next_offset}.`);
    return { text: parts.join("\n"), data: out as unknown as Record<string, unknown> };
  }

  // context_external_edit_decide: the REST routes' checks, in their order.
  let nodeId: string;
  try {
    nodeId = assertSafeNodeId(String(args.id ?? ""));
  } catch {
    return toolError("id must be a document id.", "VALIDATION_FAILED");
  }
  const suggestionId = typeof args.suggestion_id === "string" ? args.suggestion_id : "";
  const decision = args.decision === "accept" || args.decision === "reject" ? args.decision : null;
  if (!suggestionId || !decision) return toolError('suggestion_id and decision ("accept" or "reject") are required.', "VALIDATION_FAILED");
  const notFound = () => toolError(`Document not found: ${nodeId}`, "DOCUMENT_NOT_FOUND");
  if (!(await canReadNode(ctx.nestId, nodeId, ctx.userId, ctx.userEmail))) return notFound();
  if (!(await ctx.storage.readDocument(nodeId).catch(() => null))) return notFound();
  const verdict = await externalEdits.canDecideExternalEdit(ctx.nestId, nodeId, ctx.userEmail, decision === "accept" ? "approve" : "reject");
  if (!verdict.allowed) return toolError(verdict.reason, "UNAUTHORIZED_ACTION");
  if (decision === "accept") {
    const adminOnly = await adminFolderRefusal(ctx.nestId, nodeId, ctx.userEmail);
    if (adminOnly) return toolError(adminOnly, "UNAUTHORIZED_ACTION");
  }
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if (decision === "reject" && !reason) return toolError("A reason is required to reject an edit.", "VALIDATION_FAILED");
  try {
    if (decision === "accept") {
      const r = await externalEdits.approveExternalEdit({
        nestId: ctx.nestId,
        documentId: nodeId,
        suggestionId,
        actor: ctx.userEmail,
        comment: reason || undefined,
      });
      return {
        text: `Accepted. ${nodeId} is now version ${r.versionEntry.version}.`,
        data: { accepted: true, version: r.versionEntry.version, historyRecorded: r.historyRecorded },
      };
    }
    const r = await externalEdits.rejectExternalEdit({ nestId: ctx.nestId, documentId: nodeId, suggestionId, actor: ctx.userEmail, reason });
    return { text: `Rejected the edit to ${nodeId}.`, data: { rejected: true, historyRecorded: r.historyRecorded } };
  } catch (err) {
    return toolError((err as Error)?.message || "Could not decide the edit.", "VALIDATION_FAILED");
  }
}
