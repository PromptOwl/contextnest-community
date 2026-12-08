/** PO-1762 D1: the Account page Slack card. Three states, hidden when Slack is off. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SlackConnectionRows, slackStatusText } from "./SlackConnectionSetting";
import type { SlackConnection, SlackWorkspaceConnection } from "../lib/api";

const noop = () => {};
const ws = (over: Partial<SlackWorkspaceConnection> = {}): SlackWorkspaceConnection => ({
  install_id: "i1",
  team_id: "T1",
  team_name: "Acme",
  state: "not_connected",
  connection: null,
  ...over,
});
const connected = ws({
  state: "connected",
  connection: { link_id: "l1", slack_user_id: "U_VIC", slack_name: "vic", method: "oauth", approvals_dm: true, since: "2026-12-08T10:00:00.000Z" },
});
const render = (data: SlackConnection | null) =>
  renderToStaticMarkup(<SlackConnectionRows data={data} busy={null} onConnect={noop} onToggle={noop} onDisconnect={noop} />);

describe("po-1762 Slack card", () => {
  it("is hidden when no Slack workspace is connected to the server", () => {
    expect(render(null)).toBe("");
    expect(render({ available: false, workspaces: [] })).toBe("");
  });

  it("not connected: a Connect Slack button and what it is for", () => {
    const h = render({ available: true, workspaces: [ws()] });
    expect(h).toContain('data-testid="slack-connection-connect"');
    expect(h).toContain("Connect Slack");
    expect(h).toContain("Get review requests as Slack DMs");
    expect(h).not.toContain('data-testid="slack-connection-dm-switch"');
  });

  it("EX-15: connected shows Connected as @vic in Acme, the switch and Disconnect", () => {
    const h = render({ available: true, workspaces: [connected] });
    expect(h).toContain("Connected as @vic in Acme since");
    expect(h).toContain('data-testid="slack-connection-dm-switch"');
    expect(h).toContain('aria-checked="true"');
    expect(h).toContain("Slack notifications on");
    expect(h).toContain('data-testid="slack-connection-disconnect"');
    expect(h).not.toContain('data-testid="slack-connection-connect"');
  });

  it("the switch shows off when the person turned Slack notifications off", () => {
    const off = ws({ ...connected, connection: { ...connected.connection!, approvals_dm: false } });
    const h = render({ available: true, workspaces: [off] });
    expect(h).toContain('aria-checked="false"');
    expect(h).toContain("Slack notifications off");
  });

  it("needs reconnecting after an administrator removed the link", () => {
    const h = render({ available: true, workspaces: [ws({ state: "needs_reconnect" })] });
    expect(h).toContain("Reconnect");
    expect(slackStatusText(ws({ state: "needs_reconnect" }), false)).toMatch(/An administrator removed your Slack connection/);
  });

  it("several workspaces: one row each, named by workspace", () => {
    const h = render({ available: true, workspaces: [connected, ws({ install_id: "i2", team_id: "T2", team_name: "Beta" })] });
    expect(h).toContain('data-testid="slack-connection-setting-i1"');
    expect(h).toContain('data-testid="slack-connection-connect-i2"');
    expect(h).toContain("Slack: Beta");
  });
});
