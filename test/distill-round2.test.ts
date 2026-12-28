/**
 * PO-1955, review round 2: a damaged ontology file (R2-1) and an update that
 * would drop a field (R2-2). R2-3 and R2-4 are in distill-hootie-card.test.ts.
 */
import { readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACME, app, boot, distill, DRAFT_TEXT, expectOk, expectRefused, expectStarted, fresh, HOUR, jobRows, jsonRequest, MARK, model, must, nestMcp, noModelKey, ontology, schedule, scheduleRow, schedules, SERVER, settle, shutdown, SITE, tick, who, writesNothing,
} from "./distill-mcp/harness";

const BUNDLED = readFileSync(join(process.cwd(), "seeds", "distill-ontology.md"), "utf8").trim();
let n1 = "";
beforeAll(() => boot(), 120_000);
afterAll(shutdown);
beforeEach(async () => {
  ({ n1 } = await fresh());
});
afterEach(async () => {
  vi.restoreAllMocks();
  await settle();
});

/** Breaks the front matter of the ontology's file on disk, as a hand edit can. */
async function damage(): Promise<{ file: string; text: string }> {
  await ontology(n1, true);
  const root = process.env.DATA_ROOT!;
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.includes(n1) && f.endsWith(join("distill", "default-ontology.md")));
  expect(files).toHaveLength(1);
  const file = join(root, files[0]!);
  const text = `---\ntitle: [broken\n---\n${readFileSync(file, "utf8")}`;
  writeFileSync(file, text);
  return { file, text };
}

describe("R2-1: a damaged ontology file counts as not approved", () => {
  it.each<[string, () => Promise<unknown>]>([
    ["MCP", async () => expectStarted(await distill(nestMcp(n1), who.ed.apiKey, { url: ACME }))],
    ["REST", async () => must(await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey))],
    ["run now", async () => expectStarted(await schedules(nestMcp(n1), who.ed.apiKey, "run", { id: await schedule(who.ed, n1) }))],
    ["the scheduler", async () => (await schedule(who.ed, n1), expect(await tick(Date.now() + 2 * HOUR)).toHaveLength(1))],
  ])("%s: the distill runs with the bundled text, and the file stays as it was", async (_name, start) => {
    const { file, text } = await damage();
    await start();
    await settle();
    expect((await jobRows()).map((j) => j.status)).toEqual(["done"]);
    expect(model.systems.length).toBeGreaterThan(0);
    for (const s of model.systems) {
      expect(s).toContain(BUNDLED);
      expect(s).not.toContain(MARK);
      expect(s).not.toContain(DRAFT_TEXT);
    }
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("the agent prompt has the bundled text and names no copy in the nest", async () => {
    await damage();
    noModelKey();
    const { prompt } = expectOk(await distill(nestMcp(n1), who.ed.apiKey, { url: ACME }));
    expect(prompt).toContain(BUNDLED);
    expect(prompt).not.toContain(MARK);
    expect(prompt).not.toContain("also in the nest");
  });

  it("control: a database error still fails the distill", async () => {
    await ontology(n1, true);
    const { distillOntology } = await import("../src/distill/service.js");
    const db = (await import("../src/db/client.js")).getDb();
    const get = db.get.bind(db);
    vi.spyOn(db, "get").mockImplementation((sql: string, params?: any) => (sql.includes("approved_versions") ? Promise.reject(new Error("database is down")) : get(sql, params)));
    await expect(distillOntology(n1)).rejects.toThrow("database is down");
  });
});

const NEED_AT_TIME = "weekday and time_zone need at_time.";
describe("R2-2: an update never drops weekday or time_zone silently", () => {
  it.each<[string, Record<string, unknown>]>([
    ["enabled and weekday", { enabled: true, weekday: 3 }],
    ["name and time_zone", { name: "New name", time_zone: "Europe/London" }],
    ["every_minutes, weekday and time_zone", { every_minutes: 120, weekday: 3, time_zone: "UTC" }],
    ["enabled and weekday null (each day)", { enabled: true, weekday: null }],
  ])("%s, without at_time, is refused on both addresses and the row stays as it was", async (_name, args) => {
    const id = await schedule(who.ed, n1);
    const before = await scheduleRow(id);
    for (const path of [nestMcp(n1), SERVER]) {
      await writesNothing([n1], async () => expectRefused(await schedules(path, who.ed.apiKey, "update", { id, ...args }), "VALIDATION_FAILED", NEED_AT_TIME));
    }
    expect(await scheduleRow(id)).toEqual(before);
  });

  it("control: every_minutes with weekday and time_zone null, which it clears, still works", async () => {
    const id = await schedule(who.ed, n1);
    const r = expectOk(await schedules(SERVER, who.ed.apiKey, "update", { id, every_minutes: 120, weekday: null, time_zone: null }));
    expect(r.schedule).toMatchObject({ every_minutes: 120, at_time: null, weekday: null, time_zone: null });
  });
});
