/** PO-1762 F2: the by-hand guide lists the sign-in user scopes and never sends admins to Reinstall to Workspace. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ByHandGuide } from "./SlackAppCard";

const BASE = "https://nest.example.test";
const urls = { events: `${BASE}/e`, interactions: `${BASE}/i`, commands: `${BASE}/c`, redirect: `${BASE}/surfaces/slack/oauth/callback` };

describe("po-1762 Slack app by-hand guide", () => {
  it("has a User Token Scopes row with openid, email, profile", () => {
    const h = renderToStaticMarkup(<ByHandGuide urls={urls} />);
    expect(h).toContain("User Token Scopes");
    expect(h).toContain('data-testid="hosted-slack-user-scopes"');
    expect(h).toContain("openid, email, profile");
  });

  it("says to approve again with Open Slack to approve, not Slack's Reinstall to Workspace", () => {
    const h = renderToStaticMarkup(<ByHandGuide urls={urls} />);
    expect(h).toMatch(/Open Slack to approve in Control room → Setup/);
    expect(h).toMatch(/Don(&#x27;|')t use Slack(&#x27;|')s Install App → Reinstall to Workspace/);
  });
});
