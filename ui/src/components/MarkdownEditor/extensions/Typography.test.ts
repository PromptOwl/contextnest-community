import { describe, it, expect } from "vitest";
import { getExtensionField } from "@tiptap/core";
import { SmartTypography } from "./Typography";

/** Does any of the editor's typography input rules fire on this typed text? */
const rewrites = (typed: string) => {
  const rules = getExtensionField<() => { find: unknown }[]>(SmartTypography, "addInputRules", {
    name: SmartTypography.name,
    options: SmartTypography.options,
    editor: { options: {} },
  })();
  return rules.some((r) => (r.find as RegExp).test(typed));
};

describe("SmartTypography", () => {
  it("po-2059: leaves LaTeX caret notation as typed", () => {
    for (const typed of ["$x^2", "$E=mc^2", "$$\\int_0^1", "$$\\int_0^1 x^2", "$x^3"]) {
      expect(rewrites(typed), typed).toBe(false);
    }
  });

  it("still applies the other replacements", () => {
    for (const typed of ["a --", "(c)", "->"]) expect(rewrites(typed), typed).toBe(true);
  });
});
