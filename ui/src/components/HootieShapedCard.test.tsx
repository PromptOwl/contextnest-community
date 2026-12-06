/**
 * "What shaped this answer" (PO-1657): one quiet line, closed until clicked;
 * open, the layers with versions, the skill, sources with status and approver,
 * what Hootie did in plain words, and the permission line.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ShapedCardView } from "./HootieCard";
import type { ShapedCard } from "@/lib/api";

const card: ShapedCard = {
  kind: "shaped",
  layers: [
    { layer: "organization", title: "Organization", version: 3, nest_id: "sys", node_id: "nodes/instructions/organization", opens: "settings" },
    { layer: "nest", title: "House style", version: 2, nest_id: "n1", node_id: "nodes/house-style", opens: "node" },
    { layer: "person", title: "Yours", version: 1, nest_id: "sys", node_id: "nodes/instructions/people/u1", opens: "account" },
  ],
  skills: [{ nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/refund-how-to", title: "Refund how-to", version: 4 }],
  sources: [
    { nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/refund-policy", title: "Refund policy", version: 5, status: "published", approved_by: "Priya Raman" },
    { nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/notes", title: "Notes", version: 2, status: "draft", approved_by: null },
  ],
  tools: ["Searched the nest", "Followed a skill"],
  note: "Answered only from what you can read.",
};
const noop = () => {};

describe("what shaped this answer", () => {
  it("EX-21: one quiet line, closed", () => {
    const html = renderToStaticMarkup(<ShapedCardView card={card} onOpenNode={noop} onOpenPage={noop} />);
    expect(html).toContain("What shaped this answer");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Refund policy");
  });
  it("EX-22 … EX-26: open, every part, with versions, status and approver", () => {
    const html = renderToStaticMarkup(<ShapedCardView card={card} onOpenNode={noop} onOpenPage={noop} defaultOpen />);
    for (const s of ["Organization", "v3", "House style", "Yours", "Refund how-to", "Fernhill · v4", "Published v5", "approved by Priya Raman", "Draft v2", "Searched the nest · Followed a skill", "Answered only from what you can read."]) {
      expect(html).toContain(s);
    }
    expect(html).not.toMatch(/nodes\/|use_skill|search_nest/);
  });
});
