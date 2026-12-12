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

// Rollup 6 walk-through: one word per state (W-2, the glossary's "Published
// vN", never "Live"), one name per layer, the same as its document's title
// (W-3), and a truthful privacy line (W-5).
function render(which: "me" | "organization", state: object) {
  const qc = new QueryClient();
  qc.setQueryData(["hootie-instructions"], { organization: state, person: state, limits: { organization: 4000, required: 2000, person: 2000 } });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <HootieInstructions layer={which} />
    </QueryClientProvider>,
  );
}

const published = {
  node_id: "n",
  live: { version: 2, text: "A", approved_by: "priya@x.test", approved_by_name: "Priya Raman", approved_at: new Date().toISOString() },
  draft: { version: 3, text: "B", author: "priya@x.test", author_name: "Priya Raman", at: new Date().toISOString() },
};

describe("the instructions card's words", () => {
  it("W-2: Published vN and Draft vN, never Live; the button publishes the draft's number", () => {
    const html = render("organization", published);
    expect(html).toContain("Published v2");
    expect(html).toContain("Draft v3 waiting");
    expect(html).not.toMatch(/\bLive\b/);
    const button = html.match(/<button[^>]*data-testid="hootie-instructions-organization-publish"[^>]*>(.*?)<\/button>/)!;
    expect(button[1].replace(/<!-- -->/g, "")).toBe("Publish v3");
  });

  it("W-3: each layer has one name, its document's title", () => {
    expect(render("me", published)).toContain("Personal instructions for Hootie");
    expect(render("organization", published)).toContain("Organization instructions for Hootie");
  });

  it("W-5: the personal card says server admins can read it", () => {
    expect(render("me", published)).toContain("Server admins can read it.");
  });
});
