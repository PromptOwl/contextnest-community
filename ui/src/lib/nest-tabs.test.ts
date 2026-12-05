import { describe, it, expect } from "vitest";
import {
  DEFAULT_NEST_TAB,
  DEFAULT_NEST_VIEW,
  NEST_TABS,
  NEST_TAB_LABELS,
  NEST_VIEW_KEYS,
  NEST_VIEW_LABELS,
  nestLandingView,
  nestOpensOn,
  nestSetupAllowed,
  nestTabFromParam,
  nestTabOpening,
  nestTabTarget,
  nestViewMenuItems,
  retiredNestPageTarget,
  SETUP_SECTIONS,
  SETUP_SECTION_TITLES,
  setupLanding,
  setupSectionReadOnly,
  visibleSetupSections,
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
    expect(nestTabTarget("activity")).toEqual({ tab: "stream" });
  });
});

describe("EX-4: old ?tab=external-edits and ?tab=review links land on Stream", () => {
  it("Given either, then Stream", () => {
    expect(nestTabTarget("external-edits")?.tab).toBe("stream");
    expect(nestTabTarget("review")?.tab).toBe("stream");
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
    expect(nestTabOpening("activity")).toEqual({ tab: "stream", fieldsOpen: false });
  });
});

describe("EX-6 (denied): a read-only member gets the three views and no Setup", () => {
  it("Given a read-only member, then no Setup", () => {
    expect(nestSetupAllowed({ isReadOnly: true, grantOnly: false })).toBe(false);
  });
  it("Given someone who reads the nest only through a share grant, then no Setup", () => {
    expect(nestSetupAllowed({ isReadOnly: false, grantOnly: true })).toBe(false);
  });
  it("Given an editor or an owner, then Setup", () => {
    expect(nestSetupAllowed({ isReadOnly: false, grantOnly: false })).toBe(true);
  });
});

// PO-1635, One nest shape story 3: one Setup page, five sections.
describe("EX-14: an owner opens Setup", () => {
  it("Given an owner, then five sections in order: Template, Sources, Agents, Who can read it, Where it opens", () => {
    expect(SETUP_SECTIONS).toEqual(["template", "sources", "agents", "access", "opens-on"]);
    expect(visibleSetupSections({ canAdminister: true })).toEqual(["template", "sources", "agents", "access", "opens-on"]);
    expect(SETUP_SECTIONS.map((s) => SETUP_SECTION_TITLES[s])).toEqual([
      "Template",
      "Sources: what fills this nest",
      "Agents that keep it current",
      "Who can read it, and how changes are reviewed",
      "Where it opens",
    ]);
  });
  it("Given an owner, then nothing in Setup is read-only", () => {
    for (const s of SETUP_SECTIONS) expect(setupSectionReadOnly(s, { canAdminister: true })).toBe(false);
  });
});

describe("EX-15 (denied): an editor (not owner) opens Setup", () => {
  it("Given an editor, then Sources, Agents and Who can read it; no Template, no Where it opens", () => {
    expect(visibleSetupSections({ canAdminister: false })).toEqual(["sources", "agents", "access"]);
  });
  it("Given an editor, then Who can read it is read-only", () => {
    expect(setupSectionReadOnly("access", { canAdminister: false })).toBe(true);
    expect(setupSectionReadOnly("sources", { canAdminister: false })).toBe(false);
  });
  it("Given an editor following a link to an owner-only section, then Setup opens at its first section instead", () => {
    expect(setupLanding("opens-on", { canAdminister: false })).toEqual({ section: "sources" });
    expect(setupLanding("template", { canAdminister: false })).toEqual({ section: "sources" });
  });
});

describe("EX-5: an old link lands on the matching Setup section", () => {
  it("Given ?tab=collaborators or instructions, then Who can read it, with that part open", () => {
    expect(setupLanding("collaborators", { canAdminister: true })).toEqual({ section: "access", part: "collaborators" });
    expect(setupLanding("instructions", { canAdminister: true })).toEqual({ section: "access", part: "instructions" });
  });
  it("Given ?tab=settings or the activity log, then More settings, open", () => {
    expect(setupLanding("settings", { canAdminister: true })).toEqual({ section: "more", part: "settings" });
    expect(setupLanding("activity", { canAdminister: true })).toEqual({ section: "more", part: "activity" });
  });
  it("Given an editor and ?tab=instructions, then Who can read it (read-only) with Instructions open", () => {
    expect(setupLanding("instructions", { canAdminister: false })).toEqual({ section: "access", part: "instructions" });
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

  it("Given an owner on Documents in list view, then grid switch, Fields and Reader mode, in that order", () => {
    expect(nestViewMenuItems(base).map((i) => i.label)).toEqual(["Show as grid", "Fields", "Reader mode: Off"]);
    expect(ids({})).toEqual(["nest-view-grid", "nest-open-fields", "nest-reader-mode"]);
  });

  it("Given grid view, then the switch offers the list", () => {
    expect(nestViewMenuItems({ ...base, viewMode: "cards" })[0]).toMatchObject({ key: "list", label: "Show as list", testId: "nest-view-list" });
  });

  it("Given reader mode is on, then the item says so", () => {
    expect(nestViewMenuItems({ ...base, readerModeEnabled: true }).find((i) => i.key === "reader")?.label).toBe("Reader mode: On");
  });

  it("Given another tab, then there is no grid/list switch (it only lays out Documents)", () => {
    expect(ids({ activeTab: "stream" })).toEqual(["nest-open-fields", "nest-reader-mode"]);
  });

  it("Given a share-grant-only viewer, then no Fields", () => {
    expect(ids({ grantOnly: true })).not.toContain("nest-open-fields");
  });

  it("Given someone who can't manage reader mode, an archived nest, or the first load, then no Reader mode", () => {
    expect(ids({ canManageReaderMode: false })).not.toContain("nest-reader-mode");
    expect(ids({ nestArchived: true })).not.toContain("nest-reader-mode");
    expect(ids({ initialLoad: true })).not.toContain("nest-reader-mode");
  });
});
