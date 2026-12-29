/** po-1525: the eye on a secret field is disabled while the box is empty (a saved secret is never sent back). */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TextField } from "./page";

const html = (value: string) => renderToStaticMarkup(<TextField type="password" value={value} onChange={() => {}} />);

describe("secret field reveal", () => {
  it("disables the eye and says why when the box is empty", () => {
    const out = html("");
    expect(out).toMatch(/<button[^>]*disabled=""/);
    expect(out).toContain("Saved values stay hidden");
  });

  it("enables the eye once a value is typed", () => {
    const out = html("sk-typed");
    expect(out).not.toMatch(/<button[^>]*disabled=""/);
    expect(out).toContain('aria-label="Show value"');
  });
});
