import { describe, expect, it } from "vitest";
import { crumbFolders, outsideEditsByNest, reviewQueueTotal, splitDrafts, upToDateReviews } from "./review-queues";
import { latestSendBack, reviewActivity } from "./review-activity";

const draft = (id: string, status: "draft" | "rejected") => ({ node_id: id, status }) as any;
const item = (id: string, over = {}) => ({ type: "review", node_id: id, ...over }) as any;

describe("review queues", () => {
  it("puts sent-back drafts in their own queue", () => {
    const s = splitDrafts([draft("a", "draft"), draft("b", "rejected")]);
    expect(s.drafts.map((d) => d.node_id)).toEqual(["a"]);
    expect(s.sentBack.map((d) => d.node_id)).toEqual(["b"]);
  });
  it("leaves stale reviews and requests out of select-all", () => {
    const rows = [item("a", { up_to_date: true }), item("b", { up_to_date: false }), item("c"), item("d", { type: "deletion" })];
    expect(upToDateReviews(rows).map((w) => w.node_id)).toEqual(["a", "c"]);
  });
  it("shows the folders of a document", () => {
    expect(crumbFolders("nodes/ontology/core/service-line")).toEqual(["ontology", "core"]);
    expect(crumbFolders("nodes/x")).toEqual([]);
  });
});

describe("review activity", () => {
  it("is newest first and names each decision", () => {
    const ev = reviewActivity(
      [
        { version: 1, editedBy: "a@x", resolvedBy: "r@x", resolutionStatus: "approved" },
        { version: 2, editedBy: "a@x", resolvedBy: "r@x", resolutionStatus: "rejected", resolutionKind: "changes", resolutionNote: "why" },
        { version: 3, editedBy: "a@x" },
      ],
      { by: "a@x", at: "2026-01-01", note: "n" },
    );
    expect(ev.map((e) => e.text)).toEqual([
      "submitted for review", "saved v3", "requested changes on v2", "saved v2", "published v1", "started this document",
    ]);
  });
});

describe("review queue total", () => {
  it("uses the server's total across pages, not the page's own rows", () => {
    // 120 waiting on me + 3 open mentions; my own 40 submissions don't count.
    expect(reviewQueueTotal(123, 160, 3)).toBe(120);
  });
  it("falls back to the page total from an older server", () => {
    expect(reviewQueueTotal(undefined, 7, 0)).toBe(7);
  });
});

describe("latest send-back", () => {
  it("keeps the reason after the author saves a newer version", () => {
    const v = latestSendBack([
      { version: 1, resolutionStatus: "approved", resolutionNote: "ok" },
      { version: 2, resolutionStatus: "rejected", resolutionNote: "old reason" },
      { version: 3, resolutionStatus: "rejected", resolutionNote: "fix the title" },
      { version: 4, editedBy: "a@x" },
    ]);
    expect(v?.resolutionNote).toBe("fix the title");
  });
  it("is null when nothing was sent back", () => {
    expect(latestSendBack([{ version: 1, resolutionStatus: "approved", resolutionNote: "ok" }])).toBeNull();
  });
});

describe("outside edits under My Work's Needs your decision", () => {
  const d = (kind: string, nest: string) => ({ kind, nest_id: nest, nest_name: nest === "n1" ? "Fernhill" : "Juniper" }) as any;

  it("counts only edits made outside the app, per nest, in the order their nests first appear", () => {
    const rows = outsideEditsByNest([d("review", "n1"), d("external_edit", "n2"), d("external_edit", "n1"), d("external_edit", "n2"), d("access", "n1")]);
    expect(rows).toEqual([
      { nest_id: "n2", nest_name: "Juniper", count: 2 },
      { nest_id: "n1", nest_name: "Fernhill", count: 1 },
    ]);
  });

  it("follows My Work's nest filter, and says nothing when nothing came", () => {
    expect(outsideEditsByNest([d("external_edit", "n1"), d("external_edit", "n2")], (id) => id === "n1")).toEqual([
      { nest_id: "n1", nest_name: "Fernhill", count: 1 },
    ]);
    expect(outsideEditsByNest(undefined)).toEqual([]);
  });
});
