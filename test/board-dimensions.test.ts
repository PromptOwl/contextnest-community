import { describe, it, expect } from "vitest";
import { columnKeysOf } from "../src/nests/board-items";
import {
  folderOf,
  occupiedFolders,
  folderColumnLabel,
  tagValueInNamespace,
  cardColumnKey,
  buildColumns,
  capitalizeColumnHeader,
  groupByColumn,
  migrateLayout,
  planMove,
  newCardPlacement,
  creatingCard,
  isCreatingCard,
  optimisticMove,
  resolveConfig,
  STATUS_ORDER,
  UNCATEGORIZED,
  type BoardNode,
  type BoardConfig,
  type BoardSettings,
} from "../ui/src/lib/board-dimensions";

const node = (over: Partial<BoardNode> & { id: string }): BoardNode => ({
  title: over.id,
  type: "document",
  tags: [],
  status: "draft",
  ...over,
});

describe("folderOf", () => {
  it("returns the parent path of a path-like id", () => {
    expect(folderOf("gtm/deals/foley")).toBe("gtm/deals");
    expect(folderOf("gtm/deals")).toBe("gtm");
  });
  it("returns '' for a root-level id", () => {
    expect(folderOf("foley")).toBe("");
  });
  it("strips the 'nodes/' storage prefix real ids carry", () => {
    // Server-generated ids always start with "nodes/". Without stripping it,
    // a root doc lands in a bogus "nodes" column and "(root)" is unreachable.
    expect(folderOf("nodes/foo")).toBe("");
    expect(folderOf("nodes/gtm/deals/bar")).toBe("gtm/deals");
  });
  it("leaves an explicit id that lacks the prefix alone", () => {
    // Imported vaults can supply their own id at creation.
    expect(folderOf("b006e456-15de/nodes/architecture/a")).toBe(
      "b006e456-15de/nodes/architecture",
    );
  });
});

describe("tagValueInNamespace", () => {
  it("extracts the value after 'ns:'", () => {
    expect(tagValueInNamespace(["x", "stage:review", "y"], "stage")).toBe(
      "review",
    );
  });
  it("returns null when no namespaced tag is present", () => {
    expect(tagValueInNamespace(["x", "y"], "stage")).toBeNull();
  });
  it("returns the FIRST matching namespaced tag deterministically", () => {
    expect(
      tagValueInNamespace(["stage:review", "stage:draft"], "stage"),
    ).toBe("review");
  });
});

describe("cardColumnKey", () => {
  it("folder dimension → the node's folder ('' for root)", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    expect(cardColumnKey(node({ id: "gtm/deals/foo" }), cfg)).toBe("gtm/deals");
    expect(cardColumnKey(node({ id: "root-doc" }), cfg)).toBe("");
  });
  it("status dimension → the node's status", () => {
    const cfg: BoardConfig = { dimension: "status" };
    expect(cardColumnKey(node({ id: "a", status: "approved" }), cfg)).toBe(
      "approved",
    );
  });
  it("tag dimension → the namespaced tag value, else UNCATEGORIZED", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "stage" };
    expect(
      cardColumnKey(node({ id: "a", tags: ["#stage:shipped"] }), cfg),
    ).toBe("shipped");
    expect(cardColumnKey(node({ id: "b", tags: ["#other"] }), cfg)).toBe(
      UNCATEGORIZED,
    );
  });
});

describe("capitalizeColumnHeader", () => {
  it("does not capitalize tag column headers — they must match the card's tag chip casing", () => {
    expect(capitalizeColumnHeader("tag")).toBe(false);
  });
  it("keeps capitalizing folder and status headers", () => {
    expect(capitalizeColumnHeader("folder")).toBe(true);
    expect(capitalizeColumnHeader("status")).toBe(true);
  });
});

describe("buildColumns", () => {
  it("adds empty folders as folder-board columns, like the sidebar tree (CU-wdqcq04wnz)", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    const docs = [node({ id: "nodes/gtm/deals/a" })];
    expect(buildColumns(docs, cfg, ["organizational-knowledge"]).map((c) => c.key)).toEqual([
      "gtm/deals",
      "organizational-knowledge",
    ]);
    // A hidden column stays hidden; a folder that holds cards isn't doubled.
    expect(
      buildColumns(docs, { ...cfg, hiddenColumns: ["organizational-knowledge"] }, ["organizational-knowledge"]).map((c) => c.key),
    ).toEqual(["gtm/deals"]);
    expect(buildColumns(docs, cfg, ["gtm/deals"]).map((c) => c.key)).toEqual(["gtm/deals"]);
  });
  it("ignores empty folders on any other dimension", () => {
    const cols = buildColumns([node({ id: "a", status: "draft" })], { dimension: "status" }, ["empty"]);
    expect(cols.map((c) => c.key)).toEqual(["draft"]);
  });
  it("returns distinct column keys present in the data", () => {
    const cfg: BoardConfig = { dimension: "status" };
    const cols = buildColumns(
      [
        node({ id: "a", status: "draft" }),
        node({ id: "b", status: "approved" }),
        node({ id: "c", status: "draft" }),
      ],
      cfg,
    );
    expect(cols.map((c) => c.key).sort()).toEqual(["approved", "draft"]);
  });
  it("honors an explicit columnOrder, appending unknown keys after", () => {
    const cfg: BoardConfig = {
      dimension: "status",
      columnOrder: ["draft", "in_review", "approved", "published"],
    };
    const cols = buildColumns(
      [
        node({ id: "a", status: "approved" }),
        node({ id: "b", status: "draft" }),
        node({ id: "c", status: "weird" }),
      ],
      cfg,
    );
    // ordered ones first (only those present or explicitly listed), unknown last
    expect(cols.map((c) => c.key)).toEqual([
      "draft",
      "in_review",
      "approved",
      "published",
      "weird",
    ]);
  });
  it("labels a folder column with its full path, named like the Documents tree (PO-1188)", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    const cols = buildColumns(
      [
        node({ id: "gtm/architecture/a" }),
        node({ id: "gtm/deal-room/b" }),
      ],
      cfg,
    );
    expect(cols.map((c) => c.label)).toEqual([
      "Gtm/Architecture",
      "Gtm/Deal Room",
    ]);
    expect(cols.map((c) => c.title)).toEqual([
      "gtm/architecture",
      "gtm/deal-room",
    ]);
  });
  it("shortens a long path from the front but keeps the full path as the title", () => {
    // The title/tooltip always carries the untouched full path; only the
    // visible label is shortened once the path is longer than fits.
    const cfg: BoardConfig = { dimension: "folder" };
    const cols = buildColumns(
      [
        node({ id: "b006e456-15de/nodes/architecture/a" }),
        node({ id: "b006e456-15de/nodes/gtm/deals/b" }),
      ],
      cfg,
    );
    expect(cols.map((c) => c.label)).toEqual([
      "…/Nodes/Architecture",
      "…/Nodes/Gtm/Deals",
    ]);
    expect(cols.map((c) => c.title)).toEqual([
      "b006e456-15de/nodes/architecture",
      "b006e456-15de/nodes/gtm/deals",
    ]);
  });
  it("shows a folder column added to columnOrder before any card is in it", () => {
    // What the board's "new folder" action leans on: a nest whose documents
    // all sit in Root needs somewhere to drag them, and the folder itself is
    // written by the first move.
    const cols = buildColumns(
      [node({ id: "nodes/a" }), node({ id: "nodes/b" })],
      { dimension: "folder", columnOrder: ["gtm"] },
    );
    expect(cols.map((c) => c.key)).toEqual(["gtm", ""]);
    expect(cols[0]!.label).toBe("Gtm");
  });

  it("keeps nested folders with the same leaf name distinct", () => {
    // The report's own example: "a/notes" and "b/notes" must not both
    // collapse to an ambiguous "notes" column.
    const cfg: BoardConfig = { dimension: "folder" };
    const cols = buildColumns(
      [node({ id: "a/notes/x" }), node({ id: "b/notes/y" })],
      cfg,
    );
    expect(cols.map((c) => c.label).sort()).toEqual(["A/Notes", "B/Notes"]);
  });
  it("labels a doc at the vault root '(root)'", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    const cols = buildColumns(
      [node({ id: "loose-doc" }), node({ id: "gtm/deals/b" })],
      cfg,
    );
    expect(cols.map((c) => c.label)).toEqual(["(root)", "Gtm/Deals"]);
  });
  it("shows the folder's full path even when it is the only column", () => {
    // A leaf-only label ("folder") loses the nesting entirely and can't be
    // told apart from another folder with the same name elsewhere in the
    // vault — the label always carries the full path instead.
    const cfg: BoardConfig = { dimension: "folder" };
    const cols = buildColumns([node({ id: "no/such/folder/a" })], cfg);
    expect(cols.map((c) => c.label)).toEqual(["No/Such/Folder"]);
    expect(cols.map((c) => c.title)).toEqual(["no/such/folder"]);
  });
  it("shortens a deeply nested folder's column label but keeps its full path as the title", () => {
    // Many subfolders deep: the label must not read like the full path got
    // silently truncated by CSS down to just its leftmost segments — the
    // leaf ("folder") has to stay visible. The tooltip (`title`) still
    // carries the untouched full path.
    const cfg: BoardConfig = { dimension: "folder" };
    const deep = "no/such/very/deeply/nested/folder";
    const cols = buildColumns([node({ id: `${deep}/a` })], cfg);
    expect(cols[0]!.label).toBe("…/Very/Deeply/Nested/Folder");
    expect(cols[0]!.title).toBe(deep);
  });
});

describe("folderColumnLabel", () => {
  it("leaves a short path alone", () => {
    expect(folderColumnLabel("gtm/deals")).toBe("gtm/deals");
  });
  it("drops leading segments once the path exceeds maxChars, keeping the leaf", () => {
    expect(folderColumnLabel("no/such/very/deeply/nested/folder")).toBe(
      "…/very/deeply/nested/folder",
    );
  });
  it("keeps the leaf even when it alone still exceeds maxChars", () => {
    const leaf = "a-very-long-single-folder-name-indeed";
    expect(folderColumnLabel(`root/${leaf}`)).toBe(`…/${leaf}`);
  });
  it("respects a custom maxChars", () => {
    expect(folderColumnLabel("a/b/c/d/e", 3)).toBe("…/e");
    expect(folderColumnLabel("a/b/c/d/e", 100)).toBe("a/b/c/d/e");
  });
});

describe("status columns", () => {
  it("orders the real lifecycle states and labels them readably", () => {
    const cfg: BoardConfig = { dimension: "status", columnOrder: STATUS_ORDER };
    const cols = buildColumns(
      [
        node({ id: "a", status: "published" }),
        node({ id: "b", status: "pending_review" }),
      ],
      cfg,
    );
    expect(cols.map((c) => c.key)).toEqual([
      "draft",
      "pending_review",
      "approved",
      "published",
      "rejected",
      "external_edit_pending",
    ]);
    expect(cols.map((c) => c.label)).toEqual([
      "Draft",
      "In review",
      "Approved",
      "Published",
      "Rejected",
      "External Edit",
    ]);
  });
  it("spaces out a status heading it has no label for", () => {
    const cfg: BoardConfig = { dimension: "status" };
    const cols = buildColumns([node({ id: "a", status: "awaiting_sync" })], cfg);
    expect(cols.map((c) => c.label)).toEqual(["awaiting sync"]);
  });
  it("carries no status the server cannot produce", () => {
    // These three were columns that could never fill; pending_review and
    // rejected were real states missing from the order.
    for (const invented of ["in_review", "superseded", "deprecated"]) {
      expect(STATUS_ORDER).not.toContain(invented);
    }
    expect(STATUS_ORDER).toContain("pending_review");
    expect(STATUS_ORDER).toContain("rejected");
  });
});

describe("tag dimension grouping", () => {
  it("groups by every tag when no namespace is given", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "" };
    const { columns, byColumn } = groupByColumn(
      [
        node({ id: "a", tags: ["#blog", "#marketing"] }),
        node({ id: "b", tags: ["#blog"] }),
        node({ id: "c", tags: [] }),
      ],
      cfg,
    );
    expect(columns.map((c) => c.key)).toEqual([
      "blog",
      "marketing",
      UNCATEGORIZED,
    ]);
    // A multi-tagged doc appears under each of its tags.
    expect(byColumn["blog"].map((n) => n.id)).toEqual(["a", "b"]);
    expect(byColumn["marketing"].map((n) => n.id)).toEqual(["a"]);
    expect(byColumn[UNCATEGORIZED].map((n) => n.id)).toEqual(["c"]);
  });
  it("treats a typed 'ns:value' as just the namespace", () => {
    // The field wants a namespace; typing a whole tag is the obvious slip and
    // used to match nothing at all (it searched for "status:draft:").
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "status:draft" };
    const { byColumn } = groupByColumn(
      [node({ id: "a", tags: ["#status:draft"] })],
      cfg,
    );
    expect(byColumn["draft"].map((n) => n.id)).toEqual(["a"]);
  });
  it("keeps flat tags out of a namespaced grouping", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "stage" };
    const { byColumn } = groupByColumn(
      [node({ id: "a", tags: ["#blog", "#sales"] })],
      cfg,
    );
    expect(byColumn[UNCATEGORIZED].map((n) => n.id)).toEqual(["a"]);
  });
});

describe("groupByColumn", () => {
  it("buckets every node under exactly one column, incl. UNCATEGORIZED", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "stage" };
    const nodes = [
      node({ id: "a", tags: ["#stage:draft"] }),
      node({ id: "b", tags: ["#stage:draft"] }),
      node({ id: "c", tags: ["#nope"] }),
    ];
    const { columns, byColumn } = groupByColumn(nodes, cfg);
    const total = columns.reduce(
      (n, col) => n + (byColumn[col.key]?.length ?? 0),
      0,
    );
    expect(total).toBe(3);
    expect(byColumn["draft"].map((n) => n.id)).toEqual(["a", "b"]);
    expect(byColumn[UNCATEGORIZED].map((n) => n.id)).toEqual(["c"]);
  });

  it("keeps a column whose cards a filter removed (PO-1259)", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    const task = node({ id: "nodes/a/t", type: "task" });
    const all = [task, node({ id: "nodes/b/doc" })];
    const { columns, byColumn } = groupByColumn([task], cfg, [], all);
    expect(columns.map((c) => c.key)).toEqual(["a", "b"]);
    expect(byColumn["b"]).toEqual([]);
    expect(byColumn["a"].map((n) => n.id)).toEqual(["nodes/a/t"]);
  });
});

describe("planMove", () => {
  it("folder → move-folder to the target folder", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    expect(planMove(node({ id: "gtm/foo" }), "sales", cfg)).toEqual({
      kind: "move-folder",
      folder: "sales",
    });
  });

  it("tag → retag: drops the source column's tag, adds the target's", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "stage" };
    const plan = planMove(
      node({ id: "a", tags: ["#keep", "#stage:draft"] }),
      "review",
      cfg,
      "draft",
    );
    expect(plan).toEqual({ kind: "retag", tags: ["#keep", "#stage:review"] });
  });

  it("status → unsupported (governance goes through the review workflow)", () => {
    const cfg: BoardConfig = { dimension: "status" };
    const plan = planMove(node({ id: "a" }), "approved", cfg);
    expect(plan.kind).toBe("unsupported");
  });

  it("no-op move (same column) → unsupported to avoid a needless write", () => {
    const cfg: BoardConfig = { dimension: "folder" };
    const plan = planMove(node({ id: "gtm/foo" }), "gtm", cfg);
    expect(plan.kind).toBe("unsupported");
  });
});

describe("hidden columns (curated tag columns)", () => {
  const cfg = (over: Partial<BoardConfig> = {}): BoardConfig => ({
    dimension: "tag",
    tagNamespace: "",
    ...over,
  });
  const nodes = [
    node({ id: "a", tags: ["#draft"] }),
    node({ id: "b", tags: ["#review"] }),
    node({ id: "c", tags: ["#draft", "#review"] }),
  ];

  it("omits a hidden column from the board", () => {
    const cols = buildColumns(nodes, cfg({ hiddenColumns: ["review"] }));
    expect(cols.map((c) => c.key)).toContain("draft");
    expect(cols.map((c) => c.key)).not.toContain("review");
  });

  it("routes a card whose only column is hidden to Uncategorized, but keeps a card that still has a shown column", () => {
    const { byColumn } = groupByColumn(nodes, cfg({ hiddenColumns: ["review"] }));
    expect(byColumn[UNCATEGORIZED].map((n) => n.id)).toEqual(["b"]);
    expect(byColumn["draft"].map((n) => n.id)).toEqual(["a", "c"]);
  });

  it("shows an added, empty column via columnOrder (add a tag with no cards yet)", () => {
    const cols = buildColumns(
      nodes,
      cfg({ columnOrder: ["draft", "shipped", "review"] }),
    );
    expect(cols.map((c) => c.key)).toEqual(["draft", "shipped", "review"]);
  });

  it("drops a hidden key from columnOrder; its orphaned cards go to Uncategorized", () => {
    const cols = buildColumns(
      nodes,
      cfg({ columnOrder: ["draft", "review"], hiddenColumns: ["review"] }),
    );
    // review column gone; doc `b` (only tagged review) surfaces in Uncategorized.
    expect(cols.map((c) => c.key)).toEqual(["draft", UNCATEGORIZED]);
  });
});

describe("explicit tag columns (user-curated board)", () => {
  const nodes = [
    node({ id: "a", tags: ["#todo"] }),
    node({ id: "b", tags: ["#doing"] }),
    node({ id: "c", tags: ["#todo", "#someday"] }),
  ];
  const cfg = (over: Partial<BoardConfig> = {}): BoardConfig => ({
    dimension: "tag",
    tagNamespace: "",
    explicitColumns: true,
    ...over,
  });

  it("starts empty: no columns until the user adds some", () => {
    expect(buildColumns(nodes, cfg({ columnOrder: [] }))).toEqual([]);
  });

  it("shows ONLY the added columns, in order — unlisted tags never appear", () => {
    const cols = buildColumns(nodes, cfg({ columnOrder: ["doing", "todo"] }));
    expect(cols.map((c) => c.key)).toEqual(["doing", "todo"]);
    // "someday" is a real tag on c but was never promoted to a column.
    expect(cols.map((c) => c.key)).not.toContain("someday");
  });

  it("has no Uncategorized catch-all; unmatched cards simply don't appear", () => {
    const { columns, byColumn } = groupByColumn(
      nodes,
      cfg({ columnOrder: ["doing"] }),
    );
    expect(columns.map((c) => c.key)).toEqual(["doing"]);
    expect(byColumn[UNCATEGORIZED]).toBeUndefined();
    expect(byColumn["doing"].map((n) => n.id)).toEqual(["b"]);
  });

  it("still honors hidden columns", () => {
    const cols = buildColumns(
      nodes,
      cfg({ columnOrder: ["todo", "doing"], hiddenColumns: ["doing"] }),
    );
    expect(cols.map((c) => c.key)).toEqual(["todo"]);
  });
});

describe("planMove — tag retag", () => {
  it("flat tags: swaps the source tag for the target tag", () => {
    const cfg: BoardConfig = {
      dimension: "tag",
      tagNamespace: "",
      explicitColumns: true,
    };
    const plan = planMove(
      node({ id: "a", tags: ["#todo", "#keep"] }),
      "doing",
      cfg,
      "todo",
    );
    expect(plan).toEqual({ kind: "retag", tags: ["#keep", "#doing"] });
  });

  it("no source column (dropped from outside): just adds the target tag", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "" };
    const plan = planMove(node({ id: "a", tags: ["#keep"] }), "doing", cfg);
    expect(plan).toEqual({ kind: "retag", tags: ["#keep", "#doing"] });
  });

  it("same source and target column → no-op", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "" };
    expect(
      planMove(node({ id: "a", tags: ["#doing"] }), "doing", cfg, "doing").kind,
    ).toBe("unsupported");
  });

  it("target tag already present and nothing to remove → no-op", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "" };
    expect(
      planMove(node({ id: "a", tags: ["#doing"] }), "doing", cfg).kind,
    ).toBe("unsupported");
  });

  it("a hand-typed column round-trips: the written tag lands back in it", () => {
    // Column keys are the bare value ("doing") but the server stores "#doing".
    // Plan the drop, feed the resulting tags back through the grouping: the card
    // must reappear under the column it was dropped on. Nothing else in this
    // file catches a mismatch between the key we write and the key we read.
    const cfg = resolveConfig({
      dimension: "tag",
      tagNamespace: "",
      layouts: { "tag:": { columnOrder: ["todo", "doing"] } },
    });
    const card = node({ id: "a", tags: ["#todo"] });
    const plan = planMove(card, "doing", cfg, "todo");
    expect(plan).toEqual({ kind: "retag", tags: ["#doing"] });
    const { byColumn } = groupByColumn(
      [{ ...card, tags: (plan as { tags: string[] }).tags }],
      cfg,
    );
    expect(byColumn["doing"].map((n) => n.id)).toEqual(["a"]);
    expect(byColumn["todo"]).toEqual([]);
  });

  it("dropping onto Uncategorized is unsupported", () => {
    const cfg: BoardConfig = { dimension: "tag", tagNamespace: "" };
    expect(
      planMove(node({ id: "a", tags: ["#x"] }), UNCATEGORIZED, cfg, "x").kind,
    ).toBe("unsupported");
  });
});

describe("resolveConfig", () => {
  const settings = (over: Partial<BoardSettings> = {}): BoardSettings => ({
    dimension: "folder",
    tagNamespace: "",
    layouts: {
      status: { columnOrder: ["approved", "draft"] },
      folder: { columnOrder: ["gtm"] },
      "tag:stage": { columnOrder: ["ship"], hiddenColumns: ["old"] },
    },
    ...over,
  });

  it("uses only the active dimension's layout", () => {
    // The bug: a status reorder leaked onto the folder board, which then
    // rendered phantom "Draft"/"Approved" columns.
    expect(resolveConfig(settings()).columnOrder).toEqual(["gtm"]);
    expect(resolveConfig(settings({ dimension: "status" })).columnOrder).toEqual(
      ["approved", "draft"],
    );
  });

  it("keys tag layouts by namespace", () => {
    const s = settings({ dimension: "tag", tagNamespace: "stage" });
    expect(resolveConfig(s).columnOrder).toEqual(["ship"]);
    expect(resolveConfig(s).hiddenColumns).toEqual(["old"]);
    // A different namespace is a different column vocabulary — no layout yet.
    const other = settings({ dimension: "tag", tagNamespace: "team" });
    expect(resolveConfig(other).columnOrder).toBeUndefined();
    expect(resolveConfig(other).hiddenColumns).toBeUndefined();
  });

  it("falls back to the lifecycle order for an un-reordered status board", () => {
    expect(
      resolveConfig({ dimension: "status", layouts: {} }).columnOrder,
    ).toEqual(STATUS_ORDER);
  });

  it("a fresh tag board (no saved columnOrder) is NOT explicit — every present tag auto-shows, same as folder/status", () => {
    expect(
      resolveConfig({ dimension: "tag", tagNamespace: "", layouts: {} })
        .explicitColumns,
    ).toBe(false);
    expect(
      resolveConfig({ dimension: "folder", layouts: {} }).explicitColumns,
    ).toBeFalsy();
    expect(
      resolveConfig({ dimension: "status", layouts: {} }).explicitColumns,
    ).toBeFalsy();
  });

  it("becomes explicit the moment the tag board has a saved columnOrder (curated)", () => {
    const s = settings({ dimension: "tag", tagNamespace: "stage" });
    expect(resolveConfig(s).explicitColumns).toBe(true);
    // Even an empty saved order (user removed their only column) counts as
    // curated — it must stay explicit, not fall back to auto-populating.
    const emptied = settings({
      dimension: "tag",
      tagNamespace: "stage",
      layouts: { "tag:stage": { columnOrder: [] } },
    });
    expect(resolveConfig(emptied).explicitColumns).toBe(true);
  });
});

describe("tag board auto-populates until curated", () => {
  const nodes = [
    node({ id: "a", tags: ["#compliance"] }),
    node({ id: "b", tags: ["#microsoft", "#spec-review"] }),
    node({ id: "c", tags: [] }),
  ];

  it("a fresh tag board shows every present tag, plus Uncategorized for untagged docs", () => {
    const config = resolveConfig({
      dimension: "tag",
      tagNamespace: "",
      layouts: {},
    });
    const cols = buildColumns(nodes, config).map((c) => c.key);
    expect(new Set(cols)).toEqual(
      new Set(["compliance", "microsoft", "spec-review", UNCATEGORIZED]),
    );
  });

  it("once curated, only the saved columns show — matches the pre-existing explicit-board behavior", () => {
    const config = resolveConfig({
      dimension: "tag",
      tagNamespace: "",
      layouts: { "tag:": { columnOrder: ["compliance"] } },
    });
    expect(buildColumns(nodes, config).map((c) => c.key)).toEqual([
      "compliance",
    ]);
  });

  it("adding a column from an auto-populated board keeps every already-visible tag (mirrors MaturityBoard.addColumn, which seeds columnOrder from the currently-shown keys)", () => {
    const auto = resolveConfig({
      dimension: "tag",
      tagNamespace: "",
      layouts: {},
    });
    const autoKeys = buildColumns(nodes, auto)
      .map((c) => c.key)
      .filter((k) => k !== UNCATEGORIZED);
    const curated = resolveConfig({
      dimension: "tag",
      tagNamespace: "",
      layouts: { "tag:": { columnOrder: [...autoKeys, "new-tag"] } },
    });
    expect(buildColumns(nodes, curated).map((c) => c.key)).toEqual([
      ...autoKeys,
      "new-tag",
    ]);
  });
});

describe("migrateLayout — layouts saved before tag keys dropped the \"#\"", () => {
  it("strips the prefix from a tag layout so its columns match cards again", () => {
    const migrated = migrateLayout("tag:", {
      columnOrder: ["#GDPR", "#HIPAA"],
      hiddenColumns: ["#SOC2"],
    });
    expect(migrated).toEqual({
      columnOrder: ["GDPR", "HIPAA"],
      hiddenColumns: ["SOC2"],
    });
    // The whole point: cards land in those columns instead of a board of zeros.
    const { byColumn } = groupByColumn(
      [node({ id: "a", tags: ["#GDPR"] })],
      resolveConfig({
        dimension: "tag",
        tagNamespace: "",
        layouts: { "tag:": migrated },
      }),
    );
    expect(byColumn["GDPR"].map((n) => n.id)).toEqual(["a"]);
  });

  it("collapses keys that differ only by the prefix", () => {
    expect(
      migrateLayout("tag:", { columnOrder: ["#todo", "todo"] }).columnOrder,
    ).toEqual(["todo"]);
  });

  it("leaves folder and status layouts alone", () => {
    const l = { columnOrder: ["gtm/deals"], hiddenColumns: ["draft"] };
    expect(migrateLayout("folder", l)).toBe(l);
    expect(migrateLayout("status", l)).toBe(l);
  });
});

describe("optimisticMove", () => {
  it("a folder move re-homes the card under the target folder", () => {
    const n = node({ id: "nodes/projects/backlog/fix-login" });
    expect(optimisticMove(n, { kind: "move-folder", folder: "projects/in-review" }).id).toBe(
      "nodes/projects/in-review/fix-login",
    );
    expect(optimisticMove(n, { kind: "move-folder", folder: UNCATEGORIZED }).id).toBe("nodes/fix-login");
  });

  it("a retag replaces the tag set; a field move sets or clears the field", () => {
    const n = node({ id: "t", tags: ["#todo"], assignee: "ada@acme.dev" });
    expect(optimisticMove(n, { kind: "retag", tags: ["#done"] }).tags).toEqual(["#done"]);
    expect(optimisticMove(n, { kind: "set-fields", fields: { priority: "high" } }).priority).toBe("high");
    expect("assignee" in optimisticMove(n, { kind: "set-fields", fields: { assignee: null } })).toBe(false);
  });

  it("merges custom fields from the plan and a lane change, null removing a key", () => {
    const n = node({ id: "t", fields: { stage: "a", size: "s" } });
    const out = optimisticMove(n, { kind: "set-custom", fields: { stage: "b" } }, { fields: { size: null }, assignee: "bob@acme.dev" });
    expect(out.fields).toEqual({ stage: "b" });
    expect(out.assignee).toBe("bob@acme.dev");
    expect(n.fields).toEqual({ stage: "a", size: "s" }); // input untouched
  });
});

describe("po-1520: the card shown while a task is created", () => {
  it("sits where the request puts it and is recognised as not created yet", () => {
    const card = creatingCard({ title: "Fix login", type: "task", folder: "gtm/deals", tags: ["#stage:backlog"], assignee: "ada@acme.dev" });
    expect(card).toMatchObject({ title: "Fix login", type: "task", tags: ["#stage:backlog"], assignee: "ada@acme.dev" });
    expect(folderOf(card.id)).toBe("gtm/deals");
    expect(isCreatingCard(card.id)).toBe(true);
    expect(isCreatingCard("nodes/gtm/deals/fix-login")).toBe(false);
  });
  it("two at once keep separate ids", () => {
    expect(creatingCard({ title: "A" }).id).not.toBe(creatingCard({ title: "A" }).id);
  });
});

describe("po-1227: ticket numbers are not tag columns", () => {
  const n = node({ id: "nodes/a", tags: ["#ticket:qa-1", "#backlog"] });
  const only = node({ id: "nodes/b", tags: ["#ticket:qa-2"] });
  it("groups by the other tags; a card with only a number is uncategorized", () => {
    const config: BoardConfig = { dimension: "tag" };
    expect(buildColumns([n, only], config).map((c) => c.key)).toEqual(["backlog", UNCATEGORIZED]);
  });
  it("drops ticket columns a saved board still lists, and patterns do not add them", () => {
    const config: BoardConfig = { dimension: "tag", explicitColumns: true, columnOrder: ["ticket:qa-1", "backlog", "*"] };
    expect(buildColumns([n, only], config).map((c) => c.key)).toEqual(["backlog"]);
  });
  it("the server's board items agree", () => {
    const keys = (x: BoardNode) => columnKeysOf(x as any, { dimension: "tag" } as any);
    expect([keys(n), keys(only)]).toEqual([["backlog"], [UNCATEGORIZED]]);
  });
  it("a retag keeps the ticket number", () => {
    expect(planMove(only, "backlog", { dimension: "tag" }, UNCATEGORIZED)).toEqual({ kind: "retag", tags: ["#ticket:qa-2", "#backlog"] });
  });
});

describe("po-1220: Created by columns", () => {
  const config: BoardConfig = { dimension: "creator" };
  const a = node({ id: "nodes/a", author: "Ada@acme.dev" });
  const b = node({ id: "nodes/b" });
  it("groups by the creator, on the board and in the server's board items", () => {
    expect(buildColumns([a, b], config).map((c) => [c.key, c.label])).toEqual([
      ["ada@acme.dev", "ada@acme.dev"],
      [UNCATEGORIZED, "Unknown"],
    ]);
    expect(columnKeysOf(a as any, config as any)).toEqual(["ada@acme.dev"]);
  });
  it("a card cannot move to another creator, and a task cannot be added to one", () => {
    expect(planMove(a, "bob@acme.dev", config, "ada@acme.dev").kind).toBe("unsupported");
    expect(newCardPlacement("ada@acme.dev", config)).toBeNull();
  });
});

describe("occupiedFolders (po-1690)", () => {
  it("counts a folder whose documents a filter hides as occupied", () => {
    const occ = occupiedFolders([{ id: "nodes/readme" }, { id: "nodes/gtm/deal" }], []);
    expect(occ.has("")).toBe(true); // (Root)
    expect(occ.has("gtm")).toBe(true);
  });

  it("takes census folders with documents, not empty ones", () => {
    const occ = occupiedFolders([], [{ path: "ops", total: 3 }, { path: "new", total: 0 }]);
    expect(occ.has("ops")).toBe(true);
    expect(occ.has("new")).toBe(false);
  });
});
