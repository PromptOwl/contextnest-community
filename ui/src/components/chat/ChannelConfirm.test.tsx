/**
 * The confirm card in a channel (PO-1670): the asker gets Home's card; anyone
 * else gets one line that says it waits or is closed, and nothing it would
 * change.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChannelConfirm } from "./ChannelConfirm";

const card = {
  kind: "confirm",
  batch: "b1",
  strong: false,
  expires_at: "2099-01-01T00:00:00Z",
  actions: [{ id: "a1", tool: "context_create", title: "Create task", nest_id: "n1", nest_name: "Fernhill", effect: "add", fields: [{ key: "title", label: "Title", value: "Call Acme", editable: true }] }],
} as any;
const render = (confirm: any) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ChannelConfirm confirm={confirm} askedBy="Priya Raman" />
    </QueryClientProvider>,
  );

describe("ChannelConfirm", () => {
  it("the asker sees the card with Confirm", () => {
    const html = render({ open: true, count: 1, card });
    expect(html).toContain('data-testid="hootie-card-confirm"');
    expect(html).toContain("Call Acme");
  });
  it("(denied) anyone else sees only that it waits on the asker, not what it would change", () => {
    const html = render({ open: true, count: 1, card: null });
    expect(html).toContain("1 proposed change, waiting on Priya Raman to confirm");
    expect(html).not.toContain("Call Acme");
    expect(html).not.toContain("hootie-card-confirm");
  });
  it("a closed card is one line", () => {
    expect(render({ open: false, count: 2, card: null })).toContain("2 proposed changes, closed");
  });
});
