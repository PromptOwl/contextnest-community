/**
 * `context_opens_on` (PO-1627, One nest shape story 1): which of the nest's
 * three views, Chat, Documents or Stream, it opens on. The MCP twin of
 * GET/PATCH /nests/:id/settings `opens_on`: the same service, the same rule
 * (anyone on the nest reads it; only the owner, a nest admin or the server
 * license-admin changes it).
 *
 * Community-only: a nest's views are this edition's UI state, which the
 * engine does not model, so there is no engine op to consume. The schema is
 * generated from zod (no inline literal, lint:mcp-schemas).
 *
 * Write tier (not in MCP_READ_TOOLS): a read-only key is refused before it
 * gets here, so the tool can stay one tool instead of a read and a write pair.
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { config } from "../config.js";
import { resolveNestAccess } from "../shared/access.js";
import { isLicenseAdminUserId } from "../auth/license.js";
import { NEST_OPENS_ON, nestOpensOn, parseNestOpensOn, setNestOpensOn } from "../nests/service.js";
import { toolError, type McpToolContext, type ToolResult } from "./tools.js";

export const OPENS_ON_TOOL = "context_opens_on";

export const OpensOnInput = z.object({
  opens_on: z
    .enum(NEST_OPENS_ON)
    .optional()
    .describe(
      'Set the view this nest opens on: "chat", "documents" (the default) or "stream". Omit to read it. Only the nest owner or an admin can set it.',
    ),
});

export const OPENS_ON_TOOL_DEFINITION = {
  name: OPENS_ON_TOOL,
  description:
    "Reads or sets which of this nest's three views it opens on: Chat, Documents or Stream (the web app's switch in the nest header). " +
    "Omit `opens_on` to read it; give it to set it (nest owner or admin only). Documents is the default. Mirrors GET/PATCH /nests/:id/settings `opens_on`.",
  inputSchema: mcpInputSchema(OpensOnInput),
};

const LABEL: Record<string, string> = { chat: "Chat", documents: "Documents", stream: "Stream" };

export async function runOpensOnTool(args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  // Open mode has one anonymous admin: it may do anything, as on REST.
  const permission = config.AUTH_MODE === "open" ? "owner" : (await resolveNestAccess(ctx.nestId, ctx.userId)).permission;
  // Same answer as REST's 404: nothing about a nest the caller can't read.
  if (permission === "none") return toolError("Nest not found.", "DOCUMENT_NOT_FOUND");
  if (args.opens_on === undefined || args.opens_on === null) {
    const view = await nestOpensOn(ctx.nestId);
    return { text: `This nest opens on ${LABEL[view]}.`, data: { opens_on: view } };
  }
  const view = parseNestOpensOn(args.opens_on);
  if (!view) return toolError(`opens_on must be one of ${NEST_OPENS_ON.join(", ")}.`, "VALIDATION_FAILED");
  // The PATCH /nests/:id/settings gate.
  if (permission !== "owner" && permission !== "admin" && !(await isLicenseAdminUserId(ctx.userId))) {
    return toolError("Only the nest's owner or an admin can change where it opens.", "UNAUTHORIZED_ACTION");
  }
  await setNestOpensOn(ctx.nestId, view);
  return { text: `Saved. This nest now opens on ${LABEL[view]}.`, data: { opens_on: view } };
}
