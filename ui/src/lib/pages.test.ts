import { describe, it, expect } from "vitest";
import {
  DEFAULT_PAGE_ID,
  appPage,
  appPageIdFromPath,
  appPages,
  appPath,
  appRail,
  PAGE_GROUPS,
  visibleAppPage,
} from "./pages";

// The registry is built from pages/app/*/meta.ts — these guard the
// invariants a new page could break by accident.
describe("dashboard page registry", () => {
  it("finds every page folder and keeps them in sidebar order", () => {
    const ids = appPages.map((p) => p.id);
    expect(ids).toEqual([
      "home", "nests", "my-work", "my-drafts", "chat", "stream", "distill",
      "teams", "api-keys", "subscription", "connected-apps", "control-room",
      "teammates", "settings", "templates", "trace", "messages",
      "guide", "account",
    ]);
    const orders = appPages.map((p) => p.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  it("PO-1628 EX-20/EX-24: Home is the root; the nest list is its own page, All nests", () => {
    expect(DEFAULT_PAGE_ID).toBe("home");
    expect(appPageIdFromPath("/")).toBe("home");
    expect(appPage("home").label).toBe("Home");
    expect(appPath("nests")).toBe("/all-nests");
    expect(appPage("nests").label).toBe("All nests");
    // Never /nests: that path is the API (GET /nests answers JSON).
    expect(appPages.map((p) => p.path)).not.toContain("/nests");
  });

  it("gives every page a unique path and exactly one page the root", () => {
    const paths = appPages.map((p) => p.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.filter((p) => p === "/")).toHaveLength(1);
    for (const p of paths) expect(p).toMatch(/^\/[a-z0-9-]*$/);
  });

  it("maps id → path → id, tolerating a trailing slash", () => {
    for (const p of appPages) {
      expect(appPageIdFromPath(appPath(p.id))).toBe(p.id);
    }
    expect(appPageIdFromPath("/my-work/")).toBe("my-work");
    expect(appPageIdFromPath("/")).toBe(DEFAULT_PAGE_ID);
  });

  it("is null for nest and unknown paths, and falls back to the default page", () => {
    expect(appPageIdFromPath("/nest/abc")).toBeNull();
    expect(appPageIdFromPath("/my-work/extra")).toBeNull();
    expect(appPage("no-such-page").id).toBe(DEFAULT_PAGE_ID);
    expect(appPage(undefined).id).toBe(DEFAULT_PAGE_ID);
  });
});

describe("dashboard rail groups", () => {
  it("puts every grouped page in a known group, Home and All nests on top", () => {
    const groupIds = PAGE_GROUPS.map((g) => g.id) as string[];
    for (const p of appPages) if (p.group) expect(groupIds).toContain(p.group);
    expect(appRail({ isAdmin: true }).top.map((p) => p.id)).toEqual(["home", "nests"]);
  });

  it("keeps Work, Workspace settings and Help as the only groups, and Account out of the rail", () => {
    const admin = appRail({ isAdmin: true });
    const member = appRail({ isAdmin: false });
    expect(admin.groups.map((g) => g.id)).toEqual(["work", "settings", "help"]);
    expect(member.groups.map((g) => g.id)).toEqual(["work", "settings", "help"]);
    const listed = [...admin.top, ...admin.groups.flatMap((g) => g.pages)].map((p) => p.id);
    expect(listed).not.toContain("account");
    expect(appPageIdFromPath("/account")).toBe("account");
  });

  it("lists the admin pages inside Workspace settings for admins only (PO-1620 EX-10: Templates too)", () => {
    const settingsIds = (caps: Parameters<typeof appRail>[0]) =>
      appRail(caps).groups.find((g) => g.id === "settings")!.pages.map((p) => p.id);
    expect(settingsIds({ isAdmin: true, isSuperadmin: true })).toEqual([
      "teams",
      "api-keys",
      "teammates",
      "settings",
      "templates",
      "trace",
      "messages",
    ]);
    // A member still gets their own pages (teams, API keys), never the admin ones.
    expect(settingsIds({ isAdmin: false })).toEqual(["teams", "api-keys"]);
  });

  it("resolves a gated page to the default for a member, itself for an admin", () => {
    expect(visibleAppPage("settings", { isAdmin: true }).id).toBe("settings");
    expect(visibleAppPage("settings", { isAdmin: false }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("teams", { isAdmin: false }).id).toBe("teams");
  });

  it("shows the message log to signed-in superadmins only — never open-mode admins", () => {
    expect(visibleAppPage("messages", { isAdmin: true, isSuperadmin: true }).id).toBe("messages");
    expect(visibleAppPage("messages", { isAdmin: true }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("messages", { isAdmin: false }).id).toBe(DEFAULT_PAGE_ID);
    const openModeAdminIds = appRail({ isAdmin: true, isSuperadmin: false })
      .groups.flatMap((g) => g.pages)
      .map((p) => p.id);
    expect(openModeAdminIds).not.toContain("messages");
  });

  it("lists Subscription only on a shared deployment", () => {
    const ids = (caps: Parameters<typeof appRail>[0]) =>
      appRail(caps).groups.flatMap((g) => g.pages).map((p) => p.id);
    expect(ids({ isAdmin: false })).not.toContain("subscription");
    expect(ids({ isAdmin: false, sharedDeployment: true })).toContain("subscription");
    expect(visibleAppPage("subscription", { isAdmin: false }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("subscription", { isAdmin: false, sharedDeployment: true }).id).toBe("subscription");
  });

  it("lists Connected apps only while MCP agent sign-in is on", () => {
    const ids = (caps: Parameters<typeof appRail>[0]) =>
      appRail(caps).groups.flatMap((g) => g.pages).map((p) => p.id);
    expect(ids({ isAdmin: false })).not.toContain("connected-apps");
    expect(ids({ isAdmin: false, mcpOauthEnabled: true })).toContain("connected-apps");
    expect(visibleAppPage("connected-apps", { isAdmin: false }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("connected-apps", { isAdmin: false, mcpOauthEnabled: true }).id).toBe(
      "connected-apps",
    );
  });

  it("lists the Control room to superadmins only, and only while Surfaces is on (po-1406)", () => {
    const ids = (caps: Parameters<typeof appRail>[0]) =>
      appRail(caps).groups.flatMap((g) => g.pages).map((p) => p.id);
    // Superadmins only (Misha, 2026-11-18), replacing the 2026-11-09 owners/admins rule.
    expect(ids({ isAdmin: true, isSuperadmin: true })).not.toContain("control-room");
    expect(ids({ isAdmin: true, isSuperadmin: true, surfacesEnabled: true })).toContain("control-room");
    expect(appRail({ isAdmin: true, isSuperadmin: true, surfacesEnabled: true }).groups.find((g) => g.id === "work")?.pages.map((p) => p.id)).toContain("control-room");
    // Anyone else, nest owners included (every user owns a nest since onboarding).
    expect(ids({ isAdmin: false, surfacesEnabled: true })).not.toContain("control-room");
    // Open mode: everyone is "admin" there, but nobody is a superadmin.
    expect(ids({ isAdmin: true, isSuperadmin: false, surfacesEnabled: true })).not.toContain("control-room");
    // A direct /control-room visit lands on the default page.
    expect(appPageIdFromPath("/control-room")).toBe("control-room");
    expect(visibleAppPage("control-room", { isAdmin: false, surfacesEnabled: true }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("control-room", { isAdmin: true, isSuperadmin: false, surfacesEnabled: true }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("control-room", { isAdmin: true, isSuperadmin: true }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("control-room", { isAdmin: true, isSuperadmin: true, surfacesEnabled: true }).id).toBe("control-room");
  });

  it("One chat 14: Stream is a row in Chat, never in the rail; its address still opens while the doc stream is on", () => {
    const ids = (caps: Parameters<typeof appRail>[0]) =>
      appRail(caps).groups.flatMap((g) => g.pages).map((p) => p.id);
    expect(ids({ isAdmin: false })).not.toContain("stream");
    expect(ids({ isAdmin: true, isSuperadmin: true })).not.toContain("stream");
    expect(ids({ isAdmin: false, docStreamEnabled: true })).not.toContain("stream");
    expect(visibleAppPage("stream", { isAdmin: false }).id).toBe(DEFAULT_PAGE_ID);
    expect(visibleAppPage("stream", { isAdmin: false, docStreamEnabled: true }).id).toBe("stream");
  });
});
