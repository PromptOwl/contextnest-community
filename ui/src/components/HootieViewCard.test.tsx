/**
 * A nest's view inline in a Hootie answer (PO-1647): the server's hosted view
 * page in a frame, with the view's name, its nest and Open.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewCardView } from "./HootieCard";

const card = { kind: "view" as const, nest_id: "n-jun", nest_name: "Juniper rollout", node_id: "nodes/renewal-board", title: "Renewal board", app: false };

describe("the view card", () => {
  it("frames the hosted view page, named with its nest, with Open", () => {
    const html = renderToStaticMarkup(<ViewCardView card={card} onOpen={() => {}} />);
    expect(html).toContain("Renewal board");
    expect(html).toContain("· Juniper rollout");
    expect(html).toMatch(/<iframe[^>]+src="[^"]*\/nests\/n-jun\/nodes\/nodes\/renewal-board\/view\/hosted"/);
    expect(html).toContain('data-testid="hootie-card-view-open"');
  });
  it("app: only the view's app", () => {
    const html = renderToStaticMarkup(<ViewCardView card={{ ...card, app: true }} onOpen={() => {}} />);
    expect(html).toMatch(/view\/hosted\?mode=app"/);
  });
});
