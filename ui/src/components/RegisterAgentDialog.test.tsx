/** PO-1557: one register form, reused by Control room, My agents and the
 *  chat @-picker. Rendered with the dialog open. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RegisterAgentFields } from "./RegisterAgentDialog";

const html = (nests: Array<{ id: string; name: string }>, nest: string) =>
  renderToStaticMarkup(
    <RegisterAgentFields nests={nests} nest={nest} setNest={() => {}} name="" setName={() => {}} runtime="claude-code" setRuntime={() => {}} description="" setDescription={() => {}} />,
  );

describe("po-1557 RegisterAgentFields", () => {
  it("EX-1: asks for the nest, the name, what it runs on and what it does", () => {
    const h = html([{ id: "n1", name: "Fernhill" }, { id: "n2", name: "Partners" }], "n1");
    expect(h).toContain('id="register-agent-nest"');
    expect(h).toContain('id="register-agent-name"');
    expect(h).toContain('id="register-agent-runtime"');
    expect(h).toContain('id="register-agent-desc"');
    expect(h).toContain(">Fernhill<");
    expect(h).toContain(">Partners<");
  });

  it("with one nest (the chat a person is in), names it instead of asking", () => {
    const h = html([{ id: "n1", name: "Fernhill" }], "n1");
    expect(h).not.toContain("<select");
    expect(h).toContain("Fernhill");
  });
});
