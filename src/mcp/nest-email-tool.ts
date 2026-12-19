/**
 * `context_nest_email` (Email a nest, rollup 1): a person's own switch for
 * emails about this nest. The MCP twin of GET/PUT /nests/:id/email/me
 * `{ subscribed }`: omit `subscribed` to read it, pass it to set it (yourself
 * only). Rollup 2 adds `email_replies` (owner/admin) on the same tool.
 *
 * Community-only: nest emails and their opt-outs are this edition's tables,
 * which the engine does not model. The schema is generated from zod (no inline
 * literal, lint:mcp-schemas).
 *
 * In MCP_READ_TOOLS so a read-only key can read the switch; setting it is a
 * write and is refused here for a read-only key.
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { isOptedOut, setOptOut } from "../email-nest/share.js";
import { READ_ONLY_KEY_REFUSAL } from "./channel-tools.js";
import { mayManageNestEmail, NEST_EMAIL_NOT_MEMBER } from "../email-nest/member.js";
import { toolError, type McpToolContext, type ToolResult } from "./tools.js";

export const NEST_EMAIL_TOOL = "context_nest_email";

export const NestEmailInput = z.object({
  subscribed: z
    .boolean()
    .optional()
    .describe("Set whether you get emails about this nest (yourself only). Omit to read it."),
});

export const NEST_EMAIL_TOOL_DEFINITION = {
  name: NEST_EMAIL_TOOL,
  description:
    "Reads or sets whether you get emails about this nest (being added to it, and what is for you there). " +
    "Omit `subscribed` to read it; pass it to set it for yourself (needs a read-write credential). Mirrors GET/PUT /nests/:id/email/me.",
  inputSchema: mcpInputSchema(NestEmailInput),
};

/** What a read-only key is offered: the read, with read-only hints (AC-AX-06). */
export const NEST_EMAIL_READ_KEY_VIEWS: Record<
  string,
  {
    description: string;
    schema: { type: "object"; properties: Record<string, unknown> };
    annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  }
> = {
  [NEST_EMAIL_TOOL]: {
    description: "Reads whether you get emails about this nest (this key is read-only: it cannot change it).",
    // `subscribed` stays declared so a set is refused in words, not silently dropped.
    schema: { type: "object" as const, properties: { subscribed: { type: "boolean", description: "Setting it needs a read-write key; this key reads only." } } },
    annotations: { title: "Read nest email switch", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
};

export async function runNestEmailTool(args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  // Only a person added to the nest manages its emails (§11, §21 A4): not a
  // public or org-visible reader, not a server admin through the override.
  if (!(await mayManageNestEmail(ctx.nestId, ctx.userId))) return toolError(NEST_EMAIL_NOT_MEMBER, "UNAUTHORIZED_ACTION");
  if (args.subscribed === undefined || args.subscribed === null) {
    const subscribed = !(await isOptedOut(ctx.nestId, ctx.userId));
    return { text: subscribed ? "You get emails about this nest." : "You don't get emails about this nest.", data: { subscribed } };
  }
  if (typeof args.subscribed !== "boolean") return toolError("subscribed must be true or false.", "VALIDATION_FAILED");
  if (ctx.capability === "read") return toolError(READ_ONLY_KEY_REFUSAL, "UNAUTHORIZED_ACTION");
  await setOptOut(ctx.nestId, ctx.userId, !args.subscribed);
  return {
    text: args.subscribed ? "Saved. You'll get emails about this nest." : "Saved. You won't get emails about this nest any more.",
    data: { subscribed: args.subscribed },
  };
}
