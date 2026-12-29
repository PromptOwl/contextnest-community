/**
 * PO-1955, EX-96 to EX-98: a distill that the server runs reads the approved
 * ontology of the nest, or the bundled one, and never a draft. The fixtures
 * are in harness.ts.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, app, boot, distill, documents, DRAFT_TEXT, expectStarted, fresh, HOUR, jobRows, jsonRequest, MARK, model, must, nestMcp, ontology, schedule, schedules, settle, shutdown, SITE, tick, who, world,
} from "./harness";

let n1 = "";
let nestAddress = "";
beforeAll(boot, 120_000);
afterAll(shutdown);
beforeEach(async () => {
  ({ n1 } = await fresh());
  nestAddress = nestMcp(n1);
});
afterEach(settle);

const BUNDLED = readFileSync(join(process.cwd(), "seeds", "distill-ontology.md"), "utf8").trim();

/** The system prompts of the run that just ended: one for each pass, at least. */
async function prompts(): Promise<string[]> {
  await settle();
  expect((await jobRows()).map((j) => [j.status, j.error])).not.toContainEqual(["failed", expect.anything()]);
  const seen = model.systems.splice(0);
  expect(seen.length).toBeGreaterThanOrEqual(2);
  return seen;
}
function expectApproved(systems: string[]) {
  for (const s of systems) {
    expect(s).toContain(MARK);
    expect(s).not.toContain(DRAFT_TEXT);
  }
}

describe("the ontology of a distill that the server runs", () => {
  it.each([
    ["MCP", async () => void expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }))],
    ["REST", async () => void must(await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey))],
  ])("EX-96 started over %s, every prompt has the approved ontology and not the draft on top of it", async (_name, start) => {
    const id = await ontology(n1, true);
    await start();
    expectApproved(await prompts());
    expect((await documents(n1)).find((d) => d.id === id)?.version).toBe(2);
  });

  it.each([
    ["MCP", async () => void expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }))],
    ["REST", async () => void must(await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey))],
  ])("EX-97 started over %s in a governed nest whose ontology was never approved, every prompt has the bundled text", async (_name, start) => {
    must(await jsonRequest(app, "PATCH", `/nests/${n1}/settings`, { stewardship_enabled: true }, who.o.apiKey));
    await ontology(n1, false);
    await start();
    for (const s of await prompts()) {
      expect(s).toContain(BUNDLED);
      expect(s).not.toContain(DRAFT_TEXT);
    }
  });

  it("EX-98 a run of a schedule over MCP has the approved ontology and not the draft", async () => {
    await ontology(n1, true);
    const s = await schedule(who.ed, n1);
    expectStarted(await schedules(nestAddress, who.ed.apiKey, "run", { id: s }));
    expectApproved(await prompts());
    // An unchanged source makes no model call, so the site has something new for the next run.
    world.text = "Acme now also makes green widgets for florists. ".repeat(10);
    expect(await tick(Date.now() + 2 * HOUR)).toHaveLength(1);
    expectApproved(await prompts());
  });

  it("EX-98 a run that the scheduler starts has the approved ontology and not the draft", async () => {
    await ontology(n1, true);
    await schedule(who.ed, n1);
    expect(await tick(Date.now() + 2 * HOUR)).toHaveLength(1);
    expectApproved(await prompts());
  });
});
