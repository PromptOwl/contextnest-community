/** PO-1612: the New channel form asks who can see the channel. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentHandle } from "../../lib/api";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { ChannelAudienceFields } from "./NewChannelDialog";
import type { Candidate } from "./Presence";

const people: MentionMember[] = [
  { email: "priya@fernhill.test", name: "Priya" },
  { email: "alex@fernhill.test", name: "Alex" },
];
const agents: AgentHandle[] = [{ handle: "scribe", wakeable: false }];

const html = (isPrivate: boolean, picked: Candidate[] = [], access: "nest" | "private" | "own_nest" = isPrivate ? "private" : "nest") =>
  renderToStaticMarkup(
    <ChannelAudienceFields access={access} onAccessChange={() => {}} picked={picked} onToggle={() => {}} people={people} agents={agents} me="priya@fernhill.test" />,
  );

/** The radio input for one card, as rendered. */
const radio = (h: string, testId: string) => h.match(new RegExp(`<input[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";

describe("po-1612 ChannelAudienceFields", () => {
  it("EX-1: offers Everyone in the nest (selected) or Private, with no people picker", () => {
    const h = html(false);
    expect(h).toContain("Everyone in the nest");
    expect(h).toContain("Private");
    expect(radio(h, "new-channel-public")).toContain("checked");
    expect(radio(h, "new-channel-private")).not.toContain("checked");
    expect(h).not.toContain('data-testid="new-channel-members"');
  });

  it("EX-2: Private shows the people picker and says only the people added can find or read it", () => {
    const h = html(true);
    expect(radio(h, "new-channel-private")).toContain("checked");
    expect(radio(h, "new-channel-public")).not.toContain("checked");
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

  it("PO-1555: Private, with its own nest shows the picker without agents, which do not join that nest", () => {
    const h = html(true, [], "own_nest");
    expect(radio(h, "new-channel-own-nest")).toContain("checked");
    expect(h).toContain('data-testid="new-channel-members"');
    expect(h).toContain("Alex");
    expect(h).not.toContain("scribe");
  });
});
