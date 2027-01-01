import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { HostedSubscription } from "../../../lib/api";
import { TeamCredits } from "./page";

const sub: HostedSubscription = {
  plan: "team", canManage: false, ownerEmail: "owner@example.org",
  seatsAllowed: 2, seatsUsed: 2, members: ["owner@example.org", "member@example.org"],
  credits: {
    included: 500, extra: 200, used: 100, remaining: 600,
    resetAt: "2027-03-01T00:00:00Z", topUpUrl: "https://app.example.org/credits/team",
  },
};
const card = (changes: Partial<HostedSubscription>) =>
  renderToStaticMarkup(<TeamCredits sub={{ ...sub, ...changes }} refresh={() => {}} />);

describe("Team AI credits", () => {
  it("shows the shared balance and reset date to members without exposing the purchase link", () => {
    const html = card({});
    expect(html).toContain("600");
    expect(html).toContain("2027-03-01T00:00:00Z");
    expect(html).toContain("including top-ups, expire");
    expect(html).not.toContain("https://app.example.org/credits/team");
    expect(html).toContain("Ask your Team owner");
  });

  it("offers checkout to the owner only for a configured Team", () => {
    expect(card({ canManage: true })).toContain('href="https://app.example.org/credits/team"');
    expect(card({ canManage: true, plan: "free" })).toBe("");
    expect(card({ canManage: true, credits: null })).toBe("");
  });
});
