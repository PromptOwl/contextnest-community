import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { lazyChunk } from "./lib/lazy-chunk";
import { isOAuthPath } from "./lib/oauth-return";
import type React from "react";
import { Login } from "./components/Login";
// Page-sized components load on first use — one chunk each — so the shell
// and the dashboard do not carry the editor or the nest page up front.
const lazyNamed = <T extends Record<string, any>, K extends keyof T>(load: () => Promise<T>, name: K) =>
  lazyChunk(() => load().then((m) => ({ default: m[name] as React.ComponentType<any> })));
const NestView = lazyNamed(() => import("./components/NestView"), "NestView") as unknown as typeof import("./components/NestView").NestView;
const DocumentEditor = lazyNamed(() => import("./components/DocumentEditor"), "DocumentEditor") as unknown as typeof import("./components/DocumentEditor").DocumentEditor;
import { DocumentSidebar } from "./components/DocumentSidebar";
import { ConnectModal } from "./components/ConnectModal";
import { readDocPagePrefs, writeDocPagePrefs } from "./lib/doc-page";
import { saveDestination } from "./lib/document-save-nav";
import { withNestName } from "./lib/nest-name";
import { useMediaQuery } from "./lib/use-media-query";
import { AdminLoginModal } from "./components/AdminLoginModal";
import { LicenseSetupPage } from "./components/LicenseSetupPage";
import { LicenseBanner } from "./components/LicenseNotice";
import { getLicenseStatus, type LicenseStatus } from "./lib/api";
import { QuickOpen, type QuickOpenResult } from "./components/QuickOpen";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { UpdateBadge } from "./components/UpdateBadge";
import { TopBarTools } from "./components/TopBarTools";
import { HeaderRibbon } from "./components/HeaderRibbon";
import { ribbonTarget, type RibbonKey } from "./lib/header-ribbon";
import { RequestAccessHost } from "./components/RequestAccessDialog";
import { MentionInviteHost } from "./components/MentionInviteHost";
import { BillingConfirmHost } from "./components/BillingConfirmDialog";
import { HootiePanel, type HootieScope } from "./components/HootiePanel";
import { ChatLauncher } from "./components/chat/ChatLauncher";
import { HeaderChat } from "./components/chat/HeaderChat";
import { setSidePanel } from "./lib/side-panel";
import { useQueryClient } from "@tanstack/react-query";
import { reads } from "./lib/queries";
import { ANON_USER_ID } from "./lib/constants";
import { navigateGuarded } from "./lib/nav-guard";
import { pageviewFor, track } from "./lib/analytics";
import { keepPageFrame, openLinkOutside, openOutside, pageFrame } from "./lib/page-frame";
import { deepLinkToRetryAfterSignIn, entryDeepLink, nestIdFromLocation, nestPath, nestViewFromLocation } from "./lib/nest-url";
import { clearParkedDeepLink, deepLinkToOpenOnReturn, parkDeepLink, takeParkedDeepLink } from "./lib/deep-link-return";
import { nestPageForPath, nestPageForView, nestPages } from "./lib/nest-pages";
import { DEFAULT_NEST_TAB, NEST_TAB_LABELS, nestTabTarget, retiredNestPageTarget } from "./lib/nest-tabs";
import { myWorkReviewFromSearch, myWorkReviewParam, reviewIdFromSearch } from "./lib/review-pane";
import { NestPageProvider } from "./lib/nest-page-context";
import { channelHistoryKey, readChannelDeepLink, writeChannelParams } from "./lib/channel-deep-link";
import { isLinkPage, nextFromSearch, parkNestReturn, signInAddress, takeNestReturn } from "./lib/sign-in-return";
import { historyWrite, needsViewStamp, nextChannelLocation } from "./lib/view-history";
import { channelNameOfDoc } from "./lib/channel-docs";
import { channelForDocument } from "./lib/queries";
import { appPageIdFromPath, appPath, appRail, DEFAULT_PAGE_ID, visibleAppPage } from "./lib/pages";
import { SettingsShell } from "./components/SettingsShell";
import { AppNavProvider, type AppNav } from "./lib/app-nav";
import { useBrowserAlerts } from "./components/useBrowserAlerts";
import { useWorkEvents } from "./components/useWorkEvents";
import { useEmailPresence } from "./components/useEmailPresence";
import { tabTitleWithCount } from "./lib/browser-alerts";
import { useBreadcrumbTail, crumbLabelClass, tabTitle, type Crumb } from "./lib/breadcrumb";
import {
  deriveNestCaps,
  isReaderHiddenView,
  isViewBlockedInReaderMode,
} from "./lib/nest-caps";
import hootieIcon from "./assets/hootie.svg";
import { ReaderBrandFooter } from "./components/ReaderBrandFooter";
import { brandingToCssVars, isBranded, type NestBranding } from "./lib/branding";
import { ACCOUNT_TRIGGER_SIDEBAR, AccountTriggerBody, ROW, ROW_ICON, ROW_IDLE } from "./components/rail/RailParts";
import { Shield, Info, ChevronDown, LogOut, BookOpen, Activity, Search, FileText, Keyboard, PanelLeft, ChevronRight, UserRound, Settings, ArrowLeftRight } from "lucide-react";
const AgentDocsPage = lazyNamed(() => import("./components/AgentDocsPage"), "AgentDocsPage");
const ActivityTracePage = lazyNamed(() => import("./components/ActivityTracePage"), "ActivityTracePage");
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { mayCreateDocuments } from "@/lib/new-document";
import { nestViewAt } from "@/lib/doc-back";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { BetaBadge } from "@/components/ui/beta-badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useAuth } from "./auth/AuthContext";
import { noteMemoryPath } from "./pages/nest/memory/link";

/** One ancestor in the wiki-link nav chain. */
export interface BreadcrumbEntry {
  nestId: string;
  nestName: string;
  nodeId: string;
  title: string;
  isOwner: boolean;
  isAnonOwned: boolean;
}

type View =
  | {
      page: "dashboard";
      /** A dashboard page id (its folder under pages/app); omitted = nests. */
      tab?: string;
      /** Where the header bell was clicked from — the page offers Back to it. */
      returnTo?: View;
      /** My Work opens with this change already open beside the list. */
      openReview?: { nestId: string; nodeId: string };
      /** The page's own section on arrival (My Work's Tasks, from the Home
       *  rail's My tasks › All). Not mirrored to the URL. */
      section?: string;
    }
  | {
      page: "nest";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      /** Nest is archived — opened from the Archived section, read-only. */
      isArchived?: boolean;
      /** Seed the nest list's search filter when arriving via a tag
       *  click on a document detail page. */
      initialSearch?: string;
      /** Pre-scope the nest list when arriving from a tag chip or a folder
       *  breadcrumb segment on a document/graph page. */
      initialTags?: string[];
      initialFolder?: string;
      /** Which of NestView's own tabs is open (documents, stream, setup),
       *  mirrored to ?tab=. Absent = the view the nest opens on (PO-1627). */
      tab?: string;
      /** Setup's open section (tab "setup"), mirrored to ?section=. */
      section?: string;
      /** A ?review=<node> link: NestView opens that document, where the
       *  draft is reviewed (the Review tab is Stream now, PO-1629). */
      initialReview?: string;
      /** Stamp from the top bar's New document button. NestView opens its dialog on a new value. */
      newDocRequest?: number;
      /** Open the nest settings dialog on arrival (a document's "turn on
       *  self-approve" link). Not mirrored to the URL. */
      openSettings?: boolean;
      /** Public Docs Reader Mode is on for this nest AND the caller is
       *  read-only — the shell hides the board/graph/definitions tabs and
       *  NestView renders the stripped ReaderView. */
      readerMode?: boolean;
      /** Reader mode: the page open in the reader, mirrored to ?doc= so a
       *  public page is a shareable link that lands inside the docs layout. */
      readerDoc?: string;
    }
  | {
      page: "document";
      nestId: string;
      nestName: string;
      nodeId: string | "new";
      isOwner: boolean;
      isAnonOwned: boolean;
      /** Pre-file a NEW doc into this folder (folder-tree + buttons). */
      initialFolder?: string;
      /** Pre-fill the title when arriving via a broken-wikilink click.
       *  Only meaningful when nodeId === "new". */
      initialTitle?: string;
      /** Prior wiki-link hops, oldest first. Back pops the last entry. */
      breadcrumb?: BreadcrumbEntry[];
      /** Open with this comment thread focused (activity-feed deep link;
       *  also arrives via the ?thread= URL param). */
      initialThreadId?: string;
      /** Open in the read view, not the editor: a source Hootie cited
       *  (PO-1649). Not kept in the URL; a reload opens as usual. */
      read?: boolean;
      /** The view this doc was opened from (review queue, Board, other nest
       *  views). Back, approve, reject and publishing a draft return there. */
      returnTo?: View;
    }
  | { page: "docs" }
  | {
      page: "ontology-graph";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      readerMode?: boolean;
      /** Nest is archived — opened from the Archived section, read-only. */
      isArchived?: boolean;
    }
  | {
      page: "workflows";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      readerMode?: boolean;
      /** Nest is archived — opened from the Archived section, read-only. */
      isArchived?: boolean;
    }
  | {
      page: "structure";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      /** Open at the rule governing this folder (?folder=), or start one for it. */
      folder?: string;
      readerMode?: boolean;
      /** Nest is archived — opened from the Archived section, read-only. */
      isArchived?: boolean;
    }
  | {
      page: "definitions";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      readerMode?: boolean;
      /** Nest is archived — opened from the Archived section, read-only. */
      isArchived?: boolean;
    }
  | {
      /** Channels (experimental, PO-1179): the nest's channel list and the
       *  selected channel's timeline. */
      page: "channels";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      readerMode?: boolean;
      isArchived?: boolean;
      /** The selected channel, the expanded thread and the message a link
       *  named (?channel=&thread=&message=), so a reload, Back/Forward and a
       *  copied link restore the same view. */
      channel?: string;
      thread?: string;
      message?: string;
    }
  | {
      page: "board";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      readerMode?: boolean;
      /** Nest is archived — opened from the Archived section, read-only. */
      isArchived?: boolean;
      /** The card to bring into view and mark: a task opened from Home's
       *  My tasks (PO-1628 EX-31). */
      focusCard?: string;
    }
  | {
      /** Nest-scoped activity trace (owner/nest-admin) — ActivityTracePage
       *  in nest mode, backed by GET /nests/:id/trace. */
      page: "nest-trace";
      nestId: string;
      nestName: string;
      isOwner: boolean;
      isAnonOwned: boolean;
      readerMode?: boolean;
    };

/** The views of a single nest, in switcher order: the nest page ("Nest", not
 *  "Documents" — it has its own Documents tab) then the registry pages. */
const NEST_VIEWS = [
  { page: "nest" as const, label: "Nest", icon: FileText, beta: false },
  ...nestPages.map((p) => ({ page: p.viewPage, label: p.label, icon: p.icon, beta: !!p.beta })),
];

type NestScopedView = Extract<View, { page: "nest" | "board" | "ontology-graph" | "definitions" | "workflows" | "structure" | "channels" }>;

/** Chat across nests or one nest's: all that a pane shows (lib/page-frame.ts). */
const CHAT: View = { page: "dashboard", tab: "chat" };
const isChat = (view: View) => view.page === "channels" || (view.page === "dashboard" && view.tab === "chat");
const opensOutside = (view: View) => pageFrame.frameless && !isChat(view);

const isNestScoped = (view: View): view is NestScopedView =>
  NEST_VIEWS.some((v) => v.page === view.page);

// Identity of the single node a view is reading — null for every view that
// isn't "looking at one specific node" (dashboard, nest overview, board/
// graph/…). The URL-sync effect below pushes a new history entry only when
// this changes, so a wiki-link hop from one node to another earns its own
// Back stop instead of overwriting the one entry the app was already
// sitting on, which sent Back straight past every doc-to-doc hop to
// whatever real (non-SPA) entry preceded the session (CU-wdqcq02g19).
const nodeKey = (view: View): string | null => {
  if (view.page === "document") return `${view.nestId}/${view.nodeId}`;
  if (view.page === "nest" && view.readerMode && view.readerDoc)
    return `${view.nestId}/${view.readerDoc}`;
  // Channels: each channel, and each thread opened in it, is a Back stop.
  if (view.page === "channels") return channelHistoryKey(view.nestId, view.channel, view.thread);
  // My Work: each change opened beside the list is a Back stop (PO-1825).
  if (view.page === "dashboard" && view.openReview) return `review:${view.openReview.nestId}/${view.openReview.nodeId}`;
  return null;
};

// One Back stop per page (path) and per node on it; a tab or filter change in
// the query string stays a replace.
const historyKey = (path: string, view: View): string =>
  `${path}|${nodeKey(view) ?? ""}`;

// Runs the ?sso_error toast exactly once per page load (survives React
// StrictMode's dev double-mount). Resets naturally on the next full navigation.
let ssoErrorHandled = false;

export default function App() {
  const {
    authMode,
    logoUrl,
    serverVersion,
    adminStatus,
    authenticated,
    isAdmin,
    workflowPlaneEnabled,
    subagentRunsEnabled,
    mcpOauthEnabled,
    docStreamEnabled,
    agentStreamEnabled,
    surfacesEnabled,
    sharedDeployment,
    emailConfigured,
    loading,
    error,
    logout,
  } = useAuth();
  // What gates an app page (meta.visible). Superadmin is never open mode.
  const pageCaps = { isAdmin, isSuperadmin: isAdmin && authMode !== "open", mcpOauthEnabled, docStreamEnabled, surfacesEnabled, sharedDeployment };
  const [view, setViewNow] = useState<View>(() => ({
    page: "dashboard",
    // /my-work, /teammates, … open straight onto their page.
    ...(typeof window !== "undefined"
      ? { tab: pageFrame.frameless ? "chat" : appPageIdFromPath(window.location.pathname) ?? DEFAULT_PAGE_ID }
      : {}),
    // A link to one change in My Work opens it (PO-1825).
    ...(typeof window !== "undefined" && appPageIdFromPath(window.location.pathname) === "my-work"
      ? (() => {
          const r = myWorkReviewFromSearch(window.location.search);
          return r ? { openReview: r } : {};
        })()
      : {}),
  }));
  // Every view change asks the mounted screen first — an editor holding
  // unsaved edits answers with its leave dialog instead of losing them. The
  // guard is a no-op anywhere that registered none, so call sites are unchanged.
  const setView = useCallback(
    (next: View) => {
      if (opensOutside(next)) {
        const { path, qs } = addressOf(next, "");
        return openOutside(path + qs);
      }
      navigateGuarded(() => setViewNow(next));
    },
    [],
  );
  // Where an address or a rule leads, with no click behind it: a pane that
  // cannot show that shows Chat across nests.
  const arrive = useCallback((next: View) => setView(opensOutside(next) ? CHAT : next), [setView]);
  useEffect(() => {
    if (!pageFrame.frameless) return;
    const events = ["click", "auxclick"] as const;
    for (const e of events) document.addEventListener(e, openLinkOutside, true);
    return () => events.forEach((e) => document.removeEventListener(e, openLinkOutside, true));
  }, []);
  // The view a queue page sits on, for a document opened from it to return to.
  const viewRef = useRef(view);
  viewRef.current = view;
  // The nest you last had open. The top bar is the same on every screen, so its
  // nest actions (Instructions, New document) use this when none is open.
  const lastNestRef = useRef<{ nestId: string; nestName: string; isOwner: boolean; isAnonOwned: boolean } | null>(null);
  if ("nestId" in view && view.nestId) {
    lastNestRef.current = {
      nestId: view.nestId,
      nestName: (view as any).nestName ?? "",
      isOwner: !!(view as any).isOwner,
      isAnonOwned: !!(view as any).isAnonOwned,
    };
  }
  // The node key last written to history (see `nodeKey` below) — null both
  // before the URL-sync effect has run at all and whenever the current view
  // isn't looking at a node, so in either case the next node it lands on
  // just replaces rather than pushing (nothing node-shaped to come "back" to).
  const lastNodeKeyRef = useRef<string | null>(null);
  // Set by a view change that must not add a Back stop (Channels choosing a
  // channel for a URL that named none: Back would land on the bare URL and be
  // sent forward again). Consumed by the next URL write.
  const replaceNextRef = useRef(false);
  const [showAdminLogin, setShowAdminLogin] = useState(false);
  // /nest/<id> (or legacy ?nest=<id>) deep-link probe; 200 → skip Login,
  // mount NestView.
  // "missing" is "no ?nest to open"; "unreachable" is "there was one and it
  // didn't resolve" — a deleted nest, a typo'd id, or access that was revoked.
  // They render differently: only the second one owes the user an explanation.
  const [deepLinkProbe, setDeepLinkProbe] = useState<
    | { status: "idle" }
    // The id being probed, once it is no longer readable from the URL: an
    // unresolved ?nest is cleared from the address bar (CU-wdqcq01e70), so
    // "Try again" carries it in state instead.
    | { status: "loading"; nestId?: string }
    | { status: "ok"; nestId: string; nestName: string }
    | { status: "missing" }
    | { status: "unreachable"; nestId: string }
  >(() => {
    if (typeof window === "undefined") return { status: "idle" };
    return nestIdFromLocation() ? { status: "loading" } : { status: "idle" };
  });
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(
    null,
  );
  const [licenseLoading, setLicenseLoading] = useState(true);
  // An admin replacing a lapsed key from the license banner.
  const [installingKey, setInstallingKey] = useState(false);
  // Logout flow: confirm dialog → call logout() → sonner success toast.
  // The Toaster portal lives at the root of the tree (rendered below)
  // so the toast survives the view swap that logout triggers (Login
  // screen mounts when authenticated flips false in key mode).
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  // Cmd/Ctrl+K quick-open — active anywhere inside a nest context.
  const [showQuickOpen, setShowQuickOpen] = useState(false);
  // The document page's index rail. Per-browser; the page itself offers the
  // toggle (sidebar header to hide, top bar to show).
  const [docSidebarCollapsed, setDocSidebarCollapsedState] = useState(
    () => readDocPagePrefs(localStorage).sidebarCollapsed,
  );
  const setDocSidebarCollapsed = (collapsed: boolean) => {
    setDocSidebarCollapsedState(collapsed);
    writeDocPagePrefs(localStorage, { sidebarCollapsed: collapsed });
  };
  // Below md the rail is a drawer over the document instead of a column
  // beside it; that open/closed state is transient, never persisted.
  const [docSidebarDrawer, setDocSidebarDrawer] = useState(false);
  // md breakpoint: at or above it the left column sits beside the page; below
  // it the column is a drawer that is only on screen while open.
  const isDesktop = useMediaQuery("(min-width: 768px)");
  useEffect(() => {
    setDocSidebarDrawer(false);
  }, [view]);
  // Connect (CLI / MCP / API setup for this nest) from the sidebar — the nest
  // page has its own button; this one serves every other nest page.
  const [showConnect, setShowConnect] = useState(false);

  const requestLogout = useCallback(() => setLogoutConfirm(true), []);
  // Switch account: sign out without the confirm; the page reloads to sign-in.
  const switchAccount = useCallback(() => {
    void logout();
  }, [logout]);

  const qc = useQueryClient();
  // A search hit names its nest but says nothing about the caller's standing in
  // it, which both the nest and document views need. Read that off the cached
  // nest list (already loaded by the dashboard behind the palette) rather than
  // shipping permission reasoning through the search response.
  const openSearchHit = useCallback(
    async (result: QuickOpenResult) => {
      // A pane opens the hit in a new window, which the browser allows only in
      // the click itself; its address needs no caps.
      const list = pageFrame.frameless ? null : await qc.fetchQuery(reads.nestList()).catch(() => null);
      const nestId = result.kind === "nest" ? result.id : result.nest_id!;
      const nest = (list as any)?.nests?.find((n: any) => n.id === nestId);
      const caps = {
        isOwner: nest?.is_owner ?? false,
        isAnonOwned: nest?.user_id === ANON_USER_ID,
      };
      const nestName = result.kind === "nest" ? result.title : result.nest_name!;
      setView(
        result.kind === "nest"
          ? { page: "nest", nestId, nestName, ...caps }
          : { page: "document", nestId, nestName, nodeId: result.id, ...caps },
      );
    },
    [qc],
  );

  // Hootie's citation chips. In the nest you're already in, keep the standing
  // you were admitted with; anywhere else, resolve it off the nest list the
  // same way a search hit does.
  const openNodeFromHootie = useCallback(
    async (nestId: string, nodeId: string) => {
      if ("nestId" in view && view.nestId === nestId) {
        setView({
          page: "document",
          nestId,
          nestName: view.nestName,
          nodeId,
          isOwner: view.isOwner,
          isAnonOwned: view.isAnonOwned,
          // A cited source opens to be read (PO-1649).
          read: true,
        });
        return;
      }
      const list = await qc.fetchQuery(reads.nestList()).catch(() => null);
      const nest = (list as any)?.nests?.find((n: any) => n.id === nestId);
      setView({
        page: "document",
        nestId,
        nestName: nest?.name ?? nestId,
        nodeId,
        isOwner: nest?.is_owner ?? false,
        isAnonOwned: nest?.user_id === ANON_USER_ID,
        read: true,
      });
    },
    [qc, view, setView],
  );
  // What Hootie is looking at: the nest of any nest page, plus the document
  // when the page is one. Null on the dashboard and the app pages.
  const hootieScope: HootieScope | null =
    "nestId" in view
      ? {
          nestId: view.nestId,
          nestName: view.nestName,
          nodeId:
            view.page === "document" && view.nodeId !== "new"
              ? view.nodeId
              : undefined,
        }
      : null;

  // Only bound where QuickOpen can actually render — inside a nest (scoped to
  // it) or on the dashboard (across every nest). Anywhere else the shortcut
  // used to flip the flag with nothing mounted to show it, so the panel sprang
  // open on the next nest you entered — hence the reset on leaving too.
  // Every nest-scoped screen (board, graph, definitions, structure, workflows)
  // searches its nest too — the top bar is quick actions and does not change
  // from one view of a nest to the next.
  const canQuickOpen =
    view.page === "nest" ||
    view.page === "document" ||
    view.page === "dashboard" ||
    isNestScoped(view);
  useEffect(() => {
    if (!canQuickOpen) {
      setShowQuickOpen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowQuickOpen((v) => !v);
        return;
      }
      // "/" opens search too, unless the user is typing somewhere.
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        e.preventDefault();
        setShowQuickOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canQuickOpen]);

  // `?` opens the shortcut cheatsheet — but only when it isn't a character
  // being typed, so it never eats a question mark in a document or a field.
  const [showShortcuts, setShowShortcuts] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (
        el?.isContentEditable ||
        el?.tagName === "INPUT" ||
        el?.tagName === "TEXTAREA" ||
        el?.tagName === "SELECT"
      )
        return;
      e.preventDefault();
      setShowShortcuts(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const confirmLogout = useCallback(async () => {
    setLogoutPending(true);
    try {
      await logout(); // reloads the page (identity-switch.ts)
    } finally {
      setLogoutPending(false);
    }
  }, [logout]);

  const refreshLicense = useCallback(async () => {
    try {
      const status = await getLicenseStatus();
      setLicenseStatus(status);
    } catch {
      // Endpoint unreachable — fall through to normal app; the rest of the
      // UI will surface a connection error on its own fetches.
      setLicenseStatus(null);
    } finally {
      setLicenseLoading(false);
    }
  }, []);

  // Probe GET /nests/:id once on mount. URL left intact so refresh re-probes.
  useEffect(() => {
    if (deepLinkProbe.status !== "loading") return;
    const params = new URLSearchParams(window.location.search);
    // A retry re-probes the id it failed on, which is no longer in the URL.
    const nestId = deepLinkProbe.nestId ?? nestIdFromLocation();
    if (!nestId) {
      setDeepLinkProbe({ status: "missing" });
      return;
    }
    // ?view=workflows is the one sub-page gated on a flag that arrives with
    // /health. Deciding before it lands read the flag as its `false` default
    // and silently dropped the parameter — the probe then settled on "ok", so
    // the re-run below found nothing left to do and the link opened Overview.
    // Wait for health for that link only; every other view resolves at once.
    // Channels are gated on a /health flag the same way.
    if (loading && ["workflows", "channels", "chat"].includes(nestViewFromLocation() ?? "")) return;
    // Re-runs if workflowPlaneEnabled resolves mid-probe (health may land after
    // this effect first fires); the cancel guard drops the stale navigation.
    let cancelled = false;
    (async () => {
      try {
        const { nest, permission, roles, myStewards, member, chat } = await qc.fetchQuery(reads.nest(nestId));
        if (cancelled) return;
        // Deep-link / refresh nav has no is_owner from a nest-list row, so
        // derive it from the authoritative permission — resolveNestPermission
        // returns "owner" only for the real owner. Hardcoding false here hid
        // owner-only UI (Nest settings) after a refresh, even for the owner.
        const isOwner = permission === "owner";
        // Public Docs Reader Mode strips the shell tabs (board/graph/
        // definitions) and swaps NestView for the docs reader — but ONLY for a
        // read-only caller. Owners/editors/reviewers/admins keep authoring.
        const readerMode = deriveNestCaps({
          roles: roles ?? [],
          permission,
          myStewards: (myStewards ?? []) as any,
          isOwner,
          isAdmin,
          readerMode: !!nest.reader_mode,
        }).isReaderView;
        setDeepLinkProbe({
          status: "ok",
          nestId: nest.id,
          nestName: nest.name,
        });
        // ?connect=1 (the welcome email's Connect link, and a browser that
        // opened the nest's MCP deep link): the nest opens with Connect showing.
        if (params.get("connect") === "1") setShowConnect(true);
        // ?doc=<nodeId> → open that document directly (the doc view's own
        // load surfaces a not-found error if the id is stale).
        const docId = params.get("doc");
        // In reader mode a doc link opens INSIDE the docs layout (nav +
        // outline), not the bare document page a collaborator would get.
        if (docId && docId !== "new" && readerMode) {
          arrive({
            page: "nest",
            nestId: nest.id,
            nestName: nest.name,
            isOwner,
            isAnonOwned: false,
            readerMode,
            readerDoc: docId,
          });
          return;
        }
        if (docId && docId !== "new") {
          arrive({
            page: "document",
            nestId: nest.id,
            nestName: nest.name,
            nodeId: docId,
            isOwner,
            isAnonOwned: false,
            // ?thread=<id> → open the doc with that comment thread focused.
            initialThreadId: params.get("thread") || undefined,
          });
          return;
        }
        // ?view=<sub> → land on a nest-scoped sub-page (shareable deep link).
        // edge-types stays gated on the flag so a shared link can't reach a
        // plane the server has disabled — it falls back to the nest view.
        // The view rides in the path (/nest/<id>/<segment>), legacy ?view= still
        // read. Registry pages resolve through their meta; a page whose gate
        // fails (workflows without the flag) falls back to the nest view.
        const sub = nestViewFromLocation();
        const subMeta = nestPageForPath(sub);
        const subPage =
          subMeta
            ? subMeta.visible && !subMeta.visible({ isReadOnly: false, isReaderView: false, canEditDocs: true, workflowPlaneEnabled, agentStreamEnabled, isMember: member === true, chatOn: chat })
              ? null
              : subMeta.viewPage
            : sub === "trace" ? "nest-trace"
            : null;
        // In reader mode the board / ontology-graph / definitions pages are
        // hidden — a deep link into one must not enter it (the tab is gone, but
        // the page state is top-level and would otherwise render the full
        // authoring view). Fall back to the nest page, same as an unknown ?tab.
        if (subPage && isViewBlockedInReaderMode(subPage, readerMode)) {
          arrive({
            page: "nest",
            nestId: nest.id,
            nestName: nest.name,
            isOwner,
            isAnonOwned: false,
            readerMode,
          });
          return;
        }
        // A nest page tab that moved into Setup (PO-1635): Workflows' old
        // Agents tab (?tab=agents) opens Setup on Agents.
        const movedToSetup = subPage ? retiredNestPageTarget(subPage, params.get("tab")) : undefined;
        if (movedToSetup) {
          arrive({
            page: "nest",
            nestId: nest.id,
            nestName: nest.name,
            isOwner,
            isAnonOwned: false,
            readerMode,
            tab: movedToSetup.tab,
            ...(movedToSetup.section ? { section: movedToSetup.section } : {}),
          });
          return;
        }
        if (subPage) {
          arrive({
            page: subPage,
            nestId: nest.id,
            nestName: nest.name,
            isOwner,
            isAnonOwned: false,
            readerMode,
            ...(subPage === "structure" && params.get("folder") ? { folder: params.get("folder")! } : {}),
            // ?channel=&thread= → that channel with that thread open (a My Work
            // mention, a copied link, a reload).
            ...(subPage === "channels"
              ? (({ channel, thread }) => ({ channel: channel ?? undefined, thread: thread ?? undefined }))(
                  readChannelDeepLink(window.location.search),
                )
              : {}),
          } as View);
          return;
        }
        arrive({
          page: "nest",
          nestId: nest.id,
          nestName: nest.name,
          isOwner,
          isAnonOwned: false,
          readerMode,
          // ?tab=<slug> → open on that NestView tab. Unknown slugs are
          // dropped rather than passed through, so a stale link can't leave
          // Radix with a value that matches no trigger (blank content area).
          // A retired slug opens what replaced it (PO-1627): ?tab=activity,
          // review and external-edits open Stream; settings, collaborators
          // and instructions open Setup on that section.
          ...(() => {
            // /nest/<id>/setup[/memory[/<rule>]] opens Setup (on Memory, PRD Story 1).
            const memory = noteMemoryPath(window.location.pathname);
            const target =
              sub === "setup"
                ? nestTabTarget("setup", memory ? "memory" : params.get("section"))
                : nestTabTarget(params.get("tab"), params.get("section"));
            return target ? { tab: target.tab, ...(target.section ? { section: target.section } : {}) } : {};
          })(),
          // ?tab=review&review=<node> (the link in a review email or Slack
          // post) → that document, where the draft is reviewed, not the first
          // change in the queue (PO-1678). Carried on the view as well as the
          // URL, because the URL sync drops ?review=.
          initialReview: reviewIdFromSearch(window.location.search) ?? undefined,
        });
      } catch {
        if (!cancelled) setDeepLinkProbe({ status: "unreachable", nestId });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deepLinkProbe.status, workflowPlaneEnabled, agentStreamEnabled, loading]);

  // A nest link opened while signed out (a channel thread from a mention, a
  // document): the nest does not resolve for an anonymous caller, so the link
  // is parked, and reopened once the person is signed in (PO-1189). The link is
  // read before the URL sync below clears the unresolved nest from the bar.
  const landedOnRef = useRef<string | null>(
    typeof window !== "undefined" && nestIdFromLocation()
      ? window.location.pathname + window.location.search
      : null,
  );
  useEffect(() => {
    if (deepLinkProbe.status !== "unreachable" || loading || authenticated || authMode !== "key") return;
    if (landedOnRef.current) {
      parkNestReturn(landedOnRef.current);
      // Keep the link in the address bar as ?next= (PO-1200): a reload, a new
      // tab or a sign-in that leaves the page still finds it.
      const at = signInAddress(landedOnRef.current);
      if (at !== "/" && !nextFromSearch(window.location.search)) window.history.replaceState(window.history.state, "", keepPageFrame(at, window.location.search));
    }
    landedOnRef.current = null;
  }, [deepLinkProbe.status, loading, authenticated, authMode]);
  useEffect(() => {
    // A pane goes only where its own address says.
    if (loading || !authenticated || pageFrame.frameless) return;
    const back = takeNestReturn() ?? nextFromSearch(window.location.search);
    if (back && isLinkPage(back)) return window.location.assign(back);
    if (!back || nestIdFromLocation()) return;
    window.history.replaceState(null, "", back);
    setDeepLinkProbe({ status: "loading" });
  }, [authenticated, loading]);

  // A channel is a node, so search, a wikilink or a card can address it as a
  // document. While channels are on, a person on the nest gets the channel's
  // conversation instead (PO-1189). The document view waits for the answer so
  // the node's page never flashes first; anyone else, and any plain document
  // filed under channels/, opens as the document it is.
  const channelDocKey =
    view.page === "document" && agentStreamEnabled && channelNameOfDoc(view.nodeId)
      ? `${view.nestId}/${view.nodeId}`
      : null;
  const [plainDocKey, setPlainDocKey] = useState<string | null>(null);
  const channelDocPending = channelDocKey !== null && plainDocKey !== channelDocKey;
  useEffect(() => {
    if (!channelDocKey) return;
    const v = viewRef.current;
    if (v.page !== "document") return;
    let cancelled = false;
    void channelForDocument(v.nestId, v.nodeId).then((channel) => {
      if (cancelled) return;
      if (!channel) {
        setPlainDocKey(channelDocKey);
        return;
      }
      // In place of the document's entry, so Back does not return to an
      // address that would only send the person here again.
      replaceNextRef.current = true;
      setViewNow({
        page: "channels",
        nestId: v.nestId,
        nestName: v.nestName,
        isOwner: v.isOwner,
        isAnonOwned: v.isAnonOwned,
        channel,
        thread: v.initialThreadId,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [channelDocKey]);

  // The address of a view. `search` is the query it is written over: what is
  // not the view's own stays.
  const addressOf = (view: View, search: string): { path: string; qs: string } => {
    const params = new URLSearchParams(search);
    // The nest rides in the path (/nest/<id>), never the query — a legacy
    // ?nest= that got us here is dropped once the path form is written.
    params.delete("nest");
    // The selected channel and open thread ride in the query on the Channels
    // page and nowhere else.
    if (view.page !== "channels") params.delete("channel");
    let pathNestId: string | null = null;
    let pathView: string | null = null;
    if (view.page === "document") {
      pathNestId = view.nestId;
      if (view.nodeId && view.nodeId !== "new") params.set("doc", view.nodeId);
      else params.delete("doc");
      // Keep the focused-thread deep link shareable; drop it otherwise so a
      // stale ?thread doesn't leak onto the next document.
      if (view.initialThreadId) params.set("thread", view.initialThreadId);
      else params.delete("thread");
      params.delete("view");
      params.delete("tab");
      params.delete("review");
    } else if (view.page === "nest") {
      pathNestId = view.nestId;
      if (view.readerMode && view.readerDoc) params.set("doc", view.readerDoc);
      else params.delete("doc");
      params.delete("thread");
      params.delete("view");
      // No tab: the nest opens on its owner's choice (PO-1627), so a plain
      // /nest/<id> link stays plain. A view someone picked is written, even
      // Documents, so a copied link opens what they were looking at.
      if (view.tab) params.set("tab", view.tab);
      else params.delete("tab");
      // Setup's section, or Stream's filter (PO-1629).
      if ((view.tab === "setup" || view.tab === "stream") && view.section) params.set("section", view.section);
      else params.delete("section");
      // ?review=<node> opens that document (NestView); it is not kept.
      params.delete("review");
    } else if (
      // Nest views ride in the path (/nest/<id>/<segment>) — the registry
      // page owns its segment; trace is the one non-registry sub-page.
      view.page === "ontology-graph" ||
      view.page === "workflows" ||
      view.page === "definitions" ||
      view.page === "structure" ||
      view.page === "board" ||
      view.page === "channels" ||
      view.page === "nest-trace"
    ) {
      pathNestId = view.nestId;
      pathView = view.page === "nest-trace" ? "trace" : nestPageForView(view.page)?.path ?? null;
      if (view.page === "structure" && view.folder) params.set("folder", view.folder);
      else params.delete("folder");
      params.delete("doc");
      // Dropping ?thread= here is what broke the My Work jump (PO-1189): the
      // Channels page owns it together with ?channel=.
      if (view.page === "channels") writeChannelParams(params, view);
      else params.delete("thread");
      params.delete("tab");
      params.delete("section");
      params.delete("view");
      params.delete("review");
    } else {
      params.delete("doc");
      params.delete("thread");
      params.delete("view");
      params.delete("tab");
      // My Work names the change open beside its list (PO-1825).
      if (view.page === "dashboard" && view.tab === "my-work" && view.openReview) params.set("review", myWorkReviewParam(view.openReview));
      else params.delete("review");
    }
    const query = params.toString();
    const path =
      view.page === "dashboard" ? appPath(view.tab) : nestPath(pathNestId, pathView);
    return { path, qs: query ? `?${query}` : "" };
  };

  // Keep the URL in sync with the current view so documents (and nests) are
  // shareable — paste the address bar and the recipient lands on the same doc.
  // The probe above consumes ?nest / ?doc on load, so we must NOT rewrite the
  // URL while it's still "loading", or we'd clobber the params before it reads
  // them. ?doc is omitted for unsaved ("new") documents.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (deepLinkProbe.status === "loading") return;
    // The OAuth authorize page shows the login form at its own URL; rewriting
    // it would drop the params the reload after sign-in needs.
    if (isOAuthPath(window.location.pathname)) return;
    // An unresolved ?nest is dropped from the address bar as soon as its error
    // screen goes up (CU-wdqcq01e70): leaving it there made every refresh — and
    // any link copied off that screen — land back on the same dead end. The id
    // rides in the probe state instead, so "Try again" still has one.
    const { path, qs } = addressOf(view, window.location.search);
    const next = path + qs + window.location.hash;
    const current =
      window.location.pathname + window.location.search + window.location.hash;
    const key = historyKey(path, view);
    const forceReplace = replaceNextRef.current;
    replaceNextRef.current = false;
    // `view` rides as the entry's state so the popstate handler below can
    // restore it without re-deriving it from the URL. Which write, and why,
    // is historyWrite's (lib/view-history.ts): a channel link opened directly
    // already has the right address, so its entry is stamped with the view;
    // the next channel or thread then adds a Back stop and Back restores it.
    const write = historyWrite({
      next,
      current,
      prevKey: lastNodeKeyRef.current,
      key,
      state: window.history.state,
      forceReplace,
      stampable: view.page === "channels",
    });
    if (write === "push") window.history.pushState(view, "", next);
    else if (write !== "none") window.history.replaceState(view, "", next);
    lastNodeKeyRef.current = key;
  }, [view, deepLinkProbe.status]);

  // A deep link followed while signed out (PO-1391). A private nest does not
  // resolve for a stranger, so the probe ends "unreachable", the effect above
  // drops the link from the address bar and the sign-in form shows. When the
  // person then signs in, put the link back and probe again as them: they land
  // on the nest or document they were sent, not on Home (the nest list or the
  // first-run welcome screen) or a "no access" page. Declared after the URL
  // sync so its address is the one left standing. The helper only returns the
  // address this page was opened on; the parked one is checked again on take.
  const entryLinkRef = useRef<string | null>(typeof window === "undefined" ? null : entryDeepLink());
  const wasSignedInRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (loading) return;
    const wasSignedIn = wasSignedInRef.current;
    wasSignedInRef.current = authenticated;
    const link = deepLinkToRetryAfterSignIn({
      probeStatus: deepLinkProbe.status,
      entryLink: entryLinkRef.current,
      wasSignedIn,
      signedIn: authenticated,
    });
    // A sign-in that left the page (PromptOwl, Google, single sign-on) comes
    // back to Home on a fresh load: open the link parked before leaving.
    const parked =
      !link &&
      deepLinkToOpenOnReturn({
        sessionKnown: true,
        signedIn: authenticated,
        firstLook: wasSignedIn !== true,
        probeStatus: deepLinkProbe.status,
        pathname: window.location.pathname,
        search: window.location.search,
      })
        ? takeParkedDeepLink()
        : null;
    const open = link ?? parked;
    if (!open) return;
    // Once: a second sign-in in this tab (another account) starts from Home.
    entryLinkRef.current = null;
    clearParkedDeepLink();
    window.history.replaceState(window.history.state, "", open);
    setDeepLinkProbe({ status: "loading" });
    // deepLinkProbe.status is read, not watched: only a sign-in triggers this.
  }, [authenticated, loading]);

  // Park the link while the sign-in form is up, so it also survives a sign-in
  // that leaves the page. Only for a signed-out visitor whose link did not
  // resolve: a signed-in person's dead link is not something to come back to.
  useEffect(() => {
    if (loading || authenticated || authMode !== "key") return;
    if (deepLinkProbe.status !== "unreachable") return;
    parkDeepLink(entryLinkRef.current);
  }, [loading, authenticated, authMode, deepLinkProbe.status]);

  // Browser Back/Forward past a pushed node entry: restore the view that was
  // current when it was written, instead of leaving the address bar and the
  // rendered page disagreeing. Entries without a `view`-shaped state (a fresh
  // load, DocumentEditor's dirty-leave placeholder) are left for their own
  // handler — DocumentEditor's popstate listener owns the leave-guard case.
  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const state = e.state as View | null;
      if (state && typeof state === "object" && "page" in state) {
        lastNodeKeyRef.current = historyKey(window.location.pathname, state);
        setViewNow(state);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Reader mode is a property of the nest and the caller, not of how the user
  // navigated here. The deep-link probe seeds view.readerMode for the first
  // paint; the nest-scoped fetch below resolves it for every other entry point
  // (dashboard, back arrow, wiki-link nav), which never carried it.
  const [nestIsReaderView, setNestIsReaderView] = useState<boolean | null>(null);
  // The nest's reader branding (nest.branding). Applied to the shell's header
  // and footer only while the caller is actually in reader mode.
  const [nestBranding, setNestBranding] = useState<NestBranding | null>(null);
  const readerMode = isNestScoped(view)
    ? (nestIsReaderView ?? view.readerMode ?? false)
    : false;

  // Reader-mode render guard: the board / ontology-graph / definitions pages
  // are hidden in reader mode, but they are top-level view.page states, so a
  // reader who reaches one another way (a stale in-app link, a restored state)
  // would otherwise land on the full authoring page. Redirect to the nest page
  // — the deep-link probe already blocks the URL entry point; this closes the
  // remaining paths. The render conditionals also require !readerMode, so
  // the hidden page never paints for the frame before this effect corrects it.
  useEffect(() => {
    if (
      isNestScoped(view) &&
      isViewBlockedInReaderMode(view.page, readerMode)
    ) {
      arrive({
        page: "nest",
        nestId: view.nestId,
        nestName: view.nestName,
        isOwner: view.isOwner,
        isAnonOwned: view.isAnonOwned,
        readerMode,
      });
    }
  }, [view, readerMode]);

  // Caller's write access on the nest currently in view, for gating the
  // Workflows tab (an execution plane — every action inside it mutates).
  // null = not resolved yet; the tab stays hidden until we know, so a viewer
  // never sees it flash. getNest is cached, so this shares NestView's fetch.
  // "nestId" in view: the five switcher pages plus the document and trace
  // pages — the sidebar shows on all of them and needs the same caps.
  const nestScopedId = "nestId" in view ? view.nestId : null;
  const nestScopedIsOwner = "nestId" in view ? view.isOwner : false;
  const [nestCanEdit, setNestCanEdit] = useState<boolean | null>(null);
  // Whether the caller is a person added to the nest (GET /nests/:id member):
  // Channels are listed for members only. null = not resolved yet.
  const [nestIsMember, setNestIsMember] = useState<boolean | null>(null);
  // The nest's own chat answer (GET /nests/:id chat, C2); undefined on an older server.
  const [nestChat, setNestChat] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    setNestCanEdit(null);
    setNestIsMember(null);
    setNestChat(undefined);
    setNestIsReaderView(null);
    setNestBranding(null);
    if (!nestScopedId) return;
    let cancelled = false;
    qc.fetchQuery(reads.nest(nestScopedId))
      .then((meta: any) => {
        if (cancelled) return;
        const caps = deriveNestCaps({
          roles: meta?.roles ?? [],
          permission: meta?.permission ?? null,
          myStewards: meta?.myStewards ?? [],
          isOwner: nestScopedIsOwner,
          isAdmin,
          readerMode: !!meta?.nest?.reader_mode,
        });
        setNestCanEdit(caps.canEditDocs);
        setNestIsMember(meta?.member === true);
        setNestChat(typeof meta?.chat === "boolean" ? meta.chat : undefined);
        setNestIsReaderView(caps.isReaderView);
        setNestBranding(meta?.nest?.branding ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setNestCanEdit(false);
        setNestIsMember(false);
        setNestIsReaderView(false);
      });
    return () => {
      cancelled = true;
    };
  }, [nestScopedId, nestScopedIsOwner, isAdmin]);

  // A read-only caller who deep-links ?view=workflows would otherwise sit on a
  // page whose tab isn't in the strip. Bounce once caps actually resolve —
  // never while they're still null, or writers would get bounced mid-load.
  useEffect(() => {
    if (view.page === "workflows" && nestCanEdit === false) {
      setView({
        page: "nest",
        nestId: view.nestId,
        nestName: view.nestName,
        isOwner: view.isOwner,
        isAnonOwned: view.isAnonOwned,
      });
    }
  }, [view, nestCanEdit]);

  // Header breadcrumb. App owns the base — Home, and the nest when inside
  // one — from the view; the page owns the tail through useBreadcrumb()
  // (the document page passes its title). A page that set nothing gets an
  // automatic leaf: the registry label on the dashboard, the view's name in
  // a nest. Only the dashboard's root page has no "Home" in front of it.
  const pageTail = useBreadcrumbTail();
  const crumbs = useMemo<Crumb[]>(() => {
    const home: Crumb = { label: "Home", go: () => setView({ page: "dashboard" }) };
    if (view.page === "dashboard") {
      const page = visibleAppPage(view.tab, pageCaps);
      if (pageTail.length) return [home, ...pageTail];
      return page.id === DEFAULT_PAGE_ID ? [{ label: page.label }] : [home, { label: page.label }];
    }
    if ("nestId" in view) {
      const nest: Crumb = {
        label: view.nestName,
        go: () =>
          setView({
            page: "nest",
            nestId: view.nestId,
            nestName: view.nestName,
            isOwner: view.isOwner,
            isAnonOwned: view.isAnonOwned,
          }),
      };
      if (pageTail.length) return [home, nest, ...pageTail];
      const leaf =
        view.page === "nest"
          ? NEST_TAB_LABELS[view.tab ?? DEFAULT_NEST_TAB] ?? NEST_TAB_LABELS[DEFAULT_NEST_TAB]
          : view.page === "document" ? "Document"
          : view.page === "nest-trace" ? "Trace"
          : nestPageForView(view.page)?.label ?? "";
      // Every place in a nest names it: Home › Fernhill › Stream, as Chat,
      // Board and Setup do. "Home › Stream" alone read like a page of its own
      // beside Chat's cross-nest Stream.
      return [home, nest, { label: leaf }];
    }
    if (view.page === "docs") return [home, { label: "Docs" }];
    return pageTail.length ? [home, ...pageTail] : [];
  }, [view, setView, pageTail, isAdmin, authMode, mcpOauthEnabled, docStreamEnabled, surfacesEnabled]);

  // Browser alerts (PO-1542): a click opens the place through the same
  // navigation My Work uses; nothing alerts for what is open and in focus.
  const appNavRef = useRef<AppNav | null>(null);
  // One event path for every count that shows what waits on me (PO-1681).
  useWorkEvents(authenticated || authMode === "open", adminStatus?.me?.email ?? null);
  // The email gate's "I'm here" and the browser's time zone (prd-s4 §5, §6).
  useEmailPresence(authenticated && authMode !== "open" && emailConfigured);
  const alertCount = useBrowserAlerts({
    me: adminStatus?.me?.email ?? null,
    open: (t) => {
      const nav = appNavRef.current;
      if (!nav) return;
      if (t.kind === "channel") nav.openChannel(t.nestId, t.nestName, t.channel, t.thread, t.message);
      else if (t.kind === "document") nav.openReview(t.nestId, t.nestName, t.nodeId, t.thread ? { thread: t.thread } : undefined);
      else if (t.kind === "review") nav.openReviewPane(t.nestId, t.nestName, t.nodeId);
      else setView({ page: "dashboard", tab: "my-work" });
    },
    isViewing: (t) => {
      const v = viewRef.current;
      if (t.kind === "channel") return v.page === "channels" && v.nestId === t.nestId && v.channel === t.channel;
      if (t.kind === "document" || t.kind === "review") return v.page === "document" && v.nestId === t.nestId && v.nodeId === t.nodeId;
      return false;
    },
  });

  // Tab title follows the breadcrumb. A branded reader sets its own (BrandTitle).
  // Alerts shown while the tab was away put their count in front.
  const pageTabTitle = tabTitleWithCount(tabTitle(crumbs), alertCount);
  const brandedReader = readerMode && !!nestBranding;
  useEffect(() => {
    if (!brandedReader) document.title = pageTabTitle;
  }, [pageTabTitle, brandedReader]);

  // The header ribbon. My Work and My Drafts are workspace pages. Browse and
  // Instructions open a tab of the nest that is open right now, so they carry
  // that nest's identity rather than whichever nest the app opened last.
  // The nest a nest action (Instructions, New document) applies to when no nest
  // is open: the last one you had open, else your first.
  const resolveTargetNest = useCallback(async () => {
    if (lastNestRef.current) return lastNestRef.current;
    const list = await qc.fetchQuery(reads.nestList()).catch(() => null);
    const n: any = list?.nests?.[0];
    return n
      ? { nestId: String(n.id), nestName: String(n.name ?? n.id), isOwner: !!n.is_owner, isAnonOwned: false }
      : null;
  }, [qc]);
  const ribbonGo = useCallback((key: RibbonKey) => {
    const current = viewRef.current;
    const target = ribbonTarget(key);
    setView({
      page: "dashboard",
      tab: target.tab,
      // Back from My Work returns to where the ribbon was clicked.
      returnTo: current.page === "dashboard" && current.tab === target.tab ? current.returnTo : current,
    });
  }, [setView]);

  // What a dashboard page can do to the app. Pages read it with useAppNav()
  // instead of props, so App renders every page the same way.
  const appNav = useMemo<AppNav>(() => {
    // Leaving the page a row was clicked on for a page about one nest: the
    // caller's real rights there come from the cached nest read, never a
    // guess. One path for every row that opens a nest page. A document opened
    // from My Work used to be told "you own this nest", so a reviewer who can
    // only read got Share, Prime and Save draft, each refused by the server
    // (#768 walk-through W-6). The current entry gets its view first: a page
    // opened directly (a bookmark, a reload, the first page after sign-in)
    // has none, and the first move away would reuse it, so Back left the app
    // (W-12).
    const withNestCaps = (nestId: string, open: (caps: { isOwner: boolean; isAnonOwned: boolean }) => void, toChat = false) => {
      // As in openSearchHit: a new window opens in the click, and needs no caps.
      if (pageFrame.frameless && !toChat) return open({ isOwner: false, isAnonOwned: false });
      if (needsViewStamp(window.history.state)) {
        window.history.replaceState(viewRef.current, "", window.location.href);
      }
      void qc
        .fetchQuery(reads.nest(nestId))
        .then((meta) => ({ isOwner: meta.permission === "owner", isAnonOwned: meta.nest.user_id === ANON_USER_ID }))
        .catch(() => ({ isOwner: false, isAnonOwned: false }))
        .then(open);
    };
    return {
      openNest: (id, name, isOwner, isAnonOwned, isArchived, tab) =>
        setView({ page: "nest", nestId: id, nestName: name, isOwner, isAnonOwned, isArchived, ...(tab ? { tab } : {}) }),
      openReview: (nestId, nestName, nodeId, opts) => {
        const returnTo = viewRef.current;
        withNestCaps(nestId, (caps) =>
          setView({
            page: "document",
            nestId,
            nestName,
            nodeId,
            ...caps,
            initialThreadId: opts?.thread,
            read: opts?.read,
            returnTo,
          }),
        );
      },
      openReviewPane: (nestId, _nestName, nodeId) =>
        setView({
          page: "dashboard",
          tab: "my-work",
          openReview: { nestId, nodeId },
          returnTo: viewRef.current,
        }),
      // A channel mention in My Work: in-app, straight to the thread.
      openChannel: (nestId, nestName, channel, thread, message) =>
        withNestCaps(nestId, (caps) =>
          setView({ page: "channels", nestId, nestName, ...caps, channel: channel ?? undefined, thread: thread ?? undefined, message: (thread && message) || undefined }),
          true,
        ),
      // Home rail (PO-1628): a decision opens its nest's Stream; a task its
      // card on that nest's Board (EX-31).
      openPage: (tab, opts) => setView({ page: "dashboard", tab, ...(opts?.section ? { section: opts.section } : {}) }),
      openNestTab: (nestId, nestName, tab) => withNestCaps(nestId, (caps) => setView({ page: "nest", nestId, nestName, ...caps, tab })),
      openTask: (nestId, nestName, nodeId) =>
        withNestCaps(nestId, (caps) => setView({ page: "board", nestId, nestName, ...caps, focusCard: nodeId })),
      manageKeys: () => setView({ page: "dashboard", tab: "api-keys" }),
      // The nest's New dialog, as the top bar's New document opens it (PO-1615).
      openNewDocument: (nestId, nestName, isOwner) =>
        setView({ page: "nest", nestId, nestName, isOwner, isAnonOwned: false, tab: "documents", newDocRequest: Date.now() }),
    };
  }, [setView, qc]);
  appNavRef.current = appNav;
  const dashReturnTo = view.page === "dashboard" ? view.returnTo : undefined;
  const dashOpenReview = view.page === "dashboard" ? view.openReview : undefined;
  const dashSection = view.page === "dashboard" ? view.section : undefined;
  const dashboardNav = useMemo<AppNav>(
    () => ({
      ...appNav,
      ...(dashReturnTo ? { goBack: () => setView(dashReturnTo) } : {}),
      initialReview: dashOpenReview ?? null,
      initialSection: dashSection ?? null,
      selectReview: (rev, opts) => {
        const cur = viewRef.current;
        if (cur.page !== "dashboard") return;
        if (opts?.replace) replaceNextRef.current = true;
        setView({ ...cur, openReview: rev ?? undefined });
      },
    }),
    [appNav, dashReturnTo, dashOpenReview, dashSection, setView],
  );

  // The nest trace is the Activity tab's "API and agent calls" view now.
  useEffect(() => {
    if (view.page !== "nest-trace") return;
    try {
      const u = new URL(window.location.href);
      u.searchParams.set("seg", "calls");
      window.history.replaceState(window.history.state, "", u);
    } catch {
      /* the tab still opens on its default view */
    }
    setView({
      page: "nest",
      nestId: view.nestId,
      nestName: view.nestName,
      isOwner: view.isOwner,
      isAnonOwned: view.isAnonOwned,
      // The activity log is a Setup section now (PO-1627).
      tab: "setup",
      section: "activity",
    });
  }, [view, setView]);

  // Back out of the nest entirely. Shared by all five nest-scoped pages —
  // their back arrows used to return to the nest page, but the view switcher
  // makes that a tab click, so back now means "leave this nest". It lands on
  // All nests, the list the nest was picked from ("Back to nests"): Home is
  // Chat plus a rail since PO-1628, so landing there read as a wrong turn.
  const leaveNest = useCallback(() => {
    // Drop the nest from the URL so refresh doesn't re-enter it.
    if (typeof window !== "undefined" && nestIdFromLocation()) {
      const params = new URLSearchParams(window.location.search);
      params.delete("nest");
      const qs = params.toString();
      window.history.replaceState(
        {},
        "",
        nestPath(null) + (qs ? `?${qs}` : "") + window.location.hash,
      );
    }
    // Unauth → bounce to Login (Dashboard would 401).
    if (!authenticated && authMode === "key") {
      setDeepLinkProbe({ status: "missing" });
    }
    setView({ page: "dashboard", tab: "nests" });
  }, [authenticated, authMode]);

  // One-click PromptOwl SSO (GET /auth/sso) bounces back to "/?sso_error=<code>"
  // when a ticket can't be redeemed (bad/expired/replayed ticket, wrong
  // audience, rate limit, sign-in gate) or when this community doesn't support
  // SSO at all (no shared secret on a self-hosted deploy → "not_supported").
  // Surface a human-readable toast and strip the param so a refresh doesn't
  // re-fire it.
  //
  // The module-level guard + deferred toast handle React StrictMode's dev
  // double-mount: the effect fires twice, and a toast queued synchronously in
  // the first pass is dropped when sonner's <Toaster> remounts. The guard runs
  // the body exactly once per page load (each SSO redirect is a full
  // navigation, so it resets), and the setTimeout lets the toast land after the
  // mount churn settles so it actually renders.
  useEffect(() => {
    if (typeof window === "undefined" || ssoErrorHandled) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("sso_error");
    if (!code) return;
    ssoErrorHandled = true;

    params.delete("sso_error");
    const qs = params.toString();
    window.history.replaceState(
      {},
      "",
      window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash,
    );

    const messages: Record<string, string> = {
      not_supported: "One-click sign-in isn't available on this community.",
      missing_ticket: "The sign-in link was incomplete. Try again from PromptOwl.",
      invalid_ticket: "The sign-in link is invalid or has expired. Try again from PromptOwl.",
      bad_audience: "This sign-in link was issued for a different community.",
      ticket_used: "This sign-in link was already used. Start again from PromptOwl.",
      rate_limited: "Too many sign-in attempts. Wait a moment and try again.",
      sign_in_restricted: "Sign-in is restricted on this community. Contact an admin.",
      service_error: "Something went wrong signing you in. Please try again.",
      // OIDC SSO (GET /auth/oidc/*) reuses the same ?sso_error= channel.
      disabled: "Single sign-on is turned off on this server.",
      not_configured: "Single sign-on isn't fully configured. Contact your admin.",
      discovery_failed: "Couldn't reach the identity provider. Try again, or contact your admin.",
      provider_error: "Your identity provider declined the sign-in. Try again.",
      state_mismatch: "The sign-in attempt expired or didn't match this browser. Try again.",
      exchange_failed: "Sign-in couldn't be completed with the identity provider. Try again.",
      invalid_token: "The identity provider returned an invalid sign-in token. Try again.",
      domain_not_allowed: "Your email domain isn't allowed on this server. Contact your admin.",
      email_not_verified: "Your identity provider reports your email address as unverified. Verify it with your provider, then try again.",
      not_invited: "No account exists for your email on this server. Ask your admin for an invite.",
    };
    const msg = messages[code] ?? "Sign-in failed. Please try again.";
    setTimeout(() => toast.error(msg), 0);
  }, []);

  useEffect(() => {
    refreshLicense();
    // Server-side watcher revokes sessions within seconds of a
    // deactivation, so the next API call this tab makes returns 401
    // and `auth:unauthorized` is the real-time signal that bounces us
    // to the setup screen. The 15-minute interval is a safety net for
    // idle tabs that aren't issuing any other requests.
    const interval = setInterval(refreshLicense, 15 * 60 * 1000);
    const onUnauth = () => {
      refreshLicense();
    };
    window.addEventListener("auth:unauthorized", onUnauth);
    return () => {
      clearInterval(interval);
      window.removeEventListener("auth:unauthorized", onUnauth);
    };
  }, [refreshLicense]);

  // Reset view on user-switch (logout/login). Skip initial null→email
  // (just auth resolving — would clobber deep-link view).
  const currentUserEmail = adminStatus?.me?.email ?? null;
  const prevUserEmailRef = useRef<string | null>(currentUserEmail);
  useEffect(() => {
    if (prevUserEmailRef.current === currentUserEmail) return;
    const wasLoggedIn = prevUserEmailRef.current !== null;
    prevUserEmailRef.current = currentUserEmail;
    if (wasLoggedIn) {
      // Not a navigation the user can be asked about — the session it belonged
      // to is already gone, so it skips the leave guard.
      setViewNow(pageFrame.frameless ? CHAT : { page: "dashboard" });
    }
  }, [currentUserEmail]);

  // The gates below draw a screen in place of the view; the pageview names it.
  const booting = loading || authMode === null || licenseLoading || deepLinkProbe.status === "loading";
  const licenseGate = !!licenseStatus && !licenseStatus.valid && licenseStatus.setup_required !== false;
  const loginGate =
    !authenticated &&
    authMode === "key" &&
    (deepLinkProbe.status !== "ok" || !("nestId" in view || view.page === "docs"));
  // One $pageview per app page, nest tab, nest and document, and per gate;
  // none while booting. No-op unless the server configured a PostHog key.
  const pageview =
    error || booting
      ? null
      : pageviewFor(
          view.page === "dashboard" ? { ...view, tab: view.tab ?? DEFAULT_PAGE_ID } : view,
          licenseGate || installingKey ? "license_setup" : loginGate ? "login" : null,
        );
  // Keyed on pageview.key alone, on purpose: props is a new object every
  // render, so depending on it would send a view per render, not per screen.
  useEffect(() => {
    if (pageview) track("$pageview", pageview.props);
  }, [pageview?.key]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-lg font-medium text-destructive">{error}</p>
          <p className="text-sm text-muted-foreground mt-1">
            Check that the community server is running.
          </p>
        </div>
      </div>
    );
  }

  if (booting) {
    return (
      // Branded, and worded as loading: a bare "Connecting..." on a blank page
      // read as a connection fault rather than a normal boot (CU-wdqcpzzzrr).
      <div className="min-h-screen flex items-center justify-center">
        <div className="flex flex-col items-center gap-3 animate-pulse">
          <img src={logoUrl ?? hootieIcon} alt="" className="h-10 w-10" />
          <span className="text-sm font-medium">ContextNest</span>
          <span className="text-xs text-muted-foreground">Loading your nests…</span>
        </div>
      </div>
    );
  }

  // Setup gate: a server that has never been licensed goes through install
  // before anything else loads. A workspace whose license LAPSED does not —
  // it stays open read-only, admins get the specifics in the license banner
  // (with "Install a new key" → the screen below), everyone else a neutral
  // line. setup_required is absent only on a pre-v2 server: keep the old gate.
  if (licenseGate) {
    return <LicenseSetupPage onActivated={refreshLicense} />;
  }
  if (installingKey) {
    return (
      <LicenseSetupPage
        onActivated={() => {
          setInstallingKey(false);
          refreshLicense();
        }}
        onCancel={() => setInstallingKey(false)}
      />
    );
  }

  // Logout chrome (confirm dialog + success toast) lives at the top of
  // the render tree so it survives the unmount/remount that happens when
  // logout flips `authenticated` and the app swaps to <Login />.
  const logoutChrome = (
    <>
      <Dialog
        open={logoutConfirm}
        onOpenChange={(open) => {
          if (!open && !logoutPending) setLogoutConfirm(false);
        }}
      >
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <LogOut className="h-4 w-4 text-muted-foreground" />
              Log out?
            </DialogTitle>
            <DialogDescription>
              You'll be signed out of this browser. Any unsaved edits in
              other tabs may be lost — save your work first.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setLogoutConfirm(false)}
              disabled={logoutPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmLogout}
              disabled={logoutPending}
            >
              {logoutPending ? "Logging out..." : "Log out"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One palette for both scopes: inside a nest it starts scoped to that
          nest and can widen to every nest, so the pick has to open whichever
          nest the row came from — openSearchHit does that for both. */}
      {showQuickOpen && canQuickOpen && (
        <QuickOpen
          nestId={
            view.page === "nest" || view.page === "document" || isNestScoped(view)
              ? view.nestId
              : undefined
          }
          nestName={
            view.page === "nest" || view.page === "document" || isNestScoped(view)
              ? view.nestName
              : undefined
          }
          nestOnly={!authenticated && authMode === "key"}
          onClose={() => setShowQuickOpen(false)}
          onSelect={(nodeId, result) => {
            setShowQuickOpen(false);
            // Reader mode has no editor to open — show the hit in the reader.
            if (view.page === "nest" && nestIsReaderView && result.kind === "node" && (result.nest_id ?? view.nestId) === view.nestId) {
              setView({ ...view, readerDoc: nodeId });
              return;
            }
            // A hit in the nest you are already in keeps the standing you were
            // admitted with (a public deep link isn't in the nest list, so
            // re-resolving it there would drop those capabilities).
            if (
              (view.page === "nest" || view.page === "document") &&
              result.kind === "node" &&
              (result.nest_id ?? view.nestId) === view.nestId
            ) {
              setView({
                page: "document",
                nestId: view.nestId,
                nestName: view.nestName,
                nodeId,
                isOwner: view.isOwner,
                isAnonOwned: view.isAnonOwned,
              });
              return;
            }
            void openSearchHit(result);
          }}
        />
      )}
      {/* Sits with the other always-mounted chrome so `?` works on every
          screen, not only inside a nest (CU-wdqcpzzzvk). */}
      {showShortcuts && (
        <ShortcutsDialog onClose={() => setShowShortcuts(false)} />
      )}
      {/* A refused write anywhere offers "Request access?" (CU-wdqcq041jn). */}
      <RequestAccessHost />
      {/* A mention of someone outside the nest offers an explicit invite (PO-1625). */}
      <MentionInviteHost />
      {/* A role change that raises someone's billed class asks first (CU-wdqcq04t06). */}
      <BillingConfirmHost />
    </>
  );

  // Unauth + key mode → Login, unless deep-link probe resolved a public nest
  // and the view is still that nest (or Docs) — dashboard pages need an account.
  if (loginGate) {
    return (
      <>
        <Login />
        {logoutChrome}
      </>
    );
  }

  // Board columns are fixed-width and scroll sideways, so the 6xl shell forces
  // horizontal scrolling long before the viewport runs out. Widen the whole
  // shell (header, tabs, main, footer) on that page so they stay aligned.
  // The document page is its own workspace — a sidebar and a document that
  // manage their own width — so the shell goes edge to edge there.
  const isDocPage = view.page === "document";
  // The nest sidebar (nests → views → documents) wraps every page inside a
  // nest — document, nest, board, graph, definitions, workflows, trace — so
  // moving between them never drops the index. Reader mode keeps its own
  // three-pane reader instead.
  const inNest = "nestId" in view && nestIsReaderView !== true;
  // The dashboard gets the same rail (every nest, none expanded) — it's the
  // app's navigation, not the nest's.
  // Docs (header button) is an app page too — same rail, full width.
  // A logged-out public reader gets no app rail: every page in it needs an account.
  const withSidebar =
    (authenticated || authMode !== "key") &&
    (inNest || view.page === "dashboard" || view.page === "docs");
  const showSidebar = withSidebar && !pageFrame.frameless && (!docSidebarCollapsed || docSidebarDrawer);
  // The left column is mounted whenever showSidebar is set, but on a phone it
  // is display:none until the drawer opens.
  const sidebarOnScreen = showSidebar && (isDesktop || docSidebarDrawer);
  // The account menu lives in two places that never show together: the foot
  // of the left column while that column is on screen, the header otherwise
  // (phones with the drawer closed, or a desktop with the sidebar hidden).
  // Mount exactly one: a hidden second copy is a second menu in the DOM, and
  // e2e strict locators on `user-menu-trigger` match both.
  const renderUserMenu = (inSidebar: boolean) =>
    adminStatus?.me ? (
      <UserMenu
        me={adminStatus.me}
        isAdmin={isAdmin}
        inSidebar={inSidebar}
        onShortcuts={() => setShowShortcuts(true)}
        onAccount={() => setView({ page: "dashboard", tab: "account" })}
        onSettings={
          appRail(pageCaps).groups.find((g) => g.id === "settings")?.pages[0]
            ? () => {
                const first = appRail(pageCaps).groups.find((g) => g.id === "settings")!.pages[0];
                setView({ page: "dashboard", tab: first.id });
              }
            : undefined
        }
        onHelp={() => setView({ page: "dashboard", tab: "guide" })}
        onLogout={requestLogout}
        onSwitchAccount={authMode === "key" ? switchAccount : undefined}
      />
    ) : null;

  const pageWidth =
    view.page === "board" ? "max-w-[1800px]" : "max-w-6xl";
  // Beside the sidebar the shell fills its flex column: `w-full`, and no
  // `mx-auto` — auto margins on a flex-column item shrink it to its content.
  // Without a sidebar the old centred page width applies; `w-full` keeps it
  // full width now that the shell column is a flex column too (PO-1168).
  const shellWidth = withSidebar ? "w-full max-w-none" : `${pageWidth} mx-auto w-full`;
  // Reader branding (CU-wdqcq02ptm): only for a caller in reader mode, and
  // only when the nest has any. Otherwise every value below is inert and the
  // shell renders exactly as before.
  const readerBrand = readerMode && isBranded(nestBranding) ? nestBranding : null;
  const readerBrandVars = readerBrand
    ? (brandingToCssVars(readerBrand, document.documentElement.classList.contains("dark") ? "dark" : "light") as CSSProperties)
    : undefined;
  const readerHeaderStyle =
    readerBrand?.header_bg_color
      ? { backgroundColor: "var(--reader-header-bg)", color: "var(--reader-header-fg)", borderColor: "transparent" }
      : undefined;

  return (
    // Every page, and Hootie and the chat launcher beside them, gets the app's
    // navigation from this one provider: a Hootie card (What shaped this
    // answer, a view) can be drawn on any page, a channel thread included
    // (#776 walk 2 B-1: the Chat page had none, and a thread holding a Hootie
    // answer replaced the page with an error). The dashboard adds its own
    // Back and arrival state on top (dashboardNav).
    <AppNavProvider value={appNav}>
    <div
      className={cn(
        withSidebar ? "flex min-h-screen items-stretch bg-background" : "min-h-screen bg-background",
        "transition-[padding] duration-200",
      )}
      // --hootie-inset: the open Hootie panel's width on wide screens, so the
      // page sits beside it instead of under it (HootiePanel sets it).
      // --app-header: a pane has none, so Chat takes its height too.
      style={{ ...readerBrandVars, ...(pageFrame.frameless ? { "--app-header": "0px" } : {}), paddingRight: "var(--hootie-inset, 0px)" }}
    >
      {/* The sidebar is a full-height column beside the whole shell — header
          included — with the brand at its top, so header and rail read as one
          surface. It stays on the unreachable-nest screen too — that is exactly
          where the user needs a way back. */}
      {withSidebar && (
        <>
        {withSidebar && docSidebarDrawer && (
          <button
            type="button"
            className="fixed inset-0 z-40 bg-black/30 md:hidden"
            aria-label="Close sidebar"
            onClick={() => setDocSidebarDrawer(false)}
          />
        )}
        {showSidebar && (() => {
          const cur = view;
          const nestOf = (v: typeof cur) => ("nestId" in v ? v : null);
          return (
            <div
              className={
                docSidebarDrawer
                  ? "fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r bg-background shadow-xl md:static md:z-auto md:w-64 md:max-w-none md:shadow-none"
                  : "hidden w-64 shrink-0 border-r md:block"
              }
            >
              <div className="sticky top-0 h-screen max-h-screen">
                <DocumentSidebar
                  logoUrl={logoUrl ?? hootieIcon}
                  nestId={nestOf(cur)?.nestId ?? null}
                  nodeId={cur.page === "document" ? cur.nodeId : null}
                  onCollapse={() =>
                    docSidebarDrawer
                      ? setDocSidebarDrawer(false)
                      : setDocSidebarCollapsed(true)
                  }
                  onOpenDashboard={() => setView({ page: "dashboard" })}
                  dashboardTab={cur.page === "dashboard" ? visibleAppPage(cur.tab, pageCaps).id : null}
                  onOpenDashboardTab={(tab) => {
                    if (tab === "my-work") window.dispatchEvent(new Event("my-work:home"));
                    setView({ page: "dashboard", tab });
                  }}
                  chatNestId={cur.page === "channels" ? cur.nestId : null}
                  onOpenChat={(t) =>
                    setView({ page: "channels", nestId: t.nestId, nestName: t.nestName, isOwner: t.isOwner, isAnonOwned: t.isAnonOwned })
                  }
                  // No tab: the nest opens on the view its owner picked (PO-1627).
                  onOpenNest={(t) =>
                    setView({
                      page: "nest",
                      nestId: t.nestId,
                      nestName: t.nestName,
                      isOwner: t.isOwner,
                      isAnonOwned: t.isAnonOwned,
                    })
                  }
                  footer={
                    <>
                      {view.page !== "docs" && (
                        <button
                          type="button"
                          onClick={() => setView({ page: "docs" })}
                          title="API, MCP & CLI docs for agents"
                          className={`${ROW} ${ROW_IDLE}`}
                          data-testid="document-sidebar-docs"
                        >
                          <BookOpen className={ROW_ICON} />
                          Docs
                        </button>
                      )}
                      {sidebarOnScreen && renderUserMenu(true)}
                    </>
                  }
                  onOpenDocument={(t) => {
                    if (
                      cur.page === "document" &&
                      t.nestId === cur.nestId &&
                      t.nodeId === cur.nodeId
                    )
                      return;
                    setView({
                      page: "document",
                      nestId: t.nestId,
                      nestName: t.nestName,
                      nodeId: t.nodeId,
                      isOwner: t.isOwner,
                      isAnonOwned: t.isAnonOwned,
                    });
                  }}
                  onNewDocument={
                    !("nestId" in cur) || !mayCreateDocuments(nestCanEdit) || (cur.page === "document" && cur.nodeId === "new")
                      ? undefined
                      : (folder?: string) =>
                          setView({
                            page: "document",
                            nestId: cur.nestId,
                            nestName: cur.nestName,
                            nodeId: "new",
                            isOwner: cur.isOwner,
                            isAnonOwned: cur.isAnonOwned,
                            initialFolder: folder,
                          })
                  }
                />
              </div>
            </div>
          );
        })()}
        </>
      )}
      {/* A full-height column, so the footer's mt-auto pins the version line to
          the bottom of a short page (PO-1168). */}
      <div className={withSidebar ? "flex min-w-0 flex-1 flex-col" : "flex min-h-screen flex-col"}>
      {/* Header */}
      {/* `contents`: a sticky child only sticks within its parent's box, and
          <header> is exactly one row tall — so the row below must have the
          page column as its containing block, not the header. */}
      {!pageFrame.frameless && (
      <header className="contents">
        {/* The divider sits under the top row, not under the tabs — the tab
            row reads as part of the page below it, not a second bar. */}
        {/* Sticky: the breadcrumb and account row stay put while a page
            scrolls, and every in-page sticky bar (document toolbar, artifact
            toolbar, comment rails) offsets by this row's 4rem. */}
        <div
          className="sticky top-0 z-40 border-b border-border bg-card"
          style={readerHeaderStyle}
          data-reader-brand-header={readerHeaderStyle ? "" : undefined}
        >
        <div className={`${shellWidth} [container:topbar/inline-size] h-16 px-4 flex items-center justify-between gap-2`}>
          {/* min-w-0 so the breadcrumb truncates on a phone instead of
              pushing the account row past the window edge. */}
          <div className="flex min-w-0 flex-1 items-center gap-1">
          {/* The sidebar toggle lives in the app header so it exists on every
              page that has a sidebar: always on a phone (the rail is a drawer
              there), on a desktop only once the rail has been hidden. */}
          {withSidebar && (
            <Button
              variant="ghost"
              size="icon"
              className={`h-8 w-8 shrink-0${showSidebar ? " md:hidden" : ""}`}
              title="Show sidebar"
              aria-label="Show sidebar"
              data-testid="nest-sidebar-expand"
              onClick={() => {
                if (window.matchMedia("(max-width: 767px)").matches)
                  setDocSidebarDrawer(true);
                else setDocSidebarCollapsed(false);
              }}
            >
              <PanelLeft className="h-4 w-4" />
            </Button>
          )}
          <button
            onClick={() =>
              // In the reader the brand is the site's home: its home page, not the dashboard.
              setView(view.page === "nest" && nestIsReaderView ? { ...view, readerDoc: undefined } : { page: "dashboard" })
            }
            className={`flex shrink-0 items-center gap-2 hover:opacity-80${showSidebar ? " md:hidden" : ""}${withSidebar ? " max-sm:hidden" : ""}`}
          >
            {readerBrand ? (
              // Branded reader: the nest's logo (falling back to the server's
              // LOGO_URL, then the owl) and its site title (falling back to
              // the nest name), in place of the product mark.
              <>
                <img
                  src={readerBrand.logo_url || logoUrl || hootieIcon}
                  alt=""
                  className={`h-8 w-auto max-w-[9rem] object-contain${readerBrand.logo_url ? "" : " hidden min-[480px]:block"}`}
                />
                {/* On a phone one mark carries the brand — the nest's logo when
                    it has one, else its title — so search / docs / login fit. */}
                <span className={`max-w-[40vw] truncate font-semibold sm:max-w-[24rem]${readerBrand.logo_url ? " hidden min-[480px]:inline" : ""}`}>
                  {readerBrand.site_title || ("nestName" in view ? view.nestName : "")}
                </span>
              </>
            ) : (
              <>
                <img
                  src={logoUrl ?? hootieIcon}
                  alt="ContextNest"
                  className="h-7 w-7 object-contain"
                />
                <span className="font-semibold">ContextNest</span>
                {/* po-1758: a narrow bar has no room for the badge beside the
                    search box, so it goes rather than sit under it. 77rem, not
                    lg: New document gains its label at lg, and Linux fonts run wider. */}
                <Badge variant="secondary" className={`shrink-0 text-[10px] px-1.5 py-0${withSidebar ? " [@container_topbar_(max-width:76.99rem)]:hidden" : ""}`}>
                  Community
                </Badge>
              </>
            )}
          </button>
          {withSidebar && crumbs.length > 0 && (
            <nav aria-label="Breadcrumb" className="ml-1 flex min-w-0 items-center gap-1 text-sm" data-testid="header-breadcrumb">
              {crumbs.map((c, i) => {
                const last = i === crumbs.length - 1;
                return (
                  // On a phone only the current page shows: three crumbs cut to
                  // "H… › Ac… › O…" said nothing, and the page names the nest.
                  <span key={i} className={`flex min-w-0 items-center gap-1${last ? "" : " max-sm:hidden"}`}>
                    {i > 0 && <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-muted-foreground/60${last ? " max-sm:hidden" : ""}`} aria-hidden />}
                    {last || !c.go ? (
                      <span className={crumbLabelClass(last)} aria-current={last ? "page" : undefined}>{c.label}</span>
                    ) : (
                      <button type="button" onClick={c.go} className={`${crumbLabelClass(false)} hover:text-foreground`}>{c.label}</button>
                    )}
                  </span>
                );
              })}
            </nav>
          )}
          </div>

          {/* The ONE search entry point, on every page the palette works on,
              just before My Work. The Dashboard used to carry its own
              field-styled button, so the same feature looked like two
              (CU-wdqcq012uv). What differs
              between pages is scope, and the palette states that itself. */}
          {canQuickOpen && (
            <button
              onClick={() => setShowQuickOpen(true)}
              title={
                view.page === "dashboard"
                  ? "Search nests and documents (⌘K)"
                  : "Search this nest (⌘K)"
              }
              className={`flex shrink-0 items-center gap-2 h-9 w-9 justify-center ${withSidebar ? "bar-sm:w-36 bar-xl:w-44 bar-2xl:w-64 bar-sm:justify-start bar-sm:pl-3 bar-sm:pr-2" : "sm:w-44 lg:w-52 2xl:w-64 sm:justify-start sm:pl-3 sm:pr-2"} rounded-md border border-input bg-background text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors`}
              aria-label="Search"
              data-testid="global-search-trigger"
            >
              <Search className="h-4 w-4 shrink-0" />
              <span className={`hidden ${withSidebar ? "bar-sm:inline" : "sm:inline"} flex-1 text-left truncate`}>
                {view.page === "dashboard" ? "Search nests and documents…" : "Search this nest…"}
              </span>
              <kbd className={`hidden ${withSidebar ? "bar-sm:inline" : "sm:inline"} text-[10px] font-mono bg-muted text-muted-foreground px-1 py-0.5 rounded border border-border`}>
                ⌘K
              </kbd>
            </button>
          )}
          {withSidebar && adminStatus?.me && !readerMode && (
            <HeaderRibbon
              view={{
                page: view.page,
                tab: "tab" in view ? view.tab : undefined,
                nestId: "nestId" in view ? view.nestId : undefined,
                readerMode,
              }}
              nestName={"nestName" in view ? view.nestName : lastNestRef.current?.nestName}
              onGo={ribbonGo}
            />
          )}

          {adminStatus?.me && !readerMode && view.page !== "docs" && (
            <HeaderChat
              nestId={"nestId" in view ? view.nestId : null}
              onChatPage={view.page === "channels" || (view.page === "dashboard" && view.tab === "chat")}
              onOpenPage={() => setView({ page: "dashboard", tab: "chat" })}
            />
          )}
          {withSidebar && adminStatus?.me && !readerMode && (
            <div className="hidden md:block">
              <TopBarTools
                nestId={"nestId" in view ? view.nestId : undefined}
                isOwner={"isOwner" in view ? !!view.isOwner : false}
                activeView={
                  view.page === "nest"
                    ? (view.tab ?? DEFAULT_NEST_TAB)
                    : view.page === "document"
                      ? null
                      : nestPageForView(view.page)?.id ?? null
                }
                currentNodeId={view.page === "document" ? view.nodeId : null}
                onOpen={(v) => {
                  const cur = viewRef.current;
                  if (!("nestId" in cur)) return;
                  setView({
                    page: v.page,
                    nestId: cur.nestId,
                    nestName: cur.nestName,
                    isOwner: cur.isOwner,
                    isAnonOwned: cur.isAnonOwned,
                    readerMode,
                    ...(v.page === "nest" && v.tab ? { tab: v.tab } : {}),
                  } as View);
                }}
                onOpenNode={(nodeId) => {
                  const cur = viewRef.current;
                  if (!("nestId" in cur)) return;
                  setView({
                    page: "document",
                    nestId: cur.nestId,
                    nestName: cur.nestName,
                    nodeId,
                    isOwner: cur.isOwner,
                    isAnonOwned: cur.isAnonOwned,
                  });
                }}
                onPickNest={(n) => appNav.openNest(n.id, n.name, n.isOwner, false)}
                onNewDocument={() => {
                  void (async () => {
                    const cur = viewRef.current;
                    const t = "nestId" in cur ? cur : await resolveTargetNest();
                    if (!t) return;
                    setView({
                      page: "nest",
                      nestId: t.nestId,
                      nestName: t.nestName,
                      isOwner: t.isOwner,
                      isAnonOwned: t.isAnonOwned,
                      tab: "documents",
                      newDocRequest: Date.now(),
                    });
                  })();
                }}
                onConnect={() =>
                  "nestId" in view ? setShowConnect(true) : setView({ page: "docs" })
                }
              />
            </div>
          )}

          <div className="flex shrink-0 items-center gap-2">
            {/* Mode indicator — only when not logged-in (logged-in
                users see open-mode context inside the dropdown) */}
            {authMode === "open" && !adminStatus?.me && (
              <span className="hidden md:inline-flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded">
                <Info className="h-3 w-3" />
                Open mode
              </span>
            )}
            {/* Unauth deep-link visitor badge. */}
            {authMode === "key" && !authenticated && (
              <span className="hidden md:inline-flex items-center gap-1.5 text-xs text-blue-700 bg-blue-50 border border-blue-200 px-2 py-1 rounded">
                <Info className="h-3 w-3" />
                Public read-only
              </span>
            )}

            {view.page !== "docs" && (
              <Button
                variant="ghost"
                size="sm"
                className={showSidebar ? "md:hidden" : undefined}
                onClick={() => setView({ page: "docs" })}
                title="API, MCP & CLI docs for agents"
                aria-label="Docs"
              >
                <BookOpen className="h-3.5 w-3.5 sm:mr-1" />
                <span className="hidden sm:inline">Docs</span>
              </Button>
            )}

            {/* Graph / Definitions / Board / Workflows used to live here as
                four separate buttons. They are views OF a nest, not global
                actions, so they moved to the nest view switcher below — which
                also keeps them reachable from each other. */}

            {adminStatus?.me ? (
              sidebarOnScreen ? null : <div>{renderUserMenu(false)}</div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowAdminLogin(true)}
              >
                <Shield className="h-3.5 w-3.5 mr-1" />
                Login
              </Button>
            )}
          </div>
        </div>
        </div>

        {/* Nest view switcher — one row for every view of the current nest.
            Rendered on all five nest-scoped pages (not just the nest page) so
            Board ⇄ Graph is one click instead of a trip back through the nest.
            Lives inside <header> so the whole block is one surface with a
            single bottom border, rather than two stacked bars.
            Nest context is read straight off the view: every page in
            NEST_VIEWS carries the same nestId/nestName/isOwner/isAnonOwned. */}
        {/* Reader mode leaves a lone "Nest" tab once the authoring views are
            filtered out — a one-tab strip is chrome, not navigation. readerMode
            already implies a read-only caller (deriveNestCaps), so the
            workflows tab can never join it. */}
        {isNestScoped(view) && !readerMode && (
           <div
           className={`${shellWidth} px-4 py-2 overflow-x-auto flex items-center gap-2${
             showSidebar ? " md:hidden" : ""
           }`}
         >
            <Tabs
              value={view.page}
              onValueChange={(page) =>
                setView({
                  page,
                  nestId: view.nestId,
                  nestName: view.nestName,
                  isOwner: view.isOwner,
                  isAnonOwned: view.isAnonOwned,
                  readerMode,
                  isArchived: view.isArchived,
                } as View)
              }
            >
              <TabsList>
                {NEST_VIEWS.filter((v) => {
                  // Each registry page carries its own gate (meta.visible).
                  const meta = nestPageForView(v.page);
                  return !meta?.visible || meta.visible({ isReadOnly: nestCanEdit === false, isReaderView: !!readerMode, canEditDocs: nestCanEdit === true, workflowPlaneEnabled, agentStreamEnabled, isMember: nestIsMember === true, chatOn: nestChat });
                })
                  // Public Docs Reader Mode presents a clean, read-only docs
                  // view — the board, ontology graph and definitions authoring
                  // surfaces are hidden so a public reader sees only the docs.
                  .filter((v) => !readerMode || !isReaderHiddenView(v.page))
                  .map((v) => {
                  const Icon = v.icon;
                  return (
                    <TabsTrigger key={v.page} value={v.page} className="gap-1.5">
                      <Icon className="h-3.5 w-3.5" />
                      {v.label}
                      {v.beta && <BetaBadge />}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </div>
        )}
      </header>
      )}

      {/* Content */}
      {/* <main> owns page padding for every view — page roots must not add
          their own md:py-*, or one section sits lower than the next. */}
      {/* min-w-0 + clip: a page section that refuses to shrink (a nowrap row,
          a wide grid) must not widen the document. Page-level sideways scroll
          also drags fixed UI — toasts, dialogs — off the window, since their
          percentage boxes resolve against the wider block. `clip` (not
          `hidden`) keeps sticky headers inside pages working. */}
      <main
        className={`${shellWidth} min-w-0 overflow-x-clip${withSidebar ? "" : " px-4 py-4"}`}
      >
        {/* License specifics for admins; a neutral read-only line for
            everyone else, and only once the workspace is read-only. */}
        <LicenseBanner
          isAdmin={isAdmin}
          status={licenseStatus}
          onInstallKey={() => setInstallingKey(true)}
          // With the sidebar <main> has no padding of its own (pages add it),
          // so the card needs its own gap from the header and the edges.
          className={withSidebar ? "mx-4 mt-4 md:mx-6" : "mb-4"}
          // Full card on the dashboard; one line where content needs the room.
          compact={view.page !== "dashboard"}
        />
        {/* A ?nest link that didn't resolve. Falling through to the dashboard
            made a stale bookmark look like it had simply opened the app, with
            no way to tell "deleted" from "no access" from "bad link"
            (CU-wdqcpzzzrm) — but rendered as a bare full-screen view it read
            as a crash and took the navigation with it, so it sits inside the
            shell like any other page (CU-wdqcq01pe6). */}
        {deepLinkProbe.status === "unreachable" ? (
        <div className="py-20 text-center">
          <p className="text-lg font-medium">
            This nest doesn't exist or you don't have access.
          </p>
          <p className="text-sm text-muted-foreground mt-1">
            It may have been deleted, the link may be out of date, or the
            request may simply have failed.
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            {/* A dropped request looks the same as a deleted nest from here,
                so offer the re-probe rather than making a network blip a
                permanent verdict. */}
            <Button
              variant="outline"
              onClick={() =>
                setDeepLinkProbe({
                  status: "loading",
                  nestId: deepLinkProbe.nestId,
                })
              }
            >
              Try again
            </Button>
            <Button onClick={() => setDeepLinkProbe({ status: "missing" })}>
              {pageFrame.frameless ? "Back to Chat" : "Back to dashboard"}
            </Button>
          </div>
        </div>
        ) : (
        <div className={withSidebar && !isDocPage && view.page !== "channels" ? "px-8 py-6" : ""}>
        {/* One boundary for every lazily loaded page: the shell (header, rail)
            stays put while a page chunk arrives. */}
        <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
        {view.page === "dashboard" && (() => {
          // A gated page (admin-only) reached by URL falls back to the default
          // page — the server would refuse it anyway; this keeps the shell whole.
          const current = visibleAppPage(view.tab, pageCaps);
          const Page = current.Component;
          const settingsPages = appRail(pageCaps).groups.find((g) => g.id === "settings")?.pages ?? [];
          const body = (
            <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
              <Page />
            </Suspense>
          );
          return (
            <AppNavProvider value={dashboardNav}>
              {current.group === "settings" ? (
                <SettingsShell
                  pages={settingsPages}
                  active={current.id}
                  onOpen={(id) => {
                    if (id === "my-work") window.dispatchEvent(new Event("my-work:home"));
                    setView({ page: "dashboard", tab: id });
                  }}
                >
                  {body}
                </SettingsShell>
              ) : (
                body
              )}
            </AppNavProvider>
          );
        })()}
        {view.page === "nest" && (
          <NestView
            // One mount per nest: filters, folder scope and selection belong to the nest they were set on.
            key={view.nestId}
            nestId={view.nestId}
            nestName={view.nestName}
            isOwner={view.isOwner}
            isAnonOwned={view.isAnonOwned}
            isArchived={view.isArchived}
            initialSearch={view.initialSearch}
            initialTags={view.initialTags}
            initialFolder={view.initialFolder}
            initialTab={view.tab}
            initialSection={view.section}
            initialReview={view.initialReview}
            newDocRequest={view.newDocRequest}
            initialSettings={view.openSettings}
            initialDoc={view.readerDoc ?? null}
            onReaderDocChange={(nodeId) => setView({ ...view, readerDoc: nodeId ?? undefined })}
            onManageKeys={() => setView({ page: "dashboard", tab: "api-keys" })}
            onTabChange={(tab, section) => setView({ ...view, tab, section })}
            // Chat is the nest's third view, its own page (PO-1627). Opened by
            // the owner's choice it replaces the history entry, so Back does
            // not land on a nest page that sends you straight back to Chat.
            onOpenChat={(opts) => {
              if (opts?.replace) replaceNextRef.current = true;
              setView({
                page: "channels",
                nestId: view.nestId,
                nestName: view.nestName,
                isOwner: view.isOwner,
                isAnonOwned: view.isAnonOwned,
                isArchived: view.isArchived,
              });
            }}
            // Not a navigation, so no leave guard; functional so a tab switched
            // while the save was in flight survives.
            onRenamed={(name) => setViewNow((v) => withNestName(v, view.nestId, name))}
            onBack={leaveNest}
            onOpenDocument={(nodeId, opts) =>
              setView({
                page: "document",
                nestId: view.nestId,
                nestName: view.nestName,
                nodeId,
                isOwner: view.isOwner,
                isAnonOwned: view.isAnonOwned,
                initialFolder: opts?.folder,
                initialThreadId: opts?.thread,
                // Back returns to the list's folder, search and tags (PO-1696).
                ...(opts?.list
                  ? { returnTo: { page: "nest" as const, nestId: view.nestId, nestName: view.nestName, isOwner: view.isOwner, isAnonOwned: view.isAnonOwned, ...nestViewAt(opts.list) } }
                  : {}),
              })
            }
            onOpenTrace={() =>
              setView({
                page: "nest-trace",
                nestId: view.nestId,
                nestName: view.nestName,
                isOwner: view.isOwner,
                isAnonOwned: view.isAnonOwned,
              })
            }
            onOpenStructure={(folder) =>
              setView({
                page: "structure",
                nestId: view.nestId,
                nestName: view.nestName,
                isOwner: view.isOwner,
                isAnonOwned: view.isAnonOwned,
                ...(folder ? { folder } : {}),
              })
            }
          />
        )}
        {view.page === "nest-trace" && (
          <ActivityTracePage
            nestId={view.nestId}
            onBack={() =>
              setView({
                page: "nest",
                nestId: view.nestId,
                nestName: view.nestName,
                isOwner: view.isOwner,
                isAnonOwned: view.isAnonOwned,
              })
            }
          />
        )}
        {view.page === "document" && channelDocPending && (
          <div className="py-12 text-center text-muted-foreground">Loading...</div>
        )}
        {view.page === "document" && !channelDocPending && (() => {
          // Shared nav helpers to avoid setView shape duplication.
          const doc = view;
          const openDocument = (target: {
            nestId: string;
            nestName: string;
            nodeId: string | "new";
            isOwner: boolean;
            isAnonOwned: boolean;
            initialTitle?: string;
            breadcrumb?: BreadcrumbEntry[];
          }) => setView({ page: "document", ...target });
          const openNest = (opts?: {
            initialSearch?: string;
            initialTags?: string[];
            initialFolder?: string;
            tab?: string;
            openSettings?: boolean;
          }) =>
            setView({
              page: "nest",
              nestId: doc.nestId,
              nestName: doc.nestName,
              isOwner: doc.isOwner,
              isAnonOwned: doc.isAnonOwned,
              ...opts,
            });
          // A reader on the new-document URL gets a refusal, not an editor that 403s (PO-1791).
          if (doc.nodeId === "new" && nestCanEdit === false) {
            return (
              <div className="mx-auto mt-16 max-w-md space-y-3 text-center" data-testid="new-document-refused">
                <p className="text-sm">You can't create documents here. You have read access to this nest.</p>
                <Button variant="outline" size="sm" onClick={() => openNest()}>
                  Back to {doc.nestName}
                </Button>
              </div>
            );
          }
          return (
            <DocumentEditor
              sidebarCollapsed={docSidebarCollapsed}
              onToggleSidebar={() => {
                // Phone: open the drawer. Desktop: bring the column back.
                if (window.matchMedia("(max-width: 767px)").matches)
                  setDocSidebarDrawer(true);
                else setDocSidebarCollapsed(false);
              }}
              // Key by nest + node so React unmounts the editor when the
              // user hops to a different doc (wiki-link nav) or pivots
              // from an existing doc into a fresh "new" page via a
              // broken-link click. Without this, useState values (title,
              // content, status) survive the prop change and the old
              // doc's body renders under the new doc's chrome — and
              // isNew flips true with stale state, hiding the status
              // badge + Submit-for-review button on the original doc.
              key={`${doc.nestId}/${doc.nodeId}/${(doc as any).initialFolder ?? ""}`}
              nestId={doc.nestId}
              nestName={doc.nestName}
              nodeId={doc.nodeId}
              initialFolder={(doc as any).initialFolder}
              initialThreadId={doc.initialThreadId}
              startInRead={doc.read}
              isOwner={doc.isOwner}
              breadcrumb={doc.breadcrumb}
              onBack={() => {
                // Pop last ancestor when chain non-empty; else nest list.
                const stack = doc.breadcrumb ?? [];
                if (stack.length > 0) {
                  const prev = stack[stack.length - 1];
                  openDocument({ ...prev, breadcrumb: stack.slice(0, -1) });
                  return;
                }
                if (doc.returnTo) {
                  setView(doc.returnTo);
                  return;
                }
                // Documents tab, not the nest's default Overview — every
                // caller of this is a "back to documents" affordance.
                openNest({ tab: "documents" });
              }}
              onJumpBreadcrumb={(index) => {
                // Jump to ancestor at index; drop entries after.
                const stack = doc.breadcrumb ?? [];
                const entry = stack[index];
                if (!entry) return;
                openDocument({ ...entry, breadcrumb: stack.slice(0, index) });
              }}
              onReviewed={doc.returnTo ? () => setView(doc.returnTo!) : undefined}
              onOpenReviewPane={() => appNav.openReviewPane(doc.nestId, doc.nestName, doc.nodeId)}
              onOpenNestSettings={() => openNest({ openSettings: true })}
              onSaved={(savedId, info) => {
                // New doc → itself; a published draft → where it was opened
                // from (Board, review queue); otherwise stay (see saveDestination).
                const dest = saveDestination(doc.nodeId, {
                  publishedDraft: info?.publishedDraft,
                  hasReturnTo: !!doc.returnTo,
                  savedId,
                });
                if (dest === "document") {
                  // In place of the empty form, so Back never returns to it.
                  replaceNextRef.current = true;
                  setView({
                    page: "document",
                    nestId: doc.nestId,
                    nestName: doc.nestName,
                    nodeId: savedId,
                    isOwner: doc.isOwner,
                    isAnonOwned: doc.isAnonOwned,
                    breadcrumb: doc.breadcrumb,
                    returnTo: doc.returnTo,
                  });
                } else if (dest === "nest") openNest();
                else if (dest === "return") setView(doc.returnTo!);
              }}
              onNavigateDocument={(linkNestId, linkNodeId, currentTitle) => {
                // Cycle handling: never duplicate target in chain.
                //  - target == current doc → no-op (self-link).
                //  - target already in stack → truncate to that occurrence (jump-back).
                //  - else → push current onto stack.
                const stack = doc.breadcrumb ?? [];
                const sameNest = linkNestId === doc.nestId;
                if (linkNestId === doc.nestId && linkNodeId === doc.nodeId) {
                  return;
                }
                const existingIdx = stack.findIndex(
                  (e) => e.nestId === linkNestId && e.nodeId === linkNodeId,
                );
                if (existingIdx !== -1) {
                  openDocument({
                    nestId: linkNestId,
                    nestName: sameNest ? doc.nestName : "Document",
                    nodeId: linkNodeId,
                    isOwner: sameNest ? doc.isOwner : false,
                    isAnonOwned: sameNest ? doc.isAnonOwned : false,
                    breadcrumb: stack.slice(0, existingIdx),
                  });
                  return;
                }
                const nextStack =
                  doc.nodeId !== "new"
                    ? [
                        ...stack,
                        {
                          nestId: doc.nestId,
                          nestName: doc.nestName,
                          nodeId: doc.nodeId,
                          title: currentTitle?.trim() || "Untitled",
                          isOwner: doc.isOwner,
                          isAnonOwned: doc.isAnonOwned,
                        },
                      ]
                    : stack;
                openDocument({
                  nestId: linkNestId,
                  nestName: sameNest ? doc.nestName : "Document",
                  nodeId: linkNodeId,
                  isOwner: sameNest ? doc.isOwner : false,
                  isAnonOwned: sameNest ? doc.isAnonOwned : false,
                  breadcrumb: nextStack,
                });
              }}
              onTagClick={(tag) =>
                // Tag chip → nest list filtered by that tag (same tagFilters
                // mechanism the list rows use, not a text search).
                openNest({ initialTags: [tag] })
              }
              onOpenNest={() => openNest()}
              onOpenFolder={(folder) => openNest({ initialFolder: folder })}
              onCreateDocument={(linkNestId, initialTitle) =>
                // Broken `[[Title]]` → new-doc page with title pre-filled.
                openDocument({
                  nestId: linkNestId,
                  nestName: doc.nestName,
                  nodeId: "new",
                  isOwner: doc.isOwner,
                  isAnonOwned: doc.isAnonOwned,
                  initialTitle,
                })
              }
              initialTitle={doc.initialTitle}
            />
          );
        })()}
        {/* Nest views from the registry (Board, Graph, Definitions, Workflows):
            one render for all, gated the same way the deep-link probe is. */}
        {isNestScoped(view) && view.page !== "nest" && (() => {
          const page = nestPageForView(view.page);
          if (!page || isViewBlockedInReaderMode(view.page, readerMode)) return null;
          const v = view;
          const ctx = {
            nestId: v.nestId,
            nestName: v.nestName,
            isOwner: v.isOwner,
            isAnonOwned: v.isAnonOwned,
            isArchived: v.isArchived,
            openDocument: (nodeId: string) =>
              // returnTo: Back, and publishing a draft, come back to this view (the Board).
              setView({ page: "document", nestId: v.nestId, nestName: v.nestName, nodeId, isOwner: v.isOwner, isAnonOwned: v.isAnonOwned, returnTo: v }),
            openDocumentThread: (nodeId: string, threadId: string) =>
              setView({ page: "document", nestId: v.nestId, nestName: v.nestName, nodeId, isOwner: v.isOwner, isAnonOwned: v.isAnonOwned, initialThreadId: threadId, returnTo: v }),
            openNest: (opts?: { tags?: string[]; tab?: string; section?: string }) =>
              setView({
                page: "nest",
                nestId: v.nestId,
                nestName: v.nestName,
                isOwner: v.isOwner,
                isAnonOwned: v.isAnonOwned,
                ...(opts?.tags ? { initialTags: opts.tags } : {}),
                ...(opts?.tab ? { tab: opts.tab } : {}),
                ...(opts?.section ? { section: opts.section } : {}),
              }),
            leaveNest,
            openFolder: (folder: string) =>
              setView({ page: "nest", nestId: v.nestId, nestName: v.nestName, isOwner: v.isOwner, isAnonOwned: v.isAnonOwned, initialFolder: folder, tab: "documents" }),
            folder: v.page === "structure" ? v.folder : undefined,
            focusCard: v.page === "board" ? v.focusCard : undefined,
            channel: v.page === "channels" ? v.channel : undefined,
            thread: v.page === "channels" ? v.thread : undefined,
            message: v.page === "channels" ? v.message : undefined,
            // Not a guarded navigation (the page holds no unsaved document),
            // and functional so it never writes over a newer view.
            setChannelLocation: (loc: { channel: string | null; thread?: string | null }, opts?: { replace?: boolean }) => {
              // Nothing to change: leave the "no Back stop" mark unset, or it
              // would apply to whatever navigation came next.
              const to = nextChannelLocation(viewRef.current, v.nestId, loc);
              if (!to) return;
              if (opts?.replace) replaceNextRef.current = true;
              setViewNow((cur) => (cur.page === "channels" && cur.nestId === v.nestId ? { ...cur, ...to, message: undefined } : cur));
            },
          };
          return (
            <NestPageProvider value={ctx}>
              <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
                <page.Component />
              </Suspense>
            </NestPageProvider>
          );
        })()}
        {view.page === "docs" && (
          <AgentDocsPage onOpenGuide={() => setView({ page: "dashboard", tab: "guide" })} />
        )}

        </Suspense>
        </div>
        )}
      </main>

      {/* Hidden on the document page: its editor ends in a sticky action bar,
          and anything rendered after <main> sits BELOW that bar's containing
          block — so the version line held Save and Discard off the bottom of
          the window at full scroll. The build version is a footnote; a write
          action reaching the edge of the screen is not. */}
      {view.page !== "document" && view.page !== "channels" && !pageFrame.frameless && (
        readerBrand ? (
          <ReaderBrandFooter branding={readerBrand} className={`${shellWidth} mt-auto`} />
        ) : (
        <footer className={`${shellWidth} mt-auto px-4 py-4 text-xs text-muted-foreground text-center`}>
          ContextNest Community{serverVersion ? ` v${serverVersion}` : ""}
          {isAdmin && <UpdateBadge />}
        </footer>
        )
      )}

      </div>
      {/* Hootie: always mounted below the shell so the conversation outlives
          the page it started on. Hidden by the server flag inside. */}
      {(authenticated || authMode === "open") && (
        <HootiePanel
          page={hootieScope}
          onOpenChat={agentStreamEnabled ? () => setSidePanel("chat", "open") : undefined}
          onOpenNode={(nestId, nodeId) => void openNodeFromHootie(nestId, nodeId)}
          onOpenSettings={
            isAdmin ? () => setView({ page: "dashboard", tab: "settings", section: "hootie" }) : undefined
          }
        />
      )}
      {/* The chat launcher (PO-1200): on every nest page for a member while
          the switch is on; opens the chat as a slide-over beside Hootie's. */}
      {(authenticated || authMode === "open") && view.page !== "docs" && (
        <ChatLauncher
          nestId={"nestId" in view ? view.nestId : null}
          nestName={"nestId" in view ? view.nestName : null}
          onChatPage={view.page === "channels" || (view.page === "dashboard" && view.tab === "chat")}
          onOpenFull={(t, channel, thread) => {
            const here = "nestId" in view && view.nestId === t.nestId ? view : null;
            // Off a nest: the nav's own route, which reads ownership first.
            if (!here) return appNav.openChannel(t.nestId, t.nestName, channel, thread);
            setView({
              page: "channels",
              nestId: t.nestId,
              nestName: t.nestName,
              isOwner: here ? here.isOwner : false,
              isAnonOwned: here ? here.isAnonOwned : false,
              channel: channel ?? undefined,
              thread: thread ?? undefined,
            });
          }}
          onOpenNode={(nestId, nodeId) => void openNodeFromHootie(nestId, nodeId)}
        />
      )}
      {showConnect && "nestId" in view && (
        <ConnectModal
          isOpen
          onClose={() => setShowConnect(false)}
          nestId={view.nestId}
          nestName={view.nestName}
          onManageKeys={() => {
            setShowConnect(false);
            setView({ page: "dashboard", tab: "api-keys" });
          }}
        />
      )}
      {showAdminLogin && (
        <AdminLoginModal
          existingAdmin={adminStatus?.admin?.email || null}
          onClose={() => setShowAdminLogin(false)}
        />
      )}
      {logoutChrome}
    </div>
    </AppNavProvider>
  );
}

interface UserMenuProps {
  me: { email: string; name: string | null; is_admin: boolean };
  isAdmin: boolean;
  onShortcuts: () => void;
  onAccount: () => void;
  /** Opens Workspace settings; absent when this person has no settings page. */
  onSettings?: () => void;
  onHelp: () => void;
  onLogout: () => void;
  /** Signs out with no confirm and lands on the sign-in page, to sign in as someone else. */
  onSwitchAccount?: () => void;
  /** At the foot of the left column: a full-width row, menu opening upward. */
  inSidebar?: boolean;
}

function UserMenu({
  inSidebar = false,
  me,
  isAdmin,
  onShortcuts,
  onAccount,
  onSettings,
  onHelp,
  onLogout,
  onSwitchAccount,
}: UserMenuProps) {
  const displayName = me.name?.trim() || me.email;
  const initial = displayName.charAt(0);

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={inSidebar ? ACCOUNT_TRIGGER_SIDEBAR : "group h-9 gap-2 px-2"}
          data-testid="user-menu-trigger"
        >
          <AccountTriggerBody displayName={displayName} inSidebar={inSidebar} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={inSidebar ? "start" : "end"}
        side={inSidebar ? "top" : "bottom"}
        className="min-w-56"
      >
        <div className="flex items-center gap-2 p-2">
          <Avatar className="h-8 w-8 rounded-sm shrink-0">
            <AvatarFallback className="rounded-sm">{initial}</AvatarFallback>
          </Avatar>
          <div className="grid gap-0.5 leading-none min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="font-semibold truncate">{displayName}</span>
              {isAdmin && (
                <Badge
                  variant="outline"
                  className="gap-1 border-blue-200 bg-blue-50 text-blue-700 text-[10px] px-1.5 py-0"
                >
                  <Shield className="h-2.5 w-2.5" />
                  Admin
                </Badge>
              )}
            </div>
            <div className="text-sm text-muted-foreground truncate">
              {me.email}
            </div>
          </div>
        </div>
        {/* Everything that is about you or the server lives here, not in the
            sidebar: the sidebar is nests. */}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={onAccount}
          className="cursor-pointer"
          data-testid="user-menu-account"
        >
          <UserRound className="h-3.5 w-3.5 mr-2" />
          Account
        </DropdownMenuItem>
        {onSettings && (
          <DropdownMenuItem
            onSelect={onSettings}
            className="cursor-pointer"
            data-testid="user-menu-settings"
          >
            <Settings className="h-3.5 w-3.5 mr-2" />
            Workspace settings
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={onHelp}
          className="cursor-pointer"
          data-testid="user-menu-help"
        >
          <BookOpen className="h-3.5 w-3.5 mr-2" />
          How it works
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onShortcuts} className="cursor-pointer">
          <Keyboard className="h-3.5 w-3.5 mr-2" />
          Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {onSwitchAccount && (
          <DropdownMenuItem
            onSelect={onSwitchAccount}
            className="cursor-pointer"
            data-testid="user-menu-switch-account"
          >
            <ArrowLeftRight className="h-3.5 w-3.5 mr-2" />
            Switch account
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={onLogout}
          className="cursor-pointer text-red-600 focus:text-red-700"
          data-testid="user-menu-logout"
        >
          <LogOut className="h-3.5 w-3.5 mr-2" />
          Logout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

