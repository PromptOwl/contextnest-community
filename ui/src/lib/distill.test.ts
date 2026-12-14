import { describe, expect, it } from "vitest";
import {
  NEW_NEST,
  PROVIDER_NAMES,
  SCHEDULE_FILTERS,
  connectErrorText,
  describeTiming,
  distillPath,
  filterSchedules,
  lastRunText,
  newNestName,
  pickNest,
  providerOfSource,
  readDistillReturn,
  repeatFormOf,
  repeatTiming,
  repoName,
  runResultText,
  scheduleCounts,
  writableNests,
} from "./distill";
import { nestIdFromLocation } from "./nest-url";
import { orderItems } from "../components/distill/PickList";

describe("the Distill page address", () => {
  it("brings the form values back, and removes them from the query", () => {
    const path = distillPath({ into: "n1", source: "github", repo: "acme/widgets", ref: "feature/x" });
    const got = readDistillReturn(`${path.slice("/distill".length)}&connected=github&keep=1`);
    expect(got).toEqual({ into: "n1", section: null, source: "github", repo: "acme/widgets", ref: "feature/x", connected: "github", connectError: null, clean: "?keep=1" });
    expect(distillPath({})).toBe("/distill");
  });
  it("reads the page tab from section=schedules, and removes it from the query", () => {
    expect(readDistillReturn("?section=schedules&keep=1")).toMatchObject({ section: "schedules", into: null, clean: "?keep=1" });
    expect(readDistillReturn("?section=schedules")).toMatchObject({ section: "schedules", clean: "" });
  });
  it("U5 distillPath gives the Schedules tab address", () => {
    expect(distillPath({ section: "schedules" })).toBe("/distill?section=schedules");
    expect(readDistillReturn(distillPath({ section: "schedules" }).slice("/distill".length)).section).toBe("schedules");
  });
  it("does not read as a link to a nest, which would open the nest and not the page", () => {
    const url = new URL(distillPath({ into: "n1" }), "http://app.test");
    expect(nestIdFromLocation(url)).toBeNull();
  });
});

describe("the repository field", () => {
  it.each(["acme/widgets", " acme/widgets ", "https://github.com/acme/widgets", "http://www.github.com/acme/widgets.git", "github.com/acme/widgets/tree/feature/x", "git@github.com:acme/widgets.git", "https://github.com/acme/widgets?tab=readme"])(
    "reads %j as acme/widgets, so a pasted private repository shows the notice",
    (input) => expect(repoName(input)).toBe("acme/widgets"),
  );
  it("keeps a search as it is", () => {
    expect(repoName("widg")).toBe("widg");
    expect(repoName("https://gitlab.com/acme/widgets")).toBe("https://gitlab.com/acme/widgets");
  });
});

describe("the nest picker", () => {
  const nests = writableNests([
    { id: "own", name: "Own", is_owner: true },
    { id: "edit", name: "Edit", permission: "write" },
    { id: "read", name: "Read", permission: "read" },
    { id: "old", name: "Old", permission: "owner", archived_at: "2026-01-01" },
  ]);
  it("lists the nests with edit access that are not archived", () => {
    expect(nests.map((n) => n.id)).toEqual(["own", "edit"]);
  });
  it("keeps a valid choice, drops one the person cannot write to, and picks the only nest", () => {
    expect(pickNest("edit", nests)).toBe("edit");
    expect(pickNest("read", nests)).toBeNull();
    expect(pickNest(null, nests)).toBeNull();
    expect(pickNest(null, nests.slice(0, 1))).toBe("own");
  });
  it("defaults to a new nest when the person may create one, and keeps a valid choice", () => {
    expect(pickNest(null, nests, true)).toBe(NEW_NEST);
    expect(pickNest(null, nests.slice(0, 1), true)).toBe(NEW_NEST);
    expect(pickNest(NEW_NEST, nests, true)).toBe(NEW_NEST);
    expect(pickNest("read", nests, true)).toBe(NEW_NEST);
    expect(pickNest("edit", nests, true)).toBe("edit");
    expect(pickNest(NEW_NEST, nests.slice(0, 1), false)).toBe("own");
  });
  it("names a new nest after the source, and does not reuse a name", () => {
    expect(newNestName({ kind: "github", repo: "https://github.com/acme/widgets.git" }, [])).toBe("widgets");
    expect(newNestName({ kind: "github", repo: "acme/widgets" }, ["Widgets", "widgets 2"])).toBe("widgets 3");
    expect(newNestName({ kind: "site", url: "https://www.example.com/docs" }, [])).toBe("example.com");
    expect(newNestName({ kind: "mcp", what: 'the Notion page "Roadmap"' }, [])).toBe('the Notion page "Roadmap"');
    expect(newNestName({ kind: "mcp", what: "x".repeat(80) }, [])).toHaveLength(60);
    expect(newNestName({ kind: "mcp", what: "the private GitHub repository https://github.com/lelouch-make/test" }, [])).toBe("test");
    expect(newNestName({ kind: "mcp", what: "the page https://www.notion.so/" }, [])).toBe("notion.so");
    expect(newNestName({ kind: "mcp", what: "all the notes of the support team about the refund process for annual plans" }, [])).toBe(
      "all the notes of the support team about the refund process",
    );
    expect(newNestName({ kind: "site", url: "" }, [])).toBe("Distill");
  });
});

describe("the schedule helpers", () => {
  const none = { every_minutes: null, at_time: null, weekday: null, time_zone: null };
  it("describeTiming says the repeat in words", () => {
    expect(describeTiming({ ...none, every_minutes: 60 })).toBe("Every hour");
    expect(describeTiming({ ...none, every_minutes: 360 })).toBe("Every 6 hours");
    expect(describeTiming({ ...none, every_minutes: 90 })).toBe("Every 90 minutes");
    expect(describeTiming({ ...none, at_time: "09:00", time_zone: "Europe/London" })).toBe("Every day at 09:00 (Europe/London)");
    expect(describeTiming({ ...none, at_time: "09:00", weekday: 1, time_zone: "Europe/London" })).toBe("Every Monday at 09:00 (Europe/London)");
    expect(describeTiming({ ...none, at_time: "18:30", weekday: 0, time_zone: "America/New_York" })).toBe("Every Sunday at 18:30 (America/New_York)");
  });
  it("repeatTiming gives the timing of POST /distill/schedules", () => {
    const form = { hours: 6, time: "09:00", weekday: 3 };
    expect(repeatTiming({ ...form, kind: "hours" }, "Europe/London")).toEqual({ every_minutes: 360 });
    expect(repeatTiming({ ...form, kind: "hours", hours: 1.5 }, "Europe/London")).toEqual({ every_minutes: 90 });
    expect(repeatTiming({ ...form, kind: "day" }, "Europe/London")).toEqual({ at_time: "09:00", time_zone: "Europe/London", weekday: null });
    expect(repeatTiming({ ...form, kind: "week" }, "Asia/Tokyo")).toEqual({ at_time: "09:00", time_zone: "Asia/Tokyo", weekday: 3 });
  });
  it("lastRunText says how the last run ended", () => {
    const s = { last_error: null, last_success_at: null, last_drafts: null, enabled: true, failures: 0 };
    expect(lastRunText(s)).toBe("Not run yet.");
    expect(lastRunText({ ...s, last_error: "The site answered 500.", failures: 1 })).toBe("Last run failed: The site answered 500.");
    expect(lastRunText({ ...s, last_error: "The site answered 500.", failures: 3, enabled: false })).toBe("Paused after 3 failed runs: The site answered 500.");
    // Switched off by the person, not paused by failures.
    expect(lastRunText({ ...s, last_error: "The site answered 500.", failures: 1, enabled: false })).toBe("Last run failed: The site answered 500.");
    expect(lastRunText({ ...s, last_success_at: "2026-06-10T08:05:00Z", last_drafts: 0 })).toBe("Last run: nothing new.");
    expect(lastRunText({ ...s, last_success_at: "2026-06-10T08:05:00Z", last_drafts: 1 })).toBe("Last run: 1 draft.");
    expect(lastRunText({ ...s, last_success_at: "2026-06-10T08:05:00Z", last_drafts: 4 })).toBe("Last run: 4 drafts.");
  });
});

describe("the connect messages", () => {
  it("connectErrorText names Google Drive for the google provider, and GitHub by default", () => {
    expect(connectErrorText("denied", "google")).toBe("You cancelled on Google Drive. Nothing was connected.");
    expect(connectErrorText("oauth", "google")).toBe("Google Drive did not complete the sign-in, or did not give read access. Connect again.");
    expect(connectErrorText("not_configured", "google")).toBe("Google Drive is not set up on this server. Ask a server admin.");
    expect(connectErrorText("session", "google")).toMatch(/before Google Drive returned/);
    expect(connectErrorText("denied")).toBe("You cancelled on GitHub. Nothing was connected.");
    expect(connectErrorText("denied", "dropbox")).toBe("You cancelled on the provider. Nothing was connected.");
    expect(connectErrorText("no_such_code", "google")).toBe("The connection was not completed. Connect again.");
    expect(PROVIDER_NAMES).toEqual({ github: "GitHub", google: "Google Drive" });
  });
  it("providerOfSource maps the gdrive tab to google, and each other tab to github", () => {
    expect(providerOfSource("gdrive")).toBe("google");
    expect(providerOfSource("github")).toBe("github");
    expect(providerOfSource(null)).toBe("github");
  });
});

describe("the new nest name for gdrive", () => {
  it("names a new nest after the Drive item", () => {
    expect(newNestName({ kind: "gdrive", id: "folder_team_notes_01", name: " Team notes " }, [])).toBe("Team notes");
    expect(newNestName({ kind: "gdrive", id: "folder_team_notes_01", name: "Team notes" }, ["team notes"])).toBe("Team notes 2");
    expect(newNestName({ kind: "gdrive", id: "folder_team_notes_01" }, [])).toBe("Distill");
  });
});

describe("the Schedules tab filter", () => {
  const list: Array<{ id: string; status: "active" | "inactive" | "deleted" }> = [
    { id: "a1", status: "active" },
    { id: "d1", status: "deleted" },
    { id: "i1", status: "inactive" },
    { id: "a2", status: "active" },
  ];
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

  it("has the four filters, Active first", () => {
    expect(SCHEDULE_FILTERS).toEqual([
      { value: "active", label: "Active" },
      { value: "inactive", label: "Inactive" },
      { value: "deleted", label: "Deleted" },
      { value: "all", label: "All" },
    ]);
  });
  it("filterSchedules keeps the rows of one status in order, and all rows for all", () => {
    expect(ids(filterSchedules(list, "active"))).toEqual(["a1", "a2"]);
    expect(ids(filterSchedules(list, "inactive"))).toEqual(["i1"]);
    expect(ids(filterSchedules(list, "deleted"))).toEqual(["d1"]);
    expect(ids(filterSchedules(list, "all"))).toEqual(["a1", "d1", "i1", "a2"]);
    expect(filterSchedules([], "active")).toEqual([]);
  });
  it("scheduleCounts counts each status, and all counts every row", () => {
    expect(scheduleCounts(list)).toEqual({ active: 2, inactive: 1, deleted: 1, all: 4 });
    expect(scheduleCounts([])).toEqual({ active: 0, inactive: 0, deleted: 0, all: 0 });
  });
});

describe("U6 the Edit dialog and the run history", () => {
  const tz = "Europe/London";
  const interval = { every_minutes: 360, at_time: null, weekday: null, time_zone: null };
  const daily = { every_minutes: null, at_time: "08:30", weekday: null, time_zone: tz };
  const weekly = { every_minutes: null, at_time: "18:00", weekday: 5, time_zone: tz };

  it("repeatFormOf fills the Repeat fields from a schedule", () => {
    expect(repeatFormOf(interval)).toMatchObject({ kind: "hours", hours: 6 });
    expect(repeatFormOf(daily)).toMatchObject({ kind: "day", time: "08:30" });
    expect(repeatFormOf(weekly)).toMatchObject({ kind: "week", time: "18:00", weekday: 5 });
  });
  it("repeatTiming of repeatFormOf gives the same timing back", () => {
    expect(repeatTiming(repeatFormOf(interval), tz)).toEqual({ every_minutes: 360 });
    expect(repeatTiming(repeatFormOf(daily), tz)).toEqual({ at_time: "08:30", time_zone: tz, weekday: null });
    expect(repeatTiming(repeatFormOf(weekly), tz)).toEqual({ at_time: "18:00", time_zone: tz, weekday: 5 });
  });
  it("runResultText says how one run ended", () => {
    expect(runResultText({ status: "running", nodes: [], error: null })).toBe("Running");
    expect(runResultText({ status: "failed", nodes: [], error: "The site answered 500." })).toBe("The site answered 500.");
    expect(runResultText({ status: "failed", nodes: [], error: null })).toBe("Failed");
    expect(runResultText({ status: "done", nodes: [{}], error: null })).toBe("1 draft");
    expect(runResultText({ status: "done", nodes: [{}, {}, {}], error: null })).toBe("3 drafts");
    expect(runResultText({ status: "done", nodes: [], error: null })).toBe("Nothing new");
  });
});

describe("U7 orderItems", () => {
  const items = [
    { name: "b.md", folder: false },
    { name: "Zeta", folder: true },
    { name: "a.md", folder: false },
    { name: "Alpha", folder: true },
  ];
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const names = (list: Array<{ name: string }>) => list.map((i) => i.name);

  it("sorts by the compare when there is no first", () => {
    expect(names(orderItems(items, byName))).toEqual(["a.md", "Alpha", "b.md", "Zeta"]);
  });
  it("puts the first items (folders) before the rest, each group by the compare", () => {
    expect(names(orderItems(items, byName, (i) => i.folder))).toEqual(["Alpha", "Zeta", "a.md", "b.md"]);
    expect(names(orderItems(items, (a, b) => byName(b, a), (i) => i.folder))).toEqual(["Zeta", "Alpha", "b.md", "a.md"]);
  });
  it("keeps the order with no compare, and does not change the input", () => {
    const copy = [...items];
    expect(names(orderItems(items, undefined, (i) => i.folder))).toEqual(["Zeta", "Alpha", "b.md", "a.md"]);
    expect(items).toEqual(copy);
  });
});

