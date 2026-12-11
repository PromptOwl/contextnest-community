/**
 * `context_hootie_instructions` (PO-1656): the MCP twin of /hootie/instructions.
 * One tool, three actions, the same rules as the routes: anyone reads the live
 * organization layer and their own; `save` writes their own (live at once) or,
 * for a server admin, the organization's as a draft; `publish` (admin) makes
 * that draft live. Admins also reach the documents themselves with the usual
 * document tools in the Hootie system nest. Community-only: the engine has no
 * instruction-layer op.
 */
import { z } from "zod";
import { serverAdminAllowed } from "../shared/access.js";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { toolError, type ToolResult } from "./tools.js";
import { parseOrg, publishOrg, saveOrgDraft, savePerson, validateOrg, validatePerson } from "../hootie/instructions.js";
import { instructionsFor } from "../hootie/instructions-routes.js";

export const HOOTIE_INSTRUCTIONS_TOOL = "context_hootie_instructions";

const Input = z.object({
  action: z.string().describe('"read" (default): the layers that apply to you. "save": write `text` to `layer`. "publish" (server admin): the organization\'s draft goes live.'),
  layer: z.string().optional().describe('"me" (default) or "organization" (server admin; saved as a draft for review).'),
  text: z.string().optional().describe('save: the layer\'s full text. For the organization, rules under a "## Required" heading can\'t be overridden by a nest or a person; rules under "## Defaults" can. publish: the draft text you read (from "read"); a draft that changed since is refused.'),
  version: z.number().optional().describe("publish: the draft version you read."),
});

export const HOOTIE_INSTRUCTIONS_TOOL_DEFINITIONS = [
  {
    name: HOOTIE_INSTRUCTIONS_TOOL,
    description:
      "Hootie's instructions for your organization and for you: governed documents with versions. Hootie applies them in the order organization → nest (its always-include documents) → you → skill; the organization's required rules win over every later layer. Read what applies to you, save your own (live at once, changes only your answers), or, as a server admin, save the organization's as a draft and publish it.",
    inputSchema: mcpInputSchema(Input),
  },
];

export async function handleHootieInstructionsTool(args: Record<string, any>, ctx: { userId: string; userEmail: string; nestScope: string | null }): Promise<ToolResult> {
  const admin = !ctx.nestScope && (await serverAdminAllowed(ctx.userId));
  const action = typeof args.action === "string" ? args.action : "read";
  const org = args.layer === "organization";
  try {
    if (action === "read") {
      const data = await instructionsFor(ctx.userId, admin);
      const live = (t: { live: { version: number; text: string } | null }) => (t.live ? `Published v${t.live.version}:\n${t.live.text}` : "(none)");
      const draft = data.organization.draft ? `\n\n## Organization draft v${data.organization.draft.version} (not published)\n${data.organization.draft.text}` : "";
      return { text: `## Organization\n${live(data.organization)}${draft}\n\n## Yours\n${live(data.person)}`, data };
    }
    if (action === "save") {
      if (org) {
        if (!admin) return toolError("Only a server admin can change the organization's instructions.", "UNAUTHORIZED_ACTION");
        const state = await saveOrgDraft(ctx.userId, ctx.userEmail, validateOrg(parseOrg(String(args.text ?? ""))));
        return { text: `Saved as draft v${state.draft?.version}. Publish it to make it live.`, data: state };
      }
      const state = await savePerson(ctx.userId, ctx.userEmail, validatePerson(args.text));
      return { text: `Saved. Published v${state.live?.version}; only your answers change.`, data: state };
    }
    if (action === "publish") {
      if (!admin) return toolError("Only a server admin can publish the organization's instructions.", "UNAUTHORIZED_ACTION");
      if (typeof args.version !== "number" || typeof args.text !== "string") return toolError('Publish names the draft you read: { version, text } from "read".', "VALIDATION_FAILED");
      const state = await publishOrg(ctx.userEmail, undefined, { version: args.version, text: args.text });
      return { text: `Published v${state.live?.version}.`, data: state };
    }
  } catch (e) {
    return toolError(e instanceof Error ? e.message : String(e), "VALIDATION_FAILED");
  }
  return toolError(`Unknown action "${action}": read, save or publish.`, "VALIDATION_FAILED");
}
