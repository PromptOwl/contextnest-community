/**
 * PO-1638 EX-5: the server tells only server admins whether a team member has
 * an account. Without the flag the Teams page shows no status tick at all,
 * rather than calling everyone "invited"; with it (a server admin) the tick
 * is green or red as before.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MemberStatus } from "./page";

const html = (registered?: boolean) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <MemberStatus registered={registered} />
    </TooltipProvider>,
  );

describe("MemberStatus (PO-1638)", () => {
  it("EX-5: renders nothing when the server did not say", () => {
    expect(html(undefined)).toBe("");
  });

  it("EX-4: a server admin still sees green for an account and red for an invite", () => {
    expect(html(true)).toContain("text-green-600");
    expect(html(false)).toContain("text-red-500");
  });
});
