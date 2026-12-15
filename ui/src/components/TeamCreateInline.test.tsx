import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { keys } from "../lib/queries";
import { TeamCreateInline } from "./TeamCreateInline";

const six = ["priya", "vic", "wes", "ed", "rae", "sal"].map((n) => ({ email: `${n}@juniper.test`, name: n[0].toUpperCase() + n.slice(1), member: true }));

const render = (people: unknown[]) => {
  const qc = new QueryClient();
  qc.setQueryData(keys.mentionable("n1"), { people });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <TeamCreateInline nestId="n1" me="priya@juniper.test" onShared={() => {}} />
    </QueryClientProvider>,
  );
};

describe("PO-1853 EX-10: a team from the people already in the nest", () => {
  it("PO-1853 EX-10: Juniper's people are listed with checkboxes and Select all; one Create team button; no address to type", () => {
    const html = render(six);
    expect(html.match(/data-testid="team-create-person"/g)).toHaveLength(5); // everyone but Priya, who owns the team
    expect(html).toContain("Select all (5)");
    expect(html.match(/Create team/g)).toHaveLength(1);
    expect(html).not.toMatch(/teammate@|name@company/);
    expect(html).not.toContain("Teams page");
  });

  it("PO-1853 EX-10: with nobody else in the nest it says so, and what to do first", () => {
    const html = render([six[0]]);
    expect(html).toContain("A team is made from people in this nest.");
    expect(html).toContain("Invite people first");
  });
});
