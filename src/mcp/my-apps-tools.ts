/**
 * The person's app bar over MCP (ticket "Per-person app bar", EX-6), at parity
 * with GET/PUT /me/apps-bar:
 *
 *   context_my_apps      read   the caller's bar: app ids in order, or null
 *                               when they never set one (the apps' defaults)
 *   context_my_apps_set  write  replace the caller's bar with an ordered list
 *                               (null resets it to the defaults)
 *
 * Server-level /mcp only. Always the caller's own bar: there is no argument
 * that names another person. A credential limited to one nest is refused, as
 * on REST (the bar is the person's, across nests). Community-only: the engine
 * has no users or app bars, so the schemas are zod here (mcpInputSchema), not
 * an engine descriptor.
 */
import { AppsBarReadInput, AppsBarSetInput, getAppsBar, parseAppsBar, setAppsBar, type AppsBar } from "../me/apps-bar.js";
import { AppError } from "../shared/errors.js";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { toolError, type ToolResult } from "./tools.js";

export const MY_APPS_TOOL = "context_my_apps";
export const MY_APPS_SET_TOOL = "context_my_apps_set";

export const MY_APPS_TOOL_DEFINITIONS = [
  {
    name: MY_APPS_TOOL,
    description:
      "Reads your app bar: the hosted apps you pinned (Tracker, Proto, Canvas…), as app ids in the order they show, the same on every device. `apps` is null when you never set a bar, so the apps show their default set; [] is an empty bar. Same as GET /me/apps-bar.",
    inputSchema: mcpInputSchema(AppsBarReadInput),
  },
  {
    name: MY_APPS_SET_TOOL,
    description:
      "Replaces your app bar with `apps`, the whole ordered list of app ids (left to right). To pin, send the list with the id added; to unpin, without it; to reorder, in the new order. At most 50 ids, each lowercase letters, digits, - and _ (64 characters at most), no repeats. Ids the server doesn't know are kept. `apps: null` resets to the apps' defaults. Same as PUT /me/apps-bar.",
    inputSchema: mcpInputSchema(AppsBarSetInput),
  },
];

export const MY_APPS_TOOL_NAMES = new Set(MY_APPS_TOOL_DEFINITIONS.map((t) => t.name));
export const MY_APPS_READ_TOOL_NAMES = [MY_APPS_TOOL];

export const NEST_SCOPED_BAR_REFUSAL = "This credential is limited to one nest. Your app bar is yours across every nest: use a key or connection that isn't limited to one nest.";

const describe = (bar: AppsBar) =>
  bar.apps === null
    ? "Your app bar was never set, so the apps show their default set."
    : bar.apps.length
      ? `Your app bar, in order: ${bar.apps.join(", ")}.`
      : "Your app bar is empty.";

export async function handleMyAppsTool(
  name: string,
  args: Record<string, unknown>,
  ctx: { userId: string; nestScope: string | null },
): Promise<{ result: ToolResult; status: 200 | 400 | 403 }> {
  if (ctx.nestScope) return { result: toolError(NEST_SCOPED_BAR_REFUSAL, "UNAUTHORIZED_ACTION"), status: 403 };
  if (name === MY_APPS_TOOL) {
    const bar = await getAppsBar(ctx.userId);
    return { result: { text: describe(bar), data: bar }, status: 200 };
  }
  let apps: string[] | null;
  try {
    apps = parseAppsBar(args ?? {});
  } catch (e) {
    if (e instanceof AppError) return { result: toolError(e.message, "VALIDATION_FAILED"), status: 400 };
    throw e;
  }
  const bar = await setAppsBar(ctx.userId, apps);
  return { result: { text: `Saved. ${describe(bar)}`, data: bar }, status: 200 };
}
