/**
 * PO-1955, EX-D1 to EX-D4: the distill tools on a nest's deep link
 * (/mcp/nests/<id>) use the nest of the path. Plain /mcp stays explicit.
 * (EX-D5 is the path filter in distill-round2.test.ts.) Fixtures: harness.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, app, boot, distill, expectOk, expectRefused, fresh, inaccessible, jobRows, jobs, jsonRequest, listTools, must, nestKey, NO_SCHEDULE, pastJob, restJobs, restSchedules, schedule, scheduleRow, scheduleRows, schedules, SERVER, settle, share, shutdown, SITE, TOOLS, who, writesNothing,
} from "./harness";

let n1 = "";
let n2 = "";
let deep = "";
beforeAll(boot, 120_000);
afterAll(shutdown);
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
  deep = `/mcp/nests/${n1}`;
});
afterEach(settle);

const HOURLY = { name: "X", url: ACME, every_minutes: 60 };
const CREDENTIALS: Array<[string, () => Promise<string>]> = [
  ["a personal key", async () => who.ed.apiKey],
  ["a write key for the nest", () => nestKey(who.ed, n1, "write")],
];

describe("PO-1955 EX-D1: the deep link defaults to the nest of its path", () => {
  it.each(CREDENTIALS)("EX-D1 context_distill with no nest starts a job in the path's nest, for %s", async (_name, credential) => {
    const key = await credential();
    const job = expectOk(await distill(deep, key, { url: ACME })).job;
    expect(job.nest_id).toBe(n1);
    await settle();
    expect((await restJobs(who.ed)).map((j) => [j.id, j.nest_id])).toEqual([[job.id, n1]]);
  });

  it.each(CREDENTIALS)("EX-D1 create with no nest saves the schedule in the path's nest, for %s", async (_name, credential) => {
    const key = await credential();
    const made = expectOk(await schedules(deep, key, "create", HOURLY)).schedule;
    expect(made.nest_id).toBe(n1);
    expect((await restSchedules(who.ed)).map((s) => [s.id, s.nest_id])).toEqual([[made.id, n1]]);
  });

  it.each(CREDENTIALS)("EX-D1 the lists with no nest hold the path's nest only, for %s", async (_name, credential) => {
    const here = await schedule(who.ed, n1, { name: "In one" });
    await schedule(who.ed, n2, { name: "In two" });
    const job = await pastJob(who.ed, n1);
    await pastJob(who.ed, n2);
    const key = await credential();
    expect(expectOk(await schedules(deep, key, "list")).schedules.map((s: any) => s.id)).toEqual([here]);
    expect(expectOk(await jobs(deep, key)).jobs.map((j: any) => j.id)).toEqual([job]);
  });

  it.each(CREDENTIALS)("EX-D1 tools/list offers nest as optional, with its default, for %s", async (_name, credential) => {
    const tools = await listTools(deep, await credential());
    for (const name of TOOLS) {
      const schema = tools.get(name)?.inputSchema;
      expect(schema, `${name} is listed`).toBeDefined();
      expect(schema.required ?? [], name).not.toContain("nest");
      expect(schema.properties.nest?.description, name).toContain("Defaults to this connection's nest.");
    }
  });
});

describe("PO-1955 EX-D2: another nest is refused, and plain /mcp needs a nest to write", () => {
  it.each(CREDENTIALS)("EX-D2 start, create and list that name another nest are not found, and nothing is written, for %s", async (_name, credential) => {
    const key = await credential();
    await schedule(who.ed, n2, { name: "In two" });
    await writesNothing([n1, n2], async () => {
      for (const r of [
        await distill(deep, key, { nest: n2, url: ACME }),
        await schedules(deep, key, "create", { nest: n2, ...HOURLY }),
        await schedules(deep, key, "list", { nest: n2 }),
      ]) {
        expect(r.text).toContain(inaccessible(n2));
        expect(r.isError).toBe(true);
        expect(r.text).not.toContain("In two");
      }
    });
  });

  it.each(CREDENTIALS)("EX-D2 on plain /mcp start and create with no nest are refused, and nothing is written, for %s", async (_name, credential) => {
    const key = await credential();
    await writesNothing([n1, n2], async () => {
      expectRefused(await distill(SERVER, key, { url: ACME }), "VALIDATION_FAILED", "This tool requires a `nest` argument. Use nest_index to see available nests.");
      expectRefused(await schedules(SERVER, key, "create", HOURLY), "VALIDATION_FAILED", "nest is required to create a schedule on this endpoint.");
    });
  });

  it("EX-D2 on plain /mcp start and create with a nest write to that nest", async () => {
    expect(expectOk(await distill(SERVER, who.ed.apiKey, { nest: n2, url: ACME })).job.nest_id).toBe(n2);
    await settle();
    expect(expectOk(await schedules(SERVER, who.ed.apiKey, "create", { nest: n2, ...HOURLY })).schedule.nest_id).toBe(n2);
    expect((await jobRows()).map((j) => j.nest_id)).toEqual([n2]);
    expect((await scheduleRows()).map((s) => s.nest_id)).toEqual([n2]);
  });
});

describe("PO-1955 EX-D3: a read-only credential is offered the list only", () => {
  it.each<[string, () => string, () => Promise<string>]>([
    ["a read key for the nest, on the deep link", () => deep, () => nestKey(who.ed, n1, "read")],
    ["a read key for the nest, on /mcp", () => SERVER, () => nestKey(who.ed, n1, "read")],
  ])("EX-D3 %s: list is the only action, with no field for a write", async (_name, path, credential) => {
    const tools = await listTools(path(), await credential());
    expect(tools.has("context_distill")).toBe(false);
    expect(tools.has("context_distill_jobs")).toBe(true);
    const schema = tools.get("context_distill_schedules")?.inputSchema;
    expect(schema, "context_distill_schedules is listed").toBeDefined();
    expect(schema.properties.action.enum).toEqual(["list"]);
    // `client` is on every tool: it names the calling app.
    expect(Object.keys(schema.properties).filter((k) => k !== "client").sort()).toEqual(["action", "nest"]);
    expect(schema.required ?? []).not.toContain("nest");
  });

  it("EX-D3 the read view on the deep link says that nest defaults to the path's nest", async () => {
    const tools = await listTools(deep, await nestKey(who.ed, n1, "read"));
    for (const name of ["context_distill_jobs", "context_distill_schedules"]) {
      expect(tools.get(name)?.inputSchema.properties.nest?.description, name).toContain("Defaults to this connection's nest.");
    }
  });
});

describe("PO-1955 EX-D4: who may not write", () => {
  it("EX-D4 an admin who was added as an editor cannot write once the nest is archived", async () => {
    const key = who.sr.apiKey;
    await share(n2, who.sr, "write");
    // Control: the same admin can write before the archive.
    const mine = expectOk(await schedules(SERVER, key, "create", { nest: n2, ...HOURLY })).schedule.id;
    must(await jsonRequest(app, "POST", `/nests/${n2}/archive`, {}, who.o.apiKey));
    const before = [await jobRows(), await scheduleRows()];
    for (const [path, refusal] of [[SERVER, inaccessible(n2)], [`/mcp/nests/${n2}`, "You can't open this nest, or it doesn't exist."]] as const) {
      for (const r of [await distill(path, key, { nest: n2, url: ACME }), await schedules(path, key, "create", { nest: n2, ...HOURLY })]) {
        expect(r.text, path).toContain(refusal);
        expect(r.isError, path).toBe(true);
      }
    }
    expect((await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n2, source: SITE }, key)).status).toBe(403);
    expect((await jsonRequest(app, "POST", "/distill/schedules", { nest_id: n2, name: "X", source: SITE, every_minutes: 60 }, key)).status).toBe(403);
    await settle();
    expect([await jobRows(), await scheduleRows()]).toEqual(before);
    expect(before[1]!.map((s) => s.id)).toEqual([mine]);
  });

  it("EX-D4 on /mcp with no nest, at_time on another person's schedule is not found, and the row stays as it was", async () => {
    const id = await schedule(who.o, n1);
    const before = await scheduleRow(id);
    expectRefused(await schedules(SERVER, who.ed.apiKey, "update", { id, at_time: "07:30" }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE);
    expect(await scheduleRow(id)).toEqual(before);
  });
});
