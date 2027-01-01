/**
 * PO-1897: ShareNestDialog shows the nest URL (always) and the public docs
 * URL (only when the nest is public with reader mode on and a live site),
 * while keeping the document link when opened from a document.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ShareNestLinks, type ShareNestLinksProps } from "./ShareNestDialog";

const NEST_ID = "ad8fe978-0686-43bd-97dd-65973e6dcb2f";
const ORIGIN = "https://nest.promptowl.ai";
const NEST_URL = `${ORIGIN}/nest/${NEST_ID}`;
const DOCS_URL = `${ORIGIN}/d/promptowl-documents/`;

const render = (p: Partial<ShareNestLinksProps> = {}) =>
  renderToStaticMarkup(<ShareNestLinks nestId={NEST_ID} origin={ORIGIN} {...p} />);

describe("PO-1897 ShareNestDialog links", () => {
  it("EX-1: nest dialog shows the nest URL with Copy link", () => {
    const html = render({ visibility: "public", readerMode: false });
    expect(html).toContain('data-testid="share-nest-copy-link"');
    expect(html).toContain("Nest link");
    expect(html).toContain(NEST_URL);
    expect(html).toContain("Copy link");
  });

  it("EX-2: nest URL row renders a read-only input and Copy link button for clipboard copy", () => {
    const html = render({ visibility: "public", readerMode: false });
    expect(html).toMatch(new RegExp(`<input[^>]*readonly[^>]*value="${NEST_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
    expect(html).toContain("Copy link");
  });

  it("EX-3: public reader-mode nest with a live docs site shows both Nest link and Public docs link", () => {
    const html = render({
      visibility: "public",
      readerMode: true,
      publicDocsUrl: DOCS_URL,
    });
    expect(html).toContain("Nest link");
    expect(html).toContain(NEST_URL);
    expect(html).toContain("Public docs link");
    expect(html).toContain(DOCS_URL);
    expect(html).toContain('data-testid="share-docs-copy-link"');
  });

  it("EX-4: private nest shows only the nest URL and access hint", () => {
    const html = render({
      visibility: "private",
      readerMode: true,
      publicDocsUrl: DOCS_URL,
    });
    expect(html).toContain("Nest link");
    expect(html).toContain(NEST_URL);
    expect(html).toContain("Only people with access can open it.");
    expect(html).not.toContain("Public docs link");
    expect(html).not.toContain(DOCS_URL);
  });

  it("EX-5: public nest without reader mode shows only the nest URL", () => {
    const html = render({
      visibility: "public",
      readerMode: false,
      publicDocsUrl: DOCS_URL,
    });
    expect(html).toContain("Nest link");
    expect(html).toContain(NEST_URL);
    expect(html).not.toContain("Public docs link");
    expect(html).not.toContain(DOCS_URL);
  });

  it("EX-10 (regression): when opened from a document, shows the document link", () => {
    const docUrl = `${NEST_URL}?doc=node-123`;
    const html = render({ documentUrl: docUrl, visibility: "public", readerMode: true, publicDocsUrl: DOCS_URL });
    expect(html).toContain(docUrl);
    expect(html).not.toContain('data-testid="share-nest-copy-link"');
    expect(html).not.toContain("Public docs link");
  });
});
