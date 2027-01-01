import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  moreSettingsParts,
  STREAM_FILTERS,
  STREAM_FILTER_LABELS,
  defaultStreamFilter,
  settledStreamFilter,
  streamFilterFromParam,
  DEFAULT_NEST_TAB,
  DEFAULT_NEST_VIEW,
  NEST_TABS,
  NEST_TAB_LABELS,
  NEST_VIEW_KEYS,
  NEST_VIEW_LABELS,
  nestLandingView,
  nestOpeningTab,
  nestOpensOn,
  nestStreamAllowed,
  nestTabFromParam,
  nestTabOpening,
  nestTabTarget,
  nestViewMenuItems,
  retiredNestPageTarget,
  SETUP_SECTIONS,
  SETUP_SECTION_TITLES,
  setupLanding,
} from "./nest-tabs";

describe("NestView tab slugs", () => {
  it("gives every whitelisted tab a breadcrumb label", () => {
    for (const t of NEST_TABS) expect(NEST_TAB_LABELS[t]).toBeTruthy();
  });

  it("is Documents, Stream and Setup: nothing else is a tab any more (PO-1627)", () => {
    expect(NEST_TABS).toEqual(["documents", "stream", "setup"]);
  });

  it("drops an unknown ?tab=", () => {
    expect(nestTabFromParam("nope")).toBeUndefined();
    expect(nestTabFromParam(null)).toBeUndefined();
  });

  it("keeps the older retired links: Overview to Documents, Stewards to Setup's Collaborators", () => {
    expect(nestTabFromParam("overview")).toBe("documents");
    expect(nestTabTarget("stewards")).toEqual({ tab: "setup", section: "collaborators" });
    expect(nestTabFromParam("documents")).toBe("documents");
  });

  it("opens Setup on a named section, and ignores an unknown one", () => {
    expect(nestTabTarget("setup", "instructions")).toEqual({ tab: "setup", section: "instructions" });
    expect(nestTabTarget("setup", "nope")).toEqual({ tab: "setup" });
  });
});

// PO-1627, One nest shape story 1.
describe("the three views", () => {
  it("are Chat, Documents and Stream, in that order", () => {
    expect(NEST_VIEW_KEYS).toEqual(["chat", "documents", "stream"]);
    expect(NEST_VIEW_KEYS.map((k) => NEST_VIEW_LABELS[k])).toEqual(["Chat", "Documents", "Stream"]);
  });
});

describe("EX-1: an owner set Opens on: Chat", () => {
  it("Given opens_on chat and a member with chat, then it lands on Chat", () => {
    expect(nestLandingView("chat", true)).toBe("chat");
  });
  it("Given opens_on stream, then it lands on Stream", () => {
    expect(nestLandingView("stream", false)).toBe("stream");
  });
  it("Given opens_on chat for someone who has no chat here (not a member, or chat off), then Documents", () => {
    expect(nestLandingView("chat", false)).toBe("documents");
  });
});

describe("EX-2: a nest with no choice made opens on Documents", () => {
  it("Given no opens_on, or an unknown one, then Documents", () => {
    expect(DEFAULT_NEST_VIEW).toBe("documents");
    expect(nestOpensOn(undefined)).toBe("documents");
    expect(nestOpensOn(null)).toBe("documents");
    expect(nestOpensOn("board")).toBe("documents");
    expect(nestLandingView(undefined, true)).toBe("documents");
  });
});

describe("EX-3: an old ?tab=activity link lands on Stream", () => {
  it("Given ?tab=activity, then Stream", () => {
    expect(nestTabTarget("activity")).toEqual({ tab: "stream", section: "everything" });
  });
});

describe("EX-4: old ?tab=external-edits and ?tab=review links land on Stream", () => {
  it("Given either, then Stream", () => {
    expect(nestTabTarget("external-edits")?.tab).toBe("stream");
    expect(nestTabTarget("review")?.tab).toBe("stream");
  });
  it("Given ?tab=review, then the Needs your decision filter (PO-1629)", () => {
    expect(nestTabTarget("review")).toEqual({ tab: "stream", section: "needs" });
  });
  it("Given ?tab=external-edits, then the Made outside the app filter (PO-1629)", () => {
    expect(nestTabTarget("external-edits")).toEqual({ tab: "stream", section: "outside" });
  });
});

describe("Stream filters (PO-1629) ride in ?section= on the stream tab", () => {
  it("Given ?tab=stream&section=agents, then Stream on Agents", () => {
    expect(nestTabTarget("stream", "agents")).toEqual({ tab: "stream", section: "agents" });
  });
  it("Given an unknown filter, then Stream with none named", () => {
    expect(nestTabTarget("stream", "bogus")).toEqual({ tab: "stream" });
    expect(streamFilterFromParam("collaborators")).toBeUndefined();
  });
  it("lists the seven filters in the mock's order, with their labels", () => {
    expect(STREAM_FILTERS.map((f) => STREAM_FILTER_LABELS[f])).toEqual([
      "Needs your decision",
      "Everything",
      "Documents",
      "Apps and tables",
      "Agents",
      "Made outside the app",
      "People",
    ]);
  });
  it("opens on Needs your decision when anything waits, else on Everything", () => {
    expect(defaultStreamFilter(2)).toBe("needs");
    expect(defaultStreamFilter(0)).toBe("everything");
  });
  it("picks no default until the count is known, so it never opens on Everything and jumps", () => {
    expect(settledStreamFilter(null, undefined)).toBeUndefined();
    expect(settledStreamFilter(null, 3)).toBe("needs");
  });
  it("a chosen filter wins, so a decision that empties Needs your decision stays there", () => {
    // NestView keeps the filter it settled on: after the last decision the
    // count is 0, but the chosen "needs" is what shows.
    expect(settledStreamFilter("needs", 0)).toBe("needs");
    expect(settledStreamFilter("people", 4)).toBe("people");
  });
});

describe("EX-5: old ?tab=settings, collaborators and instructions links open the matching Setup section", () => {
  it("Given each, then Setup on that section", () => {
    expect(nestTabTarget("settings")).toEqual({ tab: "setup", section: "settings" });
    expect(nestTabTarget("collaborators")).toEqual({ tab: "setup", section: "collaborators" });
    expect(nestTabTarget("instructions")).toEqual({ tab: "setup", section: "instructions" });
  });
  it("Given ?tab=fields (Fields live in Settings), then Setup's Settings", () => {
    expect(nestTabTarget("fields")).toEqual({ tab: "setup", section: "settings" });
  });
  it("Given a tab change to a retired slug inside the app, then it opens what replaced it", () => {
    expect(nestTabOpening("collaborators")).toEqual({ tab: "setup", section: "collaborators", fieldsOpen: false });
    expect(nestTabOpening("activity")).toEqual({ tab: "stream", section: "everything", fieldsOpen: false });
  });
});

// Who gets Setup, and which sections, is the server's answer (the nest read's
// `setup`, GET /nests/:id/setup's rule). The app keeps no rule of its own: a
// read-only member who reviews drafts was shown a Setup that never loaded
// (red team 2026-12-07).
describe("EX-6 (denied): Setup is shown to whom the server says", () => {
  const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  it("the app has no rule of its own for who gets Setup or which sections", async () => {
    const tabs = await import("./nest-tabs");
    expect(tabs).not.toHaveProperty("nestSetupAllowed");
    expect(tabs).not.toHaveProperty("visibleSetupSections");
    expect(tabs).not.toHaveProperty("setupSectionReadOnly");
  });
  it("the nest page and the chat page read it from the nest read", () => {
    expect(src("../components/NestView.tsx")).toMatch(/const canSeeSetup = !!setupAccess;/);
    expect(src("../pages/nest/channels/page.tsx")).toMatch(/const canSeeSetup = !!\(meta as any\)\?\.setup;/);
  });
});

// PO-1635, One nest shape story 3: one Setup page, five sections.
describe("EX-14: an owner opens Setup", () => {
  it("five sections in order: Template, Sources, Agents, Who can read it, Where it opens", () => {
    expect(SETUP_SECTIONS).toEqual(["template", "sources", "agents", "access", "opens-on"]);
    expect(SETUP_SECTIONS.map((s) => SETUP_SECTION_TITLES[s])).toEqual([
      "Template",
      "Sources: what fills this nest",
      "Memory",
      "Who can read it, and how changes are reviewed",
      "Where it opens",
    ]);
  });
});

describe("EX-15 (denied): an editor (not owner) opens Setup", () => {
  const editor = { sections: ["sources", "agents", "access"] as const };
  it("Given an editor following a link to an owner-only section, then Setup opens at its first section instead", () => {
    expect(setupLanding("opens-on", editor)).toEqual({ section: "sources" });
    expect(setupLanding("template", editor)).toEqual({ section: "sources" });
  });
});

describe("EX-5: an old link lands on the matching Setup section", () => {
  it("Given ?tab=collaborators, then Who can read it; ?tab=instructions, then Agents (what agents read), with that part open", () => {
    expect(setupLanding("collaborators", { sections: SETUP_SECTIONS })).toEqual({ section: "access", part: "collaborators" });
    expect(setupLanding("instructions", { sections: SETUP_SECTIONS })).toEqual({ section: "agents", part: "instructions" });
  });
  it("Given ?tab=settings or the activity log, then More settings, open", () => {
    expect(setupLanding("settings", { sections: SETUP_SECTIONS })).toEqual({ section: "more", part: "settings" });
    expect(setupLanding("activity", { sections: SETUP_SECTIONS })).toEqual({ section: "more", part: "activity" });
  });
  it("Given an editor and ?tab=instructions, then Agents with Instructions open", () => {
    expect(setupLanding("instructions", { sections: ["sources", "agents", "access"] })).toEqual({ section: "agents", part: "instructions" });
  });
});

describe("More settings names only what it holds for this viewer", () => {
  it("an owner: every group, in the order drawn", () => {
    expect(moreSettingsParts({ review: true, chat: true, fields: true, danger: "delete", activity: true })).toEqual([
      "review and access",
      "team chat",
      "fields and task rules",
      "delete",
      "activity log",
    ]);
  });
  it("an editor: no review and access, no activity log, and a request to delete rather than delete", () => {
    expect(moreSettingsParts({ review: false, chat: true, fields: true, danger: "request", activity: false })).toEqual([
      "team chat",
      "fields and task rules",
      "request deletion",
    ]);
  });
  it("chat off on the server, nothing to delete: neither is named", () => {
    expect(moreSettingsParts({ review: true, chat: false, fields: true, danger: null, activity: true })).toEqual([
      "review and access",
      "fields and task rules",
      "activity log",
    ]);
  });
  it("Given Workflows' old Agents tab, then Setup's Agents", () => {
    expect(retiredNestPageTarget("workflows", "agents")).toEqual({ tab: "setup", section: "agents" });
    expect(retiredNestPageTarget("workflows", "run")).toBeUndefined();
    expect(retiredNestPageTarget("board", "agents")).toBeUndefined();
  });
  it("Given ?tab=setup&section=agents, then Setup on Agents; an unknown section opens Setup at the top", () => {
    expect(nestTabTarget("setup", "agents")).toEqual({ tab: "setup", section: "agents" });
    expect(nestTabTarget("setup", "nope")).toEqual({ tab: "setup" });
  });
});

describe("AC-NH-01/06: a change to the fields tab opens the Fields dialog over Documents", () => {
  it("Given a change to fields, then Documents is the tab and the Fields dialog is open", () => {
    expect(nestTabOpening("fields")).toEqual({ tab: "documents", fieldsOpen: true });
  });

  it("Given any other tab, or none, then it opens as itself and Fields stays closed", () => {
    expect(nestTabOpening("stream")).toEqual({ tab: "stream", fieldsOpen: false });
    expect(nestTabOpening(undefined)).toEqual({ tab: DEFAULT_NEST_TAB, fieldsOpen: false });
  });
});

describe("AC-NH-06: the view items in the nest header's ⋯ menu", () => {
  const base = {
    activeTab: "documents",
    viewMode: "list" as "list" | "cards",
    grantOnly: false,
    canManageReaderMode: true,
    nestArchived: false,
    initialLoad: false,
    readerModeEnabled: false,
  };
  const ids = (o: Partial<typeof base>) => nestViewMenuItems({ ...base, ...o }).map((i) => i.testId);

  it("Given an owner on Documents in list view, then Copy link, grid switch, Fields and Reader mode, in that order", () => {
    expect(nestViewMenuItems(base).map((i) => i.label)).toEqual(["Copy link", "Show as grid", "Fields", "Reader mode: Off"]);
    expect(ids({})).toEqual(["nest-copy-link", "nest-view-grid", "nest-open-fields", "nest-reader-mode"]);
  });

  it("Given grid view, then the switch offers the list", () => {
    expect(nestViewMenuItems({ ...base, viewMode: "cards" })[1]).toMatchObject({ key: "list", label: "Show as list", testId: "nest-view-list" });
  });

  it("Given reader mode is on, then the item says so", () => {
    expect(nestViewMenuItems({ ...base, readerModeEnabled: true }).find((i) => i.key === "reader")?.label).toBe("Reader mode: On");
  });

  it("Given another tab, then there is no grid/list switch (it only lays out Documents)", () => {
    expect(ids({ activeTab: "stream" })).toEqual(["nest-copy-link", "nest-open-fields", "nest-reader-mode"]);
  });

  it("Given a share-grant-only viewer, then no Fields, but Copy link is still available", () => {
    expect(ids({ grantOnly: true })).toContain("nest-copy-link");
    expect(ids({ grantOnly: true })).not.toContain("nest-open-fields");
  });

  it("Given someone who can't manage reader mode, an archived nest, or the first load, then no Reader mode, but Copy link is still available", () => {
    expect(ids({ canManageReaderMode: false })).toEqual(["nest-copy-link", "nest-view-grid", "nest-open-fields"]);
    expect(ids({ nestArchived: true })).not.toContain("nest-reader-mode");
    expect(ids({ initialLoad: true })).not.toContain("nest-reader-mode");
  });
});

describe("Red team 2026-12-07: a tag chip, folder crumb or search opens Documents, whatever the nest opens on", () => {
  it("Given an opening that carries a tag filter and no tab, then it names Documents", () => {
    expect(nestOpeningTab({ tags: ["#pricing"] })).toBe("documents");
  });
  it("Given an opening that carries a folder or a search and no tab, then it names Documents", () => {
    expect(nestOpeningTab({ folder: "nodes/deals" })).toBe("documents");
    expect(nestOpeningTab({ search: "juniper" })).toBe("documents");
  });
  it("Given a tab slug, then the slug wins over a filter", () => {
    expect(nestOpeningTab({ tab: "stream", tags: ["#pricing"] })).toBe("stream");
  });
  it("Given nothing named (no tab, no tags, empty folder and search), then nothing: the nest lands where its owner picked", () => {
    expect(nestOpeningTab({})).toBeUndefined();
    expect(nestOpeningTab({ tab: null, tags: [], folder: "", search: "" })).toBeUndefined();
  });
});

describe("Red team 2026-12-07: a share-grant-only reader has no Stream", () => {
  it("Given someone who reads the nest only through a share grant, then Stream is not offered", () => {
    expect(nestStreamAllowed({ grantOnly: true, isReaderView: false })).toBe(false);
  });
  it("Given a member (a read-only one too), then Stream is offered; never in the reader view", () => {
    expect(nestStreamAllowed({ grantOnly: false, isReaderView: false })).toBe(true);
    expect(nestStreamAllowed({ grantOnly: false, isReaderView: true })).toBe(false);
  });
  it("Given a nest that opens on Stream and a viewer with no Stream, then it lands on Documents", () => {
    expect(nestLandingView("stream", true, false)).toBe("documents");
    expect(nestLandingView("stream", true, true)).toBe("stream");
  });
});
