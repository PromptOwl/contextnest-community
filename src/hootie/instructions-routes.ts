/**
 * /hootie/instructions — the organization's and the person's instruction
 * layers (PO-1656), read and written as governed documents
 * (instructions.ts). The nest layer stays where it is: the nest's
 * always-include documents.
 *
 *   GET  /hootie/instructions                       what applies to me: the live organization
 *                                                   layer (an admin also gets its draft) and mine
 *   PUT  /hootie/instructions/organization          admin: save a draft { text, note }
 *   POST /hootie/instructions/organization/publish  admin: { version, text } the draft they read is published, approved by them
 *   PUT  /hootie/instructions/me                    save mine { text } — live at once, mine only
 *   GET  /hootie/instructions/history?layer=organization|me   every version with its text
 *                                                   (the organization's: admins only)
 *
 * Nobody reaches another person's layer here: "me" is always the caller.
 * An API key acts as its person (the same rules as the session), so an agent
 * holding Priya's key reads and proposes what Priya could — the MCP tool
 * `context_hootie_instructions` is this module's twin.
 */
import { ensureSystemNest, systemNestId } from "./system-nest.js";
import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { isServerAdminUserId } from "../shared/access.js";
import { ForbiddenError, ValidationError } from "../shared/errors.js";
import { requestBaseUrl } from "../shared/base-url.js";
import {
  LIMITS,
  ORG_NODE,
  layerHistory,
  parseOrg,
  personNode,
  publishOrg,
  readLayer,
  saveOrgDraft,
  savePerson,
  validateOrg,
  validatePerson,
  type LayerState,
} from "./instructions.js";

export const instructionsRoutes = new Hono<AuthEnv>();

export const ADMIN_ONLY = "Only a server admin can change the organization's instructions.";
export const PUBLISH_NAMES_DRAFT = 'Publish names the draft you read: { version, text } from "read".';

async function caller(c: Context<AuthEnv>) {
  const userId = c.get("userId");
  const [email, admin] = await Promise.all([resolveCallerEmail(userId), isServerAdminUserId(userId)]);
  return { userId, email, admin };
}

/** The organization layer as a reader sees it: the live version only, unless
 *  they may edit it. */
function orgView(state: LayerState, admin: boolean) {
  return {
    node_id: ORG_NODE,
    live: state.live,
    draft: admin ? state.draft : null,
    can_edit: admin,
  };
}

/** A save's optional change note, capped. */
const noteOf = (body: { note?: unknown }) => (typeof body.note === "string" ? body.note.slice(0, 200) : undefined);

/** A person's own layer, as their Account card and Hootie read it. */
const personView = (state: LayerState) => ({ node_id: state.node_id, live: state.live, draft: state.draft });

/** What applies to the caller, for the panel, Settings and the MCP tool. */
export async function instructionsFor(userId: string, admin: boolean) {
  const [org, mine, system] = await Promise.all([readLayer(ORG_NODE), readLayer(personNode(userId)), admin ? systemNestId().catch(() => null) : null]);
  return {
    // The system nest is out of the nest list: admins reach it from here.
    organization: { ...orgView(org, admin), ...(system ? { system_nest: system } : {}) },
    person: personView(mine),
    limits: LIMITS,
    precedence: ["organization", "nest", "person", "skill"],
  };
}

instructionsRoutes.get("/instructions", async (c) => {
  const { userId, admin } = await caller(c);
  // An admin opening Settings → Hootie gets the system nest (created and
  // seeded once), so "Hootie's prompts and tools" is there before anyone saves
  // instructions (PO-1673). A non-admin's read, and the MCP read, never create it.
  if (admin) await ensureSystemNest(userId).catch(() => null);
  return c.json(await instructionsFor(userId, admin));
});

instructionsRoutes.put("/instructions/organization", async (c) => {
  const { userId, email, admin } = await caller(c);
  if (!admin) throw new ForbiddenError(ADMIN_ONLY);
  const body = await c.req.json<{ text?: unknown; note?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  const parts = validateOrg(parseOrg(typeof body.text === "string" ? body.text : ""));
  const state = await saveOrgDraft(userId, email, parts, noteOf(body));
  return c.json({ organization: orgView(state, true) });
});

instructionsRoutes.post("/instructions/organization/publish", async (c) => {
  const { email, admin } = await caller(c);
  if (!admin) throw new ForbiddenError(ADMIN_ONLY);
  const body = await c.req.json<{ version?: unknown; text?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof body.version !== "number" || typeof body.text !== "string") throw new ValidationError(PUBLISH_NAMES_DRAFT);
  const state = await publishOrg(email, requestBaseUrl(c.req.url), { version: body.version, text: body.text });
  return c.json({ organization: orgView(state, true) });
});

instructionsRoutes.get("/instructions/history", async (c) => {
  const { userId, admin } = await caller(c);
  if (c.req.query("layer") !== "organization") return c.json({ versions: await layerHistory(personNode(userId)) });
  if (!admin) throw new ForbiddenError(ADMIN_ONLY);
  return c.json({ versions: await layerHistory(ORG_NODE) });
});

instructionsRoutes.put("/instructions/me", async (c) => {
  const { userId, email } = await caller(c);
  const body = await c.req.json<{ text?: unknown; note?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  const text = validatePerson(body.text);
  const state = await savePerson(userId, email, text, noteOf(body));
  return c.json({ person: personView(state) });
});

