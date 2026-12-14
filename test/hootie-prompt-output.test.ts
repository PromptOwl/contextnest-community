/**
 * PO-1643 follow-up FU-4: Hootie's answers never show the machinery. The
 * people reading them see documents, boards, views, nests and people — never
 * a tool's name, an id or a raw argument (`context_app_pin`, `nodes/…`,
 * `target: "nest"`). One rule in the one prompt builder, on every surface.
 */
import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/hootie/prompt.js";

const base = { nestName: "Fernhill", userEmail: "priya@fernhill.test", anchor: null, blocks: [] };
const surfaces = {
  home: buildSystemPrompt({ ...base, searches: 2, reads: 12, across: ["Fernhill", "Juniper rollout"] }),
  nest: buildSystemPrompt({ ...base, searches: 2, reads: 6 }),
  "nest, no tools": buildSystemPrompt(base),
};

describe("FU-4: answers name things, never tools or ids", () => {
  for (const [where, prompt] of Object.entries(surfaces)) {
    it(`${where}: the output rule is in the prompt`, () => {
      expect(prompt).toMatch(/never (?:show|write|mention) (?:a |the )?tool'?s? names?/i);
      expect(prompt).toMatch(/ids?\b/i);
      expect(prompt).toMatch(/by (?:its|their) titles?/i);
    });
  }
});
