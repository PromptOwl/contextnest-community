/**
 * PO-1555 follow-up (2026-12-05): a private channel's own nest names its
 * channel without "#": the channel is private, and the product marks private
 * channels with a lock, never a hash.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { channelNestPlace, channelNestLine } from "./channel-nest";

const src = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("a private channel's own nest", () => {
  it("names its channel bare, never #name", () => {
    expect(channelNestPlace({ channel: "leadership" })).toBe("the leadership channel");
    expect(channelNestLine({ channel: "leadership", nest_name: "Fernhill Operations" })).toBe("Private nest of the leadership channel in Fernhill Operations");
  });
  it("a conversation's nest says so", () => {
    expect(channelNestLine({ channel: null, nest_name: "Fernhill Operations" })).toBe("Private nest of a conversation in Fernhill Operations");
  });
  it("the nest list and the sidebar use it, with a lock and no #", () => {
    const nests = src("../pages/app/nests/page.tsx");
    const sidebar = src("../components/DocumentSidebar.tsx");
    for (const s of [nests, sidebar]) expect(s).not.toMatch(/`#\$\{[a-z.]*channel_of\.channel\}`/);
    const line = nests.slice(nests.indexOf('data-testid="nest-relation-channel"'));
    expect(line.slice(0, 400)).toMatch(/<Lock /);
    expect(line.slice(0, 400)).not.toMatch(/<Hash /);
  });
});
