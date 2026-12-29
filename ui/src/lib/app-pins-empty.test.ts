/**
 * The empty Apps row (PO-1615): when a person has no apps, the Apps row on
 * the nest front and "Your apps" on Home say how to build one. Examples
 * EX-1 to EX-10 on the Engineering Ops ticket "[Community Nest] An empty Apps
 * row says how to build your first app".
 */
import { describe, it, expect } from "vitest";
import { appsEmptyActions, appsEmptyText, appsInCensus, canWriteNest, homeAppsTarget, hootieAvailable, HOOTIE_APP_QUESTION } from "./app-pins";

const on = { docPinsEnabled: true, appCount: 0, canWrite: true, hootieEnabled: true };

describe("appsEmptyActions", () => {
  it("EX-1: an editor with no apps and Hootie on gets both actions", () => {
    expect(appsEmptyActions(on)).toEqual({ askHootie: true, newApp: true });
  });
  it("EX-4 (denied), PO-1853 EX-7: a reader gets no build-an-app line at all", () => {
    // PO-1853 EX-7 (FR-13): a reader is not offered building an app at all.
    expect(appsEmptyActions({ ...on, canWrite: false })).toBeNull();
  });
  it("EX-5 (hidden): Hootie off leaves New → App only", () => {
    expect(appsEmptyActions({ ...on, hootieEnabled: false })).toEqual({ askHootie: false, newApp: true });
  });
  it("EX-6 (hidden): a reader with Hootie off gets no line at all", () => {
    expect(appsEmptyActions({ ...on, canWrite: false, hootieEnabled: false })).toBeNull();
  });
  it("EX-7 (hidden): the doc pins switch off shows nothing", () => {
    expect(appsEmptyActions({ ...on, docPinsEnabled: false })).toBeNull();
  });
  it("EX-8: once there is an app, the tiles show and the line does not", () => {
    expect(appsEmptyActions({ ...on, appCount: 1 })).toBeNull();
  });
});

describe("po-1884: the nest has apps, none pinned", () => {
  it("says to pin one instead of to build a first one", () => {
    expect(appsEmptyActions({ ...on, appsInNest: 1 })).toEqual({ askHootie: false, newApp: false, pinHint: true });
  });
  it("a reader still gets no line", () => {
    expect(appsEmptyActions({ ...on, canWrite: false, appsInNest: 1 })).toBeNull();
  });
  it("counts views, tables and artifacts as apps, not documents", () => {
    expect(appsInCensus({ document: 4, view: 1, table: 2, artifact: 1 })).toBe(4);
    expect(appsInCensus({ document: 4 })).toBe(0);
    expect(appsInCensus(undefined)).toBe(0);
  });
});

describe("the words", () => {
  it("names the assistant and the menu path", () => {
    expect(appsEmptyText("Hootie")).toEqual({ lead: "Build your first app:", askHootie: "ask Hootie", newApp: "New → App", pinHint: "Pin an app to show it here: open it and choose Pin." });
    expect(appsEmptyText("Sage").askHootie).toBe("ask Sage");
  });
  it("EX-3: the question Hootie is opened with", () => {
    expect(HOOTIE_APP_QUESTION).toBe("How do I build an app in this nest?");
  });
});

describe("canWriteNest", () => {
  it("owners, admins and editors can write; reviewers and viewers cannot", () => {
    expect(canWriteNest({ is_owner: true })).toBe(true);
    expect(canWriteNest({ roles: ["admin"] })).toBe(true);
    expect(canWriteNest({ permission: "write" })).toBe(true);
    expect(canWriteNest({ roles: ["reviewer"], permission: "read" })).toBe(false);
    expect(canWriteNest({ permission: "read" })).toBe(false);
  });
});

describe("homeAppsTarget (EX-9, EX-10)", () => {
  const read = { id: "r", name: "Reading room", permission: "read" };
  const write = { id: "f", name: "Fernhill", permission: "write" };
  it("EX-9: Home acts on the first nest the person can write to", () => {
    expect(homeAppsTarget([read, write])).toEqual({ nestId: "f", nestName: "Fernhill", isOwner: false, canWrite: true });
  });
  it("a reader everywhere gets the first nest, without write", () => {
    expect(homeAppsTarget([read])).toEqual({ nestId: "r", nestName: "Reading room", isOwner: false, canWrite: false });
  });
  it("EX-10 (hidden): no nest, no target", () => {
    expect(homeAppsTarget([])).toBeNull();
  });
  it("archived nests are skipped", () => {
    expect(homeAppsTarget([{ ...write, archived_at: "2026-12-01" }, read])).toEqual(
      expect.objectContaining({ nestId: "r" }),
    );
  });
});

describe("hootieAvailable (EX-5: Hootie counts as on only where its panel opens)", () => {
  it("needs the server switch and a model key; an admin without a key still gets the panel", () => {
    expect(hootieAvailable({ hootieEnabled: true, runnerKeyConfigured: true, isAdmin: false })).toBe(true);
    expect(hootieAvailable({ hootieEnabled: true, runnerKeyConfigured: false, isAdmin: false })).toBe(false);
    expect(hootieAvailable({ hootieEnabled: true, runnerKeyConfigured: false, isAdmin: true })).toBe(true);
    expect(hootieAvailable({ hootieEnabled: false, runnerKeyConfigured: true, isAdmin: true })).toBe(false);
  });
});
