/**
 * Templates (PO-1619, PO-1620): the shared input schemas. The REST routes
 * (src/nests/template-routes.ts) validate with them and the server-level MCP
 * twins (src/mcp/template-tools.ts) generate their JSON schema from them — no
 * inline schema literal (lint:mcp-schemas).
 */
import { z } from "zod";

const id = (what: string) => z.string().min(1).max(200).describe(what);

export const TemplateSaveInput = z.object({
  nest_id: id("The nest to save as a template. You must own or administer it (a server admin administers every nest but a private one)."),
  library_nest_id: id("The template library nest to save into (a listed library with review on, where you have write access)."),
  template_id: z.string().min(1).max(63).describe("The template's id: a lowercase slug. Saving the same id again makes its next version."),
  title: z.string().min(1).max(120).describe("The template's title."),
  description: z.string().max(600).optional().describe("One or two sentences on what the template is for."),
  recipe_name: z.string().max(60).optional().describe("The name on the New nest picker card (default: the title)."),
  recipe_purpose: z.string().max(200).optional().describe("The line under the name on the picker card (default: the description)."),
  include_rows: z.boolean().optional().describe("Carry tables' rows too, not only their header (default false)."),
  exclude: z.array(z.string().max(300)).max(200).optional().describe("Node ids or folder paths (relative to nodes/) to leave out."),
  dry_run: z.boolean().optional().describe("Return the manifest, the items and what is left out, and write nothing."),
});
export type TemplateSaveBody = z.infer<typeof TemplateSaveInput>;

/** PO-1620: the admin list takes no input. */
export const TemplateLibrariesInput = z.object({});

export const TemplateLibraryInput = z.object({
  nest_id: id("The library nest (it must have review turned on)."),
});

export const TemplateRetireInput = z.object({
  library_nest_id: id("The template library nest that holds the template."),
  template_id: z.string().min(1).max(63).describe("The template's id (its folder under seeds/)."),
  retired: z.boolean().optional().describe("true (default) retires it: no longer offered for new nests. false brings it back."),
});
