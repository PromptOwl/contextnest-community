/**
 * `context_convert` (PO-1854): the document page's "Make N tasks" and "Make
 * document", for an agent. The same service as the page
 * (nodes/convert.ts): the same create path as the Board's "+ Add task", one
 * write to the source document, the same refusals.
 *
 * Community-only: the engine has no operation that rewrites a selection into
 * linked nodes. The schema is generated from zod (no inline literal,
 * lint:mcp-schemas).
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { AppError } from "../shared/errors.js";
import { HeldConvert, convertSelection, editableSource } from "../nodes/convert.js";
import type { McpToolContext, ToolResult } from "./tools.js";

export const CONVERT_TOOL = "context_convert";

export const ConvertInput = z.object({
  id: z.string().optional().describe("The source document's id (or give title)."),
  title: z.string().optional().describe("The source document's title, when no id is given."),
  lines: z
    .array(z.string())
    .optional()
    .describe("to: task. The selected lines as they stand in the document, e.g. \"- [ ] Book the venue\". Bullet lines, empty lines and lines already linked are skipped."),
  heading: z.string().optional().describe("to: document. The heading whose section becomes the new document."),
  to: z.enum(["task", "document"]).describe("task: each checklist line becomes a task. document: the heading and its section become a document."),
});

export const CONVERT_TOOL_DEFINITION = {
  name: CONVERT_TOOL,
  description:
    "Makes tasks or a document from part of a document, like the document page's Make N tasks / Make document. " +
    "to: task turns each selected checklist line into a task (unassigned, the nest's default stage, the document's folder) and the line into a link to it. " +
    "to: document turns a heading and its section into a document and the section into one link line. One write to the source; if anything fails nothing is made.",
  inputSchema: mcpInputSchema(ConvertInput),
};

function toolError(text: string, code: "DOCUMENT_NOT_FOUND" | "UNAUTHORIZED_ACTION" | "VALIDATION_FAILED" | "PENDING_CONFIRMATION"): ToolResult {
  return { text, isError: true, data: { code, message: text } };
}

/** Runs for the source document tools.ts resolved from `id` or `title`. */
export async function runConvertTool(
  doc: { id: string; frontmatter: { title: string } },
  args: Record<string, any>,
  ctx: McpToolContext,
): Promise<ToolResult> {
  try {
    const r = await convertSelection(
      ctx.nestId,
      doc.id,
      { to: args.to === "document" ? "document" : "task", lines: args.lines, heading: args.heading },
      {
        userId: ctx.userId,
        userEmail: ctx.userEmail,
        capability: ctx.capability,
        client: ctx.client,
        // MCP is an agent surface whatever it authenticated with, as for context_create.
        agent: { keyId: ctx.apiKeyId ?? null, keyLabel: ctx.apiKeyLabel ?? null },
      },
    );
    const what = args.to === "document" ? "document" : r.made.length === 1 ? "task" : "tasks";
    return {
      text:
        `Made ${r.made.length} ${what} in ${doc.frontmatter.title} (now version ${r.version}):\n` +
        r.made.map((m) => `- ${m.title} (${m.id})`).join("\n"),
      data: { id: doc.id, version: r.version, made: r.made.map(({ id, title }) => ({ id, title })) },
    };
  } catch (err) {
    if (err instanceof HeldConvert) {
      return toolError(
        `This nest holds agent writes for review. Making these from ${doc.frontmatter.title} is queued as ${err.pending.id} until a reviewer confirms it in ${err.pending.nest_name}; nothing exists yet, so do not reference it.`,
        "PENDING_CONFIRMATION",
      );
    }
    if (err instanceof AppError && err.statusCode === 404) return toolError(err.message, "DOCUMENT_NOT_FOUND");
    if (err instanceof AppError && err.statusCode === 403) return toolError(err.message, "UNAUTHORIZED_ACTION");
    if (err instanceof AppError && (err.statusCode === 409 || err.statusCode === 400 || err.statusCode === 422)) {
      return toolError(err.message, "VALIDATION_FAILED");
    }
    throw err;
  }
}

/** A read-only key's refusal, named for the document it can't change. */
export async function convertReadKeyRefusal(
  nestId: string,
  caller: { userId: string; userEmail: string },
  args: Record<string, any>,
): Promise<string | null> {
  if (typeof args?.id !== "string") return null;
  try {
    await editableSource(nestId, args.id, { ...caller, capability: "read" });
  } catch (err) {
    if (err instanceof AppError && err.statusCode === 403) return err.message;
  }
  return null;
}
