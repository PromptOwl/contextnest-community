/**
 * NestView — governance dashboard for a single nest.
 * Uses ported PromptOwl components for the UI, wired to REST API.
 */
import { Suspense, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { NestVisibilityControl } from "./NestVisibilityControl";
import { NestHeaderVisibility } from "./NestHeaderVisibility";
import { lazyChunk } from "../lib/lazy-chunk";
import { OrgContributorPanel } from "./OrgContribution";
import * as api from "../lib/api";
import type { DocListPlace } from "../lib/doc-back";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isGrantOnly, reads } from "../lib/queries";
import { nestNameProblem } from "../lib/nest-name";
import { nestRelation, nestRelationText } from "../lib/dashboard-scope";
import { matchesFilters } from "../lib/node-filter";
import { reviewIdFromSearch, withReviewParam } from "../lib/review-pane";
import { checkFolderPath } from "../lib/folder-path";
import { createConsumeOnceFlag } from "../lib/consume-once-flag";
import {
  FileText, Plus, ArrowLeft, Shield, Upload, Sparkles,
  Clock, CheckCircle2, Loader2, Link2, Settings as SettingsIcon,
  Pencil, Trash2, Globe, Building2, FolderInput, Users,
  FileStack, FolderPlus, X, ListChecks,
  Activity, BookOpen, Archive, Eye, Palette, History,
  KeyRound, LayoutGrid, List as ListIcon, SlidersHorizontal, AppWindow,
} from "lucide-react";
import { appStarterOffered, createStarterApp } from "../lib/app-starter";
import { RequestAccessDialog } from "./RequestAccessDialog";
import type { AccessOffer } from "../lib/access-requests";
import { ConnectModal } from "./ConnectModal";
import { prettyFolderPath } from "./FolderTree";

/** Where Back leads from Hootie's system nest: the tab that links to it. */
const SYSTEM_NEST_BACK = "/settings?tab=hootie";

/** One icon per node type — agent/skill/artifact/document each read distinctly. */
// Kept as a re-export: WorkflowsView imports it from here.
export { NodeTypeIcon } from "./nest/NodeTypeIcon";
import { folderOfNode } from "./nest/node-display";
import { GenerateContextModal } from "./GenerateContextModal";
import { groupNodesByFolder } from "@/lib/nest-overview";
import { useMediaQuery } from "@/lib/use-media-query";
import { NestSettingsModal } from "./NestSettingsModal";
import { ApproveAlwaysPanel } from "./nest/ApproveAlwaysPanel";
import { PushConfirmationModal } from "./PushConfirmationModal";
import { untilTime } from "../lib/dates";
import { ReaderView } from "./ReaderView";
import { ReaderBrandingDialog } from "./ReaderBrandingDialog";
import { PublicSiteDialog } from "./PublicSiteDialog";
import { isBranded, type NestBranding } from "../lib/branding";
import { DocumentPickerModal } from "./DocumentPickerModal";
import { ShareNestDialog } from "./ShareNestDialog";
import { NestPageHeader } from "./NestPageHeader";
import { UploadingOverlay } from "./UploadingOverlay";
import {
  deriveNestCaps,
  isNestArchived,
} from "../lib/nest-caps";
import { foldersCoveredBy } from "../lib/reader";
import { DeleteNestDialog } from "./DeleteNestDialog";
import { RenameNestDialog } from "./RenameNestDialog";
import { NestPinButton } from "./NestPinButton";
import { NestDistillBadge } from "./distill/NestDistillBadge";
import { useDistillJob } from "./distill/DistillProgress";
import { DocumentsHome, EmptyNest } from "./nest/DocumentsHome";
import type { NestRole } from "@/lib/empty-state";
import {
  DEFAULT_NEST_TAB,
  nestLandingView,
  nestOpeningTab,
  nestStreamAllowed,
  nestTabOpening,
  nestViewMenuItems,
  setupLanding,
  moreSettingsParts,
  setupSectionFromParam,
  type NestViewKey,
  type SetupAnchor,
  type SetupPart,
  type StreamFilter,
  streamFilterFromParam,
  settledStreamFilter,
} from "../lib/nest-tabs";
import { NestViewSwitch } from "./nest/NestViewSwitch";
import { NestOpensOnPicker } from "./nest/NestOpensOnPicker";
import { NestEmailReplies } from "./nest/NestEmailReplies";
import { NestSetupPage } from "./nest/NestSetupPage";
import { copyTextWithToast } from "../lib/clipboard";
import { MetacognitionPanel } from "./MetacognitionPanel";
import { MemoryScreen } from "../pages/nest/memory/MemoryScreen";
import { takeMemoryLinkOpened } from "../pages/nest/memory/link";
// Each tab is its own chunk, loaded when first opened.
const NestChatPanel = lazyChunk(() => import("./nest/NestChatPanel").then((m) => ({ default: m.NestChatPanel })));
const FieldsTab = lazyChunk(() => import("./nest/FieldsTab").then((m) => ({ default: m.FieldsTab })));
const InstructionsTab = lazyChunk(() =>
  import("./nest/InstructionsTab").then((m) => ({ default: m.InstructionsTab })),
);
const StewardsTab = lazyChunk(() => import("./nest/StewardsTab").then((m) => ({ default: m.StewardsTab })));
const CollaboratorsTab = lazyChunk(() => import("./nest/CollaboratorsTab").then((m) => ({ default: m.CollaboratorsTab })));
const NestAgents = lazyChunk(() => import("./nest/NestAgents").then((m) => ({ default: m.NestAgents })));
const NestStream = lazyChunk(() => import("./nest/NestStream").then((m) => ({ default: m.NestStream })));
const DocumentsTab = lazyChunk(() => import("./nest/DocumentsTab").then((m) => ({ default: m.DocumentsTab })));
import { Button } from "@/components/ui/button";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Tabs, TabsContent,
} from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { OverflowMenu, type OverflowAction } from "@/components/ui/overflow-menu";
import { CountSkeleton } from "@/components/ui/count-skeleton";
import {
  StewardModal,
  ReasonDialog,
  type Steward, type StewardRole, type ReviewRequest,
} from "./governance";
import { useAuth } from "../auth/AuthContext";
import { PinnedStrip } from "./nest/DocPins";
import { ActivityLogPanel } from "./ActivityLogPanel";
import { ActivityTracePage } from "./ActivityTracePage";
import { toast } from "sonner";


interface NestViewProps {
  nestId: string;
  nestName: string;
  isOwner: boolean;
  isAnonOwned: boolean;
  /** Nest is archived — opened from the Archived section, forces read-only. */
  isArchived?: boolean;
  onBack: () => void;
  onOpenDocument: (
    nodeId: string | "new",
    opts?: {
      folder?: string;
      /** Open the document with this comment thread focused (feed deep-link). */
      thread?: string;
      /** Where the Documents list stood, for Back (PO-1696). */
      list?: DocListPlace;
    },
  ) => void;
  /** Open this nest's activity trace (owner/nest-admin only). */
  onOpenTrace?: () => void;
  /** Open this nest's structure rules, at a folder's rule when one is given. */
  onOpenStructure?: (folder?: string) => void;
  /** Open the account-level API keys page. */
  onManageKeys?: () => void;
  /** Seed the search filter on mount. Used when arriving from a tag
   *  click on a document detail page. */
  initialSearch?: string;
  /** Pre-seed the tag filter / folder scope when arriving from a tag chip or
   *  a folder breadcrumb segment elsewhere in the app. */
  initialTags?: string[];
  initialFolder?: string;
  /** Reader mode: the page to open first (a `?doc=` deep link). */
  initialDoc?: string | null;
  /** Reader mode: the open page changed — the shell mirrors it to the URL. */
  onReaderDocChange?: (nodeId: string | null) => void;
  /** Tab to open on mount, from ?tab= — falls back to overview when the
   *  slug names a tab this user can't see. */
  initialTab?: string;
  /** A change to open in the Review tab's pane on arrival (from My Work). */
  initialReview?: string;
  /** Changes when the top bar's New document button is pressed. */
  newDocRequest?: number;
  /** Reports tab changes up so App can mirror them into ?tab= (and, for
   *  Setup, ?section=). */
  onTabChange?: (tab: string, section?: string) => void;
  /** Setup's section to open on, from ?section= (PO-1627). */
  initialSection?: string;
  /** Open the nest's Chat view (its own page). `replace`: the nest opened on
   *  Chat by its owner's choice, so no Back stop for the Documents it skipped. */
  onOpenChat?: (opts?: { replace?: boolean }) => void;
  /** Open the settings dialog once the nest has loaded (deep link). */
  initialSettings?: boolean;
  /** The nest's name was saved — App updates every place that shows it. */
  onRenamed?: (name: string) => void;
}

/** How long after the last review decision the page re-reads itself, and the
 *  longest a run of decisions can postpone that. */
const RECONCILE_QUIET_MS = 2000;
const RECONCILE_MAX_WAIT_MS = 10_000;

export function NestView({
  nestId,
  nestName,
  isOwner,
  isAnonOwned,
  isArchived,
  onBack,
  initialDoc,
  onReaderDocChange,
  onOpenDocument,
  onOpenTrace,
  onOpenStructure,
  onManageKeys,
  initialSearch,
  initialTags,
  initialFolder,
  initialTab,
  initialReview,
  newDocRequest,
  onTabChange,
  initialSection,
  onOpenChat,
  initialSettings,
  onRenamed,
}: NestViewProps) {
  const { isAdmin, adminStatus, authMode, docStreamEnabled, agentStreamEnabled, metacognitionEnabled, typeTableEnabled, typeArtifactEnabled, typeViewEnabled } = useAuth();
  // Mirror server delete rule (see src/nests/routes.ts DELETE /:nestId):
  //   - real-owner nest → only that owner
  //   - anon-owned + open mode → any caller (server treats anon as commons)
  //   - anon-owned + key mode → license-admin caretaker only
  const canDeleteNest =
    isOwner || (isAnonOwned && authMode !== "open" && isAdmin);
  const currentEmail = adminStatus?.me?.email?.toLowerCase() ?? "";

  // Local mirror of the nest name so inline rename feels instant while the
  // backend autosave lands. Resets if the parent passes a different nest.
  const [editableName, setEditableName] = useState(nestName);
  // "Request edit access" for a viewer of the nest (CU-wdqcq041jn).
  const [accessOffer, setAccessOffer] = useState<AccessOffer | null>(null);
  const lastSavedName = useRef(nestName);
  useEffect(() => {
    // Our own save echoing back via onRenamed — resetting would eat typing since.
    if (nestName === lastSavedName.current) return;
    setEditableName(nestName);
    lastSavedName.current = nestName;
  }, [nestName, nestId]);
  const renameTimer = useRef<number | null>(null);
  const renameRef = useRef<(final?: boolean) => void>(() => { });
  // Escape reverts editableName via setState, which is batched and hasn't
  // applied yet when the input's own blur (triggered synchronously by the
  // Escape handler) fires flushRename — so flushRename would still see the
  // stale, edited value. This flag tells that one flush to no-op instead.
  const skipNextFlush = useRef(createConsumeOnceFlag()).current;
  const [renameError, setRenameError] = useState<string | null>(null);
  // `final` = Enter/blur: a name that can't be saved puts the last good one
  // back (PO-1209); mid-typing it only says why, so retyping isn't undone.
  renameRef.current = async (final = false) => {
    const trimmed = editableName.trim();
    const problem = nestNameProblem(editableName);
    if (problem) {
      setRenameError(problem);
      if (final) setEditableName(lastSavedName.current);
      return;
    }
    if (trimmed === lastSavedName.current.trim()) return;
    try {
      await api.updateNest(nestId, { name: trimmed });
      lastSavedName.current = trimmed;
      setRenameError(null);
      onRenamed?.(trimmed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to rename nest";
      setRenameError(msg);
    }
  };
  const scheduleRename = useCallback(() => {
    if (renameTimer.current) window.clearTimeout(renameTimer.current);
    renameTimer.current = window.setTimeout(() => {
      renameTimer.current = null;
      void renameRef.current();
    }, 1200);
  }, []);
  const flushRename = useCallback(() => {
    if (renameTimer.current) {
      window.clearTimeout(renameTimer.current);
      renameTimer.current = null;
    }
    if (skipNextFlush.consume()) return;
    void renameRef.current(true);
  }, []);
  useEffect(
    () => () => {
      if (renameTimer.current) window.clearTimeout(renameTimer.current);
    },
    [],
  );
  // Documents arrive one folder LEVEL at a time — the nest root on mount, a
  // folder's own documents when its row is expanded. `nodes` accumulates the
  // levels loaded so far, so it is NOT the whole nest.
  const [nodes, setNodes] = useState<any[]>([]);
  // The nest-wide shape that rides along with every level fetch: folder tree,
  // counts, tags, types, authors. Without it every filter and stat tile would
  // describe only the folders the user happened to open.
  const [census, setCensus] = useState<api.NestCensus | null>(null);
  // The first census read has answered (either way). Until it has, the
  // Overview must not judge the nest empty — the nest meta lands first and
  // cleared initialLoad while the tree was still on the wire.
  const [censusSettled, setCensusSettled] = useState(false);
  // Full roster — admin-only (listStewards 403s for non-admins → stays []).
  // Caller's OWN steward rows (scoped), from GET /nests/:id. Drives per-node
  // affordances for non-admin reviewers/editors who can't read the roster.
  const [myStewards, setMyStewards] = useState<Steward[]>([]);
  const [reviewQueue, setReviewQueue] = useState<ReviewRequest[]>([]);
  // Pending "please delete this" flags raised by people below admin.
  const [deletionRequests, setDeletionRequests] = useState<api.DeletionRequest[]>([]);
  const [removeStewardId, setRemoveStewardId] = useState<string | null>(null);
  // Non-owner asking for the whole nest to be deleted.
  const [nestFlagOpen, setNestFlagOpen] = useState(false);
  // Either whole-nest ask counts as "already flagged" — the affordance is one
  // dialog offering both outcomes, so a pending archive request should not sit
  // beside a fresh "request removal" button.
  const nestFlag = deletionRequests.find(
    (r) =>
      (r.targetType === "nest" || r.targetType === "nest_archive") &&
      r.status === "pending",
  );
  const nestFlagPending = !!nestFlag;
  const pendingDeletions = useMemo(
    () => deletionRequests.filter((r) => r.status === "pending"),
    [deletionRequests],
  );
  const [resolveTarget, setResolveTarget] = useState<
    { request: api.DeletionRequest; action: "delete" | "decline" } | null
  >(null);
  // A grant-only nest offers no governance reads (external edits, queue…).
  const [grantOnly, setGrantOnly] = useState(false);
  // Who gets Setup and which sections: the server's answer on the nest read.
  const [setupAccess, setSetupAccess] = useState<api.NestSetupAccess | null>(null);
  // The view the nest opens on (GET /nests/:id `nest.opens_on`) and whether
  // this caller has the nest's Chat (`chat`: a member, chat on) — PO-1627.
  const [opensOn, setOpensOn] = useState<string | null>(null);
  const [chatOn, setChatOn] = useState(false);
  // Hootie's system nest (rollup 6 W-6/W-7): it can't be shared, so no
  // Invite or visibility menu, no Add with AI, and Back goes to Settings → Hootie.
  const [systemNest, setSystemNest] = useState(false);
  const [stewardshipEnabled, setStewardshipEnabled] = useState(false);
  const [allowSelfApprove, setAllowSelfApprove] = useState(false);
  const [primeOnlyReview, setPrimeOnlyReview] = useState(false);
  const [creatorIsReviewer, setCreatorIsReviewer] = useState(false);
  const [reviewSlaHours, setReviewSlaHours] = useState<number | null>(null);
  const [accessLogEnabled, setAccessLogEnabled] = useState(true);
  const [primeTags, setPrimeTags] = useState<string[]>([]);
  const [alwaysIncludeTags, setAlwaysIncludeTags] = useState<string[]>(["always-include"]);
  // Push Confirmation Gate (superadmin-set). Held-push count drives the badge.
  const [requirePushConfirmation, setRequirePushConfirmation] = useState(false);
  // Held agent writes awaiting confirmation (reviewer view). Empty when the
  // caller can't review or nothing is held.
  const [pendingPushes, setPendingPushes] = useState<api.PendingPush[]>([]);
  // The held push whose confirm modal is open, if any.
  const [openPushId, setOpenPushId] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<api.NestVisibility>("private");
  // Public Docs Reader Mode (superadmin-only config). reader_mode flips the
  // read-only presentation to the clean docs reader; reader_home_node names the
  // designated landing/hub node (empty → resolve by convention).
  const [readerModeEnabled, setReaderModeEnabled] = useState(false);
  const [readerHomeNode, setReaderHomeNode] = useState<string | null>(null);
  const [publicComments, setPublicComments] = useState<api.PublicCommentsMode>("off");
  const [readerModeSaving, setReaderModeSaving] = useState(false);
  const [readerDialogOpen, setReaderDialogOpen] = useState(false);
  // Per-nest reader branding (CU-wdqcq02ptm): nest.branding, edited from the
  // reader-mode dialog, applied by ReaderView (and the shell, for readers).
  const [branding, setBranding] = useState<NestBranding | null>(null);
  const [brandingDialogOpen, setBrandingDialogOpen] = useState(false);
  const [siteDialogOpen, setSiteDialogOpen] = useState(false);
  // "Preview as reader": an owner/editor looking at the visitor-facing reader
  // from inside the authoring UI. Presentation only — rights are unchanged.
  const [previewReader, setPreviewReader] = useState(false);
  const [homeNodePickerOpen, setHomeNodePickerOpen] = useState(false);
  // Title of the saved home node — the stored value is an id, and an id is not
  // what people recognise. Resolved from the full document list, which the
  // picker has usually already cached.
  const [readerHomeTitle, setReaderHomeTitle] = useState<string | null>(null);
  const [isImported, setIsImported] = useState(false);
  // Fetched straight off GET /nests/:id, independent of the isArchived prop
  // threaded down from App's View state — a deep link or a page refresh
  // lands here without that prop ever being set, so the caps below fall back
  // to whichever of the two actually has the answer.
  const [nestArchivedAt, setNestArchivedAt] = useState<string | null>(null);
  // Caller's nest-level permission (from GET /nests/:id).
  const [permission, setPermission] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  // Stewardship is governance of the commons / one's own nests, not a tool
  // server admins impose on other users' nests. So the steward roster,
  // assign-steward UI, and Settings modal are hidden when an admin views a
  // real user's nest. Delegation (mirrors server canManageStewards): the
  // nest owner or an admin collaborator also manages governance, so owners
  // can hand people-management to other admins.
  // Server admins resolve to "admin" on EVERY nest (resolveNestPermission),
  // so gate the delegated branch on !isAdmin — otherwise the roster/settings
  // UI would reappear for admins viewing other users' nests, which the rule
  // above deliberately hides.
  // `isOwner` is known synchronously (prop); include it so a non-admin owner
  // sees the governance UI on first render instead of flickering until the
  // async `permission` from GET /nests/:id resolves.
  const canManageGovernance =
    (isAdmin && (isOwner || isAnonOwned)) ||
    (!isAdmin && (isOwner || permission === "owner" || permission === "admin"));

  // Held agent writes awaiting confirmation. Best-effort: the endpoint is
  // reviewer-only (403 for anyone else) — swallow it and show nothing.
  const refetchPendingPushes = useCallback(async () => {
    try {
      if (await isGrantOnly(nestId)) return setPendingPushes([]);
      const res = await api.getPendingPushes(nestId, "pending");
      setPendingPushes(res.pending_pushes);
    } catch {
      setPendingPushes([]);
    }
  }, [nestId]);
  useEffect(() => {
    void refetchPendingPushes();
  }, [refetchPendingPushes]);

  // Public Docs Reader Mode: unlike governance above, the server admin keeps
  // access on EVERY nest here (matches the handler's own gate in
  // sharing-routes.ts — isServerAdminUserId is never narrowed to "your own
  // nests"), on top of which the nest's own owner/admin collaborator can now
  // also configure it without needing server-admin rights.
  const canManageReaderMode =
    isAdmin || isOwner || permission === "owner" || permission === "admin";
  // Caller's merged effective roles (collaborator + steward), nest-wide.
  const [roles, setRoles] = useState<string[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [editingSteward, setEditingSteward] = useState<Steward | null>(null);
  const [loading, setLoading] = useState(true);
  // True only until the first successful fetch. Tab CONTENT gates on this, not
  // `loading`, so a background refetch (fired by the many mutation handlers)
  // never blanks already-rendered tabs back to a spinner.
  const [initialLoad, setInitialLoad] = useState(true);
  // Nest meta + settings have landed: enough for the document tree, which
  // need not wait on the review/deletion queues that initialLoad covers.
  const [shellReady, setShellReady] = useState(false);
  // The change open in the Review tab's pane. Mirrored into ?review= so a
  // review can be linked and survives a refresh (CU-wdqcq05mhk).
  const [openReviewId, setOpenReviewIdState] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : reviewIdFromSearch(window.location.search) ?? initialReview ?? null,
  );
  const setOpenReviewId = (nodeId: string | null) => {
    setOpenReviewIdState(nodeId);
    if (typeof window === "undefined") return;
    const search = withReviewParam(window.location.search, nodeId);
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + search + window.location.hash,
    );
  };
  const [showAssignSteward, setShowAssignSteward] = useState(false);
  // Activity tab segment: document changes/reads, or raw API + agent calls.
  const [activitySeg, setActivitySegState] = useState<"documents" | "calls">(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("seg") === "calls"
      ? "calls"
      : "documents",
  );
  const setActivitySeg = (v: "documents" | "calls") => {
    setActivitySegState(v);
    const u = new URL(window.location.href);
    if (v === "calls") u.searchParams.set("seg", "calls");
    else u.searchParams.delete("seg");
    window.history.replaceState(window.history.state, "", u);
  };
  const [showConnect, setShowConnect] = useState(false);
  const [showGenerate, setShowGenerate] = useState(false);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const importDirRef = useRef<HTMLInputElement>(null);
  const [newFolderPath, setNewFolderPath] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);

  // Depth, slugifiability, reserved names — the same rules the server applies,
  // run as you type so the resulting path is visible before anything exists.
  const newFolderCheck = checkFolderPath(newFolderPath);

  const createFolder = async () => {
    const folder = newFolderCheck.path;
    if (!folder) return;
    // Block what the server would reject before the round-trip, so the user
    // gets the reason inline instead of a swallowed 400.
    if (newFolderCheck.error) return;
    setCreatingFolder(true);
    try {
      // Folders are path-derived, so the server records the path rather than
      // seeding a starter document that would count as real content
      // (CU-wdqcpzzzut). Nesting works via "parent/child".
      const { created } = await api.createFolder(nestId, folder);
      if (!created) {
        // The dialog stays open, so another name can be typed.
        toast.error(`Folder "${prettyFolderPath(folder)}" already exists`);
        return;
      }
      setNewFolderPath("");
      setShowNewFolder(false);
      // An empty folder barely changes the tree, so say it landed
      // (CU-wdqcq01caq) — the failure path already speaks.
      // Named the way the tree will show it — quoting the raw path made the
      // toast look like it created a different folder (CU-wdqcq01pe8).
      toast.success(`Folder "${prettyFolderPath(folder)}" created`);
      fetchData();
    } catch (e: any) {
      console.error("[NestView] createFolder failed", e);
      toast.error(e?.message || "Failed to create folder");
    } finally {
      setCreatingFolder(false);
    }
  };
  const [showDelete, setShowDelete] = useState(false);
  // Rename dialog (name + description) — complements the inline header
  // rename, which only covers the name.
  const [showRename, setShowRename] = useState(false);
  const [nestDescription, setNestDescription] = useState<string | null>(null);

  // Documents-as-a-repo state: controlled tab (Overview folder clicks jump to
  // Documents), the folder the list is scoped to (null = whole nest, "" would
  // mean root-only but we scope by subtree), collapsed folder paths, and
  // drag-and-drop bookkeeping for moving docs between folders.
  const [folderFilter, setFolderFilter] = useState<string | null>(
    initialFolder ?? null,
  );
  // Documents is the nest's one home (po-1213): Overview merged into it, and
  // Fields moved to the header's ⋯ menu, where it opens as a dialog over
  // Documents — so an old ?tab=fields link opens that dialog.
  // One nest shape (PO-1627): the tabs are Documents and Stream (two of the
  // three views; Chat is its own page) and Setup, which the header's Setup
  // button opens. A retired slug opens what replaced it (lib/nest-tabs).
  // The tab this opening names: its ?tab=, or Documents when it carries a
  // Documents filter (a tag chip, a folder crumb, a search).
  const openingTab = nestOpeningTab({ tab: initialTab, tags: initialTags, folder: initialFolder, search: initialSearch });
  const [activeTab, setActiveTabState] = useState(() => nestTabOpening(openingTab).tab);
  const [fieldsOpen, setFieldsOpen] = useState(() => nestTabOpening(openingTab).fieldsOpen);
  // Where in Setup a link pointed (a section, or a part such as
  // collaborators); undefined opens Setup at the top (PO-1635).
  const [setupSection, setSetupSectionState] = useState<SetupAnchor | undefined>(
    () => setupSectionFromParam(nestTabOpening(openingTab).section) ?? setupSectionFromParam(initialSection),
  );
  // Stream's filter (PO-1629), mirrored to ?section= on the stream tab. Null
  // until one is chosen: Stream then opens on Needs your decision when
  // anything waits on this viewer, else on Everything.
  const [streamFilter, setStreamFilterState] = useState<StreamFilter | null>(() => {
    const opening = nestTabOpening(openingTab);
    return opening.tab === "stream" ? (streamFilterFromParam(opening.section) ?? streamFilterFromParam(initialSection) ?? null) : null;
  });
  // The view Setup's Done goes back to.
  const viewBeforeSetup = useRef<string>(DEFAULT_NEST_TAB);
  // Opened with no view named: it lands on the view its owner picked, once
  // GET /nests/:id has said which (below). Until then the content waits, so
  // Documents never flashes before Chat or Stream.
  const [landed, setLanded] = useState(() => !!openingTab);
  // Wrapper so every tab change mirrors into ?tab= via App.
  const setActiveTab = (raw: string, section?: string) => {
    const opening = nestTabOpening(raw);
    if (opening.fieldsOpen) {
      setFieldsOpen(true);
      return;
    }
    const tab = opening.tab;
    const nextSetup = tab === "setup" ? (setupSectionFromParam(section) ?? setupSectionFromParam(opening.section)) : undefined;
    const nextFilter = tab === "stream" ? (streamFilterFromParam(section) ?? streamFilterFromParam(opening.section)) : undefined;
    const nextSection = nextSetup ?? nextFilter;
    if (tab === "setup" && activeTab !== "setup") viewBeforeSetup.current = activeTab;
    if (tab === "setup") setSetupSectionState(nextSetup);
    if (nextFilter) setStreamFilterState(nextFilter);
    setActiveTabState(tab);
    setLanded(true);
    // The review pane lives in Stream now (its review queue).
    if (tab !== "stream" && openReviewId) setOpenReviewId(null);
    onTabChange?.(tab, nextSection);
  };
  // Follow tab changes made outside the tab strip (sidebar, breadcrumb, back/forward).
  useEffect(() => {
    if (!openingTab) return;
    const opening = nestTabOpening(openingTab);
    setActiveTabState(opening.tab);
    setLanded(true);
    const section = setupSectionFromParam(opening.section) ?? setupSectionFromParam(initialSection);
    if (section) setSetupSectionState(section);
    const filter = opening.tab === "stream" ? (streamFilterFromParam(opening.section) ?? streamFilterFromParam(initialSection)) : undefined;
    if (filter) setStreamFilterState(filter);
    if (opening.fieldsOpen) {
      // Open the dialog over Documents, and put the URL and breadcrumb back
      // on Documents so closing it leaves no stale ?tab=fields.
      setFieldsOpen(true);
      onTabChange?.(opening.tab);
    } else if (initialTab && opening.tab !== initialTab) {
      // A retired slug (?tab=settings): write what it opened instead.
      onTabChange?.(opening.tab, opening.tab === "setup" ? section : filter);
    }
  }, [openingTab, initialSection]);
  // List or grid for Documents, persisted per browser (a reading preference,
  // not a nest setting). The switch is in the ⋯ menu.
  const [viewMode, setViewMode] = useState<"list" | "cards">(() => {
    try {
      return localStorage.getItem("nest:viewMode") === "cards" ? "cards" : "list";
    } catch {
      return "list";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("nest:viewMode", viewMode);
    } catch {
      /* storage blocked — the choice just doesn't persist */
    }
  }, [viewMode]);
  // A change opened from elsewhere while this nest is already on screen.
  useEffect(() => {
    if (initialReview) setOpenReviewId(initialReview);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialReview]);
  // Expanded folders, not collapsed ones: a folder's documents are fetched on
  // first expand, so the default has to be closed.
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [loadingFolders, setLoadingFolders] = useState<Set<string>>(new Set());


  const qc = useQueryClient();
  // Whose nest this is, from the cached dashboard list (owner, roles,
  // discovered) — the banner above the tabs names it when it isn't mine.
  const listRow = useQuery(reads.nestList()).data?.nests?.find((n) => n.id === nestId);
  const relation = listRow ? nestRelation(listRow) : "owned";
  const relationText = listRow ? nestRelationText(listRow) : null;

  // Folder levels loaded so far, so a refetch after a mutation restores
  // exactly what is on screen. A ref, not state: it must not re-run fetchData.
  const loadedFolders = useRef<Set<string>>(new Set());
  // Reactive mirror of the ref above, for Reader Mode only: it needs to know
  // WHICH known folders already have their docs fetched so an unfetched
  // folder can default to a collapsed row instead of showing an "expanded"
  // chevron over nothing.
  const [loadedFolderPaths, setLoadedFolderPaths] = useState<Set<string>>(
    new Set(),
  );

  /**
   * Fetch ONE folder level and fold it into `nodes`, replacing whatever was
   * previously loaded for that level (a move or delete changes ids, so
   * replacing beats merging). Also refreshes the nest-wide census.
   */
  const fetchLevel = useCallback(
    async (folder: string, opts: { refresh?: boolean } = {}) => {
      // Re-expanding a folder already on screen is not a reason to re-read
      // it; only an explicit refresh (a mutation) is.
      if (!opts.refresh && loadedFolders.current.has(folder)) return;
      const apply = (res: { nodes: any[] }) => {
        loadedFolders.current.add(folder);
        setLoadedFolderPaths((prev) => new Set(prev).add(folder));
        setNodes((prev) => [
          ...prev.filter((n) => folderOfNode(n.id || "") !== folder),
          ...res.nodes,
        ]);
      };
      const query = reads.folderNodes(nestId, folder);
      // Paint the cached level at once and refresh behind it; a stale entry
      // used to block the tree on the network. A mutation refresh skips this.
      const cached = opts.refresh ? undefined : qc.getQueryData(query.queryKey);
      if (cached) apply(cached);
      else setLoadingFolders((prev) => new Set(prev).add(folder));
      try {
        apply(await qc.fetchQuery(query));
      } catch (e: any) {
        console.error("[NestView] listFolderNodes failed", nestId, folder, e);
        toast.error(e?.message || "Failed to load folder");
      } finally {
        setLoadingFolders((prev) => {
          const next = new Set(prev);
          next.delete(folder);
          return next;
        });
      }
    },
    [nestId, qc],
  );

  /** The nest-wide shape. Describes the whole nest whatever level is open,
   *  so it is read once per nest rather than once per folder expanded. */
  const fetchCensus = useCallback(async () => {
    // Same paint-then-refresh as fetchLevel.
    const cached = qc.getQueryData(reads.census(nestId).queryKey);
    if (cached) {
      setCensus(cached.census);
      setCensusSettled(true);
    }
    try {
      const { census: fresh } = await qc.fetchQuery(reads.census(nestId));
      setCensus(fresh);
    } catch (e) {
      console.error("[NestView] getNestCensus failed", nestId, e);
    } finally {
      setCensusSettled(true);
    }
  }, [nestId, qc]);

  /** Re-read every level currently on screen — used after every mutation.
   *  A no-op before the first load, which the scope effect below owns. */
  const reloadLevels = useCallback(async () => {
    if (!loadedFolders.current.size) return;
    await Promise.all([
      fetchCensus(),
      ...[...loadedFolders.current].map((f) => fetchLevel(f, { refresh: true })),
    ]);
  }, [fetchLevel, fetchCensus]);


  // Open a folder (and load its level) without toggling — drag-over uses it.
  const expandFolder = (path: string) => {
    setExpandedFolders((prev) => (prev.has(path) ? prev : new Set(prev).add(path)));
    void fetchLevel(path);
  };

  const toggleFolderExpanded = (path: string) => {
    const opening = !expandedFolders.has(path);
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (opening) next.add(path);
      else next.delete(path);
      return next;
    });
    // Fetch outside the updater — React may run an updater twice.
    if (opening) void fetchLevel(path);
  };


  const fetchData = useCallback(async () => {
    setLoading(true);
    // Nest meta first, because it says WHICH of the reads below the caller may
    // even make. Someone who reached this nest through a share grant on one
    // document (or one folder) is allowed the nest itself and their nodes, and
    // nothing else — every governance read 404s for them. Firing them anyway
    // cost seven pointless round-trips and surfaced the review queue's failure
    // as a "Nest not found" toast on a page that had loaded fine.
    const nestMeta = await qc.fetchQuery(reads.nest(nestId)).catch((e) => {
      console.error("[NestView] getNest failed", nestId, e);
      return null;
    });
    const grantOnly = !!(nestMeta as any)?.grant_only;
    setGrantOnly(grantOnly);
    setSetupAccess(((nestMeta as any)?.setup as api.NestSetupAccess | null | undefined) ?? null);
    // Each request is independently swallowed — if listNodes throws, we must
    // still apply stewardshipEnabled from the settings response. Previously a
    // single Promise.all + outer try/catch meant a node-list error silently
    // dropped the settings update, so toggling stewardship appeared to revert.
    const empty = <T,>(v: T) => Promise.resolve(v);
    // The reads below go through the shared cache (same keys and invalidation
    // as the hook-based screens) so returning from a document paints from
    // memory instead of re-fetching. Read imperatively rather than via hooks to
    // keep each call's own error fallback — a failing node list must still let
    // the settings response apply, per the note above.
    // The queues are started now but awaited last: the tree needs only the
    // nest meta and settings, so they no longer hold it back (shellReady).
    const queueRead = grantOnly
      ? empty({ requests: [], total: 0 })
      : qc.fetchQuery(reads.reviewQueue(nestId)).catch((e) => {
        console.error("[NestView] getReviewQueue failed", nestId, e);
        toast.error(e?.message || "Couldn't load the drafts waiting for review");
        return { requests: [], total: 0 };
      });
    // Pending AND declined in one call: pending drives the admin queue,
    // declined is how the person who asked learns the verdict.
    const deletionRead = grantOnly
      ? empty({ requests: [] as api.DeletionRequest[], total: 0 })
      : qc.fetchQuery(reads.deletionRequests(nestId, "all")).catch((e) => {
        console.error("[NestView] getDeletionRequests failed", nestId, e);
        return { requests: [] as api.DeletionRequest[], total: 0 };
      });
    const [, settingsData] =
      await Promise.all([
        // Documents come from the folder levels currently on screen, not one
        // whole-nest listing — see fetchLevel.
        reloadLevels(),
        grantOnly
          ? empty({
            stewardship_enabled: false,
            allow_self_approve: false,
            prime_only_review: false,
            prime_tags: [] as string[],
            creator_is_reviewer: false,
          })
          : qc.fetchQuery(reads.settings(nestId)).catch((e) => {
            console.error("[NestView] getNestSettings failed", nestId, e);
            return {
              stewardship_enabled: false,
              allow_self_approve: false,
              prime_only_review: false,
              prime_tags: [] as string[],
              creator_is_reviewer: false,
            };
          }),
      ]);
    setStewardshipEnabled(settingsData.stewardship_enabled);
    setAllowSelfApprove(settingsData.allow_self_approve);
    setPrimeOnlyReview(!!settingsData.prime_only_review);
    setCreatorIsReviewer(!!settingsData.creator_is_reviewer);
    setReviewSlaHours((settingsData as api.NestSettings).review_sla_hours ?? null);
    setAccessLogEnabled((settingsData as Partial<api.NestSettings>).access_log_enabled ?? true);
    setPrimeTags(settingsData.prime_tags ?? []);
    setAlwaysIncludeTags(
      (settingsData as Partial<api.NestSettings>).always_include_tags ?? ["always-include"],
    );
    setRequirePushConfirmation(!!(settingsData as any).require_push_confirmation);
    if (nestMeta?.nest?.visibility) {
      setVisibility(nestMeta.nest.visibility);
    }
    if (nestMeta?.nest) {
      setIsImported(!!(nestMeta.nest as any).is_imported);
      setNestDescription((nestMeta.nest as any).description ?? null);
      setReaderModeEnabled(!!(nestMeta.nest as any).reader_mode);
      setReaderHomeNode((nestMeta.nest as any).reader_home_node ?? null);
      const pc = (nestMeta.nest as any).public_comments;
      setPublicComments(pc === "moderated" ? "moderated" : "off");
      setBranding(nestMeta.nest.branding ?? null);
      setNestArchivedAt((nestMeta.nest as any).archived_at ?? null);
    }
    if (nestMeta?.permission) {
      setPermission(nestMeta.permission);
    }
    setRoles(nestMeta?.roles ?? []);
    setMyStewards((nestMeta?.myStewards ?? []) as Steward[]);
    // Which view the nest opens on, and whether this caller has its Chat (PO-1627).
    setOpensOn(((nestMeta?.nest as any)?.opens_on as string | undefined) ?? null);
    setChatOn((nestMeta as any)?.chat === true);
    setSystemNest((nestMeta as any)?.system === true);
    setShellReady(true);
    const [queueData, deletionData] = await Promise.all([queueRead, deletionRead]);
    setReviewQueue(queueData.requests);
    setDeletionRequests(deletionData.requests);
    setLoading(false);
    setInitialLoad(false);
  }, [nestId, qc, reloadLevels]);

  // Next page of comment activity, appended under the feed. Offset by the
  // rows already shown; a dedupe guard drops any row that slid into the next
  // page because new comments landed above it between fetches.
  useEffect(() => { fetchData(); }, [fetchData]);

  // A different nest, or a different scoped folder, is a different tree:
  // drop the loaded levels and open just the new base.
  useEffect(() => {
    loadedFolders.current = new Set();
    setExpandedFolders(new Set());
    setNodes([]);
    setCensusSettled(false);
    void fetchLevel(folderFilter ?? "");
    void fetchCensus();
  }, [nestId, folderFilter, fetchLevel, fetchCensus]);

  // stats are built later (after reviewableQueue is computed) so the
  // Review Queue card can bind to the count the user can actually act
  // on — not the raw queue size.



  // Every folder in the nest, so the tree can show one whose documents have
  // never been fetched. Memoised — FolderTree keys a useMemo on this.
  const knownFolders = useMemo(
    () => (census?.folders ?? []).map((f) => ({ path: f.path, total: f.total })),
    [census],
  );


  // The "Recently edited" feed on Documents: nest-wide, newest first, each
  // item with its last editor (census, capped server-side).
  const recentlyEdited = census?.recent ?? [];

  // Genuine, non-capped count for the summary line: documents edited in the
  // last 7 days across the whole nest. The feed is capped, so its length is
  // not a real count.
  const recentlyEditedCount = census?.editedLast7d ?? 0;
  // Roster for display names on the Recently edited feed — the same cached
  // read DocumentsTab makes for its rows, so no second request.
  const { data: roster } = useQuery({ ...reads.mentionable(nestId), enabled: !!currentEmail });

  // myStewards (caller's own scoped rows) comes from GET /nests/:id, so
  // non-admin reviewers/editors keep per-node affordances without reading the
  // admin-only roster.
  // All capability flags derived in one place from the caller's nest-wide
  // effective roles (collaborator + steward, merged server-side and returned
  // by GET /nests/:id) plus their collaborator permission. Coarse gating
  // reads these; the server still enforces per node.
  //   canManage     — assign stewards + share with collaborators (owner/admin)
  //   collabCanWrite — nest-wide write via a collaborator grant
  //   canReviewDocs  — approve/reject (owner/admin or reviewer steward)
  //   canEditDocs    — "New Document" (nest-wide write or nest-scope editor)
  //   isReadOnly     — no write/review/manage (public + plain 'read' collabs)
  // Rules live in lib/nest-caps so the board (and any later nest-scoped view)
  // gates on exactly the same derivation instead of a lookalike copy.
  // Archived: every write is refused server-side, so the affordances that
  // only lead to a refusal (or that configure a nest nobody can change) are
  // withheld — Connect, the reader-mode switch, the trace, steward changes.
  const nestArchived = isArchived || isNestArchived({ archived_at: nestArchivedAt });
  const caps = deriveNestCaps({
    roles,
    permission,
    myStewards,
    isOwner,
    isAdmin,
    readerMode: readerModeEnabled,
    previewReader,
    isArchived: nestArchived,
  });
  // canReviewDocs is folded into isReadOnly inside caps; per-row review uses
  // canReviewNode for scope resolution, so it isn't destructured here.
  const { canManage, collabCanWrite, canEditDocs, isReadOnly, isReaderView } =
    caps;
  // The caller's role for an empty screen's next steps (PO-1853 EX-6 to EX-8):
  // what the header's gates already say, as one word.
  const role: NestRole = isReadOnly ? "read" : canManage ? "admin" : canEditDocs ? "write" : "read";

  // Reader Mode shows the whole nest at once: the nav lists every folder's
  // pages without a click, and a home page outside the first folder still
  // resolves on load. One body-free nest-wide read replaces the per-level
  // lazy fetches; every folder it covers is marked loaded so nav rows open.
  useEffect(() => {
    if (!isReaderView) return;
    let cancelled = false;
    // A preview lists only approved documents, exactly as a visitor sees it.
    qc.fetchQuery(reads.nodesMeta(nestId, previewReader))
      .then(({ nodes: all }) => {
        if (cancelled) return;
        const folders = foldersCoveredBy(all);
        loadedFolders.current = folders;
        setLoadedFolderPaths(folders);
        setNodes(all);
      })
      .catch((e: any) => toast.error(e?.message || "Failed to load documents"));
    return () => { cancelled = true; };
  }, [isReaderView, previewReader, nestId, qc]);
  // The preview swapped `nodes` for the approved-only set and marked every
  // folder loaded; leaving it reopens the authoring tree from scratch, the
  // same way a scope change does.
  const exitPreview = () => {
    setPreviewReader(false);
    loadedFolders.current = new Set();
    setLoadedFolderPaths(new Set());
    setExpandedFolders(new Set());
    setNodes([]);
    void fetchLevel(folderFilter ?? "");
  };

  // Does a steward row with `role` cover this node? Same scope-resolution
  // rules as the server: document scope matches by id, tag scope matches
  // when any of the node's tags match, nest scope matches everything.
  const hasRoleOnNode = (
    node: { id: string; tags?: string[] },
    role: string,
  ) =>
    myStewards.some((s) => {
      if (s.role !== role) return false;
      if (s.scope === "nest") return true;
      if (s.scope === "document") return s.nodePattern === node.id;
      if (s.scope === "tag") {
        const target = (s.tagName || "").toLowerCase().replace(/^#+/, "");
        return (node.tags || [])
          .map((t) => t.toLowerCase().replace(/^#+/, ""))
          .includes(target);
      }
      return false;
    });

  // Approval capability on a node (ignoring own-submission SoD, handled at
  // the call sites). Mirrors server canUserApprove:
  //   admin (collaborator/steward) -> approve anything
  //   reviewer steward (scoped)    -> approve covered nodes
  //   bare owner                   -> approve others' work; their OWN only
  //                                   when the nest allows self-approve
  //                                   (PO-1630, handled at the call sites)
  const canReviewNode = (node: { id: string; tags?: string[] }) => {
    if (!node) return false;
    if (isReadOnly) return false;
    if (isAdmin || roles.includes("admin")) return true;
    if (isOwner) return true;
    if (hasRoleOnNode(node, "reviewer")) return true;
    return false;
  };


  // Review queue: who can act on each request. The server stamps each request
  // with `canReview` via the authoritative canUserApprove (admin/owner/steward
  // scope + separation-of-duties), so we trust it rather than re-deriving
  // steward scope client-side — the client re-derivation diverged for a
  // reviewer-steward reaching the nest via public visibility, hiding the queue
  // and the Review button. Fall back to the client check only for an older
  // server that doesn't send the flag.
  const reviewableQueue = reviewQueue.filter((r) => {
    if (r.canReview !== undefined) return r.canReview;
    const node = nodes.find((n) => n.id === r.nodeId);
    if (!node) return false;
    if (!canReviewNode(node)) return false;
    const own = r.requestedBy.toLowerCase() === currentEmail;
    if (own && !(isOwner && allowSelfApprove)) return false;
    return true;
  });

  // What waits on this viewer's decision: Stream's badge and its first filter
  // (PO-1629). Only what they may decide, on documents they can read.
  // Whether More settings holds Team chat: NestChatPanel draws only while the
  // server's chat switch answers (the same cached read).
  const setupChatSettings = useQuery({ ...reads.chatSettings(nestId), retry: false, enabled: activeTab === "setup" });
  const decisionCountRead = useQuery({ ...reads.nestDecisionCount(nestId), enabled: !grantOnly && !isArchived });
  const decisionCount = decisionCountRead.data?.needs_decision ?? 0;
  // Known once read or failed (then nothing is known to wait), and at once
  // where it is never read (an archived nest decides nothing).
  const decisionCountKnown = !decisionCountRead.isPending || grantOnly || isArchived ? decisionCount : undefined;
  const shownStreamFilter = settledStreamFilter(streamFilter, decisionCountKnown);
  // Stream's default filter is picked once, when the count is first known,
  // then kept (settledStreamFilter): no jump on load or after a decision.
  useEffect(() => {
    if (activeTab === "stream" && streamFilter === null && shownStreamFilter) setStreamFilterState(shownStreamFilter);
  }, [activeTab, streamFilter, shownStreamFilter]);
  // A ?review=<node> link (a notification, an old bookmark) opens that
  // document, where the draft is reviewed: the review pane left with the
  // Review queue tab.
  useEffect(() => {
    if (!openReviewId) return;
    const id = openReviewId;
    setOpenReviewId(null);
    onOpenDocument(id);
  }, [openReviewId]);
  // The steward roster is admin-only and sits in Collaborators, so it can open
  // that tab on its own, without the access controls.
  const showAccess = canManage || collabCanWrite;
  const showStewards = stewardshipEnabled && canManageGovernance;

  // A shared ?tab= link can name a tab this viewer doesn't get (Collaborators on a
  // nest they only read, Review Queue while read-only). Radix would render an
  // empty content area against a value with no trigger, so fall back to
  // Documents once the permission flags have resolved.
  // Setup (PO-1627) is for people who can change the nest: a read-only member
  // gets the three views and no Setup (EX-6), and so does a share-grant-only
  // reader. Inside it each section keeps its old tab's gate.
  // The server says who (the nest read's `setup`, by GET /setup's own rule);
  // the app has no rule of its own, so the entry never leads to a refusal.
  const canSeeSetup = !!setupAccess;
  // One Setup page (PO-1635): an owner or admin gets all five sections; an
  // editor Sources, Agents and a read-only Who can read it.
  const setupCanAdminister = setupAccess?.role === "owner";
  const setupLand = setupLanding(setupSection, { sections: setupAccess?.sections ?? [] });
  const setupRead = useQuery({ ...reads.setup(nestId), enabled: canSeeSetup && activeTab === "setup" && !initialLoad });
  // A distill started from Setup is followed until it ends, so its result is reported (distill-outcome.ts).
  const [setupJobId, setSetupJobId] = useState<string | null>(null);
  void useDistillJob(setupJobId).data;
  // Setup › Sources › Add a source / Distill again: the existing distill
  // (POST /onboarding/distill). On a server with no model key it hands back a
  // prompt for the person's own agent instead, which is copied for them.
  const startSetupDistill = async (url: string) => {
    try {
      const out = await api.startDistill(nestId, url);
      if (out.mode === "server") {
        setSetupJobId(out.job.id);
        toast.success("Distilling. Its documents land as drafts for review.");
      } else await copyTextWithToast(out.prompt, `${out.reason} The prompt for your agent is copied.`);
      void setupRead.refetch();
    } catch (e) {
      toast.error((e as Error | undefined)?.message || "The distill could not start.");
    }
  };
  // A share-grant-only reader has no Stream: the server gives them none.
  const streamAvailable = nestStreamAllowed({ grantOnly, isReaderView });
  // Chat is a view only for someone who has this nest's chat, and only where
  // the shell can open it.
  const chatAvailable = chatOn && !!onOpenChat;
  const [memoryNotFound, setMemoryNotFound] = useState(false);
  const tabVisible: Record<string, boolean> = {
    documents: true,
    // Stream is one of the three views: what changed, and what waits on you.
    stream: streamAvailable,
    setup: canSeeSetup,
  };
  useEffect(() => {
    if (initialLoad || tabVisible[activeTab]) return;
    // Someone without Setup (a viewer, a reviewer who only reads, an archived
    // nest) following an old ?tab=settings link still gets the nest's fields,
    // read-only where they can't change them: the Fields dialog over Documents.
    if (activeTab === "setup" && setupSection === "settings") setFieldsOpen(true);
    // A Memory link (/nest/<id>/setup/memory) for someone without Setup: the page isn't there for them (EX-1.16).
    if (activeTab === "setup" && takeMemoryLinkOpened(nestId)) setMemoryNotFound(true);
    setActiveTab(DEFAULT_NEST_TAB);
  }, [initialLoad, activeTab, tabVisible[activeTab]]);
  // A link into Setup (?section=agents, an old ?tab=collaborators) scrolls to
  // its section once the page is there; a section this viewer doesn't get
  // lands on their first one (setupLanding).
  useEffect(() => {
    if (initialLoad || activeTab !== "setup" || !setupSection) return;
    const id = setupLand.section === "more" ? "setup-more" : `setup-${setupLand.section}`;
    const t = window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start" }), 0);
    return () => window.clearTimeout(t);
  }, [initialLoad, activeTab, setupSection, setupLand.section]);
  // Opened with no view named (a nest row, the rail, /nest/<id>): land on the
  // view the owner picked (EX-1), Documents when none (EX-2). Chat needs this
  // caller to have the nest's chat; otherwise Documents.
  useEffect(() => {
    if (landed || !shellReady) return;
    const view: NestViewKey = isReaderView ? "documents" : nestLandingView(opensOn, chatAvailable, streamAvailable);
    if (view === "chat") {
      onOpenChat?.({ replace: true });
      return;
    }
    if (view === "stream") {
      setActiveTabState("stream");
      // The breadcrumb and the URL name the view it opened on.
      onTabChange?.("stream");
    }
    setLanded(true);
  }, [landed, shellReady, opensOn, chatAvailable, streamAvailable, isReaderView]);
  // Deep link from a document: open settings only after the first load, so the
  // dialog never seeds itself from the pre-load defaults (stewardship "off").
  const settingsOpenedRef = useRef(false);
  useEffect(() => {
    if (!initialSettings || initialLoad || settingsOpenedRef.current) return;
    settingsOpenedRef.current = true;
    if (!isReadOnly && canManageGovernance) setShowSettings(true);
  }, [initialSettings, initialLoad, isReadOnly, canManageGovernance]);

  // "N waiting on your decision" is the Stream's own count (decisionCount,
  // decision-service waitingOn), never the length of the review queue this
  // page fetched: that is cut at 50, and the header said 50 while the Stream,
  // its tab and Home said 56 (recording 07, 2026-12-07).
  const stats = {
    total: census?.total ?? nodes.length,
    pending: census?.statuses?.pending_review ?? 0,
    // Documents with a live published version — one whose newer version is in
    // review or sent back is still served to agents. The status sum is the
    // fallback for an older server.
    approved:
      census?.aiReady ??
      (census?.statuses?.approved ?? 0) + (census?.statuses?.published ?? 0),
    needsDecision: decisionCount,
  };

  // Documents grouped by folder, for Reader Mode's nav (lib/nest-overview,
  // tested there). Memoised: FolderTree memoises on this reference.
  const tocGroups = useMemo(() => groupNodesByFolder(nodes), [nodes]);

  // Summary line: Root is a synthetic tocGroups entry for docs with no
  // folder, not a user-created folder, so it's excluded from the count.
  const folderCount = census?.folders.length ?? 0;


  // Approve/reject/submit handlers used to await silently — a 403
  // (e.g. SoD block, no reviewer role, license required) threw past
  // setReviewNode(null), so the modal stayed open and the user saw
  // nothing happen. Surface the error via toast and refresh on success.
  // Withdraw own pending deletion request — owner's "undo" before an admin acts.
  const handleWithdrawDeletion = async (request: api.DeletionRequest) => {
    try {
      await api.withdrawDeletionRequest(nestId, request.id);
      toast.success("Deletion request withdrawn");
      fetchData();
    } catch (err: any) {
      toast.error(err?.message || "Failed to withdraw deletion request");
    }
  };

  // A decision already removes its row from the queue here, so the full page
  // reload that follows is only a reconcile. Running it after every decision
  // meant a reviewer clearing the queue re-read the nest, its settings, the
  // queue, deletion requests and the folder tree once per click. Decisions now
  // share one reconcile: it runs after a short quiet spell, and no later than
  // RECONCILE_MAX_WAIT_MS after the first decision of a run.
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  // Approvals change without anything happening here (another steward decides,
  // an agent files a change). While the nest is in view, re-read on focus and
  // every half minute so the queue and its counts match what is really waiting.
  useEffect(() => {
    if (!stewardshipEnabled) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void fetchDataRef.current();
    };
    const timer = setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [stewardshipEnabled]);
  const reconcileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconcileRunStart = useRef(0);
  const reconcileSoon = useCallback(() => {
    const now = Date.now();
    if (reconcileTimer.current) clearTimeout(reconcileTimer.current);
    else reconcileRunStart.current = now;
    const overdue = now - reconcileRunStart.current >= RECONCILE_MAX_WAIT_MS;
    reconcileTimer.current = setTimeout(
      () => {
        reconcileTimer.current = null;
        void fetchDataRef.current();
      },
      overdue ? 0 : RECONCILE_QUIET_MS,
    );
  }, []);
  useEffect(
    () => () => {
      if (reconcileTimer.current) clearTimeout(reconcileTimer.current);
    },
    [],
  );

  const handleRemoveSteward = async () => {
    const stewardId = removeStewardId!;
    try {
      await api.removeSteward(nestId, stewardId);
      fetchData();
    } catch (err: any) {
      console.error("[NestView] removeSteward failed", nestId, stewardId, err);
      throw err;
    }
  };

  const handleAssignSteward = async (data: any) => {
    // Modal returns scope + generic `target`. Backend's legacy shape expects
    // scope-specific fields: nodePattern (document) or tagName (tag).
    const { target, ...rest } = data;
    const payload: any = { ...rest };
    if (data.scope === "document") {
      payload.nodePattern = target;
    } else if (data.scope === "tag") {
      payload.tagName = target;
    }
    await api.assignSteward(nestId, payload);
    fetchData();
  };

  const handleSaveStewardRole = async (update: {
    scope: string;
    target?: string;
    role: StewardRole;
  }) => {
    if (!editingSteward) return;
    // Map the modal's generic `target` to the backend's scope-specific field.
    const payload: any = { role: update.role, scope: update.scope };
    if (update.scope === "document") payload.nodePattern = update.target;
    else if (update.scope === "tag") payload.tagName = update.target;
    await api.updateSteward(nestId, editingSteward.id, payload);
    toast.success("Steward updated");
    fetchData();
  };


  const handleHonourDeletion = async () => {
    await api.approveDeletionRequest(nestId, resolveTarget!.request.id);
    toast.success("Document deleted");
    fetchData();
  };

  const handleDeclineDeletion = async (note: string) => {
    await api.declineDeletionRequest(nestId, resolveTarget!.request.id, note);
    toast.success("Request rejected");
    fetchData();
  };



  // Public Docs Reader Mode config (server admin, or this nest's own
  // owner/admin — see canManageReaderMode below). Optimistic flip with
  // revert on failure.
  const handleReaderModeToggle = async () => {
    const next = !readerModeEnabled;
    setReaderModeEnabled(next);
    setReaderModeSaving(true);
    try {
      const result = await api.setNestReaderMode(nestId, { enabled: next });
      setReaderModeEnabled(!!result.reader_mode);
      setReaderHomeNode(result.reader_home_node ?? null);
      if (result.public_comments) setPublicComments(result.public_comments);
    } catch (err: any) {
      setReaderModeEnabled(!next); // revert
      toast.error(err?.message || "Failed to change reader mode");
    } finally {
      setReaderModeSaving(false);
    }
  };

  const handlePublicCommentsChange = async (next: api.PublicCommentsMode) => {
    const prev = publicComments;
    setPublicComments(next);
    setReaderModeSaving(true);
    try {
      const result = await api.setNestReaderMode(nestId, { public_comments: next });
      setPublicComments(result.public_comments ?? next);
      toast.success(
        next === "off"
          ? "Reader comments disabled"
          : "Reader comments enabled (moderated by stewards)",
      );
    } catch (err: any) {
      setPublicComments(prev);
      toast.error(err?.message || "Failed to update reader comments");
    } finally {
      setReaderModeSaving(false);
    }
  };

  useEffect(() => {
    if (!readerDialogOpen || !readerHomeNode) {
      setReaderHomeTitle(null);
      return;
    }
    let cancelled = false;
    qc.fetchQuery(reads.node(nestId, readerHomeNode))
      .then(({ node }: any) => {
        if (!cancelled) setReaderHomeTitle(node?.title || readerHomeNode);
      })
      .catch(() => {
        if (!cancelled) setReaderHomeTitle(readerHomeNode);
      });
    return () => {
      cancelled = true;
    };
  }, [readerDialogOpen, readerHomeNode, nestId, qc]);

  const handleReaderHomeNodeSave = async (home: string | null) => {
    setReaderModeSaving(true);
    try {
      const result = await api.setNestReaderMode(nestId, { home_node: home });
      setReaderHomeNode(result.reader_home_node ?? null);
      toast.success("Saved reader home node");
    } catch (err: any) {
      toast.error(err?.message || "Failed to set reader home node");
    } finally {
      setReaderModeSaving(false);
    }
  };

  // ── Drag-and-drop ingestion ────────────────────────────────────────────
  // Drop .md/.markdown/.txt → a markdown document; .html/.htm → a hosted HTML
  // artifact (commentable in the ArtifactViewer's Annotate pane). Title comes
  // from the filename. A single dropped file opens straight into its editor.
  const [dragOver, setDragOver] = useState(false);
  // What is being uploaded (file name or "N files"), or null when idle.
  const [importing, setImporting] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  // New → App (PO-1617): the dialog's second step asks for the app's name.
  const [appStep, setAppStep] = useState(false);
  const [appName, setAppName] = useState("");
  const [appError, setAppError] = useState<string | null>(null);
  const [creatingApp, setCreatingApp] = useState(false);
  useEffect(() => {
    if (!importMenuOpen) {
      setAppStep(false);
      setAppError(null);
    }
  }, [importMenuOpen]);
  const createApp = async () => {
    if (creatingApp || !appName.trim()) return;
    setCreatingApp(true);
    setAppError(null);
    try {
      const made = await createStarterApp((p) => api.createNode(nestId, p, { untracked: true }), appName, {
        folder: activeTab === "documents" && folderFilter ? folderFilter : undefined,
      });
      setImportMenuOpen(false);
      setAppName("");
      await fetchData();
      onOpenDocument(made.viewId);
    } catch (e) {
      setAppError(e instanceof Error ? e.message : String(e));
      await fetchData();
    } finally {
      setCreatingApp(false);
    }
  };
  // The top bar's New document button opens the same dialog as Import: a blank
  // page or files, one place for both.
  useEffect(() => {
    if (newDocRequest) setImportMenuOpen(true);
  }, [newDocRequest]);
  // Folder picked for deletion from the Overview index.

  // Phone width: Share folds into the ⋮ menu so the header actions keep one row.
  const isPhone = useMediaQuery("(max-width: 639px)");
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  const kindForFile = (name: string): "document" | "artifact" | "pdf" | "office" | null => {
    const ext = name.toLowerCase().split(".").pop() || "";
    if (ext === "html" || ext === "htm") return "artifact";
    if (ext === "pdf") return "pdf";
    if (ext === "pptx" || ext === "docx" || ext === "xlsx") return "office";
    if (ext === "md" || ext === "markdown" || ext === "txt") return "document";
    return null;
  };

  const importFiles = useCallback(
    async (fileList: FileList) => {
      const files = Array.from(fileList).filter((f) => kindForFile(f.name));
      const skipped = fileList.length - files.length;
      if (!files.length) {
        toast.error("Drop .md, .html, .pdf, .pptx, .docx or .xlsx files to add them to this vault.");
        return;
      }
      setImporting(files.length === 1 ? files[0].name : `${files.length} files`);
      const createdIds: string[] = [];
      try {
        for (const file of files) {
          const type = kindForFile(file.name)!;
          const title = file.name.replace(/\.(md|markdown|txt|html|htm|pdf|pptx|docx|xlsx)$/i, "");
          // Whole-vault import (webkitdirectory) carries relative paths —
          // keep the tree: strip the picked root dir + filename, the rest is
          // the folder. Hidden dirs (.versions, .context) are engine files.
          const rel = (file as any).webkitRelativePath as string | undefined;
          let folder: string | undefined;
          if (rel && rel.includes("/")) {
            const segs = rel.split("/").slice(1, -1);
            if (segs.some((seg) => seg.startsWith("."))) continue;
            // A vault's own "nodes/" root maps to our storage root, not a folder.
            folder = (segs[0] === "nodes" ? segs.slice(1) : segs).join("/") || undefined;
          }
          try {
            // A PDF is uploaded as bytes and becomes a governed `pdf` document
            // (the server extracts its text); a .pptx/.docx/.xlsx becomes a markdown
            // document with the original kept as a download; everything else
            // is read as text.
            // Markdown frontmatter supplies the title and tags (CU-wdqcq0657f).
            const md =
              type === "document" ? (await import("@/lib/import-frontmatter")).importedMarkdown(await file.text()) : null;
            const res =
              type === "pdf"
                ? await api.createPdfNode(nestId, file, { title, folder })
                : type === "office"
                  ? await api.createOfficeNode(nestId, file, { title, folder })
                  : await api.createNode(
                      nestId,
                      md
                        ? { title: md.title ?? title, content: md.body, tags: md.tags, type, folder }
                        : { title, content: await file.text(), type, folder },
                    );
            const id = (res as any)?.node?.id;
            if (id) createdIds.push(id);
          } catch (e: any) {
            toast.error(`${file.name}: ${e?.message || "failed to import"}`);
          }
        }
        if (createdIds.length) {
          toast.success(
            `Added ${createdIds.length} ${createdIds.length === 1 ? "item" : "items"}` +
            (skipped ? ` (skipped ${skipped} unsupported)` : ""),
          );
          await fetchData();
          if (createdIds.length === 1) onOpenDocument(createdIds[0]);
        }
      } finally {
        setImporting(null);
      }
    },
    [nestId, fetchData, onOpenDocument],
  );

  // Public Docs Reader Mode: a read-only caller of a reader-mode nest gets the
  // stripped docs reader instead of the full tabbed authoring layout. Gated on
  // caps.isReaderView (reader_mode && isReadOnly), so owners/editors/reviewers/
  // admins never lose the authoring UI.
  if (isReaderView) {
    // No "Back" here: a public docs reader navigates with the page's own
    // nav and the shell's header; a button back to the nest list is noise.
    // The banner takes 3.5rem (row + margin) off the reader's viewport
    // height so the three cards still end at the window's edge.
    return (
      <div style={previewReader ? ({ "--reader-offset": "3.5rem" } as React.CSSProperties) : undefined}>
        {previewReader && (
          <div
            role="status"
            className="mb-4 flex items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <span>Previewing as a reader — this is what visitors see.</span>
            <Button variant="outline" size="sm" className="h-7" onClick={exitPreview}>
              Exit preview
            </Button>
          </div>
        )}
        <ReaderView
          key={previewReader ? "preview" : "reader"}
          nestId={nestId}
          nestName={editableName}
          nodes={nodes}
          tocGroups={tocGroups}
          knownFolders={knownFolders}
          readerHomeNode={readerHomeNode}
          initialDoc={initialDoc}
          onDocChange={onReaderDocChange}
          onExpandFolder={fetchLevel}
          loadingFolders={loadingFolders}
          loadedFolders={loadedFolderPaths}
          approvedOnly={previewReader}
          branding={branding}
          isSignedIn={!!currentEmail}
        />
      </div>
    );
  }

  return (
    <div
      className="relative"
      onDragOver={(e) => {
        if (!canEditDocs) return;
        if (Array.from(e.dataTransfer.types).includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        // Only clear when leaving the whole region, not on child enter/leave.
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!canEditDocs) return;
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) void importFiles(e.dataTransfer.files);
      }}
    >
      {/* Drop overlay — appears while dragging files over the vault. */}
      {dragOver && canEditDocs && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/5 backdrop-blur-[1px]">
          <div className="flex flex-col items-center gap-2 text-primary">
            <Upload className="h-8 w-8" />
            <div className="text-sm font-medium">
              Drop to add to this vault
            </div>
            <div className="text-xs text-muted-foreground">
              .md → document · .html → hosted artifact · .pdf → PDF document · .pptx/.docx/.xlsx → document
            </div>
          </div>
        </div>
      )}
      {importing && <UploadingOverlay title="Uploading…" detail={importing} />}

      {/* Held-write banner — surfaces agent writes waiting on confirmation
          (Push Confirmation Gate). Each card opens the confirm modal. */}
      {pendingPushes.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
          <div className="flex items-center gap-2 text-sm font-medium text-amber-800 dark:text-amber-300">
            <Upload className="h-4 w-4" />
            <span>Agent writes awaiting confirmation</span>
            <Badge variant="secondary">{pendingPushes.length}</Badge>
          </div>
          <div className="space-y-1.5">
            {pendingPushes.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setOpenPushId(p.id)}
                className="w-full flex items-center justify-between gap-3 rounded-md border bg-background px-3 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="min-w-0 truncate">
                  <span className="font-medium">
                    {p.doc_count} document{p.doc_count === 1 ? "" : "s"}
                  </span>{" "}
                  from{" "}
                  {p.submitter_label || p.submitter_email || "an API key"}
                </span>
                <span className="text-xs text-muted-foreground shrink-0">
                  {untilTime(p.expires_at) === "expired"
                    ? "Expired"
                    : `Expires ${untilTime(p.expires_at)}`}{" "}
                  · Review →
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Header — the row shared by every nest-scoped page. Only the actions
          passed as children differ from Board/Graph/Definitions/Workflows. */}
      <NestPageHeader
        nestName={nestName}
        onBack={systemNest ? () => window.location.assign(SYSTEM_NEST_BACK) : onBack}
        concealed={activeTab === "setup" && canSeeSetup}
        title={
          canManage ? (
            // The input is as wide as the name, so the visibility menu sits
            // right beside it (PO-1559): an invisible copy of the text sizes
            // the grid cell both share. A long name truncates instead of
            // pushing the menu off a phone screen. Keep the copy's font,
            // padding and border classes the same as the input's. The view
            // switch (PO-1627) sits right after it; past 24rem the name truncates.
            <div className="min-w-[11rem] flex-1 sm:min-w-0 sm:max-w-[24rem] sm:flex-initial">
              <div className="-ml-1 grid grid-cols-[minmax(0,max-content)] items-center">
                <span
                  aria-hidden
                  className="invisible col-start-1 row-start-1 overflow-hidden whitespace-pre border-b border-transparent px-1 text-xl font-semibold"
                >
                  {editableName || " "}
                </span>
                <input
                  value={editableName}
                  onChange={(e) => {
                    setEditableName(e.target.value);
                    setRenameError(null);
                    scheduleRename();
                  }}
                  onBlur={flushRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      flushRename();
                      (e.target as HTMLInputElement).blur();
                    }
                    if (e.key === "Escape") {
                      skipNextFlush.arm();
                      setEditableName(lastSavedName.current);
                      setRenameError(null);
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  aria-label="Nest name"
                  // size=1: the input's own width never widens the cell;
                  // the invisible copy of the name sets it.
                  size={1}
                  title="Click to rename — saved automatically"
                  className="col-start-1 row-start-1 w-full min-w-0 truncate text-xl font-semibold bg-transparent outline-none border-b border-transparent hover:border-border focus:border-primary px-1 rounded-sm"
                />
              </div>
              {renameError && (
                <p
                  role="alert"
                  className="mt-1 text-xs text-red-700"
                  title={renameError}
                >
                  {renameError}
                </p>
              )}
            </div>
          ) : undefined
        }
        switcher={
          <NestViewSwitch
            value={activeTab === "documents" || activeTab === "stream" ? activeTab : null}
            chatAvailable={chatAvailable}
            streamAvailable={streamAvailable}
            // What waits on this viewer's decision: Stream's count, story 2 (PO-1629).
            streamCount={decisionCount}
            onSelect={(v) => (v === "chat" ? onOpenChat?.() : setActiveTab(v))}
          />
        }
        badges={
          <>
            {/* Who can see this nest, right after its name (PO-1559, Misha
              2026-11-24): the menu for the owner or an admin, a label for
              everyone else (private included) and on an archived nest.
              Gated on !initialLoad (not `loading`, which flips on every
              background refetch) so the "private" default never flashes. */}
            <NestHeaderVisibility
              ready={!initialLoad}
              canManage={canManage && !systemNest}
              visibility={visibility}
              menu={
                <NestVisibilityControl
                  nestId={nestId}
                  variant="header"
                  // Team sharing lives on the Collaborators tab, whose add
                  // control opens on Team on a shared deployment.
                  onShareWithTeam={() => setActiveTab("collaborators")}
                  onChanged={fetchData}
                  onError={(m) => {
                    if (m) toast.error(m);
                  }}
                />
              }
            />
            {/* Rename opens the name + description dialog; the name input
              still edits inline. */}
            {canManage && !initialLoad && (
              <button
                type="button"
                onClick={() => {
                  // Flush a pending inline rename first so the dialog primes
                  // from the latest text instead of racing the debounce.
                  flushRename();
                  setShowRename(true);
                }}
                className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                title="Rename nest"
                aria-label="Rename nest"
                data-testid="nest-rename"
              >
                <Pencil className="h-4 w-4" />
              </button>
            )}
            {/* Pin this nest to the top of the rail (PO-1441). */}
            <NestPinButton nestId={nestId} variant="header" />
            {/* Reader mode's switch lives in Settings and the ⋯ menu. While it
              is on, a quiet badge says so — public readers then get the
              docs view, which the owner should not have to open a menu to
              learn. */}
            {canManageReaderMode && !nestArchived && !initialLoad && readerModeEnabled && (
              <button
                type="button"
                onClick={() => setReaderDialogOpen(true)}
                data-testid="nest-reader-badge"
                title="Public Docs Reader Mode is on — public readers get the clean docs view. Click to change."
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {readerModeSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <BookOpen className="h-3 w-3" />}
                Reader on
              </button>
            )}
            {isImported && (
              <Badge
                variant="outline"
                className="shrink-0 gap-1 border-blue-200 bg-blue-50 text-blue-700"
                title="Imported from a folder — its files were copied into the workspace"
              >
                <FolderInput className="h-3 w-3" />
                Imported
              </Badge>
            )}
            {/* Distill schedules that write drafts into this nest (for editors). */}
            {!initialLoad && !nestArchived && <NestDistillBadge nestId={nestId} />}
            {/* Same flag a doc/folder row gets — the requester's only sign their
              request is still waiting on an admin. An ARCHIVE ask is reversible,
              so it says so and drops the red: telling every viewer the nest is
              up for permanent deletion would be plainly wrong. */}
            {nestFlag && (() => {
              const isOwn = nestFlag.requestedBy.toLowerCase() === currentEmail;
              const isArchiveAsk = nestFlag.targetType === "nest_archive";
              const verb = isArchiveAsk ? "archived" : "deleted";
              return (
                <Badge
                  variant="outline"
                  className={`shrink-0 gap-1 ${isArchiveAsk
                    ? "border-amber-200 bg-amber-50 text-amber-700"
                    : "border-red-200 bg-red-50 text-red-700"
                    } ${isOwn ? "cursor-pointer hover:opacity-80" : ""}`}
                  title={
                    isOwn
                      ? `Click to withdraw your ${isArchiveAsk ? "archive" : "deletion"} request`
                      : `${nestFlag.requestedBy} asked for this nest to be ${verb}: "${nestFlag.reason}". A nest owner or admin decides.`
                  }
                  data-testid="nest-deletion-flag"
                  onClick={isOwn ? () => handleWithdrawDeletion(nestFlag) : undefined}
                >
                  {isArchiveAsk ? (
                    <Archive className="h-3 w-3" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  {isArchiveAsk ? "Archive requested" : "Deletion requested"}
                  {isOwn && <X className="h-3 w-3 ml-0.5" />}
                </Badge>
              );
            })()}
          </>
        }
      >
        {/* Connect (external clients) and Add-with-AI (seed content) are
              distinct first-class actions — Connect wires tools, Add-with-AI
              generates context into the nest. */}
        {!nestArchived && (
          <Button variant="outline" size="sm" className="md:hidden" onClick={() => setShowConnect(true)}>
            <Link2 className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="max-sm:sr-only">Connect</span>
          </Button>
        )}
        {!isReadOnly && !systemNest && (
          <Button variant="outline" size="sm" onClick={() => setShowGenerate(true)}>
            <Sparkles className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="max-sm:sr-only">Add with AI</span>
          </Button>
        )}
        {/* Someone who can read this nest but not add to it can ask for that
            instead of finding no way in (CU-wdqcq041jn). Signed-in only —
            there's no one to grant a signed-out reader anything. */}
        {!canEditDocs && !nestArchived && !previewReader && !!adminStatus?.me && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setAccessOffer({
                nestId,
                target: { type: "nest", id: nestId },
                level: "write",
                label: editableName || nestName,
              })
            }
            data-testid="nest-request-access"
            title="Ask the nest owner or an admin for edit access to this nest"
          >
            <KeyRound className="h-3.5 w-3.5 mr-1.5" />
            Request edit access
          </Button>
        )}
        {canManage && !systemNest && (
          // Invite opens the people dialog on Person, the cursor in the
          // address box (PO-1853 EX-11), not the whole Setup page.
          <Button
            variant="outline"
            size="sm"
            onClick={() => setInviteOpen(true)}
            data-testid="nest-invite"
          >
            <Users className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="max-sm:sr-only">Invite</span>
          </Button>
        )}
        {/* Setup (PO-1627): how this nest works — where it opens, people,
            instructions, settings, the activity log. Not for a read-only
            member (EX-6). */}
        {canSeeSetup && (
          <Button
            variant={activeTab === "setup" ? "secondary" : "outline"}
            size="sm"
            onClick={() => setActiveTab("setup")}
            aria-pressed={activeTab === "setup"}
            data-testid="nest-setup"
          >
            <SettingsIcon className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="max-sm:sr-only">Setup</span>
          </Button>
        )}
        {/* New Folder acts on Documents, so it shows there. */}
        {activeTab === "documents" && !isReadOnly && canEditDocs && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowNewFolder(true)}
            title="Create a folder (nest with parent/child)"
            aria-label="New Folder"
          >
            <FolderPlus className="h-4 w-4 sm:mr-1.5" />
            <span className="max-sm:hidden">New Folder</span>
          </Button>
        )}
        {!isReadOnly && canEditDocs && (
          <>
            {/* Visible import affordance — same path as drag-and-drop.
                  Two inputs: loose files, or a whole vault folder (nested
                  paths preserved via webkitRelativePath). */}
            <input
              ref={importInputRef}
              type="file"
              multiple
              accept=".md,.markdown,.txt,.html,.htm,.pdf,.pptx,.docx,.xlsx"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void importFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={pdfInputRef}
              type="file"
              multiple
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void importFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={importDirRef}
              type="file"
              className="hidden"
              // @ts-expect-error — non-standard but universal in practice
              webkitdirectory=""
              onChange={(e) => {
                if (e.target.files?.length) void importFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </>
        )}
        {/* How this page shows (po-1213; which items, and when, is
            lib/nest-tabs, tested there): the list/grid switch on Documents —
            a reading preference; Fields, whose dialog's own controls appear
            only for those who manage them (server-decided); and Public Docs
            Reader Mode. Managing the nest lives in the action row and the
            Settings tab. */}
        {(() => {
          const viewActions = {
            grid: { icon: LayoutGrid, onSelect: () => setViewMode("cards") },
            list: { icon: ListIcon, onSelect: () => setViewMode("list") },
            fields: { icon: SlidersHorizontal, onSelect: () => setFieldsOpen(true) },
            reader: { icon: BookOpen, onSelect: () => setReaderDialogOpen(true) },
          } as const;
          const actions: OverflowAction[] = nestViewMenuItems({
            activeTab,
            viewMode,
            grantOnly,
            canManageReaderMode,
            nestArchived,
            initialLoad,
            readerModeEnabled,
          }).map((item) => ({ label: item.label, testId: item.testId, ...viewActions[item.key] }));
          return actions.length > 0 ? (
            <OverflowMenu actions={actions} variant="outline" className="h-8 w-8" />
          ) : null;
        })()}
      </NestPageHeader>
      {relationText && (
        <div
          data-testid="nest-relation-banner"
          className={`mb-4 flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${
            relation === "shared"
              ? "border-blue-200 bg-blue-50 text-blue-800"
              : "border-dashed bg-muted/40 text-muted-foreground"
          }`}
        >
          {relation === "shared" ? (
            <Users className="h-4 w-4 shrink-0" />
          ) : listRow?.visibility === "public" ? (
            <Globe className="h-4 w-4 shrink-0" />
          ) : (
            <Building2 className="h-4 w-4 shrink-0" />
          )}
          <span className="truncate">
            {relation === "shared"
              ? relationText
              : `Not shared with you — you can read it because it's ${relationText}`}
          </span>
        </div>
      )}
      {/* Tabbed layout — Documents / Review Queue / Collaborators.
          When stewardship is off the review queue and the steward roster are
          hidden because their data is empty by definition. */}
      {!landed ? (
        <div className="py-12 text-center text-muted-foreground" data-testid="nest-landing">
          <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label="Opening the nest" />
        </div>
      ) : (
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full min-w-0">
        {/* New Folder sits beside the tab row — it acts on the content area
            below (Overview/Documents), not on the nest as a whole.
            The triggers never wrap, so on a narrow window the row scrolls
            inside itself rather than making the whole page scroll sideways —
            page-level overflow drags fixed UI (toasts, dialogs) off-screen
            with it. */}
        {/* The reader's quieter nav: text tabs over one hairline, the active
            one underlined — not a grey pill strip. Styled here, not in
            ui/tabs, so the other pages that use Tabs are unchanged. On a
            phone the actions sit above the tabs so the underline meets the
            rule. */}
        <TabsContent value="documents" className="space-y-4">
          {memoryNotFound && (
            // The standard not-found page, for a Memory link this viewer has no Setup for (EX-1.16).
            <div className="mx-auto max-w-xl space-y-4 py-16 text-center" data-testid="memory-not-found" role="alert">
              <h2 className="text-xl font-semibold">Page not found</h2>
              <p className="text-sm text-muted-foreground">Nothing lives at this address in this nest. The link may be stale, or the page may not be open to you.</p>
              <Button onClick={() => setMemoryNotFound(false)}>Back to documents</Button>
            </div>
          )}
          {!memoryNotFound && <>
          {/* An org contributor's way in (CU-wdqcq05rz6); renders nothing for
              anyone else. */}
          <OrgContributorPanel nestId={nestId} />
          {/* What Overview carried: the lede, the summary line and the
              Recently edited feed, each item naming its editor (po-1213). */}
          {shellReady && censusSettled && (
            <DocumentsHome
              description={nestDescription}
              stats={stats}
              folderCount={folderCount}
              editedThisWeek={recentlyEditedCount}
              governance={stewardshipEnabled ? stats : undefined}
              onOpenStream={streamAvailable ? (filter) => setActiveTab("stream", filter) : undefined}
              recent={recentlyEdited}
              people={roster?.people}
              onOpenDocument={(id) => onOpenDocument(id)}
            />
          )}
          {/* Experimental document pins — renders nothing while the switch is
              off or the nest has no pins the caller can read. */}
          <PinnedStrip
            nestId={nestId}
            onOpenDocument={(id) => onOpenDocument(id)}
            // The empty Apps row's New → App (PO-1615): the same New dialog
            // as the top bar, and the same gate as Import.
            onNewApp={canEditDocs && !isReadOnly ? () => setImportMenuOpen(true) : undefined}
          />
          {shellReady && censusSettled && stats.total === 0 && knownFolders.length === 0 ? (
            <EmptyNest
              role={role}
              onNewDocument={() => onOpenDocument("new")}
              // The header's own gates, so the two entry points never disagree.
              onImport={canEditDocs && !isReadOnly ? () => setImportMenuOpen(true) : undefined}
              onAddWithAI={!isReadOnly && !systemNest ? () => setShowGenerate(true) : undefined}
              onInvite={systemNest ? undefined : () => setInviteOpen(true)}
            />
          ) : (
          <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
            <DocumentsTab
              viewMode={viewMode}
              nestId={nestId}
              onOpenStructure={isReaderView ? undefined : onOpenStructure}
              initialSearch={initialSearch}
              initialTags={initialTags}
              initialLoad={!shellReady}
              loading={loading}
              nodes={nodes}
              census={census}
              knownFolders={knownFolders}
              folderFilter={folderFilter}
              setFolderFilter={setFolderFilter}
              expandedFolders={expandedFolders}
              loadingFolders={loadingFolders}
              toggleFolderExpanded={toggleFolderExpanded}
              expandFolder={expandFolder}
              caps={caps}
              isAdmin={isAdmin}
              isOwner={isOwner}
              roles={roles}
              permission={permission}
              currentEmail={currentEmail}
              myStewards={myStewards}
              stewardshipEnabled={stewardshipEnabled}
              allowSelfApprove={allowSelfApprove}
              primeTags={primeTags}
              alwaysIncludeTags={alwaysIncludeTags}
              visibility={visibility}
              hasRoleOnNode={hasRoleOnNode}
              canReviewNode={canReviewNode}
              reviewQueue={reviewQueue}
              reviewableQueue={reviewableQueue}
              deletionRequests={deletionRequests}
              stats={stats}
              onOpenDocument={onOpenDocument}
              // Reviewing happens on the document (its diff, note and
              // Publish / Reject), or inline in Stream (PO-1629).
              onReview={(node) => onOpenDocument(node.id)}
              onRefresh={fetchData}
              onWithdrawDeletion={(r) => void handleWithdrawDeletion(r)}
              importInputRef={importInputRef}
            />
          </Suspense>
          )}
          </>}
        </TabsContent>

        {/* Stream (PO-1627, PO-1629): what changed, and what waits on a
            decision, in one list. The review queue and the external edits
            are items in it, decided where they stand. */}
        {streamAvailable && (
          <TabsContent value="stream" className="space-y-6">
            <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
              {!shownStreamFilter ? (
                <div className="py-12 text-center text-muted-foreground" data-testid="nest-stream-settling">Loading...</div>
              ) : (
              <NestStream
                nestId={nestId}
                filter={shownStreamFilter}
                onFilterChange={(f) => setActiveTab("stream", f)}
                onOpenDocument={(id) => onOpenDocument(id)}
                // A deletion request is an item of the Stream; the confirm
                // dialog and what follows a delete are this page's.
                onResolveDeletion={(requestId, action) => {
                  const request = pendingDeletions.find((r) => r.id === requestId);
                  if (request) setResolveTarget({ request, action });
                  else void fetchData();
                }}
                // The header's "N pending review" and the review queue are
                // this page's own state: re-read them after a Stream decision.
                onDecided={reconcileSoon}
              />
              )}
            </Suspense>
          </TabsContent>
        )}

        {/* Setup (PO-1635, One nest shape story 3; mock frame 5): one page,
            five sections top to bottom — Template, Sources, Agents, Who can
            read it, Where it opens. The panels that were the Instructions,
            Collaborators and Settings tabs, Workflows → Agents and the
            activity log come in unchanged, with their own endpoints. */}
        {canSeeSetup && (
          <TabsContent value="setup" className="mt-0" data-testid="nest-setup-view">
            <NestSetupPage
              nestName={editableName || nestName}
              setup={setupRead.data}
              error={setupRead.isError ? (setupRead.error as Error | null)?.message || "Setup could not be loaded." : null}
              onRetry={[403, 404].includes((setupRead.error as api.ApiError | null)?.status ?? 0) ? undefined : () => void setupRead.refetch()}
              openPart={setupLand.part as SetupPart | undefined}
              onDone={() => setActiveTab(viewBeforeSetup.current)}
              onDistill={startSetupDistill}
              slackConnectHref={
                setupCanAdminister && setupRead.data?.sources.slack?.can_connect && !setupRead.data.sources.slack.connected
                  ? `/onboarding/slack/start?nest_id=${encodeURIComponent(nestId)}`
                  : null
              }
              onEditReview={() => setShowSettings(true)}
              email={<NestEmailReplies nestId={nestId} canChange={!!setupRead.data?.access.can_change} />}
              moreParts={moreSettingsParts({
                review: canManageGovernance && !isReadOnly,
                chat: !!setupChatSettings.data,
                fields: !grantOnly,
                danger:
                  !isReadOnly && (canDeleteNest || canEditDocs) && (canDeleteNest || !nestFlagPending)
                    ? canDeleteNest
                      ? "delete"
                      : "request"
                    : null,
                activity: canManageGovernance,
              })}
              agents={
                // Setup › Memory: Learn and Forget rules; the agents' own settings sit inside it.
                <MemoryScreen
                  nestId={nestId}
                  nestName={editableName || nestName}
                  agentSettings={
                    !metacognitionEnabled ? (
                      <p className="text-sm text-muted-foreground" data-testid="nest-setup-agents-off">
                        Agents that keep a nest current are off on this server. A server admin can turn them on.
                      </p>
                    ) : setupCanAdminister ? (
                      <MetacognitionPanel nestId={nestId} embedded />
                    ) : (
                      <p className="text-sm text-muted-foreground" data-testid="nest-setup-agents-editor">
                        An owner or admin sets up the agents that keep {editableName || nestName} current.
                      </p>
                    )
                  }
                />
              }
              people={
                (showAccess || showStewards) ? (
              <div className="space-y-4">
              <div className="space-y-4">
            <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
              {showAccess && (
                <CollaboratorsTab
                  nestId={nestId}
                  nestName={nestName}
                  canManage={canManage}
                  canManageGovernance={canManageGovernance}
                  stewardshipEnabled={stewardshipEnabled}
                  currentUserEmail={currentEmail}
                  callerPermission={permission ?? undefined}
                  onOpenSettings={() => setShowSettings(true)}
                  onChanged={fetchData}
                />
              )}
              {/* PO-1557: the nest's agents (hire), for whoever may add one. */}
              {showAccess && agentStreamEnabled && !caps.isReadOnly && (
                <NestAgents nestId={nestId} nestName={nestName} me={currentEmail ?? ""} admin={canManageGovernance} />
              )}
              {showStewards && (
                <section aria-label="Stewards" className="space-y-4" data-testid="nest-stewards-section">
                  <StewardsTab
                    nestId={nestId}
                    canManage={canManageGovernance && !caps.isReadOnly}
                    currentUserEmail={currentEmail}
                    onAssign={() => setShowAssignSteward(true)}
                    onRemove={setRemoveStewardId}
                    onEditRole={setEditingSteward}
                  />
                </section>
              )}
            </Suspense>
              </div>
              </div>
                ) : null
              }
              instructions={
            <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
              <InstructionsTab nestId={nestId} canEdit={canManage && !isReadOnly} />
            </Suspense>
              }
              opensOn={
                <NestOpensOnPicker
                  nestId={nestId}
                  nestName={editableName || nestName}
                  value={opensOn}
                  canEdit={setupCanAdminister}
                  chatOffered={chatOn}
                  onSaved={(v) => {
                    setOpensOn(v);
                    void setupRead.refetch();
                  }}
                  bare
                />
              }
              more={
                <div className="space-y-8">
                  <div id="setup-settings" className="space-y-6">
              <div className="space-y-6">
            {canManageGovernance && !isReadOnly && (
            <section className="space-y-2" aria-labelledby="settings-governance">
              <h2 id="settings-governance" className="text-base font-semibold">Review and access</h2>
              <p className="text-sm text-muted-foreground">
                Stewardship, auto-publish, prime tags, review deadlines and the access log.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => setShowSettings(true)} data-testid="nest-settings-governance">
                  <SettingsIcon className="mr-1.5 h-3.5 w-3.5" />
                  Edit review settings
                </Button>
                {onOpenStructure && !nestArchived && (
                  <Button variant="outline" size="sm" onClick={() => onOpenStructure()}>
                    <ListChecks className="mr-1.5 h-3.5 w-3.5" />
                    Structure rules
                  </Button>
                )}
                {canManageReaderMode && !nestArchived && (
                  <Button variant="outline" size="sm" onClick={() => setReaderDialogOpen(true)} data-testid="nest-settings-reader">
                    <BookOpen className="mr-1.5 h-3.5 w-3.5" />
                    {readerModeEnabled ? "Reader mode: On" : "Reader mode: Off"}
                  </Button>
                )}
              </div>
            </section>
            )}
            {/* Team chat (C2/C3): the nest's own switch and my default level. */}
            <Suspense fallback={null}>
              <NestChatPanel nestId={nestId} canManage={canManageGovernance && !isReadOnly} />
            </Suspense>
            {/* Cold start story 4 (PO-1552, EX-14): every Approve always in the nest (owner/admin), or your own, with Off. */}
            {!isReadOnly && <ApproveAlwaysPanel nestId={nestId} />}
            {!grantOnly && (
              <section className="space-y-2" aria-labelledby="settings-fields">
                <h2 id="settings-fields" className="text-base font-semibold">Fields and task rules</h2>
                <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
                  <FieldsTab nestId={nestId} />
                </Suspense>
              </section>
            )}
            {!isReadOnly && (canDeleteNest || canEditDocs) && (canDeleteNest || !nestFlagPending) && (
              <section className="space-y-2 rounded-md border border-destructive/40 p-4" aria-labelledby="settings-danger">
                <h2 id="settings-danger" className="text-base font-semibold text-destructive">Danger zone</h2>
                <p className="text-sm text-muted-foreground">
                  {canDeleteNest
                    ? "Deleting this nest removes it and everything in it."
                    : "Ask an owner or admin to delete this nest."}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-destructive/50 text-destructive hover:bg-destructive/10"
                  onClick={() => (canDeleteNest ? setShowDelete(true) : setNestFlagOpen(true))}
                  data-testid="nest-settings-delete"
                >
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  {canDeleteNest ? "Delete nest" : "Request deletion"}
                </Button>
              </section>
            )}
              </div>
                  </div>
                  {canManageGovernance && (
                    <section id="setup-activity" aria-labelledby="setup-activity-title" className="space-y-4">
                      <h2 id="setup-activity-title" className="text-base font-semibold">Activity log</h2>
              <div className="space-y-4">
            <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Activity view">
              {([["documents", "Changes and reads"], ["calls", "API and agent calls"]] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activitySeg === id}
                  onClick={() => setActivitySeg(id)}
                  data-testid={`nest-activity-seg-${id}`}
                  className={`rounded px-3 py-1 text-sm ${activitySeg === id ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {activitySeg === "documents" ? (
              <ActivityLogPanel
                embedded
                nestId={nestId}
                scope={{ kind: "nest" }}
                label={editableName || nestName}
                onClose={() => {}}
                onOpenNode={(id) => onOpenDocument(id)}
              />
            ) : (
              <ActivityTracePage nestId={nestId} />
            )}
              </div>
                    </section>
                  )}
                </div>
              }
            />
          </TabsContent>
        )}
      </Tabs>
      )}

      {/* Modals */}
      {showConnect && (
        <ConnectModal
          isOpen={showConnect}
          onClose={() => setShowConnect(false)}
          nestId={nestId}
          nestName={nestName}
          onManageKeys={
            onManageKeys &&
            (() => {
              setShowConnect(false);
              onManageKeys();
            })
          }
        />
      )}

      {accessOffer && (
        <RequestAccessDialog offer={accessOffer} onClose={() => setAccessOffer(null)} />
      )}
      {showGenerate && (
        <GenerateContextModal
          isOpen={showGenerate}
          onClose={() => setShowGenerate(false)}
          nestId={nestId}
          nestName={nestName}
          openMode={authMode === "open"}
          onOpenConnect={() => {
            setShowGenerate(false);
            setShowConnect(true);
          }}
        />
      )}

      {inviteOpen && (
        <ShareNestDialog
          nestId={nestId}
          nestName={editableName || nestName}
          stewardshipEnabled={stewardshipEnabled}
          initialTab="people"
          onClose={() => setInviteOpen(false)}
          onChanged={() => void fetchData()}
        />
      )}

      {showSettings && (
        <NestSettingsModal
          nestId={nestId}
          nestName={nestName}
          stewardshipEnabled={stewardshipEnabled}
          allowSelfApprove={allowSelfApprove}
          primeOnlyReview={primeOnlyReview}
          primeTags={primeTags}
          alwaysIncludeTags={alwaysIncludeTags}
          requirePushConfirmation={requirePushConfirmation}
          isServerAdmin={isAdmin}
          creatorIsReviewer={creatorIsReviewer}
          reviewSlaHours={reviewSlaHours}
          accessLogEnabled={accessLogEnabled}
          canDisableAccessLog={isAdmin || isOwner || permission === "owner"}
          canManageStewardship={canManageGovernance}
          onClose={() => setShowSettings(false)}
          onManageFields={() => {
            setShowSettings(false);
            setActiveTab("settings");
          }}
          onChanged={(next) => {
            setShowSettings(false);
            // Flip the governance UI (Pending/AI Ready/Review Queue tiles,
            // steward roster, etc.) instantly instead of waiting for the full
            // refetch to land — then reconcile counts in the background.
            setStewardshipEnabled(next.stewardshipEnabled);
            setAllowSelfApprove(next.allowSelfApprove);
            setPrimeOnlyReview(next.primeOnlyReview);
            setPrimeTags(next.primeTags);
            setAlwaysIncludeTags(next.alwaysIncludeTags);
            setRequirePushConfirmation(next.requirePushConfirmation);
            setCreatorIsReviewer(next.creatorIsReviewer);
            setReviewSlaHours(next.reviewSlaHours);
            setAccessLogEnabled(next.accessLogEnabled);
            fetchData();
          }}
        />
      )}

      {openPushId && (
        <PushConfirmationModal
          nestId={nestId}
          pendingId={openPushId}
          existingNodeIds={new Set(nodes.map((n: any) => n.id))}
          onClose={() => setOpenPushId(null)}
          onDecided={() => {
            void refetchPendingPushes();
            // A confirmed push wrote documents — refresh the nest view.
            fetchData();
          }}
        />
      )}

      {showDelete && (
        <DeleteNestDialog
          nestId={nestId}
          nestName={nestName}
          isImported={isImported}
          open
          onOpenChange={setShowDelete}
          onDeleted={() => { setShowDelete(false); onBack(); }}
          // Same dialog, softer option: archiving leaves the nest intact, so
          // land back on the dashboard rather than in a nest gone read-only.
          onArchived={() => {
            setShowDelete(false);
            toast.success(`"${nestName}" archived — find it under Archived`);
            onBack();
          }}
        />
      )}

      {showRename && (
        <RenameNestDialog
          nestId={nestId}
          nestName={editableName}
          nestDescription={nestDescription}
          open
          onOpenChange={setShowRename}
          onRenamed={(updated, changed) => {
            // Sync the inline header rename ONLY when the dialog actually
            // sent a name — on a description-only save `updated.name` can be
            // stale relative to an in-flight inline edit, and overwriting
            // editableName/lastSavedName with it would both visually revert
            // the header and make the pending debounce a no-op (silently
            // dropping the rename).
            if (changed.nameChanged) {
              setEditableName(updated.name);
              lastSavedName.current = updated.name;
              setRenameError(null);
              onRenamed?.(updated.name);
            }
            setNestDescription(updated.description);
            setShowRename(false);
          }}
        />
      )}

      {/* Import choices in a centred dialog, like Add with AI — opened by the
          header's Import button and the Overview's "Import files" action. */}
      <Dialog open={importMenuOpen} onOpenChange={setImportMenuOpen}>
        <DialogContent className="max-w-md">
          {appStep ? (
            <>
              <DialogHeader>
                <DialogTitle>New app</DialogTitle>
                <DialogDescription>
                  A page with its own table. People who can write here add rows from the page.
                </DialogDescription>
              </DialogHeader>
              <Input
                autoFocus
                value={appName}
                maxLength={120}
                data-testid="new-app-name"
                onChange={(e) => setAppName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void createApp();
                }}
                placeholder="e.g. Leads"
              />
              <p className="text-xs text-muted-foreground">
                Makes three documents: the app, its table and its page. Each follows this nest's review rules.
              </p>
              {appError && (
                <p className="text-xs text-destructive" data-testid="new-app-error">
                  {appError}
                </p>
              )}
              <DialogFooter>
                <Button variant="ghost" onClick={() => setAppStep(false)} disabled={creatingApp}>
                  Back
                </Button>
                <Button onClick={() => void createApp()} disabled={creatingApp || !appName.trim()} data-testid="new-app-create">
                  {creatingApp && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Create app
                </Button>
              </DialogFooter>
            </>
          ) : (
          <>
          <DialogHeader>
            <DialogTitle>New document</DialogTitle>
            <DialogDescription>Start with a blank page, or bring something in.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <button
              type="button"
              data-testid="new-document-blank"
              className="rounded-md border border-primary/40 bg-primary/5 p-3 text-left hover:bg-primary/10"
              onClick={() => {
                setImportMenuOpen(false);
                onOpenDocument("new", {
                  folder: activeTab === "documents" && folderFilter ? folderFilter : undefined,
                });
              }}
            >
              <div className="text-sm font-medium">Blank document</div>
              <div className="text-xs text-muted-foreground">Write it here in the editor</div>
            </button>
            {canEditDocs && !isReadOnly && appStarterOffered({ typeTableEnabled, typeArtifactEnabled, typeViewEnabled }) && (
              <button
                type="button"
                data-testid="new-document-app"
                className="flex items-start gap-2 rounded-md border p-3 text-left hover:bg-muted"
                onClick={() => {
                  setAppError(null);
                  setAppStep(true);
                }}
              >
                <AppWindow className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div>
                  <div className="text-sm font-medium">App</div>
                  <div className="text-xs text-muted-foreground">A page over its own table, with a form to add rows</div>
                </div>
              </button>
            )}
            {[
              { ref: importInputRef, label: "Files", detail: ".md, .html, .pdf, .pptx, .docx or .xlsx — one or many", testId: undefined },
              { ref: pdfInputRef, label: "Upload PDF", detail: "Becomes a PDF document with its text extracted", testId: "nest-upload-pdf" },
              { ref: importDirRef, label: "Whole vault", detail: "A folder, keeping its structure", testId: undefined },
            ].map((o) => (
              <button
                key={o.label}
                type="button"
                data-testid={o.testId}
                className="rounded-md border p-3 text-left hover:bg-muted"
                onClick={() => {
                  setImportMenuOpen(false);
                  o.ref.current?.click();
                }}
              >
                <div className="text-sm font-medium">{o.label}</div>
                <div className="text-xs text-muted-foreground">{o.detail}</div>
              </button>
            ))}
          </div>
          </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showNewFolder} onOpenChange={setShowNewFolder}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Name the folder. Nest it with a slash — e.g.{" "}
            <code className="text-xs">gtm/deals</code>. It starts empty; add
            documents to it whenever you like.
          </p>
          <Input
            autoFocus
            value={newFolderPath}
            onChange={(e) => setNewFolderPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void createFolder();
            }}
            placeholder="e.g. gtm/deals"
            className="font-mono"
          />
          {newFolderCheck.error ? (
            <p className="text-xs text-destructive" data-testid="new-folder-error">
              {newFolderCheck.error}
            </p>
          ) : newFolderCheck.rewritten && newFolderCheck.path ? (
            <p className="text-xs text-muted-foreground" data-testid="new-folder-preview">
              Will be created as{" "}
              <code className="font-mono">{newFolderCheck.label}</code>
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowNewFolder(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void createFolder()}
              disabled={
                creatingFolder || !newFolderCheck.path || !!newFolderCheck.error
              }
            >
              {creatingFolder ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <FolderPlus className="h-4 w-4 mr-2" />
              )}
              Create folder
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Fields — opened from the ⋯ menu (po-1213); same component and
          permissions the Fields tab had. */}
      {!grantOnly && (
        <Dialog open={fieldsOpen} onOpenChange={setFieldsOpen}>
          <DialogContent className="max-h-[85vh] w-[calc(100vw-2rem)] max-w-3xl overflow-y-auto" data-testid="nest-fields-dialog">
            <DialogHeader>
              <DialogTitle>Fields</DialogTitle>
              <DialogDescription>Custom fields on this nest's documents.</DialogDescription>
            </DialogHeader>
            {fieldsOpen && (
              <Suspense fallback={<div className="py-12 text-center text-muted-foreground">Loading...</div>}>
                <FieldsTab nestId={nestId} />
              </Suspense>
            )}
          </DialogContent>
        </Dialog>
      )}

      {/* Reader mode settings — the switch and the landing document in one
          place, so changing the home document never means turning the mode off
          and on again. */}
      <Dialog open={readerDialogOpen} onOpenChange={setReaderDialogOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Public Docs Reader Mode</DialogTitle>
            <DialogDescription>
              A clean, read-only docs view for people who can only read this
              nest. Owners, editors and reviewers keep the full authoring UI,
              and reader mode grants no access on its own.
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-lg border p-4 flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label className="text-sm font-medium">Reader mode</Label>
              <p className="text-xs text-muted-foreground">
                {readerModeEnabled
                  ? "Read-only visitors get the docs reader."
                  : "Everyone gets the standard nest view."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {readerModeSaving && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              )}
              <Switch
                checked={readerModeEnabled}
                onCheckedChange={() => void handleReaderModeToggle()}
                disabled={readerModeSaving}
                aria-label="Toggle Public Docs Reader Mode"
              />
            </div>
          </div>

          {readerModeEnabled && (
            <div className="rounded-lg border p-4 space-y-2">
              <Label className="text-sm font-medium">Home document</Label>
              <p className="text-xs text-muted-foreground">
                Reader mode opens on this document and keeps it in the side
                pane. Left unset, it resolves one by convention (welcome /
                index / readme / home / overview).
              </p>
              <div className="flex items-center gap-2 pt-1">
                <div className="min-w-0 flex-1 truncate text-sm">
                  {readerHomeNode ? (
                    (readerHomeTitle ?? "Loading…")
                  ) : (
                    <span className="text-muted-foreground">
                      Resolved by convention
                    </span>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setHomeNodePickerOpen(true)}
                  disabled={readerModeSaving}
                >
                  {readerHomeNode ? "Change" : "Choose"}
                </Button>
                {readerHomeNode && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleReaderHomeNodeSave(null)}
                    disabled={readerModeSaving}
                  >
                    Clear
                  </Button>
                )}
              </div>
            </div>
          )}

          {readerModeEnabled && (
            <div className="rounded-lg border p-4 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor="reader-comments-switch" className="text-sm font-medium">
                  Public reader comments
                </Label>
                <p className="text-xs text-muted-foreground">
                  {publicComments === "moderated"
                    ? "Signed-in readers can submit comments for steward review before publishing."
                    : "Only nest members can comment. Public readers are read-only."}
                </p>
              </div>
              <Switch
                id="reader-comments-switch"
                checked={publicComments === "moderated"}
                onCheckedChange={(checked) =>
                  void handlePublicCommentsChange(checked ? "moderated" : "off")
                }
                disabled={readerModeSaving}
                aria-label="Toggle public reader comments"
              />
            </div>
          )}

          {/* Branding — logo, banner, colors, footer — for the reader and
              the nest's /p links. Its own dialog: it needs room for a preview. */}
          <div className="rounded-lg border p-4 flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label className="text-sm font-medium">Branding</Label>
              <p className="text-xs text-muted-foreground">
                {isBranded(branding)
                  ? "Custom logo, colors and footer are applied for readers."
                  : "Readers see the default ContextNest look."}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 gap-1.5"
              onClick={() => {
                setReaderDialogOpen(false);
                setBrandingDialogOpen(true);
              }}
            >
              <Palette className="h-3.5 w-3.5" />
              {isBranded(branding) ? "Edit branding" : "Customize"}
            </Button>
          </div>

          {/* Public site — the static, crawlable docs site a public reader-mode
              nest publishes: domain, page URLs, search and AI settings. */}
          {readerModeEnabled && (
            <div className="rounded-lg border p-4 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label className="text-sm font-medium">Public site</Label>
                <p className="text-xs text-muted-foreground">
                  A search-engine-ready docs site with its own domain, page
                  URLs and AI settings. Live while the nest is public.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 gap-1.5"
                onClick={() => {
                  setReaderDialogOpen(false);
                  setSiteDialogOpen(true);
                }}
              >
                <Globe className="h-3.5 w-3.5" />
                Site settings
              </Button>
            </div>
          )}

          <DialogFooter>
            {readerModeEnabled && (
              <Button
                variant="outline"
                className="mr-auto gap-1.5"
                onClick={() => {
                  setReaderDialogOpen(false);
                  setPreviewReader(true);
                }}
              >
                <Eye className="h-3.5 w-3.5" />
                Preview as reader
              </Button>
            )}
            <Button variant="outline" onClick={() => setReaderDialogOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PublicSiteDialog open={siteDialogOpen} onOpenChange={setSiteDialogOpen} nestId={nestId} />

      <ReaderBrandingDialog
        open={brandingDialogOpen}
        onOpenChange={setBrandingDialogOpen}
        nestId={nestId}
        nestName={editableName}
        branding={branding}
        isServerAdmin={isAdmin}
        onSaved={setBranding}
      />

      {/* Reader mode's landing document, picked from the real document list —
          the field used to take a hand-typed node id, so a title people could
          see on the page ("Product Capabilities") was refused as missing. */}
      {homeNodePickerOpen && (
        <DocumentPickerModal
          isOpen={homeNodePickerOpen}
          onClose={() => setHomeNodePickerOpen(false)}
          nestId={nestId}
          title="Choose the reader home document"
          description="Reader mode opens on this document and keeps it in the side pane. Close without picking to resolve one by convention (welcome / index / readme / home / overview)."
          onSelect={(node) => {
            setReaderHomeTitle(node.title);
            void handleReaderHomeNodeSave(node.id);
          }}
        />
      )}



      {showAssignSteward && (
        <StewardModal
          isOpen={showAssignSteward}
          onClose={() => setShowAssignSteward(false)}
          nestId={nestId}
          onSubmit={handleAssignSteward}
          onSync={async () => {
            await api.syncStewards(nestId);
            await fetchData();
          }}
        />
      )}

      {editingSteward && (
        <StewardModal
          isOpen={!!editingSteward}
          steward={editingSteward}
          nestId={nestId}
          onClose={() => setEditingSteward(null)}
          onSubmit={handleSaveStewardRole}
        />
      )}




      {removeStewardId && (
        <ReasonDialog
          open
          onOpenChange={(o) => !o && setRemoveStewardId(null)}
          title="Remove this steward?"
          description="They lose reviewer rights immediately. The user account and any documents stay intact."
          confirmLabel="Remove steward"
          destructive
          onConfirm={handleRemoveSteward}
        />
      )}

      {nestFlagOpen && (
        <ReasonDialog
          open
          onOpenChange={setNestFlagOpen}
          title={`Request removal of "${nestName}"`}
          description="A nest owner or admin reviews this. Nothing is removed yet — ask for the nest to be archived (reversible, nothing deleted) or deleted outright."
          label="Why should it be removed?"
          placeholder="e.g. project wound down, superseded by another nest"
          confirmLabel="Request deletion"
          secondaryLabel="Request archive"
          onSecondary={async (reason) => {
            await api.requestTargetDeletion(nestId, "nest_archive", nestId, reason);
            toast.success("Archive requested — a nest admin will review it");
            fetchData();
          }}
          onConfirm={async (reason) => {
            await api.requestTargetDeletion(nestId, "nest", nestId, reason);
            toast.success("Deletion requested — a nest admin will review it");
            fetchData();
          }}
        />
      )}




      {resolveTarget && (
        <ReasonDialog
          open
          onOpenChange={(o) => !o && setResolveTarget(null)}
          // Honouring an archive request archives — the confirm has to say so,
          // or the reviewer reads "cannot be undone" about a reversible action.
          title={
            resolveTarget.action !== "delete"
              ? "Reject this request"
              : resolveTarget.request.targetType === "nest_archive"
                ? `Archive "${resolveTarget.request.title || resolveTarget.request.nodeId}"?`
                : `Delete "${resolveTarget.request.title || resolveTarget.request.nodeId}"?`
          }
          description={
            resolveTarget.action !== "delete"
              ? `${resolveTarget.request.requestedBy} asked for this: "${resolveTarget.request.reason}". The document stays; your note is the record.`
              : resolveTarget.request.targetType === "nest_archive"
                ? `${resolveTarget.request.requestedBy} asked for this: "${resolveTarget.request.reason}". The nest goes read-only and leaves the dashboard; nothing is deleted and you can restore it.`
                : `${resolveTarget.request.requestedBy} asked for this: "${resolveTarget.request.reason}". Deleting cannot be undone.`
          }
          // No label on the delete branch — that dialog is a plain confirm.
          label={
            resolveTarget.action === "decline"
              ? "Why are you rejecting?"
              : undefined
          }
          placeholder="e.g. still referenced by onboarding"
          confirmLabel={
            resolveTarget.action !== "delete"
              ? "Reject"
              : resolveTarget.request.targetType === "nest_archive"
                ? "Archive nest"
                : "Delete document"
          }
          destructive={
            resolveTarget.action === "delete" &&
            resolveTarget.request.targetType !== "nest_archive"
          }
          onConfirm={
            resolveTarget.action === "delete"
              ? handleHonourDeletion
              : handleDeclineDeletion
          }
        />
      )}

    </div>
  );
}
