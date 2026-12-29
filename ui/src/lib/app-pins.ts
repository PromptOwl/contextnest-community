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

// A saved board pins as `board:<board id>`: the server's own definition.
import { boardIdOfPin, boardPinId } from "../../../src/nodes/board-pin-id";
export { boardIdOfPin, boardPinId };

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
 * The nest front's tiles are the ones pinned for everyone, in the steward's
 * order. My own tile pins live on Home, so they are neither tiles nor rows
 * here. Documents stay rows in Pinned.
 */
export function splitAppPins(pins: DocPins): { apps: DocPin[]; rest: DocPins } {
  const apps = pins.editorial.filter(isTilePin);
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

/**
 * The pin menu's words, the same for every kind (a document, a view, a table,
 * an artifact, a board): one pin is for everyone in the nest, the other goes
 * to my Home. A tile and a document used to say it differently ("Pin to nest
 * front" / "Pin for me") for the same two pins.
 */
export { PIN_WORDS } from "../../../src/shared/glossary-words";
import { PIN_WORDS } from "../../../src/shared/glossary-words";

export function pinMenuLabels(): { everyone: string; me: string } {
  return { everyone: PIN_WORDS.everyone, me: PIN_WORDS.me };
}

// ─── The empty Apps row (PO-1615) ─────────────────────────────────────────
// When a person has no apps, the nest front's Apps row and Home's Your apps
// row say how to build one instead of hiding: "Build your first app: ask
// Hootie, or New → App".

/** The question the Hootie panel opens with (in the box, not sent). */
export const HOOTIE_APP_QUESTION = "How do I build an app in this nest?";

/** The line's words. `assistant` is the server's Hootie name (brand.ts). */
export function appsEmptyText(assistant: string): { lead: string; askHootie: string; newApp: string; pinHint: string } {
  return { lead: "Build your first app:", askHootie: `ask ${assistant}`, newApp: "New → App", pinHint: "Pin an app to show it here: open it and choose Pin." };
}

/** Apps in a nest by the census's type counts: views, tables and artifacts (as pinTileProps). */
export function appsInCensus(types: Record<string, number> | undefined): number {
  return (types?.view ?? 0) + (types?.table ?? 0) + (types?.artifact ?? 0);
}

/**
 * Which actions the empty line offers, or null for no line. Nothing while
 * the doc pins switch is off or once there is an app. Both actions build an
 * app, so both are for someone who can write to the nest (PO-1853 EX-7,
 * friction audit FR-13: a reader was offered "ask Hootie" to build one);
 * ask Hootie only while Hootie is on. With neither, the line is hidden.
 * The nest already has apps, none pinned: say to pin one instead (po-1884).
 */
export function appsEmptyActions(i: {
  docPinsEnabled: boolean;
  appCount: number;
  canWrite: boolean;
  hootieEnabled: boolean;
  appsInNest?: number;
}): { askHootie: boolean; newApp: boolean; pinHint?: boolean } | null {
  if (!i.docPinsEnabled || i.appCount > 0 || !i.canWrite) return null;
  if ((i.appsInNest ?? 0) > 0) return { askHootie: false, newApp: false, pinHint: true };
  return { askHootie: i.hootieEnabled, newApp: true };
}

/**
 * Whether Hootie is worth offering this person (the Apps row's "ask Hootie",
 * Home opening on it): the server switch is on, and there is a model key (or
 * they are an admin, who can connect one). Hootie itself shows whenever the
 * switch is on; without a key its panel says who can fix it (#773 W-3).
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
