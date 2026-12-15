/**
 * `context_nest_setup` (PO-1635, One nest shape story 3): the nest's Setup
 * page as an agent reads it — the template it started from, what fills it,
 * the agents that keep it current, who can read it and how changes are
 * reviewed, and where it opens. The MCP twin of GET /nests/:id/setup: the
 * same service (nests/setup-service.ts), the same answer, the same gates
 * (owner/admin all five sections; editor Sources, Agents and a read-only Who
 * can read it; viewer refused; no access "not found").
 *
 * A read. Each section's changes go through the tool that already makes them:
 * context_recipes (templates), context_distill (sources),
 * context_metacognition_* (agents), the people and instructions tools (who
 * can read it), context_opens_on (where it opens).
 *
 * Community-only: Setup is this edition's page; the engine does not model it.
 * The schema is generated from zod (no inline literal, lint:mcp-schemas).
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { AppError } from "../shared/errors.js";
import { nestSetup, nestSetupText, SETUP_NOT_FOUND } from "../nests/setup-service.js";
import { toolError, type McpToolContext, type ToolResult } from "./tools.js";

export const NEST_SETUP_TOOL = "context_nest_setup";

export const NestSetupInput = z.object({});

export const NEST_SETUP_TOOL_DEFINITION = {
  name: NEST_SETUP_TOOL,
  description:
    "Reads this nest's Setup, the web app's Setup page, in its order: Template (the recipe it started from), Sources (Slack conversations, distills of a site or repo), " +
    "Agents (the agents that keep it current), Who can read it (visibility, people, review) and Where it opens. Owners and admins get all five; " +
    "an editor gets Sources, Agents and a read-only Who can read it; a read-only member is refused. Mirrors GET /nests/:id/setup.",
  inputSchema: mcpInputSchema(NestSetupInput),
};

export async function runNestSetupTool(_args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  try {
    const view = await nestSetup(ctx.nestId, ctx.userId);
    return { text: nestSetupText(view), data: view as unknown as Record<string, unknown> };
  } catch (err) {
    if (err instanceof AppError && err.statusCode === 404) return toolError(SETUP_NOT_FOUND, "DOCUMENT_NOT_FOUND");
    if (err instanceof AppError && err.statusCode === 403) return toolError(err.message, "UNAUTHORIZED_ACTION");
    throw err;
  }
}
