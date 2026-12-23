/**
 * PO-2014: the Account page Teams card, ported from SlackConnectionSetting.test.tsx
 * (same harness: a pure rows component rendered to static markup, plus the
 * status text). Connect, connected with the notifications switch and
 * Disconnect, the install prompt when Teams couldn't deliver, and Reconnect
 * after an administrator removed the link. Hidden when Teams is off.
 *
 * Expected seam (the Slack card's): `TeamsConnectionRows({ data, busy, onConnect,
 * onToggle, onDisconnect })`, which TeamsConnectionSetting renders with its state.
 * The sign-in refusals (other organization, guest, linked to someone else) are
 * shown on the sign-in result page, not on this card: test/teams-approvals.test.ts.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as Card from "./TeamsConnectionSetting";
import type { TeamsConnection } from "../lib/api";

const noop = () => {};
const INSTALL = "https://teams.microsoft.com/l/app/0f1e2d3c-0000-4000-8000-00000000a11d";
const base = (over: Partial<TeamsConnection> = {}): TeamsConnection => ({
  available: true,
  install_id: "i1",
  tenant_id: "t1",
  tenant_name: "Acme",
  state: "not_connected",
  connection: null,
  install_url: INSTALL,
  needs_install: false,
  install_prompt: "To get approval requests in Teams, install the Nest app in Teams.",
  ...over,
});
const connected = base({
  state: "connected",
  connection: { link_id: "l1", aad_object_id: "aad-vic", method: "oauth", approvals_dm: true, since: "2026-12-08T10:00:00.000Z" },
});
const Rows = (Card as Record<string, any>).TeamsConnectionRows as
  | ((p: { data: TeamsConnection | null; busy: string | boolean | null; onConnect: () => void; onToggle: (on: boolean) => void; onDisconnect: () => void }) => any)
  | undefined;
const render = (data: TeamsConnection | null) => {
  expect(Rows, "TeamsConnectionSetting exports TeamsConnectionRows (the Slack card's seam)").toBeTypeOf("function");
  const R = Rows!;
  return renderToStaticMarkup(<R data={data} busy={null} onConnect={noop} onToggle={noop} onDisconnect={noop} />);
};

describe("po-2014 Teams card", () => {
  it("is hidden when Teams is off or not connected on the server", () => {
    expect(render(null)).toBe("");
    expect(render({ available: false, state: "not_connected", connection: null })).toBe("");
  });

  it("not connected: a Connect Teams button and what it is for, no switch", () => {
    const h = render(base());
    expect(h).toContain('data-testid="teams-connection-connect"');
    expect(h).toContain("Connect Teams");
    expect(h).toContain("Get review requests as Teams messages");
    expect(h).not.toContain('data-testid="teams-connection-dm-switch"');
    expect(h).not.toContain('data-testid="teams-connection-disconnect"');
  });

  it("EX-14: connected shows Connected in Acme, the switch on, and Disconnect", () => {
    const h = render(connected);
    expect(h).toContain("Connected in Acme since");
    expect(h).toContain('data-testid="teams-connection-dm-switch"');
    expect(h).toContain('aria-checked="true"');
    expect(h).toContain("Teams notifications on");
    expect(h).toContain('data-testid="teams-connection-disconnect"');
    expect(h).not.toContain('data-testid="teams-connection-connect"');
  });

  it("EX-12: the switch shows off when the person turned Teams notifications off", () => {
    const h = render({ ...connected, connection: { ...connected.connection!, approvals_dm: false } });
    expect(h).toContain('aria-checked="false"');
    expect(h).toContain("Teams notifications off");
  });

  it("EX-13: Teams couldn't deliver because the app isn't installed: the card says so and links to the install", () => {
    const prompt = "Teams couldn't deliver your approval requests. Install the Nest app in Teams, then they arrive there.";
    const h = render({ ...connected, needs_install: true, install_prompt: prompt });
    expect(h).toContain('data-testid="teams-connection-install"');
    expect(h).toContain("Teams couldn&#x27;t deliver your approval requests");
    expect(h).toContain(`href="${INSTALL}"`);
    expect(h).toContain("Install the Nest app");
  });

  it("needs reconnecting after an administrator removed the link", () => {
    const h = render(base({ state: "needs_reconnect" }));
    expect(h).toContain("Reconnect");
    expect(Card.teamsStatusText(base({ state: "needs_reconnect" }))).toMatch(/An administrator removed your Teams connection/);
  });

  it("the status text never says Slack, and keeps no token is promised before connecting", () => {
    for (const t of [base(), connected, base({ state: "needs_reconnect" })]) expect(Card.teamsStatusText(t)).not.toMatch(/slack/i);
    expect(Card.teamsStatusText(base())).toMatch(/keeps no Microsoft password or token/);
  });
});
