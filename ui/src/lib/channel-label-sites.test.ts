/**
 * PO-1639 (red team 2026-12-07): a private channel is named with its lock,
 * never "#", on EVERY chat surface. Text goes through channelLabel(), icons
 * through <ChannelIcon>: no chat file writes its own "#name" or picks its own
 * Hash/Lock pair.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mentionAlert } from "./browser-alerts";
import { mentionPlace } from "./my-work-inbox";

const ui = resolve(__dirname, "..");
const chatDir = resolve(ui, "components/chat");
const files = [
  ...readdirSync(chatDir).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => `components/chat/${f}`),
  "components/my-work/MentionRows.tsx",
  "pages/app/chat/page.tsx",
  "lib/browser-alerts.ts",
  "lib/my-work-inbox.ts",
  "lib/one-chat.ts",
];
const read = (f: string) => readFileSync(resolve(ui, f), "utf8");

describe("PO-1639 every chat surface names a channel through the shared helpers", () => {
  for (const f of files) {
    it(`${f} writes no "#name" of its own`, () => {
      // `#${x.name}`, `#${selected}`, `#${m.channel}` in a template, or `#{channel}` in JSX text.
      const own = read(f).match(/#\$\{[^}]*(name|selected|channel)[^}]*\}|[\s>]#\{[^}]*(name|channel)[^}]*\}/gi) ?? [];
      expect(own, f).toEqual([]);
    });
    if (f !== "components/chat/ChannelIcon.tsx") {
      it(`${f} draws no Hash-or-Lock choice of its own`, () => {
        expect(read(f), f).not.toMatch(/<Lock[^>]*\/>\s*(\)\s*)?:\s*(\(\s*)?<Hash/);
        // A lone <Hash> beside a channel's name (search hits, saved rows).
        expect(read(f), f).not.toMatch(/<Hash className="h-3 w-3"/);
      });
    }
  }
});

describe("PO-1639 mention text", () => {
  const base = { kind: "channel", nest_id: "n", nest_name: "Fernhill", node_id: "nodes/channels/leadership", thread_id: "t", comment_id: "c", author: "dana@x.test", title: "leadership" } as any;
  it("a browser alert for a private channel says its bare name", () => {
    expect(mentionAlert({ ...base, channel: "leadership", channel_private: true }).body).toBe("Fernhill, leadership");
    expect(mentionAlert({ ...base, channel: "general", channel_private: false }).body).toBe("Fernhill, #general");
  });
  it("mentionPlace agrees", () => {
    expect(mentionPlace({ ...base, channel: "leadership", channel_private: true })).toBe("leadership");
    expect(mentionPlace({ ...base, channel: "general" })).toBe("#general");
  });
});
