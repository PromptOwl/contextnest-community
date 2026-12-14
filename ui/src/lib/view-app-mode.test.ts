/** Which way a view opens: Page or App (EX-8..EX-11 on the App mode ticket). */
import { describe, it, expect } from "vitest";
import {
  initialViewMode,
  readViewMode,
  saveViewMode,
  viewModeKey,
  appParamOn,
  appParam,
  withAppParam,
  hasAppDefaultTag,
  toggleAppDefaultTag,
} from "./view-app-mode";

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

describe("initialViewMode", () => {
  it("EX-8: no saved choice and no author default → page", () => {
    expect(initialViewMode({ available: true, authorDefault: false, saved: null })).toBe("page");
  });
  it("EX-9: author default on, nothing saved → app", () => {
    expect(initialViewMode({ available: true, authorDefault: true, saved: null })).toBe("app");
  });
  it("EX-10: the reader's saved choice beats the author default", () => {
    expect(initialViewMode({ available: true, authorDefault: true, saved: "page" })).toBe("page");
    expect(initialViewMode({ available: true, authorDefault: false, saved: "app" })).toBe("app");
  });
  it("no app → always page", () => {
    expect(initialViewMode({ available: false, authorDefault: true, saved: "app" })).toBe("page");
  });
});

describe("saved choice (EX-11)", () => {
  it("is per user, nest and view", () => {
    const s = memStore();
    saveViewMode(s, viewModeKey("ed@x.com", "n1", "nodes/v"), "app");
    expect(readViewMode(s, viewModeKey("ed@x.com", "n1", "nodes/v"))).toBe("app");
    expect(readViewMode(s, viewModeKey("amy@x.com", "n1", "nodes/v"))).toBeNull();
    expect(readViewMode(s, viewModeKey("ed@x.com", "n1", "nodes/w"))).toBeNull();
    expect(readViewMode(s, viewModeKey("ed@x.com", "n2", "nodes/v"))).toBeNull();
  });
  it("ignores junk and a blocked store", () => {
    const s = memStore();
    s.setItem(viewModeKey("ed@x.com", "n1", "nodes/v"), "banana");
    expect(readViewMode(s, viewModeKey("ed@x.com", "n1", "nodes/v"))).toBeNull();
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readViewMode(blocked, "k")).toBeNull();
    expect(() => saveViewMode(blocked, "k", "app")).not.toThrow();
    expect(readViewMode(null, "k")).toBeNull();
  });
});

describe("the full-screen link (EX-12 / EX-13)", () => {
  it("adds and removes app=1, keeping the rest", () => {
    expect(withAppParam("/nest/n1?doc=nodes%2Fv", true)).toBe("/nest/n1?doc=nodes%2Fv&app=1");
    expect(withAppParam("/nest/n1?doc=nodes%2Fv&app=1", false)).toBe("/nest/n1?doc=nodes%2Fv");
    expect(withAppParam("/nest/n1?doc=nodes%2Fv&app=1", true)).toBe("/nest/n1?doc=nodes%2Fv&app=1");
    expect(withAppParam("/nest/n1#x", true)).toBe("/nest/n1?app=1#x");
  });
  it("reads app=1", () => {
    expect(appParamOn("?doc=a&app=1")).toBe(true);
    expect(appParamOn("?doc=a")).toBe(false);
    expect(appParamOn("?app=0")).toBe(false);
  });
});

describe("the author default is the #view:app tag", () => {
  it("is read in either spelling", () => {
    expect(hasAppDefaultTag(["view:app"])).toBe(true);
    expect(hasAppDefaultTag(["#view:app"])).toBe(true);
    expect(hasAppDefaultTag(["#View:App"])).toBe(true);
    expect(hasAppDefaultTag(["app", "view"])).toBe(false);
  });
  it("toggles without touching other tags", () => {
    expect(toggleAppDefaultTag(["a", "b"], true)).toEqual(["a", "b", "view:app"]);
    expect(toggleAppDefaultTag(["a", "view:app", "b"], false)).toEqual(["a", "b"]);
    expect(toggleAppDefaultTag(["a", "#view:app"], true)).toEqual(["a", "#view:app"]);
  });
});

describe("the app-with-Hootie link (rollup 7, PROPOSED EX-1)", () => {
  it("app=hootie opens the app with Hootie beside it; app=1 the app alone; anything else neither", () => {
    expect(appParam("?doc=a&app=hootie")).toBe("hootie");
    expect(appParam("?doc=a&app=1")).toBe("app");
    expect(appParam("?doc=a")).toBeNull();
    expect(appParam("?app=hootie2")).toBeNull();
    // Both are full screen: the old check still says so.
    expect(appParamOn("?app=hootie")).toBe(true);
  });
  it("is written in place of app=1, keeping the rest", () => {
    expect(withAppParam("/nest/n1?doc=nodes%2Fv", "hootie")).toBe("/nest/n1?doc=nodes%2Fv&app=hootie");
    expect(withAppParam("/nest/n1?doc=nodes%2Fv&app=1", "hootie")).toBe("/nest/n1?doc=nodes%2Fv&app=hootie");
    expect(withAppParam("/nest/n1?doc=nodes%2Fv&app=hootie", "app")).toBe("/nest/n1?doc=nodes%2Fv&app=1");
    expect(withAppParam("/nest/n1?doc=nodes%2Fv&app=hootie", false)).toBe("/nest/n1?doc=nodes%2Fv");
  });
});
