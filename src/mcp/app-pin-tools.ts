/**
 * App pins over MCP (PO-1613) — the twins of the app tiles on Home and on a
 * nest's front.
 *
 *   context_app_pins  (read)   no `nest`: the caller's Home apps (GET /me/apps).
 *                              `nest`: that nest's app tiles the caller can see
 *                              (the `app: true` rows of GET /nests/:id/pins).
 *   context_app_pin   (write)  pin or unpin a view that is an app:
 *                              target "home" = a pin for me (scope "user"),
 *                              target "nest" = a pin for everyone (scope
 *                              "nest", curators only) — POST/DELETE /pins.
 *
 * Same store and rules as the REST routes (src/nodes/doc-pins.ts), behind the
 * same document pins switch. Server-level only, beside `nest_pin`.
 * Community-only: the engine has no users or pins, so there is no engine op
 * to consume.
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { config } from "../config.js";
import {
  isAppView,
  listHomeApps,
  listPins,
  pinDocument,
  parseNodeId,
  unpinDocument,
} from "../nodes/doc-pins.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { documentWebUrl } from "../shared/web-links.js";
import type { ToolResult } from "./tools.js";

export const APP_PINS_TOOL = "context_app_pins";
export const APP_PIN_TOOL = "context_app_pin";

/** MCP JSON schemas are generated from these (no inline literal, lint:mcp-schemas). */
export const AppPinsInput = z.object({
  nest: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Omit for your Home apps across every nest. A nest id, name or slug lists that nest's app tiles."),
});

export const AppPinInput = z.object({
  nest: z.string().trim().min(1).describe("Target nest — id, or exact name/slug (case-insensitive)."),
  node: z.string().trim().min(1).describe("Id of the view to pin. It must be an app: a view whose layout has an html block."),
  target: z
    .enum(["home", "nest"])
    .describe('"home" pins it to your own Home (only you see it). "nest" pins it to the nest\'s front for everyone who can read it (nest owner, admin or nest-wide reviewer steward only).'),
  pinned: z.boolean().optional().describe("true (the default) pins; false unpins."),
});

export const APP_PIN_TOOL_DEFINITIONS = [
  {
    name: APP_PINS_TOOL,
    description:
      "List pinned apps (views whose layout has an html block; they open as the app). Without `nest`: the apps pinned to your Home, each with its nest. " +
      "With `nest`: the app tiles on that nest's front plus your own pins there. Only views you can read are listed. Each item has a link that opens it as the app.",
    inputSchema: mcpInputSchema(AppPinsInput),
  },
  {
    name: APP_PIN_TOOL,
    description:
      'Pin a view that is an app as an icon tile: `target: "home"` for your own Home, or `target: "nest"` for the nest\'s front (curators only). ' +
      "Unpin with `pinned: false`. A view without an html block is not an app and is refused. Pins are the same as the web app's.",
    inputSchema: mcpInputSchema(AppPinInput),
  },
];

const failure = (message: string, code: string): ToolResult => ({ text: message, data: { code, message }, isError: true });

const OFF =
  "Pins are an experimental feature that is not enabled on this server. A superadmin can turn them on in Settings (EXPERIMENTAL_DOC_PINS).";

export interface AppPinToolContext {
  userId: string;
  userEmail: string;
  /** A nest-scoped key reaches its own nest only. */
  nestScope: string | null;
  baseUrl: string;
  /** Resolves the `nest` argument to a nest the caller reaches, else null. */
  resolveNest: (ref: string) => Promise<{ id: string; name: string } | null>;
}

const appLink = (baseUrl: string, nestId: string, nodeId: string) => {
  const url = documentWebUrl(baseUrl, nestId, nodeId);
  return url ? `${url}&app=1` : "";
};

export async function appPinsToolResult(args: Record<string, unknown>, ctx: AppPinToolContext): Promise<ToolResult> {
  if (!config.EXPERIMENTAL_DOC_PINS) return failure(OFF, "DISABLED");
  const parsed = AppPinsInput.safeParse(args ?? {});
  if (!parsed.success) return failure("`nest` must be a nest id, name or slug.", "INVALID_INPUT");

  if (!parsed.data.nest) {
    const home = (await listHomeApps(ctx.userId))
      .filter((a) => !ctx.nestScope || a.nest_id === ctx.nestScope)
      .map((a) => ({ ...a, link: appLink(ctx.baseUrl, a.nest_id, a.node_id) }));
    const text = home.length
      ? ["Apps pinned to your Home:", ...home.map((a) => `- ${a.title} (nest: ${a.nest_name}; id: ${a.node_id})${a.link ? ` ${a.link}` : ""}`)].join("\n")
      : "No apps are pinned to your Home.";
    return { text, data: { home } };
  }

  const ref = parsed.data.nest;
  const nest = await ctx.resolveNest(ref);
  if (!nest || (ctx.nestScope && nest.id !== ctx.nestScope)) return failure(`Nest not found: ${ref}`, "NOT_FOUND");
  const pins = await listPins(nest.id, ctx.userId);
  // One tile per view: pinned for everyone wins over my own pin of it.
  const seen = new Set<string>();
  const apps = [...pins.editorial, ...pins.personal]
    .filter((p) => p.app && !seen.has(p.node_id) && seen.add(p.node_id))
    .map((p) => ({
      node_id: p.node_id,
      title: p.title,
      scope: p.scope,
      link: appLink(ctx.baseUrl, nest.id, p.node_id),
    }));
  const text = apps.length
    ? [
        `Apps pinned in "${nest.name}":`,
        ...apps.map((a) => `- ${a.title} (${a.scope === "nest" ? "nest front, for everyone" : "yours"}; id: ${a.node_id})${a.link ? ` ${a.link}` : ""}`),
      ].join("\n")
    : `No apps are pinned in "${nest.name}".`;
  return { text, data: { nest: { id: nest.id, name: nest.name }, apps, can_pin_nest: pins.can_pin_editorial } };
}

export async function appPinToolResult(args: Record<string, unknown>, ctx: AppPinToolContext): Promise<ToolResult> {
  if (!config.EXPERIMENTAL_DOC_PINS) return failure(OFF, "DISABLED");
  const parsed = AppPinInput.safeParse(args ?? {});
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "nest");
    const msg: Record<string, string> = {
      nest: "`nest` is required: a nest id, name or slug.",
      node: "`node` is required: the id of a view that is an app.",
      target: '`target` must be "home" or "nest".',
      pinned: "`pinned` must be true or false.",
    };
    return failure(msg[field] ?? "Invalid input.", "INVALID_INPUT");
  }
  const { nest: ref, target } = parsed.data;
  const pinned = parsed.data.pinned !== false;
  const nest = await ctx.resolveNest(ref);
  // One answer for "no such nest", "can't reach it" and "outside this key".
  if (!nest || (ctx.nestScope && nest.id !== ctx.nestScope)) return failure(`Nest not found: ${ref}`, "NOT_FOUND");

  let nodeId: string;
  try {
    nodeId = parseNodeId(parsed.data.node);
  } catch (err) {
    return failure((err as Error).message, "INVALID_INPUT");
  }
  const scope = target === "nest" ? "nest" : "user";
  try {
    if (pinned) {
      // Unreadable, missing and non-app views get the same answer.
      if (!(await isAppView(nest.id, nodeId, ctx.userId, ctx.userEmail))) {
        return failure(`View not found, or it is not an app (a view with an html block): ${nodeId}`, "NOT_AN_APP");
      }
      const { pin } = await pinDocument({ nestId: nest.id, nodeId, scope, userId: ctx.userId });
      const link = appLink(ctx.baseUrl, nest.id, nodeId);
      return {
        text: `Pinned "${pin.title}" to ${target === "nest" ? `the front of "${nest.name}" for everyone who can read it` : "your Home"}.${link ? ` Open it as the app: ${link}` : ""}`,
        data: { nest: { id: nest.id, name: nest.name }, node_id: nodeId, target, pinned: true, link },
      };
    }
    const removed = await unpinDocument({ nestId: nest.id, nodeId, scope, userId: ctx.userId });
    return {
      text: removed
        ? `Unpinned ${nodeId} from ${target === "nest" ? `the front of "${nest.name}"` : "your Home"}.`
        : `${nodeId} was not pinned there.`,
      data: { nest: { id: nest.id, name: nest.name }, node_id: nodeId, target, pinned: false, removed },
    };
  } catch (err) {
    if (err instanceof ForbiddenError) return failure(err.message, "FORBIDDEN");
    if (err instanceof NotFoundError) return failure(err.message, "NOT_FOUND");
    if (err instanceof ValidationError) return failure(err.message, "INVALID_INPUT");
    throw err;
  }
}
