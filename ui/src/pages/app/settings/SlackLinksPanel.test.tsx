/** PO-1762 EX-30 / EX-34: the "Slack links" list on Server settings → Surfaces. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SlackLinkRows } from "./SlackLinksPanel";
import type { SurfacesLink } from "../../../lib/api";

const link = (id: string, over: Partial<SurfacesLink> = {}): SurfacesLink => ({
  id,
  install_id: "i1",
  surface: "slack",
  surface_user_id: `U_${id}`,
  community_user_id: `user-${id}`,
  method: "oauth",
  status: "active",
  revoked_at: null,
  created_at: "2026-12-08T10:00:00.000Z",
  community_email: `${id}@acme.test`,
  community_name: null,
  slack_name: null,
  team_id: "T1",
  team_name: null,
  ...over,
});
const render = (links: SurfacesLink[] | null, error = false) =>
  renderToStaticMarkup(<SlackLinkRows links={links} error={error} busy={null} onRevoke={() => {}} />).replace(/&#x27;/g, "'");
/** The markup from one row's testid to the next row's. */
const row = (html: string, id: string) => {
  const part = html.split('data-testid="slack-link-row-').find((p) => p.startsWith(`${id}"`));
  expect(part, `row ${id}`).toBeTruthy();
  return part!;
};

describe("PO-1762 Slack links", () => {
  it("EX-30 rows show person, Slack name, workspace and status; only active rows offer Revoke", () => {
    const html = render([
      link("dana", { status: "revoked", revoked_at: "2026-12-09T10:00:00.000Z", community_name: "Dana Reed", slack_name: "dana.r", team_name: "Acme" }),
      link("vic", { community_name: "Vic Stone", slack_name: "vic.s", team_name: "Acme" }),
      link("bare"),
      link("ghost", { community_email: null }),
      link("teams", { surface: "teams" }),
    ]);
    const vic = row(html, "vic");
    for (const text of ["Vic Stone", "@vic.s", "Acme", ">Active<", 'data-testid="slack-link-status-vic"', 'data-testid="slack-link-revoke-vic"']) expect(vic).toContain(text);

    const dana = row(html, "dana");
    for (const text of ["Dana Reed", "@dana.r", "Acme", ">Revoked<", 'data-testid="slack-link-status-dana"']) expect(dana).toContain(text);
    expect(html).not.toContain('data-testid="slack-link-revoke-dana"');

    // No names known: the email, the Slack user id and the team id stand in; then the user id for the email.
    for (const text of ["bare@acme.test", "U_bare", "T1"]) expect(row(html, "bare")).toContain(text);
    expect(row(html, "ghost")).toContain("user-ghost");

    // Active first, though the revoked link came first; other surfaces are not Slack links.
    expect(html.indexOf("slack-link-row-vic")).toBeLessThan(html.indexOf("slack-link-row-dana"));
    expect(html.indexOf("slack-link-row-ghost")).toBeLessThan(html.indexOf("slack-link-row-dana"));
    expect(html).not.toContain("slack-link-row-teams");
  });

  it("EX-34 no links shows the empty text; a failed load shows the error text", () => {
    const empty = render([]);
    expect(empty).toContain('data-testid="slack-links-empty"');
    expect(empty).toContain("No one has connected Slack yet.");
    expect(empty).not.toContain('data-testid="slack-links-error"');
    // Links on another surface only: still no one on Slack.
    expect(render([link("t", { surface: "teams" })])).toContain('data-testid="slack-links-empty"');

    const failed = render(null, true);
    expect(failed).toContain('data-testid="slack-links-error"');
    expect(failed).toContain("Couldn't load Slack links. Reload to try again.");
    expect(failed).not.toContain('data-testid="slack-links-empty"');

    // Still loading: neither.
    const loading = render(null);
    expect(loading).not.toContain('data-testid="slack-links-empty"');
    expect(loading).not.toContain('data-testid="slack-links-error"');
  });
});
