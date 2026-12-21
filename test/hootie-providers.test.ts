/**
 * PO-1664 EX-1: a new provider reaches the turn through the provider list
 * alone. toolsFor merges its tools and prompt lines; the runner needs no change.
 */
import { describe, it, expect } from "vitest";
import { toolsFor, type Provider, type ProviderContext } from "../src/hootie/providers/index.js";

const tool = (name: string) => ({ name, description: name, parameters: { type: "object", properties: {} } }) as never;

describe("PO-1664 EX-1: a provider added to the list reaches the turn", () => {
  it("its tools and prompt lines come through; a disabled one adds nothing", async () => {
    const added: Provider = { id: "new", load: () => ({ tools: [tool("new_tool")], lines: ["new line"] }) };
    const off: Provider = { id: "off", enabled: () => false, load: () => ({ tools: [tool("off_tool")], lines: ["off line"] }) };
    // toolsFor fills the turn's prompt documents with its budget.
    const ctx = { turn: { budget: { searches: 3, reads: 3 } }, system: { prompts: [] } } as unknown as ProviderContext;
    const out = await toolsFor(ctx, [added, off]);
    expect(out.tools.map((t) => t.name)).toEqual(["new_tool"]);
    expect(out.lines).toEqual(["new line"]);
  });
});
