/** po-1570: the Views menu outside a nest finds a nest by name. */
import { describe, expect, it } from "vitest";
import { pickNests } from "./TopBarTools";

const nests = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, name: `Nest ${i}` })).concat([{ id: "h", name: "Harbor Ops" }]);

describe("po-1570: search in the Views nest picker", () => {
  it("with no query, lists the first twelve as before", () => {
    expect(pickNests(nests, "")).toHaveLength(12);
  });
  it("finds a nest past the first twelve by part of its name, any case", () => {
    expect(pickNests(nests, " harbor ").map((n) => n.id)).toEqual(["h"]);
  });
  it("a query with no match lists nothing", () => {
    expect(pickNests(nests, "zzz")).toEqual([]);
  });
});
