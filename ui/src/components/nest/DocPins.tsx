/**
 * Experimental document pins (CU-wdqcq02crw) — the UI half.
 *
 *   <PinnedStrip>    the "Pinned" strip above a nest's document list: the
 *                    editorial pins first (drag to reorder, for stewards), then
 *                    the caller's own; unpin inline; hidden when empty.
 *   <DocPinControl>  the pin button on a document's header: "Pin for everyone"
 *                    (stewards only) and "Pin to my Home" (anyone who reads
 *                    it). Every kind says the same words (PIN_WORDS), a tile
 *                    as much as a document.
 *   <AppTile>        a pinned tile (PO-1613; every kind since PO-1634: an
 *                    app, view, table, artifact or board): icon + title,
 *                    opens what it is. The nest front's Apps row and Home's
 *                    Apps both use it.
 *   <PinnedDocList>  pinned documents as list rows, not tiles (PO-1634).
 *   <AppsEmptyLine>  an Apps row with no apps (PO-1615): "Build your first
 *                    app: ask Hootie, or New → App".
 *
 * Both render nothing unless /health says experimental.doc_pins is on, so the
 * switch hides every trace of the feature — the routes 404 at the same moment.
 */
import { useState, type DragEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pin, PinOff, X, Users, User, AppWindow, LayoutDashboard, Table2, FileCode2, LayoutGrid, type LucideIcon } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import * as api from "../../lib/api";
import { keys, reads } from "../../lib/queries";
import { movePin, pinStateFor } from "../../lib/doc-pins";
import { appsEmptyActions, appsInCensus, boardIdOfPin, hootieAvailable, isTilePin, appsEmptyText, HOOTIE_APP_QUESTION, pinHref, pinKind, pinMenuLabels, PIN_WORDS, splitAppPins, TILE_KIND_LABEL } from "../../lib/app-pins";
import { hootieOpenEvent } from "../../lib/hootie-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

function errorText(e: unknown, fallback: string) {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function PinnedStrip({
  nestId,
  onOpenDocument,
  onNewApp,
}: {
  nestId: string;
  onOpenDocument: (nodeId: string) => void;
  /** Opens the nest's New dialog; given only to someone who can write here
   *  (PO-1615: the empty Apps row's "New → App"). */
  onNewApp?: () => void;
}) {
  const { docPinsEnabled, hootieEnabled, runnerKeyConfigured, isAdmin } = useAuth();
  const { data } = useQuery({ ...reads.docPins(nestId), enabled: docPinsEnabled });
  const census = useQuery({ ...reads.census(nestId), enabled: docPinsEnabled });
  const qc = useQueryClient();
  const [dragging, setDragging] = useState<string | null>(null);
  // Optimistic order while a reorder is in flight, so the chip doesn't jump
  // back before the saved order is in the cache.
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);

  if (!docPinsEnabled || !data) return null;
  // Tiles for what you open (PO-1613, PO-1634); documents are list rows.
  const { apps, rest } = splitAppPins(data);
  const { personal, can_pin_editorial: canCurate } = rest;
  const editorial = pendingOrder
    ? pendingOrder
        .map((id) => rest.editorial.find((p) => p.node_id === id))
        .filter((p): p is api.DocPin => !!p)
    : rest.editorial;
  // No apps yet: the Apps row says how to build one (PO-1615).
  const empty = appsEmptyActions({ docPinsEnabled, appCount: apps.length, canWrite: !!onNewApp, hootieEnabled: hootieAvailable({ hootieEnabled, runnerKeyConfigured, isAdmin }), appsInNest: appsInCensus(census.data?.census?.types) });
  if (editorial.length === 0 && personal.length === 0 && apps.length === 0 && !empty) return null;

  const unpin = async (nodeId: string, scope: api.DocPinScope) => {
    try {
      await api.unpinDoc(nestId, nodeId, scope);
    } catch (e) {
      toast.error(errorText(e, "Couldn't unpin"));
    }
  };

  const drop = async (target: string | null) => {
    const dragged = dragging;
    setDragging(null);
    if (!dragged) return;
    const ids = editorial.map((p) => p.node_id);
    const next = movePin(ids, dragged, target);
    if (next === ids) return;
    setPendingOrder(next);
    try {
      // The server wants every pin for everyone, app tiles too: they keep
      // their place after the chips.
      // Board tiles are not nodes, so the server's order leaves them out.
      const appIds = data.editorial.filter((p) => isTilePin(p) && !boardIdOfPin(p.node_id)).map((p) => p.node_id);
      // Seed the cache with the saved order so clearing pendingOrder can't flash the old one.
      qc.setQueryData(keys.docPins(nestId), await api.reorderDocPins(nestId, [...next, ...appIds]));
    } catch (e) {
      toast.error(errorText(e, "Couldn't reorder the pins"));
    } finally {
      setPendingOrder(null);
    }
  };

  const canUnpin = (p: api.DocPin) => p.scope === "user" || canCurate;
  // One row per document: pinned for everyone first (a curator drags these to
  // reorder), then my own that are not already there.
  const editorialIds = new Set(editorial.map((p) => p.node_id));
  const rows: PinnedDocRow[] = [
    ...editorial.map((p) => ({ p, draggable: canCurate })),
    ...personal.filter((p) => !editorialIds.has(p.node_id)).map((p) => ({ p, draggable: false })),
  ].map(({ p, draggable }) => ({
    key: `${p.scope}:${p.node_id}`,
    testId: `pinned-${p.scope}-${p.node_id}`,
    title: p.title,
    hint: p.scope === "nest" ? PIN_WORDS.pinnedEveryone : PIN_WORDS.pinnedMe,
    onOpen: () => onOpenDocument(p.node_id),
    onUnpin: canUnpin(p) ? () => void unpin(p.node_id, p.scope) : undefined,
    unpinLabel: p.scope === "nest" ? `Unpin ${p.title} for everyone` : `Unpin ${p.title} from my Home`,
    drag: draggable
      ? {
          dragging: dragging === p.node_id,
          onStart: () => setDragging(p.node_id),
          onEnd: () => setDragging(null),
          onOver: dragging ? (e: DragEvent) => e.preventDefault() : undefined,
          onDrop: () => void drop(p.node_id),
        }
      : undefined,
  }));

  return (
    <div className="space-y-4">
    {apps.length > 0 && (
      <div className="space-y-2" data-testid="nest-apps">
        <h3 className="text-sm font-semibold">Apps</h3>
        <div className="flex flex-wrap gap-2">
          {apps.map((p) => {
            const kind = pinKind(p);
            return (
              <AppTile
                key={p.node_id}
                nestId={nestId}
                nodeId={p.node_id}
                kind={kind}
                title={p.title}
                subtitle={kind === "document" ? undefined : TILE_KIND_LABEL[kind]}
                onUnpin={canUnpin(p) ? () => void unpin(p.node_id, p.scope) : undefined}
                unpinLabel={p.scope === "nest" ? `Unpin ${p.title} for everyone` : `Unpin ${p.title} from my Home`}
              />
            );
          })}
        </div>
      </div>
    )}
    {empty && (
      <div className="space-y-1" data-testid="nest-apps-empty">
        <h3 className="text-sm font-semibold">Apps</h3>
        <AppsEmptyLine
          onAskHootie={empty.askHootie ? () => window.dispatchEvent(hootieOpenEvent(HOOTIE_APP_QUESTION)) : undefined}
          onNewApp={empty.newApp ? onNewApp : undefined}
          pinHint={empty.pinHint}
        />
      </div>
    )}
    {rows.length > 0 && (
      <div
        className="max-w-xl space-y-1"
        data-testid="pinned-strip"
        onDragOver={canCurate && dragging ? (e) => e.preventDefault() : undefined}
        onDrop={canCurate ? (e) => { e.preventDefault(); void drop(null); } : undefined}
      >
        <h3 className="text-sm font-semibold">Pinned</h3>
        <PinnedDocList rows={rows} />
      </div>
    )}
    </div>
  );
}

/** Unpin on a row or a tile: out of the way until hover or keyboard focus
 *  where the pointer hovers; always shown where it cannot (touch). */
const UNPIN =
  "rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100";

export interface PinnedDocRow {
  key: string;
  title: string;
  /** A second line (the nest's name on Home). */
  sub?: string;
  /** Hover text for the pin mark. */
  hint?: string;
  testId?: string;
  onOpen: () => void;
  onUnpin?: () => void;
  unpinLabel?: string;
  drag?: {
    dragging: boolean;
    onStart: () => void;
    onEnd: () => void;
    onOver?: (e: DragEvent) => void;
    onDrop: () => void;
  };
}

/**
 * Pinned documents as a list (PO-1634, EX-28; mock frames 2-3): a pin mark
 * and the title, one row each, a hairline between. Draws nothing when empty,
 * so an item the viewer can no longer read leaves no trace (EX-29).
 */
export function PinnedDocList({ rows }: { rows: PinnedDocRow[] }) {
  if (rows.length === 0) return null;
  return (
    <ul className="divide-y border-b">
      {rows.map((r) => (
        <li
          key={r.key}
          data-testid={r.testId}
          draggable={!!r.drag}
          onDragStart={r.drag?.onStart}
          onDragEnd={r.drag?.onEnd}
          onDragOver={r.drag?.onOver}
          onDrop={
            r.drag
              ? (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  r.drag!.onDrop();
                }
              : undefined
          }
          className={cn("group flex items-center gap-2.5 py-2", r.drag && "cursor-grab", r.drag?.dragging && "opacity-50")}
        >
          <Pin className="h-4 w-4 shrink-0 text-muted-foreground" aria-label={r.hint} />
          <button
            type="button"
            className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={r.onOpen}
            title={[r.title, r.hint?.toLowerCase(), r.drag ? "drag to reorder" : null].filter(Boolean).join(" · ")}
          >
            <span className="block truncate text-sm hover:underline">{r.title}</span>
            {r.sub && <span className="block truncate text-xs text-muted-foreground">{r.sub}</span>}
          </button>
          {r.onUnpin && (
            <button
              type="button"
              className={cn("shrink-0", UNPIN)}
              onClick={r.onUnpin}
              aria-label={r.unpinLabel ?? `Unpin ${r.title}`}
              title={r.unpinLabel ?? "Unpin"}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The empty Apps row (PO-1615): one quiet line with its two actions as
 * text links. A missing callback leaves that action out of the sentence.
 */
export function AppsEmptyLine({ onAskHootie, onNewApp, pinHint }: { onAskHootie?: () => void; onNewApp?: () => void; pinHint?: boolean }) {
  const { hootieBrand } = useAuth();
  const words = appsEmptyText(hootieBrand.name);
  if (pinHint) return <p className="text-sm text-muted-foreground" data-testid="apps-empty-pin-hint">{words.pinHint}</p>;
  const link = "font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm";
  return (
    <p className="text-sm text-muted-foreground" data-testid="apps-empty-line">
      {words.lead}{" "}
      {onAskHootie && (
        <button type="button" className={link} onClick={onAskHootie} data-testid="apps-empty-ask-hootie">
          {words.askHootie}
        </button>
      )}
      {onAskHootie && onNewApp && ", or "}
      {onNewApp && (
        <button type="button" className={link} onClick={onNewApp} data-testid="apps-empty-new-app">
          {words.newApp}
        </button>
      )}
    </p>
  );
}

const TILE_ICON: Record<api.PinKind, LucideIcon> = {
  app: AppWindow,
  view: LayoutDashboard,
  table: Table2,
  artifact: FileCode2,
  board: LayoutGrid,
  document: AppWindow,
};

/**
 * A pinned tile (PO-1613; PO-1634 for every kind): a lucide icon for what it
 * is and the title, with the nest's name (Home) or its kind (the nest) under
 * it. A real link, so it opens in a new tab too: an app as the app, full
 * screen; a board on the nest's Board; anything else as itself.
 */
export function AppTile({
  nestId,
  nodeId,
  title,
  kind = "app",
  subtitle,
  onUnpin,
  unpinLabel,
  className,
}: {
  nestId: string;
  nodeId: string;
  title: string;
  kind?: api.PinKind;
  subtitle?: string;
  onUnpin?: () => void;
  unpinLabel?: string;
  /** Overrides the tile's width (the Home rail's three-up grid). */
  className?: string;
}) {
  const Icon = TILE_ICON[kind];
  return (
    <div className={className ? `group relative ${className}` : "group relative w-24 sm:w-[6.25rem]"} data-testid={`app-tile-${nodeId}`}>
      <a
        href={pinHref(nestId, nodeId, kind)}
        className="flex h-full flex-col items-start gap-2 rounded-lg border bg-background p-2.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={kind === "app" ? `Open ${title} as an app` : `Open ${title}`}
        data-kind={kind}
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-md border bg-muted/50 text-muted-foreground">
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <span className="w-full min-w-0">
          <span className="line-clamp-2 break-words text-[13px] font-semibold leading-snug">{title}</span>
          {subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
        </span>
      </a>
      {onUnpin && (
        <button
          type="button"
          className={cn("absolute right-1 top-1 bg-background/80", UNPIN)}
          onClick={onUnpin}
          aria-label={unpinLabel ?? `Unpin ${title}`}
          title={unpinLabel ?? "Unpin"}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/**
 * The Pin action wherever something is opened (PO-1634): a document's header,
 * a view, table or artifact header, and the board header. `isApp` means "pins
 * as a tile" (an app, a view, a table, an artifact or a board): it names the
 * button ("Pin this app"); the two pins say the same words for every kind.
 * `forEveryone={false}` leaves out the pin for everyone (a private board).
 */
export function DocPinControl({
  nestId,
  nodeId,
  isApp = false,
  forEveryone = true,
  label,
}: {
  nestId: string;
  nodeId: string;
  isApp?: boolean;
  forEveryone?: boolean;
  /** What is pinned, for the button's name ("Pin this board"). */
  label?: string;
}) {
  const { docPinsEnabled } = useAuth();
  const { data } = useQuery({ ...reads.docPins(nestId), enabled: docPinsEnabled });
  if (!docPinsEnabled || !data) return null;
  const state = pinStateFor(data, nodeId);
  const words = pinMenuLabels();
  const what = label ?? (isApp ? "this app" : "this document");

  const toggle = async (scope: api.DocPinScope, pinned: boolean) => {
    try {
      if (pinned) await api.unpinDoc(nestId, nodeId, scope);
      else await api.pinDoc(nestId, nodeId, scope);
    } catch (e) {
      toast.error(errorText(e, pinned ? "Couldn't unpin" : "Couldn't pin"));
    }
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant={state.any ? "secondary" : "ghost"}
          size="sm"
          className="h-8"
          title={state.any ? "Pinned — change" : `Pin ${what}`}
          aria-label={`Pin ${what}`}
          data-testid="document-pin-control"
        >
          {state.any ? <Pin className="h-4 w-4 fill-current" /> : <Pin className="h-4 w-4" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Pins (experimental)
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {data.can_pin_editorial && (forEveryone || state.editorial) && (
          <DropdownMenuItem onClick={() => void toggle("nest", state.editorial)}>
            {state.editorial ? <PinOff className="h-4 w-4 mr-2" /> : <Users className="h-4 w-4 mr-2" />}
            {state.editorial ? PIN_WORDS.unpinEveryone : words.everyone}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => void toggle("user", state.personal)}>
          {state.personal ? <PinOff className="h-4 w-4 mr-2" /> : <User className="h-4 w-4 mr-2" />}
          {state.personal ? PIN_WORDS.unpinMe : words.me}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
