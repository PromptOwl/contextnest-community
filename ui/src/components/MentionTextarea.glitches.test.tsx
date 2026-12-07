/** PO-1650: the box shows a name, not an address, and the first key after a pick stays where it was typed. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mentionHandle } from "../lib/comment-mentions";

const people = [
  { email: "sam@fernhill.test", name: "Sam Lee" },
  { email: "dana@fernhill.test", name: "Dana Okafor" },
];

describe("PO-1650 EX-4/EX-5: the picker inserts a short handle that names exactly that person", () => {
  it("EX-4 the address's first part when no one else has it", () => {
    expect(mentionHandle(people[0], people)).toBe("sam");
  });
  it("EX-5 the display name in brackets when the first part is shared", () => {
    const two = [...people, { email: "sam@other.test", name: "Samantha Ruiz" }];
    expect(mentionHandle(two[0], two)).toBe("(Sam Lee)");
  });
  it("EX-5 the address when neither is unique", () => {
    const two = [...people, { email: "sam@other.test", name: "Sam Lee" }];
    expect(mentionHandle(two[0], two)).toBe("sam@fernhill.test");
  });
  it("EX-5 the address when the first part is another person's name", () => {
    const two = [{ email: "lee@x.test", name: "Ann" }, { email: "ann@x.test", name: null }];
    expect(mentionHandle(two[1], two)).toBe("ann@x.test");
  });
});

describe("PO-1650 EX-6: the caret is placed before the next key can land", () => {
  const src = readFileSync(fileURLToPath(new URL("./MentionTextarea.tsx", import.meta.url)), "utf8");
  const pick = src.slice(src.indexOf("const pick ="), src.indexOf("const showList"));
  it("EX-6 the pick does not wait a frame to move the caret (a key typed meanwhile was moved behind it)", () => {
    expect(pick).not.toContain("requestAnimationFrame");
  });
  it("EX-6 the caret is set in a layout effect, right after React writes the value", () => {
    expect(src).toContain("useLayoutEffect");
  });
});

describe("PO-1650 EX-3: a channel's @ list offers Hootie when the server says it answers there", () => {
  const src = readFileSync(fileURLToPath(new URL("./chat/useChannels.ts", import.meta.url)), "utf8");
  it("EX-3 the roster puts hootie first in a channel, never in a DM", () => {
    expect(src).toMatch(/agents\.data\?\.hootie && container\?\.kind !== "conversation"/);
    expect(src).toContain('{ handle: "hootie", wakeable: true }');
  });
});

// Red team 2026-12-07: an account here@… was written as "@here", which broadcasts.
describe("PO-1650 fix: the picker never writes a reserved word or an agent's handle for a person", () => {
  for (const word of ["here", "channel", "nest", "hootie", "everyone"]) {
    it(`an account ${word}@… is written as its address, not @${word}`, () => {
      const roster = [...people, { email: `${word}@fernhill.test`, name: null }];
      expect(mentionHandle(roster[2], roster)).toBe(`${word}@fernhill.test`);
    });
  }
  it("falls through to the display name when the first part is reserved", () => {
    const roster = [...people, { email: "here@fernhill.test", name: "Hera Stone" }];
    expect(mentionHandle(roster[2], roster)).toBe("(Hera Stone)");
  });
  it("a person named Here or Channel is written as their address (a bracketed name is read as the word too)", () => {
    const roster = [...people, { email: "h.stone@fernhill.test", name: "Here" }, { email: "channel@x.test", name: "Channel" }];
    expect(mentionHandle(roster[2], roster)).toBe("h.stone");
    expect(mentionHandle(roster[3], roster)).toBe("channel@x.test");
  });
  it("an agent's handle is never written for a person", () => {
    const roster = [...people, { email: "scout@fernhill.test", name: "Scout Finch" }, { email: "rex@fernhill.test", name: "Scout" }];
    expect(mentionHandle(roster[2], roster.slice(0, 3))).toBe("scout");
    expect(mentionHandle(roster[2], roster.slice(0, 3), ["Scout"])).toBe("(Scout Finch)");
    expect(mentionHandle(roster[3], [...people, roster[3]], ["scout"])).toBe("rex");
    expect(mentionHandle({ email: "rex@fernhill.test", name: "Scout" }, [...people, { email: "rex@other.test", name: "Rex" }, roster[3]], ["scout"])).toBe("rex@fernhill.test");
  });
  it("the picker hands the roster's agent handles to mentionHandle", () => {
    const src = readFileSync(fileURLToPath(new URL("./MentionTextarea.tsx", import.meta.url)), "utf8");
    expect(src).toContain("mentionHandle(m, members, agentHandles)");
  });
});
