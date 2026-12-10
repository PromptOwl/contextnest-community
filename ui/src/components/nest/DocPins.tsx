/**
 * Experimental document pins (CU-wdqcq02crw) — the UI half.
 *
 *   <PinnedStrip>    the "Pinned" strip above a nest's document list: the
 *                    editorial pins first (drag to reorder, for stewards), then
 *                    the caller's own; unpin inline; hidden when empty.
 *   <DocPinControl>  the pin button on a document's header: "Pin for everyone"
 *                    (stewards only) and "Pin for me" (anyone who reads it).
 *                    For a view that is an app (PO-1613) the same two pins
 *                    read "Pin to nest front" and "Pin to my Home".
 *   <AppTile>        a pinned app (PO-1613): icon + title, opens the view as
 *                    the app, full screen. The nest front's Apps row and
 *                    Home's Your apps row both use it.
 *   <AppsEmptyLine>  an Apps row with no apps (PO-1615): "Build your first
 *                    app: ask Hootie, or New → App".
 *
 * Both render nothing unless /health says experimental.doc_pins is on, so the
 * switch hides every trace of the feature — the routes 404 at the same moment.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pin, PinOff, GripVertical, X, Users, User, AppWindow } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import * as api from "../../lib/api";
import { keys, reads } from "../../lib/queries";
import { movePin, pinStateFor } from "../../lib/doc-pins";
import { appHref, appsEmptyActions, hootieAvailable, appsEmptyText, HOOTIE_APP_QUESTION, pinMenuLabels, splitAppPins } from "../../lib/app-pins";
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
  const qc = useQueryClient();
  const [dragging, setDragging] = useState<string | null>(null);
  // Optimistic order while a reorder is in flight, so the chip doesn't jump
  // back before the saved order is in the cache.
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);

  if (!docPinsEnabled || !data) return null;
  // Apps get tiles of their own (PO-1613); the rest stay chips.
  const { apps, rest } = splitAppPins(data);
  const { personal, can_pin_editorial: canCurate } = rest;
  const editorial = pendingOrder
    ? pendingOrder
        .map((id) => rest.editorial.find((p) => p.node_id === id))
        .filter((p): p is api.DocPin => !!p)
    : rest.editorial;
  // No apps yet: the Apps row says how to build one (PO-1615).
  const empty = appsEmptyActions({ docPinsEnabled, appCount: apps.length, canWrite: !!onNewApp, hootieEnabled: hootieAvailable({ hootieEnabled, runnerKeyConfigured, isAdmin }) });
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
      const appIds = data.editorial.filter((p) => p.app === true).map((p) => p.node_id);
      // Seed the cache with the saved order so clearing pendingOrder can't flash the old one.
      qc.setQueryData(keys.docPins(nestId), await api.reorderDocPins(nestId, [...next, ...appIds]));
    } catch (e) {
      toast.error(errorText(e, "Couldn't reorder the pins"));
    } finally {
      setPendingOrder(null);
    }
  };

  const chip = (p: api.DocPin, draggable: boolean) => (
    <div
      key={`${p.scope}:${p.node_id}`}
      draggable={draggable}
      onDragStart={draggable ? () => setDragging(p.node_id) : undefined}
      onDragEnd={draggable ? () => setDragging(null) : undefined}
      onDragOver={draggable && dragging ? (e) => e.preventDefault() : undefined}
      onDrop={
        draggable
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              void drop(p.node_id);
            }
          : undefined
      }
      className={cn(
        "group flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-sm",
        draggable && "cursor-grab",
        dragging === p.node_id && "opacity-50",
      )}
      data-testid={`pinned-${p.scope}-${p.node_id}`}
    >
      {draggable && <GripVertical className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
      <button
        type="button"
        className="max-w-[16rem] truncate hover:underline"
        onClick={() => onOpenDocument(p.node_id)}
        title={p.title}
      >
        {p.title}
      </button>
      {(p.scope === "user" || canCurate) && (
        <button
          type="button"
          className="ml-0.5 rounded p-0.5 text-muted-foreground opacity-60 hover:bg-accent hover:opacity-100"
          onClick={() => void unpin(p.node_id, p.scope)}
          aria-label={p.scope === "nest" ? `Unpin ${p.title} for everyone` : `Unpin ${p.title} for me`}
          title={p.scope === "nest" ? "Unpin for everyone" : "Unpin for me"}
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      {apps.length > 0 && (
        <div className="space-y-2" data-testid="nest-apps">
          <div className="text-xs font-medium text-muted-foreground">Apps</div>
          <div className="flex flex-wrap gap-2">
            {/* Every tile here is pinned for everyone: only a curator unpins it. */}
            {apps.map((p) => (
              <AppTile
                key={p.node_id}
                nestId={nestId}
                nodeId={p.node_id}
                title={p.title}
                onUnpin={canCurate ? () => void unpin(p.node_id, "nest") : undefined}
                unpinLabel={`Unpin ${p.title} from the nest front`}
              />
            ))}
          </div>
        </div>
      )}
      {empty && (
        <div className="space-y-1" data-testid="nest-apps-empty">
          <div className="text-xs font-medium text-muted-foreground">Apps</div>
          <AppsEmptyLine
            onAskHootie={empty.askHootie ? () => window.dispatchEvent(hootieOpenEvent(HOOTIE_APP_QUESTION)) : undefined}
            onNewApp={empty.newApp ? onNewApp : undefined}
          />
        </div>
      )}
      {(editorial.length > 0 || personal.length > 0) && (
        <div className="rounded-lg border bg-muted/30 p-3 space-y-2" data-testid="pinned-strip">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Pin className="h-3.5 w-3.5" /> Pinned
          </div>
          {editorial.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-1.5"
              onDragOver={canCurate && dragging ? (e) => e.preventDefault() : undefined}
              onDrop={canCurate ? (e) => { e.preventDefault(); void drop(null); } : undefined}
            >
              <Users className="h-3.5 w-3.5 text-muted-foreground" aria-label="Pinned for everyone" />
              {editorial.map((p) => chip(p, canCurate))}
            </div>
          )}
          {personal.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <User className="h-3.5 w-3.5 text-muted-foreground" aria-label="Pinned for me" />
              {personal.map((p) => chip(p, false))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The empty Apps row (PO-1615): one quiet line with its two actions as
 * text links. A missing callback leaves that action out of the sentence.
 */
export function AppsEmptyLine({ onAskHootie, onNewApp }: { onAskHootie?: () => void; onNewApp?: () => void }) {
  const { hootieBrand } = useAuth();
  const words = appsEmptyText(hootieBrand.name);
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

/**
 * A pinned app (PO-1613): a lucide icon and the view's title, with the nest's
 * name under it on Home. A real link, so it opens in a new tab too; it lands
 * on the view as the app, full screen.
 */
export function AppTile({
  nestId,
  nodeId,
  title,
  subtitle,
  onUnpin,
  unpinLabel,
  className,
}: {
  nestId: string;
  nodeId: string;
  title: string;
  subtitle?: string;
  onUnpin?: () => void;
  unpinLabel?: string;
  /** Overrides the tile's width (the Home rail's three-up grid). */
  className?: string;
}) {
  return (
    <div className={className ? `group relative ${className}` : "group relative w-36"} data-testid={`app-tile-${nodeId}`}>
      <a
        href={appHref(nestId, nodeId)}
        className="flex h-full flex-col items-start gap-2 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={`Open ${title} as an app`}
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-md bg-muted text-foreground">
          <AppWindow className="h-5 w-5" aria-hidden />
        </span>
        <span className="w-full min-w-0">
          <span className="block truncate text-sm font-medium">{title}</span>
          {subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
        </span>
      </a>
      {onUnpin && (
        <button
          type="button"
          className="absolute right-1.5 top-1.5 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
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

export function DocPinControl({ nestId, nodeId, isApp = false }: { nestId: string; nodeId: string; isApp?: boolean }) {
  const { docPinsEnabled } = useAuth();
  const { data } = useQuery({ ...reads.docPins(nestId), enabled: docPinsEnabled });
  if (!docPinsEnabled || !data) return null;
  const state = pinStateFor(data, nodeId);
  const words = pinMenuLabels(isApp);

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
          title={state.any ? "Pinned — change" : isApp ? "Pin this app" : "Pin this document"}
          aria-label={isApp ? "Pin this app" : "Pin this document"}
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
        {data.can_pin_editorial && (
          <DropdownMenuItem onClick={() => void toggle("nest", state.editorial)}>
            {state.editorial ? <PinOff className="h-4 w-4 mr-2" /> : <Users className="h-4 w-4 mr-2" />}
            {state.editorial ? (isApp ? "Unpin from nest front" : "Unpin for everyone") : words.everyone}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => void toggle("user", state.personal)}>
          {state.personal ? <PinOff className="h-4 w-4 mr-2" /> : <User className="h-4 w-4 mr-2" />}
          {state.personal ? (isApp ? "Unpin from my Home" : "Unpin for me") : words.me}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
