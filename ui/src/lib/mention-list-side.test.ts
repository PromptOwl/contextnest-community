/**
 * PO-1632: the @ list opens where it can be seen — below the box when it
 * fits, otherwise on the side with more room.
 */
import { describe, expect, it } from "vitest";
import { MENTION_LIST_GAP_PX, mentionListSide } from "./mention-list-side";

const VIEWPORT = 900;
const LIST = 192;

describe("PO-1632: mentionListSide", () => {
  it("EX-1 a composer at the bottom of a 900 px window opens the list above", () => {
    // The channel composer of the report: the box ends ~20 px above the bottom.
    expect(mentionListSide({ top: 790, bottom: 866 }, VIEWPORT, LIST)).toBe("above");
  });

  it("EX-2 a box near the top opens the list below, as before", () => {
    expect(mentionListSide({ top: 120, bottom: 196 }, VIEWPORT, LIST)).toBe("below");
  });

  it("EX-2 exactly enough room below still opens below", () => {
    const bottom = VIEWPORT - LIST - MENTION_LIST_GAP_PX;
    expect(mentionListSide({ top: bottom - 60, bottom }, VIEWPORT, LIST)).toBe("below");
  });

  it("EX-3 not enough room either way: the side with more room", () => {
    expect(mentionListSide({ top: 100, bottom: 160 }, 300, LIST)).toBe("below");
    expect(mentionListSide({ top: 150, bottom: 210 }, 300, LIST)).toBe("above");
  });

  it("a short list that fits below stays below even near the bottom", () => {
    expect(mentionListSide({ top: 790, bottom: 820 }, VIEWPORT, 48)).toBe("below");
  });
});
