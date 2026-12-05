import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppNavProvider, useAppNav, useOptionalAppNav, type AppNav } from "./app-nav";

// A nest's own chat (pages/nest/channels) renders ChatPage with no dashboard
// navigation above it. PO-1557 made ChatPage call useAppNav(), which threw
// there: "useAppNav: no AppNavProvider above this page".
function Probe({ optional }: { optional: boolean }) {
  const nav = optional ? useOptionalAppNav() : useAppNav();
  return <span>{nav ? "nav" : "none"}</span>;
}

describe("app navigation outside the dashboard", () => {
  it("useAppNav still refuses a page with no provider (dashboard pages need it)", () => {
    expect(() => renderToStaticMarkup(<Probe optional={false} />)).toThrow(/no AppNavProvider/);
  });

  it("useOptionalAppNav gives null in a nest's chat instead of crashing the page", () => {
    expect(renderToStaticMarkup(<Probe optional />)).toBe("<span>none</span>");
  });

  it("useOptionalAppNav gives the navigation under the dashboard", () => {
    const nav = { manageKeys: () => {} } as unknown as AppNav;
    expect(
      renderToStaticMarkup(
        <AppNavProvider value={nav}>
          <Probe optional />
        </AppNavProvider>,
      ),
    ).toBe("<span>nav</span>");
  });
});
