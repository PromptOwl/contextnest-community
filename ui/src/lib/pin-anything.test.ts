/**
 * Pin anything you open (PO-1634, One nest shape story 5, EX-26..EX-29):
 * the pure rules. Apps, views, tables, artifacts (dashboards) and boards are
 * tiles; every other document is a list row.
 */
import { describe, it, expect } from "vitest";
import { boardIdOfPin, boardPinId, isTilePin, pinHref, pinKind, pinTileProps, splitAppPins, TILE_KIND_LABEL } from "./app-pins";
import type { DocPin, DocPins } from "./api";

const p = (node_id: string, scope: "nest" | "user", kind: DocPin["kind"], extra: Partial<DocPin> = {}): DocPin => ({
  node_id,
  scope,
  title: node_id,
  type: kind === "board" ? "board" : kind === "app" ? "view" : (kind ?? "document"),
  status: "approved",
  position: 0,
  pinned_by: null,
  pinned_at: "2026-12-05 10:00:00",
  app: kind === "app",
  kind,
  tile: kind !== "document",
  ...extra,
});

describe("pinKind / isTilePin", () => {
  it("reads the server's kind; an older server's app flag still means an app tile", () => {
    expect(pinKind(p("b", "nest", "board"))).toBe("board");
    const old = { ...p("a", "nest", "app") } as any;
    delete old.kind;
    delete old.tile;
    expect(pinKind(old)).toBe("app");
    old.app = false;
    expect(pinKind(old)).toBe("document");
    expect(isTilePin(old)).toBe(false);
  });
  it("EX-26/27: boards, views, tables and artifacts are tiles; EX-28: a document is not", () => {
    for (const k of ["app", "view", "table", "artifact", "board"] as const) expect(isTilePin(p("x", "nest", k))).toBe(true);
    expect(isTilePin(p("d", "nest", "document"))).toBe(false);
  });
});

describe("splitAppPins (EX-27, EX-28)", () => {
  it("tiles are the ones pinned for everyone, in order; my own tiles live on Home; documents stay rows", () => {
    const pins: DocPins = {
      editorial: [p("v", "nest", "view"), p("doc", "nest", "document"), p("board:b1", "nest", "board"), p("t", "nest", "table")],
      personal: [p("v", "user", "view"), p("a", "user", "artifact"), p("icp", "user", "document")],
      can_pin_editorial: true,
    };
    const { apps, rest } = splitAppPins(pins);
    expect(apps.map((x) => [x.node_id, x.scope])).toEqual([
      ["v", "nest"],
      ["board:b1", "nest"],
      ["t", "nest"],
    ]);
    expect(rest.editorial.map((x) => x.node_id)).toEqual(["doc"]);
    expect(rest.personal.map((x) => x.node_id)).toEqual(["icp"]);
  });
});

describe("pinHref: each tile opens what it is", () => {
  it("an app opens as the app; a view, table or artifact opens the item; a board opens on the nest's Board", () => {
    expect(pinHref("n1", "nodes/pipeline", "app")).toBe("/nest/n1?doc=nodes%2Fpipeline&app=1");
    expect(pinHref("n1", "nodes/weekly", "view")).toBe("/nest/n1?doc=nodes%2Fweekly");
    expect(pinHref("n1", "nodes/renewals", "table")).toBe("/nest/n1?doc=nodes%2Frenewals");
    expect(pinHref("n1", "nodes/rollout", "artifact")).toBe("/nest/n1?doc=nodes%2Frollout");
    expect(pinHref("n1", "board:b-1", "board")).toBe("/nest/n1/board?board=b-1");
    expect(pinHref("n1", "nodes/icp", "document")).toBe("/nest/n1?doc=nodes%2Ficp");
  });
});

describe("board pin ids", () => {
  it("a board pins as board:<id> and reads back", () => {
    expect(boardPinId("b-1")).toBe("board:b-1");
    expect(boardIdOfPin("board:b-1")).toBe("b-1");
    expect(boardIdOfPin("nodes/board:b-1")).toBeNull();
  });
});

describe("tile labels", () => {
  it("say what each tile is, in the product's words", () => {
    expect(TILE_KIND_LABEL).toEqual({ app: "App", view: "View", table: "Table", artifact: "Artifact", board: "Board" });
  });
});

describe("pinTileProps: a list row's Pin says where a tile goes", () => {
  it("views, tables and artifacts are tiles; a document keeps its words", () => {
    expect(pinTileProps("table")).toEqual({ isApp: true, label: "this table" });
    expect(pinTileProps("artifact")).toEqual({ isApp: true, label: "this artifact" });
    expect(pinTileProps("document")).toEqual({});
    expect(pinTileProps(undefined)).toEqual({});
  });
});

// Red-team fix (2026-12-07): the `board:` pin id was spelled out twice, once
// for the server and once for the UI. One definition, read by both.
describe("a board's pin id has one definition", () => {
  it("the UI and the server read the same module", async () => {
    const shared = await import("../../../src/nodes/board-pin-id");
    expect(boardIdOfPin).toBe(shared.boardIdOfPin);
    expect(boardPinId).toBe(shared.boardPinId);
    // Nobody else spells the prefix out.
    const { readFileSync } = await import("node:fs");
    for (const file of ["../../../src/nodes/doc-pins.ts", "../../../src/mcp/app-pin-tools.ts", "./app-pins.ts"]) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(src, file).not.toMatch(/["'`]board:["'`$]/);
      expect(src, file).toContain("board-pin-id");
    }
    expect(shared.boardIdOfPin(shared.boardPinId("b-1"))).toBe("b-1");
    expect(shared.boardIdOfPin("board:")).toBeNull();
    expect(shared.boardIdOfPin("nodes/board:x")).toBeNull();
  });
});
