/**
 * Pins over MCP (PO-1613; every kind since PO-1634) — the twins of the tiles
 * and the Pinned list on Home and on a nest's front.
 *
 *   context_app_pins  (read)   no `nest`: the caller's Home pins (GET /me/apps):
 *                              tiles in `home`, documents in `documents`.
 *                              `nest`: the tiles pinned to that nest's front
 *                              for everyone, and its pinned documents (yours
 *                              too) the caller can see (GET /nests/:id/pins).
 *   context_app_pin   (write)  pin or unpin anything: an app, a view, a table,
 *                              an artifact, a document, or a saved board
 *                              (`board:<board id>`):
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
  DOC_PINS_OFF,
  listHomePins,
  listPins,
  pinDocument,
  parseNodeId,
  unpinDocument,
} from "../nodes/doc-pins.js";
import { boardIdOfPin, boardPinId } from "../nodes/board-pin-id.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { documentWebUrl, nestWebUrl } from "../shared/web-links.js";
import type { ToolResult } from "./tools.js";
import type { PinKind } from "../nodes/doc-pins.js";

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
  node: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Id of what to pin: an app, a view, a table, an artifact or a document. For a saved board use `board` (or `board:<board id>` here)."),
  board: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Id of a saved board to pin instead of a node (see context_boards)."),
  target: z
    .enum(["home", "nest"])
    .describe('"home" pins it to your own Home (only you see it). "nest" pins it to the nest\'s front for everyone who can read it (nest owner, admin or nest-wide reviewer steward only; never a private board).'),
  pinned: z.boolean().optional().describe("true (the default) pins; false unpins."),
});

export const APP_PIN_TOOL_DEFINITIONS = [
  {
    name: APP_PINS_TOOL,
    description:
      "List pins. Apps, views, tables, artifacts (dashboards) and saved boards are tiles; documents are a list. Without `nest`: what is pinned to your Home, each with its nest (tiles in `home`, documents in `documents`). " +
      "With `nest`: the tiles pinned to that nest's front for everyone (your own tiles live on Home), and the documents pinned there, yours too. Only items you can read are listed. Each item has its `kind` and a link that opens it.",
    inputSchema: mcpInputSchema(AppPinsInput),
  },
  {
    name: APP_PIN_TOOL,
    description:
      'Pin anything you can open: an app, a view, a table, an artifact, a document (`node`) or a saved board (`board`). `target: "home"` pins it to your own Home, `target: "nest"` to the nest\'s front for everyone (curators only). ' +
      "Tiles for everything but documents, which show as a list. Unpin with `pinned: false`. Pins are the same as the web app's.",
    inputSchema: mcpInputSchema(AppPinInput),
  },
];

const failure = (message: string, code: string): ToolResult => ({ text: message, data: { code, message }, isError: true });

export interface AppPinToolContext {
  userId: string;
  userEmail: string;
  /** A nest-scoped key reaches its own nest only. */
  nestScope: string | null;
  baseUrl: string;
  /** Resolves the `nest` argument to a nest the caller reaches, else null. */
  resolveNest: (ref: string) => Promise<{ id: string; name: string } | null>;
}

/** Where a pin opens in the web app: an app as the app, a board on the
 *  nest's Board, everything else as itself. */
const pinLink = (baseUrl: string, nestId: string, nodeId: string, kind: PinKind) => {
  if (kind === "board") {
    const nest = nestWebUrl(baseUrl, nestId);
    return nest ? `${nest}/board?board=${encodeURIComponent(boardIdOfPin(nodeId) ?? "")}` : "";
  }
  const url = documentWebUrl(baseUrl, nestId, nodeId);
  return url && kind === "app" ? `${url}&app=1` : url;
};

export async function appPinsToolResult(args: Record<string, unknown>, ctx: AppPinToolContext): Promise<ToolResult> {
  if (!config.EXPERIMENTAL_DOC_PINS) return failure(DOC_PINS_OFF, "DISABLED");
  const parsed = AppPinsInput.safeParse(args ?? {});
  if (!parsed.success) return failure("`nest` must be a nest id, name or slug.", "INVALID_INPUT");

  if (!parsed.data.nest) {
    const all = await listHomePins(ctx.userId, ctx.nestScope);
    const home = all.apps.map((a) => ({ ...a, link: pinLink(ctx.baseUrl, a.nest_id, a.node_id, a.kind) }));
    const documents = all.documents.map((d) => ({ ...d, kind: "document" as const, link: pinLink(ctx.baseUrl, d.nest_id, d.node_id, "document") }));
    const line = (x: { title: string; nest_name: string; node_id: string; kind: string; link: string }) =>
      `- ${x.title} (${x.kind}; nest: ${x.nest_name}; id: ${x.node_id})${x.link ? ` ${x.link}` : ""}`;
    const text =
      home.length || documents.length
        ? [
            ...(home.length ? ["Pinned to your Home (tiles):", ...home.map(line)] : []),
            ...(documents.length ? ["Pinned documents on your Home:", ...documents.map(line)] : []),
          ].join("\n")
        : "Nothing is pinned to your Home.";
    return { text, data: { home, documents } };
  }

  const ref = parsed.data.nest;
  const nest = await ctx.resolveNest(ref);
  if (!nest || (ctx.nestScope && nest.id !== ctx.nestScope)) return failure(`Nest not found: ${ref}`, "NOT_FOUND");
  const pins = await listPins(nest.id, ctx.userId);
  // One entry per item: pinned for everyone wins over my own pin of it. The
  // nest front's tiles are pins for everyone only; my own tiles live on Home.
  const seen = new Set<string>();
  const items = [...pins.editorial, ...pins.personal]
    .filter((p) => !seen.has(p.node_id) && seen.add(p.node_id))
    .map((p) => ({
      node_id: p.node_id,
      title: p.title,
      kind: p.kind,
      scope: p.scope,
      link: pinLink(ctx.baseUrl, nest.id, p.node_id, p.kind),
    }));
  const apps = items.filter((i) => i.kind !== "document" && i.scope === "nest");
  const documents = items.filter((i) => i.kind === "document");
  const line = (a: (typeof items)[number]) =>
    `- ${a.title} (${a.kind}; ${a.scope === "nest" ? "nest front, for everyone" : "yours"}; id: ${a.node_id})${a.link ? ` ${a.link}` : ""}`;
  const text = apps.length || documents.length
    ? [
        ...(apps.length ? [`Tiles pinned in "${nest.name}":`, ...apps.map(line)] : []),
        ...(documents.length ? [`Documents pinned in "${nest.name}":`, ...documents.map(line)] : []),
      ].join("\n")
    : `Nothing is pinned in "${nest.name}".`;
  return { text, data: { nest: { id: nest.id, name: nest.name }, apps, documents, can_pin_nest: pins.can_pin_editorial } };
}

export async function appPinToolResult(args: Record<string, unknown>, ctx: AppPinToolContext): Promise<ToolResult> {
  if (!config.EXPERIMENTAL_DOC_PINS) return failure(DOC_PINS_OFF, "DISABLED");
  const parsed = AppPinInput.safeParse(args ?? {});
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "nest");
    const msg: Record<string, string> = {
      nest: "`nest` is required: a nest id, name or slug.",
      node: "`node` must be the id of what to pin.",
      board: "`board` must be a board id.",
      target: '`target` must be "home" or "nest".',
      pinned: "`pinned` must be true or false.",
    };
    return failure(msg[field] ?? "Invalid input.", "INVALID_INPUT");
  }
  const { nest: ref, target } = parsed.data;
  const pinned = parsed.data.pinned !== false;
  const raw = parsed.data.board ? boardPinId(parsed.data.board) : parsed.data.node;
  if (!raw) return failure("Give `node` (an item id) or `board` (a board id).", "INVALID_INPUT");
  const nest = await ctx.resolveNest(ref);
  // One answer for "no such nest", "can't reach it" and "outside this key".
  if (!nest || (ctx.nestScope && nest.id !== ctx.nestScope)) return failure(`Nest not found: ${ref}`, "NOT_FOUND");

  let nodeId: string;
  try {
    nodeId = parseNodeId(raw);
  } catch (err) {
    return failure((err as Error).message, "INVALID_INPUT");
  }
  const scope = target === "nest" ? "nest" : "user";
  const where = target === "nest" ? `the front of "${nest.name}"` : "your Home";
  try {
    if (pinned) {
      const { pin } = await pinDocument({ nestId: nest.id, nodeId, scope, userId: ctx.userId });
      const link = pinLink(ctx.baseUrl, nest.id, nodeId, pin.kind);
      return {
        text: `Pinned "${pin.title}" (${pin.kind}) to ${target === "nest" ? `${where} for everyone who can read it` : where}${pin.tile ? " as a tile" : ", under Pinned"}.${link ? ` Open it: ${link}` : ""}`,
        data: { nest: { id: nest.id, name: nest.name }, node_id: nodeId, kind: pin.kind, tile: pin.tile, target, pinned: true, link },
      };
    }
    const removed = await unpinDocument({ nestId: nest.id, nodeId, scope, userId: ctx.userId });
    return {
      text: removed ? `Unpinned ${nodeId} from ${where}.` : `${nodeId} was not pinned there.`,
      data: { nest: { id: nest.id, name: nest.name }, node_id: nodeId, target, pinned: false, removed },
    };
  } catch (err) {
    if (err instanceof ForbiddenError) return failure(err.message, "FORBIDDEN");
    if (err instanceof NotFoundError) return failure(err.message, "NOT_FOUND");
    if (err instanceof ValidationError) return failure(err.message, "INVALID_INPUT");
    throw err;
  }
}
