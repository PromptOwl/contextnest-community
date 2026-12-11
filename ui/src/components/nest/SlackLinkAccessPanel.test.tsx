/** PO-1624 EX-12: the nest Settings section for what a Slack account link does. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SLACK_LINK_ACCESS_OPTIONS, SlackLinkAccessPanel } from "./SlackLinkAccessPanel";

describe("PO-1624 EX-12 Slack account links section", () => {
  it("offers exactly the three server values, ask_owner first, in plain words", () => {
    expect(SLACK_LINK_ACCESS_OPTIONS.map((o) => o.value)).toEqual(["ask_owner", "automatic", "off"]);
    expect(SLACK_LINK_ACCESS_OPTIONS.map((o) => o.label)).toEqual(["Ask an owner", "Add as viewer", "Do not give access"]);
  });

  it("renders the section title and says a private nest never gives access", () => {
    const h = renderToStaticMarkup(<SlackLinkAccessPanel value="ask_owner" onChange={() => {}} />);
    expect(h).toContain('data-testid="slack-link-access-panel"');
    expect(h).toContain("Slack account links");
    expect(h).toContain("never gives access");
  });
});
