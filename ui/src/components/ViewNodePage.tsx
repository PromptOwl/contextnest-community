/** A view node (§1.12): the server-rendered layout page, sized like the artifact viewer.
 *
 * A view whose layout holds an html block has an app. `useViewAppMode` holds
 * how it is shown: the full Page (the document with its blocks and the
 * layout below) or just the App, edge to edge under the top bar — remembered
 * per user, nest and view; the author's `#view:app` tag sets the default. The
 * app also opens full screen with no Community chrome, and full screen puts
 * `app=1` in the address so the link opens straight into it. */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppWindow, ArrowLeft, Check, Link2, Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import * as api from "../lib/api";
import {
  appParamOn,
  browserViewStore,
  initialViewMode,
  readViewMode,
  saveViewMode,
  viewModeKey,
  withAppParam,
  type ViewMode,
} from "../lib/view-app-mode";

const here = () => window.location.pathname + window.location.search + window.location.hash;

export interface ViewAppMode {
  available: boolean;
  mode: ViewMode;
  /** App mode is on and the view has an app. */
  showApp: boolean;
  choose: (m: ViewMode) => void;
  fullScreen: boolean;
  openFullScreen: () => void;
  closeFullScreen: () => void;
}

export function useViewAppMode(r: {
  nestId: string;
  nodeId: string;
  userEmail: string | null | undefined;
  available: boolean;
  authorDefault: boolean;
}): ViewAppMode {
  const { available, authorDefault } = r;
  const key = viewModeKey(r.userEmail, r.nestId, r.nodeId);
  const settle = () => initialViewMode({ available, authorDefault, saved: readViewMode(browserViewStore(), key) });
  const [mode, setMode] = useState<ViewMode>(settle);
  // The node read lands after the first paint: settle again when it does,
  // unless this reader has picked since.
  const picked = useRef(false);
  useEffect(() => {
    picked.current = false;
  }, [key]);
  useEffect(() => {
    if (!picked.current) setMode(settle());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, authorDefault, key]);

  const choose = useCallback(
    (m: ViewMode) => {
      picked.current = true;
      setMode(m);
      saveViewMode(browserViewStore(), key, m);
    },
    [key],
  );

  const [fullScreen, setFullScreen] = useState(false);
  const pushed = useRef(false);
  const openFullScreen = useCallback(() => {
    setFullScreen(true);
    const next = withAppParam(here(), true);
    if (next !== here()) {
      window.history.pushState(window.history.state, "", next);
      pushed.current = true;
    }
  }, []);
  const closeFullScreen = useCallback(() => {
    setFullScreen(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else if (appParamOn(window.location.search)) {
      window.history.replaceState(window.history.state, "", withAppParam(here(), false));
    }
  }, []);

  // A link carrying app=1 opens straight into full screen; Back leaves it.
  useEffect(() => {
    if (available && appParamOn(window.location.search)) setFullScreen(true);
    const onPop = () => {
      if (!appParamOn(window.location.search)) {
        pushed.current = false;
        setFullScreen(false);
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [available]);

  return { available, mode, showApp: available && mode === "app", choose, fullScreen: available && fullScreen, openFullScreen, closeFullScreen };
}

/** Page | App and Full screen, for the document top bar. Nothing without an app. */
export function ViewModeControls({ vm }: { vm: ViewAppMode }) {
  if (!vm.available) return null;
  return (
    <>
      <div className="inline-flex h-8 items-center rounded-md border p-0.5" role="group" aria-label="Show" data-testid="view-mode-toggle">
        {(["page", "app"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => vm.choose(m)}
            aria-pressed={vm.mode === m}
            title={m === "page" ? "The whole page: the document, its blocks and the app" : "Just the app"}
            data-testid={`view-mode-${m}`}
            className={cn(
              "h-full rounded-sm px-2.5 text-xs transition-colors",
              vm.mode === m ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {m === "page" ? (
              "Page"
            ) : (
              <span className="inline-flex items-center gap-1">
                <AppWindow className="h-3.5 w-3.5" />
                App
              </span>
            )}
          </button>
        ))}
      </div>
      <Button variant="ghost" size="sm" className="h-8" onClick={vm.openFullScreen} title="Open the app full screen" data-testid="view-full-screen">
        <Maximize2 className="h-4 w-4" />
      </Button>
    </>
  );
}

/** App mode in the document area: just the app, filling the space under the top bar. */
export function ViewAppPanel({ nestId, nodeId, title, version, reloadKey }: { nestId: string; nodeId: string; title: string; version?: number | null; reloadKey?: number | string }) {
  return (
    <div className="flex flex-1 flex-col" data-testid="view-app-panel">
      <iframe
        key={`${reloadKey ?? ""}-app`}
        src={api.viewPageUrl(nestId, nodeId, version ?? null, "app")}
        title={title || nodeId}
        className="block w-full flex-1 border-0 bg-white min-h-[calc(100vh-7.5rem)]"
        data-testid="view-app-frame"
      />
    </div>
  );
}

export interface ViewNodePageProps {
  nestId: string;
  nodeId: string;
  title: string;
  /** Omit when embedded under the document top bar. */
  onBack?: () => void;
  /** Pin a version: writers pass the live one to see their draft. Omitted = the approved layout. */
  version?: number | null;
  /** Changes to reload the frame, e.g. after a save. */
  reloadKey?: number | string;
  /** Writers, on a view with an app: whether App is the default (the `#view:app` tag). */
  appDefault?: boolean;
  /** Writers, on a view with an app: set the default. Omitted = no switch. */
  onAppDefaultChange?: (on: boolean) => void;
}

// No `sandbox` attribute on purpose: the page must keep the app origin so the
// sandboxed frames it embeds load with the session cookie. It runs no script
// (server CSP `script-src 'none'`) and every byte of it is server-escaped.
export function ViewNodePage({ nestId, nodeId, title, onBack, version, reloadKey, appDefault = false, onAppDefaultChange }: ViewNodePageProps) {
  return (
    <div className="flex min-h-full flex-col gap-2 p-2 sm:p-3" data-testid="view-page">
      {(onBack || onAppDefaultChange) && (
        <div className="flex items-center gap-2">
          {onBack && (
            <>
              <Button variant="ghost" size="sm" onClick={onBack}>
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back
              </Button>
              <h1 className="truncate text-base font-semibold">{title || nodeId}</h1>
            </>
          )}
          <div className="flex-1" />
          {onAppDefaultChange && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={appDefault} onCheckedChange={(on) => onAppDefaultChange(on)} aria-label="Open as the app by default" data-testid="view-app-default" />
              Open as the app by default
            </label>
          )}
        </div>
      )}
      <iframe
        key={reloadKey}
        src={api.viewPageUrl(nestId, nodeId, version ?? null)}
        title={title || nodeId}
        className="w-full flex-1 min-h-[70vh] rounded-lg border bg-white"
        data-testid="view-page-frame"
      />
    </div>
  );
}

/** The app on the whole screen: a full-viewport layer, and the browser's own
 *  full screen where it is allowed. Esc or Exit leaves; the browser leaving
 *  its full screen leaves too. The two buttons fade out while the app is in
 *  use and come back when the pointer moves. */
export function ViewAppFullScreen({ nestId, nodeId, title, version, onClose }: { nestId: string; nodeId: string; title: string; version?: number | null; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const entered = useRef(false);
  const [copied, setCopied] = useState(false);
  const [chrome, setChrome] = useState(true);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wake = useCallback(() => {
    setChrome(true);
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => setChrome(false), 2500);
  }, []);

  useEffect(() => {
    wake();
    const el = layer.current;
    // Browsers allow this only from a click; a link that opens full screen
    // gets the layer alone, which already hides Community around the app.
    if (el?.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen()
        .then(() => {
          entered.current = true;
        })
        .catch(() => undefined);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onChange = () => {
      if (entered.current && !document.fullscreenElement) onClose();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onChange);
      if (idle.current) clearTimeout(idle.current);
    };
  }, [onClose, wake]);

  const copyLink = () => {
    void navigator.clipboard
      ?.writeText(window.location.href)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };

  return createPortal(
    <div ref={layer} className="fixed inset-0 z-[200] bg-white" role="dialog" aria-label={title || nodeId} data-testid="view-app-full-screen">
      <iframe
        src={api.viewPageUrl(nestId, nodeId, version ?? null, "app")}
        title={title || nodeId}
        className="block h-full w-full border-0"
        data-testid="view-app-full-screen-frame"
      />
      {/* A strip along the top wakes the buttons: the frame swallows pointer
          moves over the app itself. */}
      <div className="absolute inset-x-0 top-0 h-12" onMouseMove={wake} aria-hidden="true" />
      <div
        onMouseMove={wake}
        onFocus={wake}
        className={cn(
          "absolute right-3 top-3 flex items-center gap-1 rounded-md border bg-background/95 p-0.5 shadow-sm transition-opacity duration-300",
          chrome ? "opacity-100" : "opacity-0 focus-within:opacity-100",
        )}
      >
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={copyLink} title="Copy a link that opens this app full screen" data-testid="view-app-copy-link">
          {copied ? <Check className="h-3.5 w-3.5 sm:mr-1.5" /> : <Link2 className="h-3.5 w-3.5 sm:mr-1.5" />}
          <span className="hidden sm:inline">{copied ? "Copied" : "Copy link"}</span>
        </Button>
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onClose} title="Exit full screen (Esc)" data-testid="view-app-exit">
          <X className="h-3.5 w-3.5 sm:mr-1.5" />
          <span className="hidden sm:inline">Exit</span>
        </Button>
      </div>
    </div>,
    document.body,
  );
}
