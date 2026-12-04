/**
 * /templates — nest templates managed in the product (epic: nest templates).
 *
 *   POST /templates/save   save a nest as a template into a library (PO-1619)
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
import { saveNestAsTemplate } from "./template-service.js";
import { TemplateSaveInput } from "./template-schema.js";

export const templateRoutes = new Hono<AuthEnv>();

const PERSON_ONLY = "Templates are saved with your own full credential (a session or an unscoped read-write key), not a nest-scoped, read-only or system key.";

templateRoutes.post("/save", async (c) => {
  try {
    if (c.get("nestScope") || !credentialMayContribute(c)) throw new ForbiddenError(PERSON_ONLY);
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
