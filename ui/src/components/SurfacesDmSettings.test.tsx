/** PO-2195: the server switches for what the Nest app sends people as DMs. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SurfacesDmRows } from "./SurfacesDmSettings";

const render = (approvals_dm: boolean, personal_dm: boolean) =>
  renderToStaticMarkup(<SurfacesDmRows value={{ approvals_dm, personal_dm }} busy={false} onChange={() => {}} />);

describe("po-2195 server DM switches", () => {
  it("shows a switch for review requests and one for assignments, comments and mentions, as saved", () => {
    const h = render(true, false);
    expect(h).toContain("Send review requests as Slack DMs");
    expect(h).toContain("Send assignments, comments and mentions as Slack DMs");
    const checked = [...h.matchAll(/aria-checked="(true|false)"/g)].map((m) => m[1]);
    expect(checked).toEqual(["true", "false"]);
  });
});
