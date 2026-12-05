/**
 * App pins (PO-1613): a pinned view that is an app (its layout has an html
 * block) shows as an icon tile on Home and the nest's front, and opens as the
 * app, full screen. Pure rules, kept out of the components so they are tested
 * without mounting React.
 */
import type { DocPin, DocPins, PinKind } from "./api";
import { nestPath } from "./nest-url";
import { nestRole } from "./dashboard-scope";

/** The view in its nest, opened as the app, full screen (PO-1585's `app=1`). */
export function appHref(nestId: string, nodeId: string): string {
  return `${nestPath(nestId)}?doc=${encodeURIComponent(nodeId)}&app=1`;
}

// ─── Pin anything you open (PO-1634) ──────────────────────────────────────
// Apps, views, tables, artifacts (the product's dashboards and decks) and
// saved boards pin as tiles; every other document pins as a list row.

/** A saved board pins as `board:<board id>` (the server's node_pins row). */
export const BOARD_PIN_PREFIX = "board:";
export const boardPinId = (boardId: string) => `${BOARD_PIN_PREFIX}${boardId}`;
export function boardIdOfPin(nodeId: string): string | null {
  return nodeId.startsWith(BOARD_PIN_PREFIX) && nodeId.length > BOARD_PIN_PREFIX.length ? nodeId.slice(BOARD_PIN_PREFIX.length) : null;
}

/** What a pin is. An older server sends only `app`. */
export function pinKind(p: { kind?: PinKind; app?: boolean }): PinKind {
  return p.kind ?? (p.app === true ? "app" : "document");
}
export const isTilePin = (p: { kind?: PinKind; app?: boolean }) => pinKind(p) !== "document";

/** The words under a tile in a nest: what it is. */
export const TILE_KIND_LABEL: Record<Exclude<PinKind, "document">, string> = {
  app: "App",
  view: "View",
  table: "Table",
  artifact: "Artifact",
  board: "Board",
};

/** Where a pin opens: an app as the app, a board on the nest's Board with it
 *  selected, everything else as itself. */
export function pinHref(nestId: string, nodeId: string, kind: PinKind): string {
  if (kind === "app") return appHref(nestId, nodeId);
  const board = kind === "board" ? boardIdOfPin(nodeId) : null;
  if (board) return `${nestPath(nestId, "board")}?board=${encodeURIComponent(board)}`;
  return `${nestPath(nestId)}?doc=${encodeURIComponent(nodeId)}`;
}

/**
 * Tiles (pinned for everyone first, in the steward's order, then my own; one
 * tile per item). Documents stay rows in Pinned.
 */
export function splitAppPins(pins: DocPins): { apps: DocPin[]; rest: DocPins } {
  const seen = new Set<string>();
  const apps = [...pins.editorial, ...pins.personal].filter((p) => {
    if (!isTilePin(p) || seen.has(p.node_id)) return false;
    seen.add(p.node_id);
    return true;
  });
  return {
    apps,
    rest: {
      ...pins,
      editorial: pins.editorial.filter((p) => !isTilePin(p)),
      personal: pins.personal.filter((p) => !isTilePin(p)),
    },
  };
}

/** A document-list row's Pin control (PO-1634): views, tables and artifacts
 *  pin as tiles, so their menu says where the tile goes. */
export function pinTileProps(type: string | null | undefined): { isApp?: boolean; label?: string } {
  if (type === "view" || type === "table" || type === "artifact") return { isApp: true, label: `this ${type}` };
  return {};
}

/** The pin menu's words: a tile says where it goes. */
export function pinMenuLabels(isApp: boolean): { everyone: string; me: string } {
  return isApp
    ? { everyone: "Pin to nest front", me: "Pin to my Home" }
    : { everyone: "Pin for everyone", me: "Pin for me" };
}

// ─── The empty Apps row (PO-1615) ─────────────────────────────────────────
// When a person has no apps, the nest front's Apps row and Home's Your apps
// row say how to build one instead of hiding: "Build your first app: ask
// Hootie, or New → App".

/** The question the Hootie panel opens with (in the box, not sent). */
export const HOOTIE_APP_QUESTION = "How do I build an app in this nest?";

/** The line's words. `assistant` is the server's Hootie name (brand.ts). */
export function appsEmptyText(assistant: string): { lead: string; askHootie: string; newApp: string } {
  return { lead: "Build your first app:", askHootie: `ask ${assistant}`, newApp: "New → App" };
}

/**
 * Which actions the empty line offers, or null for no line. Nothing while
 * the doc pins switch is off or once there is an app. New → App only for
 * someone who can write to the nest; ask Hootie only while Hootie is on.
 * With neither, the line is hidden: a hint with nothing to do is noise.
 */
export function appsEmptyActions(i: {
  docPinsEnabled: boolean;
  appCount: number;
  canWrite: boolean;
  hootieEnabled: boolean;
}): { askHootie: boolean; newApp: boolean } | null {
  if (!i.docPinsEnabled || i.appCount > 0) return null;
  const out = { askHootie: i.hootieEnabled, newApp: i.canWrite };
  return out.askHootie || out.newApp ? out : null;
}

/**
 * Whether the Hootie panel would open for this person: the server switch is
 * on, and there is a model key (or they are an admin, who sees the panel to
 * fix the key). The same rule HootiePanel applies before it draws anything.
 */
export function hootieAvailable(i: { hootieEnabled: boolean; runnerKeyConfigured: boolean; isAdmin: boolean }): boolean {
  return i.hootieEnabled && (i.runnerKeyConfigured || i.isAdmin);
}

type ListedNest = {
  id: string;
  name?: string | null;
  is_owner?: boolean | null;
  roles?: string[] | null;
  permission?: string | null;
  archived_at?: string | null;
};

/** Owner, admin or editor of the nest (the roles that may create documents). */
export function canWriteNest(n: Omit<ListedNest, "id">): boolean {
  if (n.is_owner) return true;
  const role = nestRole(n);
  return role === "admin" || role === "editor";
}

/**
 * Home has no nest of its own, so its line acts on one: the first nest in
 * the person's list they can write to, else the first nest (ask Hootie only).
 * Archived nests are skipped. Null when the person has no nest.
 */
export function homeAppsTarget(
  nests: ListedNest[],
): { nestId: string; nestName: string; isOwner: boolean; canWrite: boolean } | null {
  const live = nests.filter((n) => !n.archived_at);
  const pick = live.find(canWriteNest) ?? live[0];
  if (!pick) return null;
  return { nestId: pick.id, nestName: pick.name || pick.id, isOwner: !!pick.is_owner, canWrite: canWriteNest(pick) };
}
