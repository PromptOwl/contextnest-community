/**
 * Production, 2026-12-07: a reviewer was shown "Waiting for review" and an
 * Approve button for a change the server no longer had a pending review for,
 * and the click failed with "No pending review for this node". The pane must
 * show the real state and the one action that works instead of Approve.
 */
import { describe, it, expect, vi } from "vitest";

// The pane reads the signed-in user for names and roles; a fixed one is enough here.
vi.mock("../../auth/AuthContext", async (orig) => ({
  ...(await orig<typeof import("../../auth/AuthContext")>()),
  useAuth: () => ({ user: { email: "reviewer@acme.com", name: "Reviewer" }, loading: false }),
}));
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotInReviewNotice, ReviewPane, notInReviewText } from "./ReviewPane";
import { keys } from "../../lib/queries";

const nestId = "nest-1";
const nodeId = "nodes/archive/seed-sessions";
const request = {
  id: "r1",
  nestId,
  nodeId,
  version: 3,
  requestedBy: "author@acme.com",
  requestedAt: "2026-11-23 23:58:43",
  status: "pending",
  priority: "normal",
  title: "Seed sessions not demos",
  canReview: true,
} as any;

function render(nodeStatus: string, resolutionKind?: "changes" | "reject") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(keys.node(nestId, nodeId), {
    node: { id: nodeId, title: "Seed sessions not demos", content: "# Seed", status: nodeStatus, version: 3, resolutionKind },
  });
  qc.setQueryData(keys.nodeVersions(nestId, nodeId), { versions: [], approvedVersion: null });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <ReviewPane
        nestId={nestId}
        request={request}
        currentUser="reviewer@acme.com"
        canEditDocs={false}
        primeTags={[]}
        onApprove={async () => {}}
        onRequestChanges={async () => {}}
        onEditDraft={() => {}}
        onOpenDocument={() => {}}
        onClose={() => {}}
        layout="workspace"
      />
    </QueryClientProvider>,
  );
}

describe("ReviewPane when the change is no longer in review", () => {
  it("PO-1683 EX-6: a change still in review offers Publish", () => {
    const h = render("pending_review");
    expect(h).toContain('data-testid="review-pane-approve"');
    expect(h).toContain("Waiting for review");
    expect(h).not.toContain('data-testid="review-pane-not-in-review"');
  });

  it("#768 W3-3: Publish promises no version number (the history seals the publish as the next one)", () => {
    const button = render("pending_review").match(/<button[^>]*data-testid="review-pane-approve"[^>]*>/)?.[0] ?? "";
    expect(button).toMatch(/title="[^"]+"/);
    expect(button).not.toMatch(/title="[^"]*\bv\d/);
  });

  it("PO-1683 EX-6: a change the server reports as a draft offers no Publish, says so, and opens the document", () => {
    const h = render("draft");
    expect(h).not.toContain('data-testid="review-pane-approve"');
    expect(h).not.toContain("Waiting for review");
    expect(h).toContain('data-testid="review-pane-not-in-review"');
    expect(h).toContain('data-testid="review-pane-open-document"');
  });

  // #768 W-3/W2-1: a send-back leaves the document a draft whose review ended
  // "changes"; only a reject for good is `rejected`.
  it("PO-1683 EX-6: a change that was sent back offers no Publish and says sent back", () => {
    const h = render("draft", "changes");
    expect(h).not.toContain('data-testid="review-pane-approve"');
    expect(h).toContain("sent back to the author");
  });

  it("W2-1: a change rejected for good says rejected, not sent back", () => {
    const h = render("rejected", "reject");
    expect(h).not.toContain('data-testid="review-pane-approve"');
    expect(h).toContain("rejected it for good");
    expect(h).not.toContain("sent back");
  });

  it("PO-1683 EX-7: 'published' alone is not trusted: a public-visibility reviewer is served the live body under that label", () => {
    const h = render("published");
    expect(h).toContain('data-testid="review-pane-approve"');
  });

  it("PO-1683 EX-6 / W-1, W-4: explains each state in one sentence, in the decision bar's word, naming no one", () => {
    expect(notInReviewText("published", 5)).toMatch(/already published: version 5 is live/);
    expect(notInReviewText("draft", 5, "changes")).toMatch(/sent back/);
    expect(notInReviewText("rejected")).toMatch(/rejected it for good/);
    expect(notInReviewText("draft")).toMatch(/withdrawn or changed, so there is nothing to publish/);
    for (const s of ["published", "rejected", "draft"]) {
      expect(notInReviewText(s, 5)).not.toMatch(/approve|Someone/i);
    }
  });

  it("W-11: the pane's full view is called Full draft, never Preview", () => {
    const h = render("pending_review");
    expect(h).toContain("Full draft");
    expect(h).not.toMatch(/>Preview</);
  });

  it("W-5: the breadcrumb names the document by its title, not its id", () => {
    const h = render("pending_review");
    const crumb = h.slice(h.indexOf('aria-label="Location"'), h.indexOf("</nav>"));
    expect(crumb).toContain("Seed sessions not demos");
    expect(crumb).not.toContain("seed-sessions");
  });

  it("W-4: the not-waiting card names the document it is about", () => {
    const h = renderToStaticMarkup(
      <NotInReviewNotice title="Shipping and delivery rules" status="published" version={2} onOpenDocument={() => {}} />,
    );
    expect(h).toContain("Shipping and delivery rules");
  });
});
