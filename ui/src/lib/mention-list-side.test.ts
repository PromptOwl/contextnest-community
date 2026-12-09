/**
 * PO-1632: the @ list opens where it can be seen — below the box when it
 * fits, otherwise on the side with more room.
 */
import { describe, expect, it } from "vitest";
import { MENTION_LIST_GAP_PX, mentionListSide, visibleArea } from "./mention-list-side";

const WINDOW = { top: 0, bottom: 900 };
const LIST = 192;

describe("PO-1632: mentionListSide", () => {
  it("EX-1 a composer at the bottom of a 900 px window opens the list above", () => {
    // The channel composer of the report: the box ends ~20 px above the bottom.
    expect(mentionListSide({ top: 790, bottom: 866 }, WINDOW, LIST)).toBe("above");
  });

  it("EX-2 a box near the top opens the list below, as before", () => {
    expect(mentionListSide({ top: 120, bottom: 196 }, WINDOW, LIST)).toBe("below");
  });

  it("EX-2 exactly enough room below still opens below", () => {
    const bottom = WINDOW.bottom - LIST - MENTION_LIST_GAP_PX;
    expect(mentionListSide({ top: bottom - 60, bottom }, WINDOW, LIST)).toBe("below");
  });

  it("EX-3 not enough room either way: the side with more room", () => {
    expect(mentionListSide({ top: 100, bottom: 160 }, { top: 0, bottom: 300 }, LIST)).toBe("below");
    expect(mentionListSide({ top: 150, bottom: 210 }, { top: 0, bottom: 300 }, LIST)).toBe("above");
  });

  it("a short list that fits below stays below even near the bottom", () => {
    expect(mentionListSide({ top: 790, bottom: 820 }, WINDOW, 48)).toBe("below");
  });

  it("EX-1 a reply box at the bottom of a thread panel opens above, though the window has room below", () => {
    // Panel spans 100–500 of a 900 px window; the box sits at its bottom.
    expect(mentionListSide({ top: 420, bottom: 490 }, { top: 100, bottom: 500 }, LIST)).toBe("above");
  });
});

describe("PO-1632: visibleArea", () => {
  const node = (overflowY: string, top: number, bottom: number, parentElement: unknown = null) =>
    ({ overflowY, getBoundingClientRect: () => ({ top, bottom }), parentElement }) as unknown as Element;
  const win = (innerHeight: number) =>
    ({ innerHeight, getComputedStyle: (el: { overflowY: string }) => el }) as unknown as Window;

  it("is the window when no parent clips", () => {
    const box = node("visible", 0, 0, node("visible", -50, 2000));
    expect(visibleArea(box, win(900))).toEqual({ top: 0, bottom: 900 });
  });

  it("is cut down to every scrolling parent", () => {
    const page = node("auto", 0, 2000);
    const panel = node("auto", 100, 500, page);
    const box = node("visible", 0, 0, node("visible", 0, 0, panel));
    expect(visibleArea(box, win(900))).toEqual({ top: 100, bottom: 500 });
  });
});
