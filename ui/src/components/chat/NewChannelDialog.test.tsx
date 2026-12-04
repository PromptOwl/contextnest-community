/** PO-1612: the New channel form asks who can see the channel. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChannelAudienceFields } from "./NewChannelDialog";

const people = [
  { email: "priya@fernhill.test", name: "Priya" },
  { email: "alex@fernhill.test", name: "Alex" },
];
const agents = [{ handle: "scribe" }] as any;

const html = (isPrivate: boolean, picked: any[] = []) =>
  renderToStaticMarkup(
    <ChannelAudienceFields isPrivate={isPrivate} onPrivateChange={() => {}} picked={picked} onToggle={() => {}} people={people as any} agents={agents} me="priya@fernhill.test" />,
  );

describe("po-1612 ChannelAudienceFields", () => {
  it("EX-1: offers Everyone in the nest (selected) or Private, with no people picker", () => {
    const h = html(false);
    expect(h).toContain("Everyone in the nest");
    expect(h).toContain("Private");
    expect(h).toMatch(/data-testid="new-channel-public"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="new-channel-public"/);
    expect(h).toMatch(/data-testid="new-channel-private"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="new-channel-private"/);
    expect(h).not.toContain('data-testid="new-channel-members"');
  });

  it("EX-2: Private shows the people picker and says only the people added can find or read it", () => {
    const h = html(true);
    expect(h).toMatch(/data-testid="new-channel-private"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="new-channel-private"/);
    expect(h).toContain('data-testid="new-channel-members"');
    expect(h).toContain("Only you and the people you add can find or read it");
    // The creator is always a member, so she is not offered.
    expect(h).toContain("Alex");
    expect(h).not.toContain(">Priya<");
  });

  it("EX-3: a picked person shows as a chip that can be removed", () => {
    const h = html(true, [{ kind: "person", email: "alex@fernhill.test", name: "Alex" }]);
    expect(h).toContain('aria-label="Remove Alex"');
  });
});
