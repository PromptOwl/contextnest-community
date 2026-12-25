/**
 * PO-1955, EX-93 to EX-95: how the three tools are listed, classified and
 * counted. The fixtures are in harness.ts.
 */
import { spawnSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { boot, fresh, listTools, nestMcp, SERVER, settle, shutdown, TOOLS, who } from "./harness";

let nestAddress = "";
beforeAll(boot, 120_000);
afterAll(shutdown);
beforeEach(async () => {
  nestAddress = nestMcp((await fresh()).n1);
});
afterEach(settle);

const HINTS = {
  context_distill: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  context_distill_jobs: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  context_distill_schedules: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
};

describe("the three distill tools", () => {
  it("EX-93 a personal key is offered all three on both addresses, with the same hints", async () => {
    for (const path of [nestAddress, SERVER]) {
      const tools = await listTools(path, who.ed.apiKey);
      for (const name of TOOLS) {
        expect(tools.has(name), `${path} lists ${name}`).toBe(true);
        expect(tools.get(name).annotations, `${path} ${name}`).toMatchObject(HINTS[name]);
      }
    }
  });

  it("EX-93 nest is an argument on /mcp only: required for context_distill, optional for the other two", async () => {
    const [here, server] = [await listTools(nestAddress, who.ed.apiKey), await listTools(SERVER, who.ed.apiKey)];
    for (const name of TOOLS) {
      expect(Object.keys(here.get(name)?.inputSchema.properties ?? { missing: 1 }), name).not.toContain("missing");
      expect(here.get(name).inputSchema.properties, name).not.toHaveProperty("nest");
      expect(server.get(name)?.inputSchema.properties, name).toHaveProperty("nest");
      expect((server.get(name).inputSchema.required ?? []).includes("nest"), name).toBe(name === "context_distill");
    }
  });

  it("EX-93 the list action is a read that stays inside, and the other actions are not", async () => {
    const { isReadCall, reachesOutside } = await import("../../src/mcp/annotations.js");
    const outside = reachesOutside as (name: string, args?: Record<string, unknown>) => boolean;
    expect(isReadCall("context_distill_schedules", { action: "list" })).toBe(true);
    expect(outside("context_distill_schedules", { action: "list" })).toBe(false);
    for (const action of ["create", "update", "delete", "restore", "run"]) {
      expect(isReadCall("context_distill_schedules", { action }), action).toBe(false);
      expect(outside("context_distill_schedules", { action }), action).toBe(true);
    }
    expect(isReadCall("context_distill_jobs")).toBe(true);
    expect(isReadCall("context_distill")).toBe(false);
  });

  it("EX-94 the schema check passes, and its baseline went up by 2 for the two new tools", () => {
    const script = join(process.cwd(), "scripts", "check-mcp-schemas.mjs");
    const out = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(out.status, out.stdout + out.stderr).toBe(0);
    // Each step of the count is one entry in the comment block: "//   136->137 <tools> (…) — why".
    // The numbers are relative: whichever pull request merges second moves them.
    const entries = readFileSync(script, "utf8").split(/\n(?=\/\/ {3}\d+(?:->\d+)? )/);
    const entry = entries.find((e) => /\bcontext_distill_jobs\b/.test(e) && /\bcontext_distill_schedules\b/.test(e));
    expect(entry, "an entry that names both tools").toBeDefined();
    const [, from, to] = /^\/\/ {3}(\d+)->(\d+) /.exec(entry!) ?? [];
    expect(Number(to) - Number(from)).toBe(2);
    expect(Number(/baseline (\d+)/.exec(out.stdout)![1])).toBeGreaterThanOrEqual(Number(to));
  });

  it("EX-95 SERVER_WRITE_TOOLS holds neither distill write tool (EX-23 and EX-89 test the gate in the handler)", async () => {
    const gate = ((await import("../../src/mcp/server-routes.js")) as Record<string, any>).SERVER_WRITE_TOOLS;
    expect(gate, "server-routes.ts exports SERVER_WRITE_TOOLS").toBeDefined();
    expect(gate.has("context_create")).toBe(true);
    expect(gate.has("context_distill")).toBe(false);
    expect(gate.has("context_distill_schedules")).toBe(false);
  });
});
