/** PO-2182: the people picker across nests names the nests we share, and never says "this nest". */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PeoplePicker } from "./Presence";

const people = [{ email: "me@fernhill.test", name: "Me" }, { email: "dana@fernhill.test", name: "Dana" }];
const html = (list: typeof people, detail?: (email: string) => string) =>
  renderToStaticMarkup(<PeoplePicker people={list} agents={[]} me="me@fernhill.test" picked={[]} onToggle={() => {}} detail={detail} />);

describe("PO-2182 PeoplePicker across nests", () => {
  it("EX-3: a person shows the nests we share; the person themselves is not offered", () => {
    const h = html(people, () => "Marketing and 9 more nests");
    expect(h).toContain("Marketing and 9 more nests");
    expect(h).not.toContain("me@fernhill.test");
  });
  it("EX-4: with nobody to offer it says so, in the words for every nest", () => {
    expect(html([], () => "")).toContain("Nobody shares a nest with you yet.");
    expect(html([])).toContain("Everyone here is already in it.");
  });
});
