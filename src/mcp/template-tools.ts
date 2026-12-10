/**
 * Nest templates over MCP (epic: nest templates managed in the product), at
 * parity with /templates/*:
 *
 *   context_template_save            write  save a nest as a template into a library,
 *                                           as drafts for review (POST /templates/save)
 *   context_template_libraries       read   every library and template, server admins (GET /templates/libraries)
 *   context_template_library_add     write  add a library nest (POST /templates/libraries)
 *   context_template_library_remove  write  stop using a library nest (DELETE /templates/libraries/:nestId)
 *   context_template_retire          write  retire / bring back a template, as a draft for review (POST /templates/retire)
 *
 * Server-level /mcp: a template names its source nest and its library, so it
 * is not bound to one nest's endpoint. Each tool calls the same service
 * function as its REST route. Schemas are generated from the zod objects the
 * routes share (src/nests/template-schema.ts): no inline schema literal.
 */
import { AppError } from "../shared/errors.js";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { toolError, type ToolResult } from "./tools.js";
import { TemplateLibrariesInput, TemplateLibraryInput, TemplateRetireInput, TemplateSaveInput } from "../nests/template-schema.js";
import { addTemplateLibrary, listTemplatesForAdmin, removeTemplateLibrary, setTemplateRetired, templateAdminText } from "../nests/template-admin-service.js";
import { saveNestAsTemplate, saveTemplateText } from "../nests/template-service.js";

export const TEMPLATE_SAVE_TOOL = "context_template_save";
export const TEMPLATE_LIBRARIES_TOOL = "context_template_libraries";
export const TEMPLATE_LIBRARY_ADD_TOOL = "context_template_library_add";
export const TEMPLATE_LIBRARY_REMOVE_TOOL = "context_template_library_remove";
export const TEMPLATE_RETIRE_TOOL = "context_template_retire";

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
  {
    name: TEMPLATE_LIBRARIES_TOOL,
    description:
      "List every nest template on this server for a server admin (the GET /templates/libraries twin): Built-in, then each library nest with its templates — id, title, version, status (published, draft, retired, marketplace, invalid), open reviews, and what each gives a new nest. The marketplace is reserved and not served yet.",
    inputSchema: mcpInputSchema(TemplateLibrariesInput),
  },
  {
    name: TEMPLATE_LIBRARY_ADD_TOOL,
    description: "Add a template library nest (server admin; the POST /templates/libraries twin). The nest must have review turned on: only its approved text is ever offered.",
    inputSchema: mcpInputSchema(TemplateLibraryInput),
  },
  {
    name: TEMPLATE_LIBRARY_REMOVE_TOOL,
    description: "Stop using a template library nest (server admin; the DELETE /templates/libraries/:nestId twin). Its templates leave the New nest picker; its documents and every nest made from them are untouched.",
    inputSchema: mcpInputSchema(TemplateLibraryInput),
  },
  {
    name: TEMPLATE_RETIRE_TOOL,
    description:
      "Retire a library template, or bring it back with retired: false (server admin with write on the library; the POST /templates/retire twin). Writes `retired: true` into its manifest as a draft submitted for review; approving it in the library takes the template off the New nest picker. Nests already made from it keep everything.",
    inputSchema: mcpInputSchema(TemplateRetireInput),
  },
];

export const TEMPLATE_TOOL_NAMES = new Set(TEMPLATE_TOOL_DEFINITIONS.map((t) => t.name));
/** Callable with only `nests:read`. */
export const TEMPLATE_READ_TOOL_NAMES = [TEMPLATE_LIBRARIES_TOOL];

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
    if (name === TEMPLATE_LIBRARIES_TOOL) {
      if (ctx.nestScope) return toolError("Templates are managed with a credential that isn't scoped to one nest.", "UNAUTHORIZED_ACTION");
      const v = await listTemplatesForAdmin(ctx.userId);
      return { text: templateAdminText(v), data: v };
    }
    if (name === TEMPLATE_LIBRARY_ADD_TOOL || name === TEMPLATE_LIBRARY_REMOVE_TOOL || name === TEMPLATE_RETIRE_TOOL) {
      if (ctx.nestScope || !ctx.contributorCredential) return toolError("Templates are managed with your own full credential, not a nest-scoped, read-only or system key.", "UNAUTHORIZED_ACTION");
      if (name === TEMPLATE_RETIRE_TOOL) {
        const parsed = TemplateRetireInput.safeParse(args);
        if (!parsed.success) return toolError(parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; "), "VALIDATION_FAILED");
        const r = await setTemplateRetired({ libraryNestId: parsed.data.library_nest_id, templateId: parsed.data.template_id, retired: parsed.data.retired !== false, actorUserId: ctx.userId });
        const what = r.retired ? "Retiring" : "Bringing back";
        return { text: r.status === "unchanged" ? `The template ${r.template_id} is already ${r.retired ? "retired" : "offered"}.` : `${what} ${r.template_id}: the manifest change is a draft in the library's review queue; approve it to take effect.`, data: r };
      }
      const parsed = TemplateLibraryInput.safeParse(args);
      if (!parsed.success) return toolError(parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; "), "VALIDATION_FAILED");
      const list = name === TEMPLATE_LIBRARY_ADD_TOOL ? await addTemplateLibrary(parsed.data.nest_id, ctx.userId) : await removeTemplateLibrary(parsed.data.nest_id, ctx.userId);
      return { text: `Template libraries: ${list.length ? list.join(", ") : "none"}.`, data: { seed_library_nests: list } };
    }
    return toolError(`Unknown template tool "${name}".`, "VALIDATION_FAILED");
  } catch (err) {
    if (err instanceof AppError) return toolError(err.message, err.statusCode === 403 ? "UNAUTHORIZED_ACTION" : err.statusCode === 404 ? "DOCUMENT_NOT_FOUND" : "VALIDATION_FAILED");
    throw err;
  }
}
