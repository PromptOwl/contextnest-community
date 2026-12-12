/** #768 W2-6: the document page offers the same decisions as My Work and the
 *  nest's Stream: Publish, Request changes, Reject. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewActions } from "./ReviewActions";

describe("ReviewActions", () => {
  it("offers Publish, Request changes and Reject", () => {
    const html = renderToStaticMarkup(
      <ReviewActions documentTitle="Refund policy" version={2} onApprove={async () => {}} onReject={async () => {}} />,
    );
    expect(html).toContain('data-testid="review-actions-publish"');
    expect(html).toContain('data-testid="review-actions-request-changes"');
    expect(html).toContain('data-testid="review-actions-reject"');
    expect(html).toMatch(/Publish.*Request changes.*Reject/s);
  });
});
