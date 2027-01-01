/**
 * PO-1897: PublicSiteDialog "Live at" banner has a one-click copy button
 * that copies the live docs site URL (including a verified custom domain).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicSiteLiveBanner } from "./PublicSiteDialog";

describe("PO-1897 PublicSiteDialog", () => {
  it("EX-7: live at has a copy button next to the docs site URL", () => {
    const url = "https://nest.promptowl.ai/d/promptowl-documents/";
    const html = renderToStaticMarkup(<PublicSiteLiveBanner live={true} url={url} reason={null} />);
    expect(html).toContain("Live at");
    expect(html).toContain(url);
    expect(html).toContain('data-testid="public-site-copy-link"');
    expect(html).toContain("Copy link");
  });

  it("EX-8: custom domain URL is rendered and wired to the copy button", () => {
    const url = "https://docs.example.com/";
    const html = renderToStaticMarkup(<PublicSiteLiveBanner live={true} url={url} reason={null} />);
    expect(html).toContain(url);
    expect(html).toContain('data-testid="public-site-copy-link"');
  });

  it("shows the reason without a copy button when the site is not live", () => {
    const html = renderToStaticMarkup(
      <PublicSiteLiveBanner
        live={false}
        url={null}
        reason="The site is published when the nest is public and Reader Mode is on."
      />,
    );
    expect(html).toContain("The site is published when the nest is public and Reader Mode is on.");
    expect(html).not.toContain('data-testid="public-site-copy-link"');
  });
});
