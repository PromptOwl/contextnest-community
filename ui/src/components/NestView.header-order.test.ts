/** PO-1559 EX-1 and EX-8: in the nest header the visibility control comes
 *  right after the name (so Tab reaches it next), then the rename pencil;
 *  it is no longer in the action row. A source-order check: NestView is too
 *  large to render in a unit test. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CRLF on a Windows checkout would hide the "\n      >\n" split below.
const src = readFileSync(new URL("./NestView.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const header = src.slice(src.indexOf("<NestPageHeader"), src.indexOf("</NestPageHeader>"));
const badges = header.slice(header.indexOf("badges={"), header.indexOf("\n      >\n"));
const actionRow = header.slice(header.indexOf("\n      >\n"));

describe("po-1559 nest header order", () => {
  it("finds the header and the action-row split, so the checks below test something", () => {
    expect(src.indexOf("<NestPageHeader")).toBeGreaterThan(-1);
    expect(header.indexOf("\n      >\n")).toBeGreaterThan(-1);
  });

  it("EX-1: the visibility control is in the badges beside the name, not in the action row", () => {
    expect(badges).toContain("<NestHeaderVisibility");
    // EX-5: the control waits for the first nest read, not a refetch.
    expect(badges).toContain("ready={!initialLoad}");
    expect(actionRow).not.toContain("<NestVisibilityControl");
    expect(actionRow).not.toContain("<NestHeaderVisibility");
  });

  it("EX-8: the visibility control is the first thing after the name, then the rename pencil", () => {
    const vis = badges.indexOf("<NestHeaderVisibility");
    const pencil = badges.indexOf('data-testid="nest-rename"');
    const pin = badges.indexOf("<NestPinButton");
    expect(vis).toBeGreaterThan(-1);
    expect(pencil).toBeGreaterThan(vis);
    expect(pin).toBeGreaterThan(pencil);
    // Nothing focusable sits between the name and the control.
    expect(badges.slice(0, vis)).not.toMatch(/<(button|Button|a |input|NestPinButton)/);
  });
});
