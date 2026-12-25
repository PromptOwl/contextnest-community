/**
 * PO-1955, persona walk 1: what the distill tools say, and an update that keeps
 * the day (W1, W1b, W2, W5). The cards (W3, W4, W5) are in distill-hootie-card.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, boot, call, distill, expectOk, expectRefused, fresh, HOUR, jobs, nestKey, nestMcp, pastJob, removeFrom, restSchedules, run, schedule, scheduleRow, schedules, SERVER, settle, shutdown, tick, who, writesNothing, all, app, jsonRequest, must,
} from "./distill-mcp/harness";

let n1 = "";
let n2 = "";
beforeAll(() => boot(), 120_000);
afterAll(shutdown);
beforeEach(async () => {
  ({ n1, n2 } = await fresh());
});
afterEach(settle);

const nestName = async (id: string) => (await all("SELECT name FROM nests WHERE id = ?", [id]))[0]!.name as string;
const LONDON = "Europe/London";
/** A schedule of ed's that runs each Monday at 09:00 in London. */
async function weekly(name = "Weekly"): Promise<string> {
  const id = await schedule(who.ed, n1, { name });
  await run("UPDATE distill_schedules SET every_minutes = NULL, at_time = '09:00', weekday = 1, time_zone = ? WHERE id = ?", [LONDON, id]);
  return id;
}
const update = (id: string, args: Record<string, unknown>, path = nestMcp(n1)) => schedules(path, who.ed.apiKey, "update", { id, ...args });

describe("W1: an update of the time keeps the day and the time zone", () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>, string]>([
    ["at_time alone", { at_time: "07:30" }, { weekday: 1, time_zone: LONDON }, "every Monday at 07:30 (Europe/London)"],
    ["at_time and a time zone", { at_time: "07:30", time_zone: "UTC" }, { weekday: 1, time_zone: "UTC" }, "every Monday at 07:30 (UTC)"],
    ["at_time and a day", { at_time: "07:30", weekday: 5 }, { weekday: 5, time_zone: LONDON }, "every Friday at 07:30 (Europe/London)"],
    ["at_time and weekday null", { at_time: "07:30", weekday: null }, { weekday: null, time_zone: LONDON }, "every day at 07:30 (Europe/London)"],
  ])("%s, on both addresses", async (_name, args, want, words) => {
    for (const path of [nestMcp(n1), SERVER]) {
      const id = await weekly();
      const r = await update(id, args, path);
      expect(expectOk(r).schedule).toMatchObject({ at_time: "07:30", every_minutes: null, ...want });
      expect(r.text).toContain(words);
    }
  });

  it("control: a schedule that ran on an interval still needs a time_zone", async () => {
    const id = await schedule(who.ed, n1);
    await writesNothing([n1], async () => expectRefused(await update(id, { at_time: "07:30" }), "VALIDATION_FAILED", "This schedule runs on an interval, so give time_zone with at_time."));
  });

  it("control: another person's schedule is not found, and says nothing of its timing", async () => {
    expectRefused(await update(await schedule(who.o, n1), { at_time: "07:30" }), "DOCUMENT_NOT_FOUND", "Schedule not found.");
  });

  it("control: over REST an at_time with no weekday still means each day", async () => {
    const id = await weekly();
    must(await jsonRequest(app, "PATCH", `/distill/schedules/${id}`, { at_time: "07:30", time_zone: LONDON }, who.ed.apiKey));
    expect((await restSchedules(who.ed))[0]).toMatchObject({ at_time: "07:30", weekday: null });
  });

  it("create, update, restore and list say the timing in words", async () => {
    const key = who.ed.apiKey;
    const made = await schedules(nestMcp(n1), key, "create", { name: "Mondays", url: ACME, at_time: "09:00", time_zone: LONDON, weekday: 1 });
    expect(made.text).toContain("every Monday at 09:00 (Europe/London)");
    const id = expectOk(made).schedule.id;
    expect((await update(id, { every_minutes: 60 })).text).toContain("every 60 minutes");
    expectOk(await schedules(nestMcp(n1), key, "delete", { id }));
    expect((await schedules(nestMcp(n1), key, "restore", { id })).text).toContain("every 60 minutes");
    await weekly();
    const list = (await schedules(nestMcp(n1), key, "list")).text;
    expect(list).toContain("every 60 minutes");
    expect(list).toContain("every Monday at 09:00 (Europe/London)");
    // Another person's schedule in the nest, too.
    await schedule(who.o, n1, { name: "Owner's" });
    expect((await schedules(nestMcp(n1), key, "list")).text).toMatch(/- Owner's, by .*every 60 minutes/);
  });
});

describe("W1b: every_minutes and at_time together are refused", () => {
  const BOTH = { every_minutes: 120, at_time: "09:00", time_zone: "UTC" };
  const NOT_BOTH = "Give every_minutes or at_time, not both.";
  it("on create and update, on both addresses, and nothing changes", async () => {
    const id = await schedule(who.ed, n1);
    for (const path of [nestMcp(n1), SERVER]) {
      await writesNothing([n1], async () => {
        expectRefused(await schedules(path, who.ed.apiKey, "create", { nest: n1, name: "Both", url: ACME, ...BOTH }), "VALIDATION_FAILED", NOT_BOTH);
        expectRefused(await update(id, BOTH, path), "VALIDATION_FAILED", NOT_BOTH);
      });
    }
    expect((await scheduleRow(id))!.every_minutes).toBe(60);
  });

  it("control: a null for the one not in use is allowed", async () => {
    const id = await schedule(who.ed, n1);
    expect(expectOk(await update(id, { ...BOTH, every_minutes: null })).schedule).toMatchObject({ at_time: "09:00", every_minutes: null });
    expect(expectOk(await update(id, { every_minutes: 120, at_time: null })).schedule).toMatchObject({ at_time: null, every_minutes: 120 });
    expect(expectOk(await schedules(SERVER, who.ed.apiKey, "create", { nest: n1, name: "One", url: ACME, every_minutes: 120, at_time: null })).schedule).toMatchObject({ every_minutes: 120 });
  });
});

describe("W2: a key for one nest is told of a tool that answers it", () => {
  it("on /mcp the start says to poll context_distill_jobs, and that call works", async () => {
    const key = await nestKey(who.ed, n1, "write");
    const r = await distill(SERVER, key, { nest: n1, url: ACME });
    const id = expectOk(r).job.id;
    expect(r.text).toContain(`Poll context_distill_jobs with job_id "${id}".`);
    expect(r.text).not.toContain("context_onboarding");
    expect(expectOk(await jobs(SERVER, key, { job_id: id })).job.id).toBe(id);
  });
});

describe("W5: wording", () => {
  it("a scheduled run with nothing new says so, on both tools", async () => {
    const id = await schedule(who.ed, n1);
    const next = async (hours: number) => {
      expect(await tick(Date.now() + hours * HOUR)).toHaveLength(1);
      await settle();
    };
    await next(2);
    await next(4);
    const [last, first] = expectOk(await jobs(nestMcp(n1), who.ed.apiKey, { schedule_id: id })).jobs;
    const words = "Distill done. It found nothing to write, so there are no new drafts.";
    expect((await jobs(nestMcp(n1), who.ed.apiKey, { job_id: last.id })).text).toBe(words);
    expect((await call(SERVER, who.ed.apiKey, "context_onboarding", { job_id: last.id })).text).toContain(words);
    expect((await jobs(nestMcp(n1), who.ed.apiKey, { job_id: first.id })).text).toMatch(/documents written as drafts/);
  });

  it("a Drive id that is not one says where to find it", async () => {
    expectRefused(
      await distill(nestMcp(n1), who.ed.apiKey, { source: { kind: "gdrive", id: "a b" } }),
      "VALIDATION_FAILED",
      "source.id must be the id of a Google Drive folder or file. Copy it from the link, or give the link as url.",
    );
  });

  it("on /mcp the lines for jobs and schedules name the nest; on a nest's address they do not", async () => {
    for (const n of [n1, n2]) {
      await pastJob(who.ed, n);
      await schedule(who.ed, n);
    }
    const lists = async (path: string) => [(await jobs(path, who.ed.apiKey)).text, (await schedules(path, who.ed.apiKey, "list")).text];
    for (const text of await lists(SERVER)) for (const n of [n1, n2]) expect(text).toContain(`, into ${await nestName(n)}`);
    for (const text of await lists(nestMcp(n1))) expect(text).not.toContain(", into");
  });

  it("a nest that the person lost is not named", async () => {
    await pastJob(who.ed, n1);
    await schedule(who.ed, n1);
    const lost = await nestName(n1);
    await removeFrom(n1, who.ed);
    for (const r of [await jobs(SERVER, who.ed.apiKey), await schedules(SERVER, who.ed.apiKey, "list")]) {
      expect(r.text).toContain(", into a nest that you can't open");
      expect(JSON.stringify(r)).not.toContain(lost);
    }
  });
});
