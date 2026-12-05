/**
 * One nest shape (PO-1627): a nest has three views, Chat, Documents and
 * Stream, behind one switch in its header, and opens on the one its owner
 * picks (`opens_on`, GET /nests/:id). Chat is its own page (the channels
 * page); Documents and Stream are NestView tabs. Instructions, Collaborators,
 * Settings and the activity log are no longer tabs: the header's Setup button
 * opens NestView's `setup` tab, one Setup page (story 3, PO-1635).
 */
export type NestViewKey = "chat" | "documents" | "stream";
export const NEST_VIEW_KEYS: NestViewKey[] = ["chat", "documents", "stream"];
export const NEST_VIEW_LABELS: Record<NestViewKey, string> = {
  chat: "Chat",
  documents: "Documents",
  stream: "Stream",
};

/** The view a nest opens on when its owner has not picked one. */
export const DEFAULT_NEST_VIEW: NestViewKey = "documents";

/** A stored or sent `opens_on` as one of the three views (anything else is the default). */
export function nestOpensOn(raw: unknown): NestViewKey {
  return typeof raw === "string" && (NEST_VIEW_KEYS as string[]).includes(raw) ? (raw as NestViewKey) : DEFAULT_NEST_VIEW;
}

/**
 * Where a nest lands when it is opened with no view named: its `opens_on`, but
 * Chat only for someone who has the nest's chat (members, with chat on);
 * anyone else gets Documents.
 */
export function nestLandingView(opensOn: unknown, chatAvailable: boolean): NestViewKey {
  const view = nestOpensOn(opensOn);
  return view === "chat" && !chatAvailable ? DEFAULT_NEST_VIEW : view;
}

/**
 * Who gets Setup (PO-1627): people who can change the nest. A read-only member
 * gets the three views and no Setup (EX-6); so does someone who reads the nest
 * only through a share grant.
 */
export function nestSetupAllowed(o: { isReadOnly: boolean; grantOnly: boolean }): boolean {
  return !o.isReadOnly && !o.grantOnly;
}

/**
 * One Setup page per nest (PO-1635, One nest shape story 3; mock frame 5): five
 * numbered sections, top to bottom, in the order you need them.
 */
export const SETUP_SECTIONS = ["template", "sources", "agents", "access", "opens-on"] as const;
export type SetupSection = (typeof SETUP_SECTIONS)[number];
export const SETUP_SECTION_TITLES: Record<SetupSection, string> = {
  template: "Template",
  sources: "Sources: what fills this nest",
  agents: "Agents that keep it current",
  access: "Who can read it, and how changes are reviewed",
  "opens-on": "Where it opens",
};

/**
 * Places a link (`?section=`, an old `?tab=`) can name inside Setup: a section,
 * or a part of one. Collaborators and Instructions are parts of Who can read
 * it; Settings (review settings, team chat, fields, the danger zone) and the
 * activity log sit under More settings, below the five.
 */
export const SETUP_PARTS = ["collaborators", "instructions", "settings", "activity"] as const;
export type SetupPart = (typeof SETUP_PARTS)[number];
export type SetupAnchor = SetupSection | SetupPart;
const PART_SECTION: Record<SetupPart, SetupSection | "more"> = {
  collaborators: "access",
  instructions: "access",
  settings: "more",
  activity: "more",
};

export function setupSectionFromParam(raw: string | null | undefined): SetupAnchor | undefined {
  return raw && ((SETUP_SECTIONS as readonly string[]).includes(raw) || (SETUP_PARTS as readonly string[]).includes(raw))
    ? (raw as SetupAnchor)
    : undefined;
}

/**
 * Which sections a viewer gets (the epic's access table): an owner or admin all
 * five; an editor Sources, Agents and Who can read it (read-only). A read-only
 * member gets no Setup at all (nestSetupAllowed).
 */
export function visibleSetupSections(o: { canAdminister: boolean }): SetupSection[] {
  return o.canAdminister ? [...SETUP_SECTIONS] : ["sources", "agents", "access"];
}

/** Who can read it is read-only for an editor: they see it and change nothing. */
export function setupSectionReadOnly(section: SetupSection, o: { canAdminister: boolean }): boolean {
  return section === "access" && !o.canAdminister;
}

/**
 * Where Setup opens for a link's anchor: the section to scroll to, and the part
 * to open inside it. A section this viewer does not get opens Setup at their
 * first section instead (an editor's ?section=opens-on), never an empty page.
 */
export function setupLanding(
  anchor: SetupAnchor | undefined,
  o: { canAdminister: boolean },
): { section: SetupSection | "more"; part?: SetupPart } {
  const visible = visibleSetupSections(o);
  if (anchor && (SETUP_PARTS as readonly string[]).includes(anchor)) {
    const part = anchor as SetupPart;
    return { section: PART_SECTION[part], part };
  }
  if (anchor && visible.includes(anchor as SetupSection)) return { section: anchor as SetupSection };
  return { section: visible[0] };
}

/**
 * Nest pages whose old tabs moved into Setup. Workflows → Agents (the agents
 * that keep a nest current) is Setup's Agents section now (PO-1635).
 */
export function retiredNestPageTarget(page: string | null | undefined, tab: string | null | undefined): NestTabTarget | undefined {
  if (page === "workflows" && tab === "agents") return { tab: "setup", section: "agents" };
  return undefined;
}

/**
 * NestView's own tab slugs — the whitelist for ?tab= — and their breadcrumb
 * labels. Chat is not here: it is its own page (/nest/<id>/chat).
 */
export const NEST_TAB_LABELS: Record<string, string> = {
  documents: "Documents",
  stream: "Stream",
  setup: "Setup",
};

export const NEST_TABS: string[] = Object.keys(NEST_TAB_LABELS);

/** NestView's Documents tab, the default when nothing else is asked for. */
export const DEFAULT_NEST_TAB = "documents";

/** Where a ?tab= value opens: a NestView tab, and for Setup the section. */
export interface NestTabTarget {
  tab: string;
  section?: SetupAnchor;
}

/** Retired slugs that old links still carry → what replaced them.
 *  Overview merged into Documents (po-1213), Stewards into Collaborators
 *  (po-1428), Fields into Settings; then One nest shape (PO-1627) folded
 *  Activity, the Review queue and External edits into Stream, and
 *  Instructions, Collaborators and Settings into Setup. */
const RETIRED_TABS: Record<string, NestTabTarget> = {
  overview: { tab: DEFAULT_NEST_TAB },
  stewards: { tab: "setup", section: "collaborators" },
  fields: { tab: "setup", section: "settings" },
  activity: { tab: "stream" },
  review: { tab: "stream" },
  "external-edits": { tab: "stream" },
  instructions: { tab: "setup", section: "instructions" },
  collaborators: { tab: "setup", section: "collaborators" },
  settings: { tab: "setup", section: "settings" },
};

/** What a ?tab= (and ?section=) pair opens, or undefined for an unknown slug. */
export function nestTabTarget(raw: string | null | undefined, section?: string | null): NestTabTarget | undefined {
  if (!raw) return undefined;
  if (RETIRED_TABS[raw]) return RETIRED_TABS[raw];
  if (!NEST_TABS.includes(raw)) return undefined;
  if (raw === "setup") {
    const s = setupSectionFromParam(section);
    return s ? { tab: raw, section: s } : { tab: raw };
  }
  return { tab: raw };
}

/** The tab a ?tab= value opens, or undefined for an unknown slug. */
export function nestTabFromParam(raw: string | null | undefined): string | undefined {
  return nestTabTarget(raw)?.tab;
}

/**
 * What a tab value opens. A tab change to `fields` opens the Fields dialog over
 * Documents (po-1213); a retired slug opens what replaced it.
 */
export function nestTabOpening(tab: string | null | undefined): { tab: string; fieldsOpen: boolean; section?: SetupAnchor } {
  if (tab === "fields") return { tab: DEFAULT_NEST_TAB, fieldsOpen: true };
  const target = nestTabTarget(tab);
  if (!target) return { tab: DEFAULT_NEST_TAB, fieldsOpen: false };
  return { tab: target.tab, fieldsOpen: false, ...(target.section ? { section: target.section } : {}) };
}

export type NestViewMenuKey = "grid" | "list" | "fields" | "reader";

/**
 * The "how this page shows" items at the top of the nest header's ⋯ menu
 * (po-1213): the list/grid switch (Documents only — it lays out nothing
 * else), Fields (not for a share-grant-only viewer) and Reader mode (for
 * whoever manages it, once the nest has loaded and while it isn't archived).
 * NestView adds the icon and the action for each key.
 */
export function nestViewMenuItems(o: {
  activeTab: string;
  viewMode: "list" | "cards";
  grantOnly: boolean;
  canManageReaderMode: boolean;
  nestArchived: boolean;
  initialLoad: boolean;
  readerModeEnabled: boolean;
}): Array<{ key: NestViewMenuKey; label: string; testId: string }> {
  const items: Array<{ key: NestViewMenuKey; label: string; testId: string }> = [];
  if (o.activeTab === DEFAULT_NEST_TAB)
    items.push(
      o.viewMode === "list"
        ? { key: "grid", label: "Show as grid", testId: "nest-view-grid" }
        : { key: "list", label: "Show as list", testId: "nest-view-list" },
    );
  if (!o.grantOnly) items.push({ key: "fields", label: "Fields", testId: "nest-open-fields" });
  if (o.canManageReaderMode && !o.nestArchived && !o.initialLoad)
    items.push({
      key: "reader",
      label: o.readerModeEnabled ? "Reader mode: On" : "Reader mode: Off",
      testId: "nest-reader-mode",
    });
  return items;
}
