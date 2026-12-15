import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";

// A shared deployment: before PO-1853 the add control opened on Team there.
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ sharedDeployment: true, adminStatus: { me: { email: "priya@juniper.test" } }, promptowlTeamsEnabled: false }) }));

import { CollaboratorManager } from "./CollaboratorManager";
import { ShareNestDialog } from "./ShareNestDialog";

const wrap = (el: JSX.Element) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{el}</QueryClientProvider>);

describe("PO-1853 EX-11: Invite opens on Person, the cursor in the address box, one Send", () => {
  it("PO-1853 EX-11: the add control starts on Person even on a shared deployment, focused, with one Send invite", () => {
    const html = wrap(<CollaboratorManager nestId="n1" nestName="Juniper" onChanged={() => {}} showTeams />);
    expect(html).toContain("Add a person");
    expect(html).not.toContain("Add a team");
    expect(html).toMatch(/data-testid="collab-person-input"[^>]*autofocus|autofocus[^>]*data-testid="collab-person-input"/i);
    expect(html.match(/Send invite/g)).toHaveLength(1);
  });

  it("PO-1853 EX-11: the share dialog opens on People (not Teams) on a shared deployment", () => {
    // Radix Dialog portals render nothing on the server; the default tab is in the source.
    const src = readFileSync(new URL("./ShareNestDialog.tsx", import.meta.url), "utf8");
    expect(src).toContain('useState<"people" | "teams">(initialTab ?? "people")');
    expect(ShareNestDialog).toBeTypeOf("function");
  });

  it("PO-1853 EX-11: the nest header's Invite opens that dialog, not the Setup page", () => {
    const src = readFileSync(new URL("./NestView.tsx", import.meta.url), "utf8");
    const invite = src.slice(src.indexOf('data-testid="nest-invite"') - 400, src.indexOf('data-testid="nest-invite"'));
    expect(invite).toContain("setInviteOpen(true)");
    expect(invite).not.toContain('setActiveTab("collaborators")');
    expect(src).toMatch(/inviteOpen && \(\s*<ShareNestDialog[\s\S]*?initialTab="people"/);
  });
});
