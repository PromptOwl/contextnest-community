/**
 * Nest templates over MCP (epic: nest templates managed in the product), at
 * parity with /templates/*:
 *
 *   context_template_save   write  save a nest as a template into a library,
 *                                  as drafts for review (POST /templates/save)
 *
 * Server-level /mcp: a template names its source nest and its library, so it
 * is not bound to one nest's endpoint. Each tool calls the same service
 * function as its REST route. Schemas are generated from the zod objects the
 * routes share (src/nests/template-schema.ts): no inline schema literal.
 */
import { AppError } from "../shared/errors.js";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { toolError, type ToolResult } from "./tools.js";
import { TemplateSaveInput } from "../nests/template-schema.js";
import { saveNestAsTemplate, saveTemplateText } from "../nests/template-service.js";

export const TEMPLATE_SAVE_TOOL = "context_template_save";

export const TEMPLATE_TOOL_DEFINITIONS = [
  {
    name: TEMPLATE_SAVE_TOOL,
    description:
      "Save a nest as a template (the POST /templates/save twin). Snapshots the nest, read with your own access: folders, documents, CONTEXT.md, glossary definitions, stage boards, public channel names and purposes, " +
      "tables (header only unless include_rows), views (dashboards and apps, rewired to the template) and HTML artifacts. A governed nest gives its approved text only. " +
      "Never carried: people, access, chat, tasks, agents, documents tagged #private, anything that looks like a secret — each is listed in left_out with its reason. " +
      "Writes seeds/<template_id>/ into the library nest as DRAFTS submitted for review; approving them there publishes the template. dry_run: true previews and writes nothing. " +
      "Owner/admin of the nest (or a server admin), with write access to the library, on your own full credential.",
    inputSchema: mcpInputSchema(TemplateSaveInput),
  },
];

export const TEMPLATE_TOOL_NAMES = new Set(TEMPLATE_TOOL_DEFINITIONS.map((t) => t.name));

export async function handleTemplateTool(
  name: string,
  args: Record<string, unknown>,
  ctx: { userId: string; nestScope: string | null; contributorCredential: boolean },
): Promise<ToolResult> {
  try {
    if (name === TEMPLATE_SAVE_TOOL) {
      if (ctx.nestScope || !ctx.contributorCredential) return toolError("Templates are saved with your own full credential, not a nest-scoped, read-only or system key.", "UNAUTHORIZED_ACTION");
      const parsed = TemplateSaveInput.safeParse(args);
      if (!parsed.success) return toolError(parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; "), "VALIDATION_FAILED");
      const b = parsed.data;
      const out = await saveNestAsTemplate({
        nestId: b.nest_id,
        libraryNestId: b.library_nest_id,
        templateId: b.template_id,
        title: b.title,
        description: b.description ?? null,
        recipeName: b.recipe_name ?? null,
        recipePurpose: b.recipe_purpose ?? null,
        includeRows: b.include_rows === true,
        exclude: b.exclude ?? [],
        dryRun: b.dry_run === true,
        actorUserId: ctx.userId,
      });
      return { text: saveTemplateText(out), data: out };
    }
    return toolError(`Unknown template tool "${name}".`, "VALIDATION_FAILED");
  } catch (err) {
    if (err instanceof AppError) return toolError(err.message, err.statusCode === 403 ? "UNAUTHORIZED_ACTION" : err.statusCode === 404 ? "DOCUMENT_NOT_FOUND" : "VALIDATION_FAILED");
    throw err;
  }
}
