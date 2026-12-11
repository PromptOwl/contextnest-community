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
import { ReviewPane, notInReviewText } from "./ReviewPane";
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

function render(nodeStatus: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(keys.node(nestId, nodeId), {
    node: { id: nodeId, title: "Seed sessions not demos", content: "# Seed", status: nodeStatus, version: 3 },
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
  it("a change still in review offers Approve", () => {
    const h = render("pending_review");
    expect(h).toContain('data-testid="review-pane-approve"');
    expect(h).toContain("Waiting for review");
    expect(h).not.toContain('data-testid="review-pane-not-in-review"');
  });

  it("a change the server reports as a draft offers no Approve, says so, and opens the document", () => {
    const h = render("draft");
    expect(h).not.toContain('data-testid="review-pane-approve"');
    expect(h).not.toContain("Waiting for review");
    expect(h).toContain('data-testid="review-pane-not-in-review"');
    expect(h).toContain('data-testid="review-pane-open-document"');
  });

  it("a change that was sent back offers no Approve", () => {
    const h = render("rejected");
    expect(h).not.toContain('data-testid="review-pane-approve"');
    expect(h).toContain("sent back to the author");
  });

  it("'published' alone is not trusted: a public-visibility reviewer is served the live body under that label", () => {
    const h = render("published");
    expect(h).toContain('data-testid="review-pane-approve"');
  });

  it("explains each state in one sentence", () => {
    expect(notInReviewText("published", 5)).toMatch(/already approved it: version 5 is live/);
    expect(notInReviewText("rejected")).toMatch(/sent back/);
    expect(notInReviewText("draft")).toMatch(/withdrawn or changed/);
  });
});
