/**
 * po-2094: A link to a task/node the reader cannot open must render as
 * "1 item you can't open" (no title, no +, no hover preview) in normal
 * sentences and standalone lines — matching checklist lines (PO-1855).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("po-2094 unopenable wikilinks in sentences", () => {
  it("wikilink renderer masks unopenable targets with CANT_OPEN before rendering title, toggle, or preview", () => {
    const src = readFileSync(resolve(__dirname, "DocumentViewer.tsx"), "utf8");
    const wikiIdx = src.indexOf("wikilink: ({ children, ...props }: any) => {");
    expect(wikiIdx).toBeGreaterThan(-1);
    const block = src.slice(wikiIdx, wikiIdx + 1200);
    const guardIdx = block.indexOf("if (!plainLinks && scope && nodes && !resolveWikiTarget(nodes as any, target))");
    const returnCantOpenIdx = block.indexOf("return <span className=\"text-muted-foreground\">{CANT_OPEN}</span>;");
    const buttonIdx = block.indexOf("<button");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(returnCantOpenIdx).toBeGreaterThan(guardIdx);
    expect(returnCantOpenIdx).toBeLessThan(buttonIdx);
  });
});
