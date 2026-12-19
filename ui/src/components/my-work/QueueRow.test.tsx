/** The queue row's quick action (po-1809). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QueueRow } from "./QueueRow";

const row = (selected: boolean) =>
  renderToStaticMarkup(
    <QueueRow title="Competitor pricing review checklist" who="Ada" when="1d ago" selected={selected} onOpen={() => {}} action={<button>Publish</button>} />,
  );

describe("po-1809: the quick action never covers the title, and shows on one row", () => {
  it("sits in the row's flow, not on top of the title", () => {
    expect(row(false)).not.toContain("absolute");
    expect(row(false)).toMatch(/class="shrink-0 self-start[^"]*"><button>Publish/);
  });

  it("on desktop shows on the hovered row only, the open row included", () => {
    for (const selected of [false, true]) {
      // Never display:none: e2e and keyboard users must be able to reach it.
      expect(row(selected)).not.toContain("lg:hidden");
      expect(row(selected)).toMatch(/class="[^"]*lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100[^"]*"><button>Publish/);
    }
  });
});
