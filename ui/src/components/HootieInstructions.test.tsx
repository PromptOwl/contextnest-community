import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HootieInstructions } from "./HootieInstructions";

// PO-1656: the personal layer sits on the Account page, whose name row has its
// own "Save". Each save button's accessible name says what it saves, so a
// screen reader (and CN-ACCT-007's "Save" locator) can tell the two apart.

const layer = { node_id: "n", live: null, draft: null };

function saveButton(which: "me" | "organization") {
  const qc = new QueryClient();
  qc.setQueryData(["hootie-instructions"], { organization: layer, person: layer, limits: { organization: 4000, required: 2000, person: 2000 } });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <HootieInstructions layer={which} />
    </QueryClientProvider>,
  );
  return html.match(new RegExp(`<button[^>]*data-testid="hootie-instructions-${which}-save"[^>]*>([^<]*)</button>`))!;
}

describe("the instructions save button is named for what it saves", () => {
  it("my own layer: reads Save, is named Save instructions", () => {
    const [tag, text] = saveButton("me");
    expect(text).toBe("Save");
    expect(tag).toContain('aria-label="Save instructions"');
  });

  it("the organization's layer: Save draft already says it, so no separate name", () => {
    const [tag, text] = saveButton("organization");
    expect(text).toBe("Save draft");
    expect(tag).not.toContain("aria-label");
  });
});
