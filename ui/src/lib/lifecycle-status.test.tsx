/**
 * #768 W-3 / W2-1: one source for the review words. A send-back is a draft
 * whose last review ended "changes" and reads "Sent back"; `rejected` is a
 * reject for good and reads "Rejected". Each surface below takes its word from
 * here, so each is checked for both cases.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { statusWord, verdictWord, verdictLine, lifecycleStatusHint, STATUS_FILTER_WORDS } from "./lifecycle-status";
import { LifecycleStatusBadge } from "@/components/governance/LifecycleStatusBadge";
import { postAction } from "./doc-stream";
import { splitDrafts } from "./review-queues";

describe("statusWord", () => {
  it("a draft sent back reads Sent back; a reject for good reads Rejected", () => {
    expect(statusWord("draft", "changes")).toBe("Sent back");
    expect(statusWord("rejected", "reject")).toBe("Rejected");
    expect(statusWord("rejected")).toBe("Rejected");
    expect(statusWord("draft")).toBe("Draft");
    expect(statusWord("pending_review")).toBe("In review");
    expect(STATUS_FILTER_WORDS.rejected).toBe("Rejected");
  });
  it("verdict words and lines match the badges", () => {
    expect(verdictWord("changes")).toBe("Sent back");
    expect(verdictWord(null)).toBe("Sent back");
    expect(verdictWord("reject")).toBe("Rejected");
    expect(verdictLine("changes", "Rita")).toBe("Sent back by Rita");
    expect(verdictLine("reject", "Rita")).toBe("Rejected by Rita");
  });
  it("the hint tells a sent-back author what to do, and a rejected one that it is final", () => {
    expect(lifecycleStatusHint("draft", { sentBack: true })).toMatch(/Sent back by a reviewer/);
    expect(lifecycleStatusHint("rejected")).toMatch(/for good/);
  });
});

describe("surfaces", () => {
  it("document page badge", () => {
    const sent = renderToStaticMarkup(<LifecycleStatusBadge status="draft" resolutionKind="changes" />);
    expect(sent).toContain("Sent back");
    expect(sent).not.toContain("Rejected");
    const rej = renderToStaticMarkup(<LifecycleStatusBadge status="rejected" resolutionKind="reject" />);
    expect(rej).toContain("Rejected");
    expect(rej).not.toContain("Sent back");
  });
  it("Home Stream post", () => {
    expect(postAction({ kind: "rejected", status: "draft", fields: null, rejection: { by: "Rita", note: null, kind: "changes" } } as any)).toBe("had a change sent back on");
    expect(postAction({ kind: "rejected", status: "rejected", fields: null, rejection: { by: "Rita", note: null, kind: "reject" } } as any)).toBe("had a change rejected on");
  });
  it("My Work queues and My Drafts word", () => {
    const sent = { node_id: "a", status: "draft", sent_back: true } as any;
    const rej = { node_id: "b", status: "rejected", sent_back: false } as any;
    const s = splitDrafts([sent, rej]);
    expect(s.sentBack.map((d) => d.node_id)).toEqual(["a"]);
    expect(s.drafts.map((d) => d.node_id)).toEqual(["b"]);
    // My Drafts' chip: statusWord(d.status, d.sent_back ? "changes" : null)
    expect(statusWord(sent.status, sent.sent_back ? "changes" : null)).toBe("Sent back");
    expect(statusWord(rej.status, rej.sent_back ? "changes" : null)).toBe("Rejected");
  });
});

// #768 third walk-through.
import { publishedLine } from "./lifecycle-status";
import { postChip } from "./doc-stream";
import { SEND_BACK_BUTTON_CLASS, REJECT_BUTTON_CLASS } from "./review-actions-style";
import { ReviewActions } from "@/components/governance/ReviewActions";

describe("#768 walk 3", () => {
  it("W3-2: a publish reads Published by <name>, the Stream's words", () => {
    expect(publishedLine("Rita Reviewer")).toBe("Published by Rita Reviewer");
  });
  it("W3-5: a Rejected post carries its chip like Sent back, In review and Draft do", () => {
    expect(postChip({ status: "rejected", rejection: { by: "Rita", note: null, kind: "reject" } } as any)).toBe("Rejected");
    expect(postChip({ status: "draft", rejection: { by: "Rita", note: null, kind: "changes" } } as any)).toBe("Sent back");
    expect(postChip({ status: "pending_review", rejection: null } as any)).toBe("In review");
    expect(postChip({ status: "draft", rejection: null } as any)).toBe("Draft");
    expect(postChip({ status: "published", rejection: null } as any)).toBeNull();
  });
  it("W3-7: Sent back is amber, Rejected is red; Request changes is an amber button", () => {
    const sent = renderToStaticMarkup(<LifecycleStatusBadge status="draft" resolutionKind="changes" />);
    expect(sent).toMatch(/amber/);
    expect(sent).not.toMatch(/red-/);
    const rej = renderToStaticMarkup(<LifecycleStatusBadge status="rejected" resolutionKind="reject" />);
    expect(rej).toMatch(/red-/);
    expect(SEND_BACK_BUTTON_CLASS).toMatch(/amber/);
    expect(SEND_BACK_BUTTON_CLASS).not.toBe(REJECT_BUTTON_CLASS);
    const html = renderToStaticMarkup(
      <ReviewActions documentTitle="Refund policy" version={2} onApprove={async () => {}} onReject={async () => {}} />,
    );
    const button = html.match(/<button[^>]*data-testid="review-actions-request-changes"[^>]*>/)?.[0] ?? "";
    expect(button).toMatch(/amber/);
    expect(button).not.toMatch(/red-/);
  });
  it("W3-9: the in-review hint names the submitter as given (the page passes a display name)", () => {
    expect(lifecycleStatusHint("pending_review", { submittedBy: "Dana Editor" })).toMatch(/by Dana Editor/);
  });
});
