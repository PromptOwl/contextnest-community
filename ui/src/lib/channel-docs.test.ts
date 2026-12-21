import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  channelNameOfDoc,
  isChannelDoc,
  withoutChannelDocs,
  withoutChannelsInCensus,
  withoutChannelsInGraph,
  withoutChannelsInOverview,
} from "./channel-docs";

const doc = (id: string, tags: string[] = [], over: Record<string, unknown> = {}) => ({ id, title: id, type: "document", status: "published", tags, ...over });
const ops = doc("nodes/channels/ops", ["#channel"], { updated_at: "2026-11-09T10:00:00.000Z" });
const retired = doc("nodes/channels/retired", ["#channel", "#archived"], { updated_at: "2026-09-01T10:00:00.000Z" });
const plan = doc("nodes/launch-plan", ["#gtm"]);

describe("channel nodes are kept out of the document surfaces (PO-1189)", () => {
  it("knows a channel by the server's rule: a direct child of nodes/channels/ carrying #channel", () => {
    expect(isChannelDoc(ops)).toBe(true);
    expect(isChannelDoc(doc("nodes/channels/ops", ["channel"]))).toBe(true);
    expect(isChannelDoc(doc("nodes/channels/ops", ["#Channel"]))).toBe(true);
    // A document someone filed under channels/ is still a document.
    expect(isChannelDoc(doc("nodes/channels/meeting-notes", ["#notes"]))).toBe(false);
    expect(isChannelDoc(doc("nodes/channels/ops/sub", ["#channel"]))).toBe(false);
    expect(isChannelDoc(doc("nodes/other/ops", ["#channel"]))).toBe(false);
    expect(isChannelDoc(doc("nodes/channels/Ops", ["#channel"]))).toBe(false);
    expect(isChannelDoc({ id: "nodes/channels/ops" })).toBe(false);
  });

  it("names the channel a node id would be", () => {
    expect(channelNameOfDoc("nodes/channels/ops")).toBe("ops");
    expect(channelNameOfDoc("nodes/launch-plan")).toBeNull();
    expect(channelNameOfDoc("nodes/channels/ops/sub")).toBeNull();
  });

  it("drops channel nodes from a listing and fixes its count", () => {
    expect(withoutChannelDocs({ count: 3, nodes: [ops, plan, retired] })).toEqual({ count: 1, nodes: [plan] });
    const same = { count: 1, nodes: [plan] };
    expect(withoutChannelDocs(same)).toBe(same);
  });

  it("takes channels out of the census: totals, the folder, tags, types, statuses, recent", () => {
    const census = {
      total: 5,
      folders: [
        { path: "channels", count: 2, total: 2 },
        { path: "decisions", count: 1, total: 1 },
      ],
      tags: { "#channel": 2, "#archived": 1, "#gtm": 1 },
      types: { document: 5 },
      statuses: { published: 5 },
      aiReady: 5,
      authors: ["owner@team.test"],
      editedLast7d: 4,
      recent: [
        { id: "nodes/channels/ops", title: "#ops", type: "document", updated_at: "2026-11-09T10:00:00.000Z" },
        { id: "nodes/launch-plan", title: "Launch Plan", type: "document", updated_at: "2026-11-08T10:00:00.000Z" },
      ],
    };
    const out = withoutChannelsInCensus(census, [ops, retired], Date.parse("2026-11-09T12:00:00.000Z"));
    expect(out.total).toBe(3);
    expect(out.folders).toEqual([{ path: "decisions", count: 1, total: 1 }]);
    expect(out.tags).toEqual({ "#gtm": 1 });
    expect(out.types).toEqual({ document: 3 });
    expect(out.statuses).toEqual({ published: 3 });
    expect(out.aiReady).toBe(3);
    // Only #ops was edited in the last seven days.
    expect(out.editedLast7d).toBe(3);
    expect(out.recent.map((r) => r.id)).toEqual(["nodes/launch-plan"]);
    expect(out.authors).toEqual(["owner@team.test"]);
  });

  it("keeps the channels folder when a real document lives in it, with the right count", () => {
    const census = {
      total: 3,
      folders: [{ path: "channels", count: 3, total: 3 }],
      tags: { "#channel": 2 },
      types: { document: 3 },
      statuses: { published: 3 },
      authors: [],
      editedLast7d: 0,
      recent: [],
    };
    expect(withoutChannelsInCensus(census, [ops, retired], 0).folders).toEqual([{ path: "channels", count: 1, total: 1 }]);
  });

  it("AC-C3-15 takes conversation nodes out of their folder too (a dm is not a document)", () => {
    const dm = doc("nodes/conversations/abc", ["#conversation", "#conversation:dm", "#private"]);
    const census = {
      total: 4,
      folders: [
        { path: "channels", count: 1, total: 1 },
        { path: "conversations", count: 2, total: 2 },
        { path: "decisions", count: 1, total: 1 },
      ],
      tags: { "#channel": 1, "#conversation": 2 },
      types: { document: 4 },
      statuses: { published: 4 },
      authors: [],
      editedLast7d: 0,
      recent: [],
    };
    const gdm = doc("nodes/conversations/def", ["#conversation", "#conversation:group"]);
    expect(isChannelDoc(dm)).toBe(true);
    expect(withoutChannelsInCensus(census, [ops, dm, gdm], 0).folders).toEqual([{ path: "decisions", count: 1, total: 1 }]);
  });

  it("leaves a census with no channels as it is", () => {
    const census = { total: 1, folders: [], tags: {}, types: { document: 1 }, statuses: { published: 1 }, authors: [], editedLast7d: 1, recent: [] };
    expect(withoutChannelsInCensus(census, [], 0)).toBe(census);
  });

  it("takes channels out of the overview and the graph", () => {
    const overview = { total: 3, types: { document: 3 }, tags: { "#channel": 2, "#archived": 1, "#gtm": 1 }, nodes: [ops, plan, retired] };
    expect(withoutChannelsInOverview(overview)).toEqual({ total: 1, types: { document: 1 }, tags: { "#gtm": 1 }, nodes: [plan] });
    const graph = {
      nodes: [doc("nodes/channels/ops", ["channel"]), doc("nodes/decisions/ship", ["decision"]), plan],
      links: [
        { source: "nodes/decisions/ship", target: "nodes/channels/ops" },
        { source: "nodes/decisions/ship", target: "nodes/launch-plan" },
      ],
      totalNodes: 3,
      truncated: false,
    };
    const g = withoutChannelsInGraph(graph);
    expect(g.nodes.map((n: { id: string }) => n.id)).toEqual(["nodes/decisions/ship", "nodes/launch-plan"]);
    expect(g.links).toEqual([{ source: "nodes/decisions/ship", target: "nodes/launch-plan" }]);
    expect(g.totalNodes).toBe(2);
  });

  it("W-2: an empty nest's graph has no #channel tag node once #general is taken out", () => {
    const general = doc("nodes/channels/general", ["channel"]);
    const graph = { nodes: [general, doc("nodes/a", ["channel", "gtm"])], links: [], tags: [{ name: "channel", count: 2 }, { name: "gtm", count: 1 }] };
    expect(withoutChannelsInGraph(graph).tags).toEqual([{ name: "channel", count: 1 }, { name: "gtm", count: 1 }]);
    expect(withoutChannelsInGraph({ nodes: [general], links: [], tags: [{ name: "channel", count: 1 }] }).tags).toEqual([]);
  });

  it("po-1881: Coverage lists no channel as an orphan and no #channel category", () => {
    const general = doc("nodes/channels/general", ["channel"]);
    const graph = {
      nodes: [plan],
      links: [],
      tags: [{ name: "gtm", count: 1 }],
      signals: { orphans: [general, plan], unstewardedTags: [{ name: "channel", count: 1 }, { name: "gtm", count: 1 }], bottlenecks: [] },
    };
    const g = withoutChannelsInGraph(graph);
    expect(g.signals.orphans.map((n: { id: string }) => n.id)).toEqual(["nodes/launch-plan"]);
    expect(g.signals.unstewardedTags).toEqual([{ name: "gtm", count: 1 }]);
    expect(g.nodes).toEqual([plan]);
  });

  it("W-2: Workflows lists the nest's documents through the one document filter", () => {
    const src = readFileSync(new URL("../components/WorkflowsView.tsx", import.meta.url), "utf8");
    expect(src).toContain("asDocumentListing(nestId, r)");
    expect(src.match(/listNodes\(/g)).toHaveLength(1);
  });
});
