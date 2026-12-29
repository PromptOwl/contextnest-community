/**
 * PO-1955, EX-42 to EX-47: on a nest's MCP address, no argument and no id
 * reaches another nest. (EX-48 is in hootie.test.ts.) The fixtures are in
 * harness.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, boot, distill, expectOk, expectRefused, expectStarted, fresh, jobs, nestMcp, NO_JOB, NO_SCHEDULE, pastJob, schedule, scheduleRow, scheduleRows, schedules, SERVER, settle, shutdown, SITE, who, writesNothing,
} from "./harness";

let n1 = "";
let n2 = "";
let nestAddress = "";
beforeAll(boot, 120_000);
afterAll(shutdown);
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
  nestAddress = nestMcp(n1);
});
afterEach(settle);

describe("a nest's MCP address stays in its nest", () => {
  it("EX-42 context_distill ignores nest and nest_id in the arguments", async () => {
    expect(expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME, nest: n2, nest_id: n2 })).nest_id).toBe(n1);
  });

  it("EX-43 a create ignores nest and nest_id in the arguments", async () => {
    const r = await schedules(nestAddress, who.ed.apiKey, "create", { name: "X", source: SITE, every_minutes: 60, nest_id: n2, nest: n2 });
    expect(expectOk(r).schedule.nest_id).toBe(n1);
    expect((await scheduleRows()).map((s) => s.nest_id)).toEqual([n1]);
  });

  it.each([["update", { enabled: false }], ["run", {}], ["delete", {}], ["restore", {}]])("EX-44 %s of the person's own schedule in another nest: not found, and nothing changes", async (action, args) => {
    const t = await schedule(who.ed, n2);
    await writesNothing([n1, n2], async () => expectRefused(await schedules(nestAddress, who.ed.apiKey, action, { id: t, ...args }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE));
  });

  it("EX-44 the runs of the person's own schedule in another nest: not found", async () => {
    const t = await schedule(who.ed, n2);
    await pastJob(who.ed, n2, t);
    const before = await scheduleRow(t);
    expectRefused(await jobs(nestAddress, who.ed.apiKey, { schedule_id: t }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE);
    expect(await scheduleRow(t)).toEqual(before);
  });

  it("EX-45 the person's own job in another nest: not found", async () => {
    expectRefused(await jobs(nestAddress, who.ed.apiKey, { job_id: await pastJob(who.ed, n2) }), "DOCUMENT_NOT_FOUND", NO_JOB);
  });

  it("EX-46 another person's job in the same nest: not found", async () => {
    expectRefused(await jobs(nestAddress, who.ed.apiKey, { job_id: await pastJob(who.o, n1) }), "DOCUMENT_NOT_FOUND", NO_JOB);
  });

  it("EX-47 the list holds the nest's jobs on its address, all of them on /mcp, newest first, and one nest's with nest", async () => {
    const a = await pastJob(who.ed, n1);
    const b = await pastJob(who.ed, n2);
    const c = await pastJob(who.ed, n1);
    await pastJob(who.o, n1); // another person's: never listed
    const ids = async (path: string, args = {}) => expectOk(await jobs(path, who.ed.apiKey, args)).jobs.map((j: any) => j.id);
    expect(await ids(nestAddress)).toEqual([c, a]);
    expect(await ids(SERVER)).toEqual([c, b, a]);
    expect(await ids(SERVER, { nest: n2 })).toEqual([b]);
  });
});
