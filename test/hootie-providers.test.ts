/**
 * PO-1664 EX-1: a new provider reaches the turn through the provider list
 * alone. toolsFor merges its tools and prompt lines; the runner needs no change.
 */
import { describe, it, expect } from "vitest";
import { toolsFor, type Provider, type ProviderContext } from "../src/hootie/providers/index.js";

const tool = (name: string) => ({ name, description: name, parameters: { type: "object", properties: {} } }) as never;

describe("PO-1664 EX-1: a provider added to the list reaches the turn", () => {
  it("its tools and prompt lines come through; a disabled one adds nothing", async () => {
    const added: Provider = { id: "new", tools: () => [tool("new_tool")], promptLines: () => ["new line"] };
    const off: Provider = { id: "off", enabled: () => false, tools: () => [tool("off_tool")], promptLines: () => ["off line"] };
    const out = await toolsFor({} as ProviderContext, [added, off]);
    expect(out.tools.map((t) => t.name)).toEqual(["new_tool"]);
    expect(out.lines).toEqual(["new line"]);
  });
});
