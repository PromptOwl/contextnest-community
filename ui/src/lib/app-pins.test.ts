/**
 * App pins (PO-1613): the pure rules behind the tiles on Home and the nest
 * front. Examples EX-1, EX-2, EX-3, EX-7 on the Engineering Ops ticket
 * "[Community Nest] Pin an app to Home or to a nest".
 */
import { describe, it, expect } from "vitest";
import { appHref, splitAppPins, pinMenuLabels, PIN_WORDS } from "./app-pins";
import type { DocPin, DocPins } from "./api";

const p = (node_id: string, scope: "nest" | "user", app: boolean, title = node_id): DocPin => ({
  node_id,
  scope,
  title,
  type: app ? "view" : "document",
  status: "approved",
  position: 0,
  pinned_by: null,
  pinned_at: "2026-12-04 10:00:00",
  app,
});

describe("appHref (EX-2, EX-3)", () => {
  it("opens the view in its nest, as the app, full screen", () => {
    expect(appHref("n1", "nodes/views/pipeline board")).toBe("/nest/n1?doc=nodes%2Fviews%2Fpipeline%20board&app=1");
  });
});

describe("splitAppPins (EX-1, EX-7)", () => {
  it("apps pinned for everyone become tiles; my own app pins stay on Home; other pins stay chips", () => {
    const pins: DocPins = {
      editorial: [p("a", "nest", true), p("doc", "nest", false), p("b", "nest", true)],
      personal: [p("c", "user", true), p("notes", "user", false)],
      can_pin_editorial: true,
    };
    const { apps, rest } = splitAppPins(pins);
    expect(apps.map((x) => x.node_id)).toEqual(["a", "b"]);
    expect(rest.editorial.map((x) => x.node_id)).toEqual(["doc"]);
    expect(rest.personal.map((x) => x.node_id)).toEqual(["notes"]);
    expect(rest.can_pin_editorial).toBe(true);
  });

  it("an app pinned for everyone and for me shows one tile, the everyone one", () => {
    const pins: DocPins = { editorial: [p("a", "nest", true)], personal: [p("a", "user", true)], can_pin_editorial: false };
    expect(splitAppPins(pins).apps).toEqual([expect.objectContaining({ node_id: "a", scope: "nest" })]);
  });

  it("a server without the app flag (older pins) treats nothing as an app", () => {
    const old = { ...p("a", "nest", false) } as any;
    delete old.app;
    expect(splitAppPins({ editorial: [old], personal: [], can_pin_editorial: false }).apps).toEqual([]);
  });
});

describe("pinMenuLabels", () => {
  it("every kind says the same two pins the same way", () => {
    expect(pinMenuLabels()).toEqual({ everyone: "Pin for everyone", me: "Pin to my Home" });
  });
  it("unpin and the strip's hint match the pin words", () => {
    expect(PIN_WORDS.unpinEveryone).toBe("Unpin for everyone");
    expect(PIN_WORDS.unpinMe).toBe("Unpin from my Home");
    expect(PIN_WORDS.pinnedMe).toBe("Pinned to your Home");
  });
});
