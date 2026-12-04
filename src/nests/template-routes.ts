/**
 * /templates — nest templates managed in the product (epic: nest templates).
 *
 *   POST   /templates/save                save a nest as a template into a library (PO-1619)
 *   GET    /templates/libraries           every library and template, for server admins (PO-1620)
 *   POST   /templates/libraries           add a library nest {nest_id}
 *   DELETE /templates/libraries/:nestId   stop using a library nest
 *   POST   /templates/retire              retire a template (or bring it back), as a draft for review
 *
 * Global like /recipes: a template is not inside the nest that calls it. A
 * nest-scoped key never reaches a template write; writes need the person's
 * own full credential. The MCP twins (src/mcp/template-tools.ts) call the
 * same service functions.
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { AppError, ForbiddenError, ValidationError } from "../shared/errors.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import { config } from "../config.js";
import { saveNestAsTemplate } from "./template-service.js";
import { TemplateLibraryInput, TemplateRetireInput, TemplateSaveInput } from "./template-schema.js";
import { addTemplateLibrary, listTemplatesForAdmin, removeTemplateLibrary, setTemplateRetired } from "./template-admin-service.js";
import type { z } from "zod";

export const templateRoutes = new Hono<AuthEnv>();

/** A person's own full credential; open mode (one local operator, no auth) counts as one. */
const personCredential = (c: any): boolean => config.AUTH_MODE === "open" || credentialMayContribute(c);

const PERSON_ONLY = "Templates are saved with your own full credential (a session or an unscoped read-write key), not a nest-scoped, read-only or system key.";

templateRoutes.post("/save", async (c) => {
  try {
    if (c.get("nestScope") || !personCredential(c)) throw new ForbiddenError(PERSON_ONLY);
    const parsed = TemplateSaveInput.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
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
      actorUserId: c.get("userId"),
    });
    return c.json(out);
  } catch (err) {
    if (err instanceof AppError) return c.json({ error: err.message }, err.statusCode as any);
    throw err;
  }
});

function fail(c: any, err: unknown) {
  if (err instanceof AppError) return c.json({ error: err.message }, err.statusCode as any);
  throw err;
}
async function parse<T extends z.ZodType>(c: any, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return parsed.data;
}
const ADMIN_CREDENTIAL = "Templates are managed with your own full credential (a session or an unscoped read-write key).";
function assertAdminCredential(c: any, write: boolean) {
  if (c.get("nestScope") || (write && !personCredential(c))) throw new ForbiddenError(ADMIN_CREDENTIAL);
}

templateRoutes.get("/libraries", async (c) => {
  try {
    assertAdminCredential(c, false);
    return c.json(await listTemplatesForAdmin(c.get("userId")));
  } catch (err) {
    return fail(c, err);
  }
});

templateRoutes.post("/libraries", async (c) => {
  try {
    assertAdminCredential(c, true);
    const b = await parse(c, TemplateLibraryInput);
    return c.json({ seed_library_nests: await addTemplateLibrary(b.nest_id, c.get("userId")) });
  } catch (err) {
    return fail(c, err);
  }
});

templateRoutes.delete("/libraries/:nestId", async (c) => {
  try {
    assertAdminCredential(c, true);
    return c.json({ seed_library_nests: await removeTemplateLibrary(c.req.param("nestId"), c.get("userId")) });
  } catch (err) {
    return fail(c, err);
  }
});

templateRoutes.post("/retire", async (c) => {
  try {
    assertAdminCredential(c, true);
    const b = await parse(c, TemplateRetireInput);
    return c.json(await setTemplateRetired({ libraryNestId: b.library_nest_id, templateId: b.template_id, retired: b.retired !== false, actorUserId: c.get("userId") }));
  } catch (err) {
    return fail(c, err);
  }
});
