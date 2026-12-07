/** PO-1559: who can see the nest sits beside its name. The owner or an
 *  admin gets the menu there; everyone else gets a label, private included. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NestHeaderVisibility } from "./NestHeaderVisibility";

const MENU = <button data-testid="nest-visibility-header">Private menu</button>;
const html = (p: { ready: boolean; canManage: boolean; visibility: "private" | "org" | "public" }) =>
  renderToStaticMarkup(<NestHeaderVisibility {...p} menu={MENU} />);

describe("po-1559 NestHeaderVisibility", () => {
  it("EX-1: Priya (owner) gets the menu", () => {
    const h = html({ ready: true, canManage: true, visibility: "private" });
    expect(h).toContain('data-testid="nest-visibility-header"');
    expect(h).not.toContain('data-testid="nest-visibility-label"');
  });

  it("EX-3 (denied): Dana (editor) gets a label, not a menu, private included", () => {
    const h = html({ ready: true, canManage: false, visibility: "private" });
    expect(h).toContain('data-testid="nest-visibility-label"');
    expect(h).toContain("Private");
    expect(h).not.toContain('data-testid="nest-visibility-header"');
    expect(h).not.toContain("<button");
  });

  it("EX-3: the label names Organization and Public too", () => {
    expect(html({ ready: true, canManage: false, visibility: "org" })).toContain("Organization");
    expect(html({ ready: true, canManage: false, visibility: "public" })).toContain("Public");
  });

  it("EX-5: while the page is still loading, nothing shows, so no wrong label flashes", () => {
    expect(html({ ready: false, canManage: true, visibility: "private" })).toBe("");
    expect(html({ ready: false, canManage: false, visibility: "private" })).toBe("");
  });

  it("EX-7: an archived nest (canManage is false for everyone) shows a label only", () => {
    const h = html({ ready: true, canManage: false, visibility: "public" });
    expect(h).toContain('data-testid="nest-visibility-label"');
    expect(h).not.toContain('data-testid="nest-visibility-header"');
  });
});
