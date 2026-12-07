/**
 * PO-1634 (One nest shape story 5): tiles for what you open, rows for
 * documents. Static render, like HomeRail.test.tsx.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppTile, PinnedDocList } from "./DocPins";

describe("AppTile (EX-26, EX-27)", () => {
  it("a board tile links to the nest's Board and shows the nest name under the title", () => {
    const html = renderToStaticMarkup(<AppTile nestId="n1" nodeId="board:b-1" kind="board" title="Pipeline board" subtitle="Fernhill" />);
    expect(html).toContain('href="/nest/n1/board?board=b-1"');
    expect(html).toContain("Pipeline board");
    expect(html).toContain("Fernhill");
    expect(html).toContain("Open Pipeline board");
  });
  it("a table tile opens the table, not the app mode", () => {
    const html = renderToStaticMarkup(<AppTile nestId="n1" nodeId="nodes/renewals" kind="table" title="Renewals" subtitle="Table" />);
    expect(html).toContain('href="/nest/n1?doc=nodes%2Frenewals"');
    expect(html).not.toContain("app=1");
  });
});

describe("PinnedDocList (EX-28)", () => {
  it("documents are list rows with a pin mark, not tiles", () => {
    const html = renderToStaticMarkup(
      <PinnedDocList
        rows={[
          { key: "a", title: "Strategic Priorities", onOpen: () => {} },
          { key: "b", title: "ICP", sub: "Fernhill", onOpen: () => {} },
        ]}
      />,
    );
    expect(html).toContain("<ul");
    expect(html.match(/<li/g)?.length).toBe(2);
    expect(html).toContain("Strategic Priorities");
    expect(html).toContain("Fernhill");
    expect(html).not.toContain("app-tile-");
  });
  it("EX-29: nothing to show draws nothing: no heading, no placeholder", () => {
    expect(renderToStaticMarkup(<PinnedDocList rows={[]} />)).toBe("");
  });
});

// Red-team fix (2026-12-07): Unpin showed only on hover, so a finger never
// saw it. It stays hidden until hover or focus where there is a pointer that
// hovers, and is always shown where there is none (the product's own rule
// for row actions, as on NestPinButton).
describe("Unpin is reachable by touch and by keyboard", () => {
  const shown = (html: string) => {
    const button = html.match(/<button[^>]*aria-label="Unpin[^"]*"[^>]*>/)?.[0] ?? "";
    return { button, touch: button.includes("[@media(hover:none)]:opacity-100"), focus: button.includes("focus-visible:opacity-100"), hover: button.includes("group-hover:opacity-100") };
  };
  it("a tile's Unpin", () => {
    const s = shown(renderToStaticMarkup(<AppTile nestId="n1" nodeId="nodes/renewals" kind="table" title="Renewals" onUnpin={() => {}} />));
    expect(s.button).not.toBe("");
    expect(s).toMatchObject({ touch: true, focus: true, hover: true });
  });
  it("a document row's Unpin", () => {
    const s = shown(renderToStaticMarkup(<PinnedDocList rows={[{ key: "a", title: "ICP", onOpen: () => {}, onUnpin: () => {} }]} />));
    expect(s.button).not.toBe("");
    expect(s).toMatchObject({ touch: true, focus: true, hover: true });
  });
});
