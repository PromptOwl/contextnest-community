/**
 * PO-1755: sort and filter in a table document's Table view. View state
 * only: these functions return the order of the source rows to show and never
 * touch the CSV. EX ids are the ticket's Examples.
 */
import { describe, expect, it } from "vitest";
import { editCsvTable, parseTableBody } from "./csv-table";
import {
  NO_FILTER,
  columnTypes,
  isFiltering,
  nextSort,
  tableViewOrder,
  type TableFilter,
} from "./table-view";

const PRICES = [
  ["OWL-1", "Perch", "north", "9", "2026-03-01"],
  ["OWL-2", "Nest box", "eu-west", "100", "2025-12-31"],
  ["OWL-3", "Feeder", "north", "25", ""],
  ["OWL-4", "Bath", "south", "", "soon"],
];
const HEADER = ["sku:key", "name", "region", "price:number", "updated:date"];
const TYPES = columnTypes(HEADER);
const col = (order: number[], c: number) => order.map((i) => PRICES[i][c]);
const filter = (f: Partial<TableFilter>): TableFilter => ({ ...NO_FILTER, ...f });

describe("columnTypes", () => {
  it("reads :number and :date directives; everything else is text", () => {
    expect(TYPES).toEqual(["text", "text", "text", "number", "date"]);
    expect(columnTypes(["id:key:number", "when: Date ", "plain"])).toEqual(["number", "date", "text"]);
  });
});

describe("nextSort: a header click cycles ascending, descending, off", () => {
  it("cycles on one column and starts again on another", () => {
    const a = nextSort(null, 3);
    expect(a).toEqual({ col: 3, dir: "asc" });
    const d = nextSort(a, 3);
    expect(d).toEqual({ col: 3, dir: "desc" });
    expect(nextSort(d, 3)).toBeNull();
    expect(nextSort(d, 1)).toEqual({ col: 1, dir: "asc" });
  });
});

describe("tableViewOrder: sort", () => {
  it("EX-5: a :number column sorts by value, blanks last both ways, off restores the source order", () => {
    let sort = nextSort(null, 3);
    expect(col(tableViewOrder(PRICES, TYPES, sort, NO_FILTER), 3)).toEqual(["9", "25", "100", ""]);
    sort = nextSort(sort, 3);
    expect(col(tableViewOrder(PRICES, TYPES, sort, NO_FILTER), 3)).toEqual(["100", "25", "9", ""]);
    sort = nextSort(sort, 3);
    expect(tableViewOrder(PRICES, TYPES, sort, NO_FILTER)).toEqual([0, 1, 2, 3]);
  });

  it("EX-5: numbers dressed as money or with separators still sort as numbers", () => {
    const rows = [["$1,200"], ["300"], ["-5"], ["12.5%"]];
    const order = tableViewOrder(rows, ["number"], { col: 0, dir: "asc" }, NO_FILTER);
    expect(order.map((i) => rows[i][0])).toEqual(["-5", "12.5%", "300", "$1,200"]);
  });

  it("EX-6: a :date column sorts by date; a value that is not a date goes after the dates, blanks last", () => {
    const order = tableViewOrder(PRICES, TYPES, { col: 4, dir: "asc" }, NO_FILTER);
    expect(col(order, 4)).toEqual(["2025-12-31", "2026-03-01", "soon", ""]);
    const desc = tableViewOrder(PRICES, TYPES, { col: 4, dir: "desc" }, NO_FILTER);
    expect(col(desc, 4)).toEqual(["2026-03-01", "2025-12-31", "soon", ""]);
  });

  it("EX-6: only ISO dates count as dates; loose strings Date.parse would take sort after them", () => {
    const rows = [["12"], ["2026-01-05"], ["item 3"], ["2025-07-01T09:30:00Z"], [""]];
    const order = tableViewOrder(rows, ["date"], { col: 0, dir: "asc" }, NO_FILTER);
    expect(order.map((i) => rows[i][0])).toEqual(["2025-07-01T09:30:00Z", "2026-01-05", "12", "item 3", ""]);
  });

  it("EX-7: a text column sorts with a natural, case-insensitive compare", () => {
    const rows = [["item10"], ["item2"], ["Item1"], [""]];
    const order = tableViewOrder(rows, ["text"], { col: 0, dir: "asc" }, NO_FILTER);
    expect(order.map((i) => rows[i][0])).toEqual(["Item1", "item2", "item10", ""]);
  });

  it("keeps equal values in source order (stable) in both directions", () => {
    const rows = [["b", "1"], ["a", "2"], ["b", "3"], ["a", "4"]];
    expect(tableViewOrder(rows, ["text", "text"], { col: 0, dir: "asc" }, NO_FILTER)).toEqual([1, 3, 0, 2]);
    expect(tableViewOrder(rows, ["text", "text"], { col: 0, dir: "desc" }, NO_FILTER)).toEqual([0, 2, 1, 3]);
  });
});

describe("tableViewOrder: filter", () => {
  it("EX-8: the search box matches any cell, case-insensitive", () => {
    expect(tableViewOrder(PRICES, TYPES, null, filter({ search: "EU" }))).toEqual([1]);
    expect(tableViewOrder(PRICES, TYPES, null, filter({ search: "  north " }))).toEqual([0, 2]);
  });

  it("EX-9: a text column filter is a contains match; a number column takes a minimum and a maximum", () => {
    expect(tableViewOrder(PRICES, TYPES, null, filter({ columns: { 2: { text: "nor" } } }))).toEqual([0, 2]);
    const ranged = filter({ columns: { 2: { text: "north" }, 3: { min: "5", max: "20" } } });
    expect(tableViewOrder(PRICES, TYPES, null, ranged)).toEqual([0]);
    // Blank and non-numeric cells fail a range.
    expect(tableViewOrder(PRICES, TYPES, null, filter({ columns: { 3: { min: "0" } } }))).toEqual([0, 1, 2]);
    // Only a max, inclusive.
    expect(tableViewOrder(PRICES, TYPES, null, filter({ columns: { 3: { max: "25" } } }))).toEqual([0, 2]);
    // A bound that is not a number is ignored, not a match-nothing.
    expect(tableViewOrder(PRICES, TYPES, null, filter({ columns: { 3: { min: "abc" } } }))).toEqual([0, 1, 2, 3]);
  });

  it("EX-9: a value that is not a number fails a range filter (n/a in a :number column)", () => {
    const rows = [["n/a"], ["40"], ["$1,200"]];
    expect(tableViewOrder(rows, ["number"], null, filter({ columns: { 0: { min: "10" } } }))).toEqual([1, 2]);
    expect(tableViewOrder(rows, ["number"], null, filter({ columns: { 0: { max: "100" } } }))).toEqual([1]);
  });

  it("EX-9: filter and sort together", () => {
    const f = filter({ columns: { 2: { text: "north" } } });
    expect(tableViewOrder(PRICES, TYPES, { col: 3, dir: "desc" }, f)).toEqual([2, 0]);
  });

  it("EX-10: clearing the sort and the filter restores every row in source order", () => {
    expect(isFiltering(filter({ search: "eu" }))).toBe(true);
    expect(isFiltering(filter({ columns: { 3: { min: "" } } }))).toBe(false);
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(tableViewOrder(PRICES, TYPES, null, NO_FILTER)).toEqual([0, 1, 2, 3]);
  });

  it("EX-14: a row of blank cells (one just added) always passes the filter", () => {
    const rows = [...PRICES, ["", "", "", "", ""]];
    expect(tableViewOrder(rows, TYPES, null, filter({ search: "eu" }))).toEqual([1, 4]);
  });
});

describe("EX-11: an edit in a sorted, filtered grid writes to the right source row", () => {
  it("maps the top shown row to its source row and changes only that line", () => {
    const csv = [
      "# price list",
      HEADER.join(","),
      ...PRICES.map((r) => r.join(",")),
    ].join("\n");
    const { header, rows } = parseTableBody(csv, true);
    const order = tableViewOrder(rows, columnTypes(header), { col: 3, dir: "desc" }, filter({ columns: { 2: { text: "north" } } }));
    // Top shown row is Feeder (25), source row 2.
    expect(rows[order[0]][1]).toBe("Feeder");
    const next = editCsvTable(csv, { op: "set-cell", row: order[0], col: 1, value: "Seed feeder" });
    const before = csv.split("\n");
    const after = next.split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.map((l, i) => (l === before[i] ? null : i)).filter((i) => i !== null);
    expect(changed).toEqual([4]); // comment line + header + rows 0,1 → line 4 is source row 2
    expect(after[4]).toBe("OWL-3,Seed feeder,north,25,");
  });
});
