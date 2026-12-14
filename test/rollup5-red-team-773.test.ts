/**
 * Red team 773 — the findings as failing tests (expected behaviour asserted).
 *
 *   RT-F1  a removal whose status carries whitespace must ask twice (the
 *          handler trims it: src/mcp/tools.ts context_update archive check)
 *   RT-F2  Hootie's context_update { status: "archived" } must archive, not
 *          fail on its own `nest` argument
 *   RT-F3  a Confirm whose op refused must not come back ok: true
 *   RT-F4  a target-steering argument is never an editable card field
 *   RT-F5  rotating a system key (kills the key) asks twice
 *   RT-F4b a write aimed by selector is not proposed (it reaches documents the turn never showed)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { jsonRequest, settleSeals } from "./helpers.js";
import { makeWorld, cardOf, type World } from "./rollup5-red-team-773-world.js";

describe("pure policy", () => {
  it("RT-F1: status ' archived' / 'archived ' / 'archived\\n' asks twice", async () => {
    const { confirmPolicy } = await import("../src/hootie/confirm.js");
    for (const status of [" archived", "archived ", "archived\n", "\tArchived"]) {
      expect(confirmPolicy("context_update", { id: "nodes/x", status }), JSON.stringify(status)).toBe("confirm-strong");
    }
  });

  it("RT-F4: selector / system_id / template_id are not editable on the card", async () => {
    const { presentAction } = await import("../src/hootie/present.js");
    const none = () => null;
    const bulk = presentAction({ tool: "context_bulk_update", args: { nest: "n", selector: "#launch", patch: { add_tags: ["x"] } }, nestName: "N", titleOf: none, typeOf: none, personOf: none });
    expect(bulk.fields.find((f) => f.key === "selector")?.editable).toBe(false);
    const sys = presentAction({ tool: "context_systems", args: { nest: "n", action: "rotate", system_id: "sys-1" }, nestName: "N", titleOf: none, typeOf: none, personOf: none });
    expect(sys.fields.find((f) => f.key === "system_id")?.editable).toBe(false);
    const tpl = presentAction({ tool: "context_template_retire", args: { library_nest_id: "n", template_id: "tpl-1", retired: true }, nestName: null, titleOf: none, typeOf: none, personOf: none });
    expect(tpl.fields.find((f) => f.key === "template_id")?.editable).toBe(false);
  });

  it("RT-F5: rotating a system's key asks twice", async () => {
    const { confirmPolicy } = await import("../src/hootie/confirm.js");
    expect(confirmPolicy("context_systems", { action: "rotate", system_id: "s" })).toBe("confirm-strong");
  });
});

describe("through the real routes", () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld();
    await w.setRole(w.juniper, w.dana.email, "write");
  }, 180_000);
  afterAll(async () => {
    delete process.env.HOOTIE_ENABLED;
    delete process.env.HOOTIE_SCRIPTED_MODEL;
    await w.env.cleanup();
  });

  it("RT-F2: a confirmed archive through context_update archives", async () => {
    const id = (await jsonRequest(w.app, "POST", `/nests/${w.juniper}/nodes`, { title: `F2 ${Date.now()}`, content: "keep me" }, w.priya.apiKey)).data.node.id;
    await settleSeals();
    // The document's steward (Priya, who wrote it) archives: a writer who isn't its steward is refused, rightly.
    const r = await w.play(w.priya, [{ calls: [{ name: "context_search", input: { nest: w.juniper, query: "keep me" } }] }, { calls: [{ name: "context_update", input: { nest: w.juniper, id, status: "archived" } }] }, { text: "Proposed." }], { label: "F2" });
    const card = cardOf(r.ev);
    const c = await w.confirm(w.priya, { batch: card.batch, approve: [{ id: "a1" }], strong: true });
    expect(c.data.results[0].text).not.toMatch(/takes no other changes/);
    expect(c.data.results[0].text, c.data.results[0].text).toMatch(/^Archived/);
    expect(c.data.results[0].ok).toBe(true);
  });

  it("RT-F3: a refused share (writer asks for admin) reads as not done", async () => {
    const r = await w.play(
      w.dana,
      [{ calls: [{ name: "call_tool", input: { tool: "context_share_nest", arguments: { nest: w.juniper, email: w.eve.email, permission: "admin" } } }] }, { text: "Proposed." }],
      { label: "F3", message: "please share the nest with eve" },
    );
    const card = cardOf(r.ev);
    expect(card?.actions?.[0]?.tool).toBe("context_share_nest");
    const c = await w.confirm(w.dana, { batch: card.batch, approve: [{ id: "a1" }], strong: true });
    expect(c.data.results[0].text).toMatch(/Failed to share nest/);
    expect(c.data.results[0].ok).toBe(false);
  });

  it("RT-F4b: a bulk update aimed by selector is refused before a card", async () => {
    const r = await w.play(
      w.dana,
      [{ calls: [{ name: "call_tool", input: { tool: "context_bulk_update", arguments: { nest: w.juniper, selector: "#launch", patch: { add_tags: ["x"] } } } }] }, { text: "Tool said: {{tool_results}}" }],
      { label: "F4b" },
    );
    expect(cardOf(r.ev)).toBeFalsy();
    expect(JSON.stringify(r.ev)).toContain("not by a selector");
  });
});
