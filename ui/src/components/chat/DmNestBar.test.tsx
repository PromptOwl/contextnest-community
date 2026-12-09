/** PO-1556: the shared-nest bar of a one-on-one says where it stands and offers the right action. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DmNestState } from "../../lib/api";
import { DmNestBar } from "./DmNestBar";

const base: DmNestState = {
  conversation: "c1",
  status: "none",
  asked_by: null,
  asked_at: null,
  agreed_by: [],
  agreed_at: null,
  stopped_by: null,
  can_ask_after: null,
  waiting_on_you: false,
  nest: null,
  rule: "The rule.",
};
const saved = { id: "n2", name: "Alex and Dana" };

const html = (s: Partial<DmNestState>) => {
  const qc = new QueryClient();
  qc.setQueryData(["dm-nest", "n1", "c1"], { ...base, ...s });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <DmNestBar nestId="n1" conversationId="c1" />
    </QueryClientProvider>,
  );
};

describe("po-1556 DmNestBar", () => {
  it("none: no nest, offers to ask", () => {
    const h = html({});
    expect(h).toContain("No shared nest");
    expect(h).toContain('data-testid="dm-nest-ask"');
  });

  it("on: links the nest and offers to stop", () => {
    const h = html({ status: "on", nest: saved });
    expect(h).toContain('href="/nest/n2"');
    expect(h).toContain('data-testid="dm-nest-stop"');
  });

  it("asked, waiting on you: yes and no", () => {
    const h = html({ status: "asked", waiting_on_you: true });
    expect(h).toContain('data-testid="dm-nest-yes"');
    expect(h).toContain('data-testid="dm-nest-no"');
  });

  it("asked again after a stop: still links what was saved", () => {
    const h = html({ status: "asked", nest: saved });
    expect(h).toContain("Waiting for an answer");
    expect(h).toContain('href="/nest/n2"');
  });

  it("stopped: links what was saved and offers to turn it back on", () => {
    const h = html({ status: "stopped", nest: saved });
    expect(h).toContain('href="/nest/n2"');
    expect(h).toContain("Ask to turn it back on");
  });

  it("declined, in the cooldown: no ask button, but the saved nest is linked", () => {
    const h = html({ status: "declined", can_ask_after: "2999-01-01T00:00:00.000Z", nest: saved });
    expect(h).toContain("ask again after 2999-01-01");
    expect(h).toContain('href="/nest/n2"');
    expect(h).not.toContain('data-testid="dm-nest-ask"');
  });
});
