/**
 * PO-1955, EX-49 to EX-90: context_distill_schedules. The fixtures are in
 * harness.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, ALREADY_RUNNING, app, boot, connectGithub, demote, documents, ED_NAME, expectOk, expectRefused, expectStarted, fresh, holdSite, HOUR, inaccessible, jobRows, jobs, jsonRequest, LOST_EDIT, makeOrg, NEED_EDIT, nestKey, nestMcp,
  NO_NEST, NO_SCHEDULE, noModelKey, pastFreeTier, pastJob, READ_ONLY_SERVER, removeFrom, restSchedules, schedule, scheduleRow, scheduleRows, schedules, SECRET, SERVER, settle, shutdown, SITE, spendRuns, tick, who, world, writesNothing,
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

const HOURLY = { url: ACME, every_minutes: 60 };
const TOO_MANY = "You can have 20 schedules. Delete one first.";
const TOO_MANY_ROWS = "You have 40 schedules, counting deleted ones. Delete some of the deleted ones for good first.";
/** One action of `ed` on the nest's address. */
const ed = (action: string, args: Record<string, unknown> = {}) => schedules(nestAddress, who.ed.apiKey, action, args);
const many = async (n: number, opts: Parameters<typeof schedule>[2] = {}) => {
  for (let i = 0; i < n; i++) await schedule(who.ed, n1, { name: `Row ${i}`, ...opts });
};

describe("create", () => {
  it("EX-49 a create on the nest's address saves an active schedule in that nest, due now, that REST lists too", async () => {
    const at = Date.now();
    const s = expectOk(await ed("create", { name: "Acme docs", ...HOURLY })).schedule;
    expect(s).toMatchObject({ name: "Acme docs", nest_id: n1, source: { kind: "site", url: ACME }, every_minutes: 60, enabled: true, status: "active" });
    expect(Math.abs(Date.parse(s.next_due_at) - at)).toBeLessThan(5_000);
    expect((await restSchedules(who.ed)).map((x) => x.id)).toEqual([s.id]);
  });

  it("EX-50 a create on /mcp with a private repository and a time of day", async () => {
    await connectGithub(who.ed);
    const s = expectOk(await schedules(SERVER, who.ed.apiKey, "create", { nest: n1, name: "Weekly", source: SECRET, at_time: "09:00", time_zone: "Europe/London", weekday: 1 })).schedule;
    expect(s).toMatchObject({ nest_id: n1, at_time: "09:00", time_zone: "Europe/London", weekday: 1, every_minutes: null });
  });

  it("EX-51 a create on /mcp needs a nest", async () => {
    await writesNothing([n1], async () => expectRefused(await schedules(SERVER, who.ed.apiKey, "create", { name: "X", ...HOURLY }), "VALIDATION_FAILED", "nest is required to create a schedule on this endpoint."));
  });

  it.each([
    ["every_minutes 30", { name: "X", url: ACME, every_minutes: 30 }, "Give every_minutes from 60 to 10080, or at_time and time_zone."],
    ["at_time 9am", { name: "X", url: ACME, at_time: "9am" }, 'at_time must be "HH:MM" (24-hour).'],
    ["time_zone Mars/Base", { name: "X", url: ACME, at_time: "09:00", time_zone: "Mars/Base" }, "time_zone must be an IANA time zone, such as Europe/London."],
    ["no name", HOURLY, "name is required. It also names the folder of the drafts."],
  ])("EX-52 a create with %s is refused in plain words", async (_name, args, message) => {
    await writesNothing([n1], async () => expectRefused(await ed("create", args), "VALIDATION_FAILED", message));
  });

  it("EX-53 an unknown action names the actions", async () => {
    const s = await schedule(who.ed, n1);
    await writesNothing([n1], async () => expectRefused(await ed("pause", { id: s }), "VALIDATION_FAILED", 'action must be one of "list", "create", "update", "delete", "restore", "run".'));
  });

  it.each([["update", { enabled: false }], ["delete", {}], ["restore", {}], ["run", {}]])("EX-54 %s with no id is refused", async (action, args) => {
    await schedule(who.ed, n1);
    await writesNothing([n1], async () => expectRefused(await ed(action, args), "VALIDATION_FAILED", `id is required for ${action}.`));
  });

  it("EX-55 a create with enabled false is inactive and has no next run", async () => {
    expect(expectOk(await ed("create", { name: "Off", ...HOURLY, enabled: false })).schedule).toMatchObject({ status: "inactive", enabled: false, next_due_at: null });
  });

  it("EX-56 a source that only the agent reads cannot be scheduled", async () => {
    await writesNothing([n1], async () =>
      expectRefused(await ed("create", { name: "X", source: { kind: "mcp", what: "Roadmap" }, every_minutes: 60 }), "VALIDATION_FAILED", "Only your own agent can read this source, so a schedule cannot run it. Choose a source that the server reads.", "needs_server_read"),
    );
  });

  it("EX-57 with no model key nothing can be scheduled", async () => {
    noModelKey();
    await writesNothing([n1], async () => expectRefused(await ed("create", { name: "X", ...HOURLY }), "VALIDATION_FAILED", null, "needs_server_model"));
  });

  it("EX-58 a GitHub source on another host is refused", async () => {
    await writesNothing([n1], async () =>
      expectRefused(await ed("create", { name: "Bad", source: { kind: "github", url: "https://evil.test/x/y" }, every_minutes: 60 }), "VALIDATION_FAILED", "That is not a GitHub repository. Use owner/repo or a URL such as github.com/owner/repo."),
    );
    expect(world.calls).toEqual([]);
  });

  it("EX-59 a private repository with no kept token cannot be scheduled", async () => {
    await connectGithub(who.ed, { kept: false });
    await writesNothing([n1], async () => expectRefused(await ed("create", { name: "X", source: SECRET, every_minutes: 60 }), "VALIDATION_FAILED", /^To schedule a private repository, connect GitHub again once/, "private_not_schedulable"));
  });

  it("EX-60 at 20 schedules a create is refused before the source is checked: no call to GitHub", async () => {
    // The connection is a day old, so a check of the source would ask GitHub to renew it.
    await connectGithub(who.ed, { hoursOld: 25 });
    await many(20);
    await writesNothing([n1], async () => {
      expectRefused(await ed("create", { name: "X", source: SECRET, every_minutes: 60 }), "PLAN_LIMIT", TOO_MANY, "schedule_limit");
      // The cap comes first for a source that no schedule can run, too.
      expectRefused(await ed("create", { name: "X", source: { kind: "mcp", what: "Roadmap" }, every_minutes: 60 }), "PLAN_LIMIT", TOO_MANY, "schedule_limit");
    });
    expect(world.to(/github/)).toEqual([]);
  });

  it("EX-61 at 40 rows, deleted ones included, a create is refused over MCP", async () => {
    await many(10);
    await many(30, { deleted: true });
    await writesNothing([n1], async () => expectRefused(await ed("create", { name: "X", ...HOURLY }), "PLAN_LIMIT", TOO_MANY_ROWS, "schedule_rows_limit"));
  });

  it("EX-61 at 40 rows, deleted ones included, a create is refused over REST, and one row less is accepted", async () => {
    await many(10);
    await many(29, { deleted: true });
    const create = () => jsonRequest(app, "POST", "/distill/schedules", { name: "X", nest_id: n1, source: SITE, every_minutes: 60 }, who.ed.apiKey);
    expect((await create()).status).toBe(201);
    await writesNothing([n1], async () => {
      const r = await create();
      expect(r.status).toBe(409);
      expect(r.data.error).toBe(TOO_MANY_ROWS);
    });
  });

  it("EX-62 a reader cannot create", async () => {
    await writesNothing([n1], async () => expectRefused(await schedules(nestAddress, who.rd.apiKey, "create", { name: "X", ...HOURLY }), "UNAUTHORIZED_ACTION", NEED_EDIT));
  });
});

describe("list, and other people's schedules", () => {
  it("EX-63 the owner of the nest sees an editor's schedule, with the editor's name and no source", async () => {
    const s = await schedule(who.ed, n1, { source: { kind: "site", url: "https://private-page.test/" } });
    const r = await schedules(nestAddress, who.o.apiKey, "list");
    expect(expectOk(r).schedules).toEqual([]);
    expect(r.data.nest_schedules).toHaveLength(1);
    expect(r.data.nest_schedules[0]).toMatchObject({ id: s, mine: false, owner_name: ED_NAME, locator: null, source_kind: "site" });
    expect(JSON.stringify(r)).not.toContain("private-page.test");
  });

  it.each([["update", { enabled: false }], ["delete", {}], ["run", {}], ["restore", {}]])("EX-64 the owner of the nest cannot %s an editor's schedule: not found", async (action, args) => {
    const s = await schedule(who.ed, n1);
    await writesNothing([n1], async () => expectRefused(await schedules(nestAddress, who.o.apiKey, action, { id: s, ...args }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE));
  });

  it("EX-64 the owner of the nest cannot read the runs of an editor's schedule: not found", async () => {
    const s = await schedule(who.ed, n1);
    await pastJob(who.ed, n1, s);
    expectRefused(await jobs(nestAddress, who.o.apiKey, { schedule_id: s }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE);
  });

  it("EX-65 a reader of the nest sees no schedule of it", async () => {
    await schedule(who.ed, n1);
    expect(expectOk(await schedules(nestAddress, who.rd.apiKey, "list"))).toEqual({ schedules: [], nest_schedules: [] });
  });

  it("EX-66 a superadmin who is not a member sees no schedule of the nest, no name and no source", async () => {
    await schedule(who.ed, n1, { name: "Quiet plan" });
    const r = await schedules(nestAddress, who.sa.apiKey, "list");
    expect(expectOk(r)).toEqual({ schedules: [], nest_schedules: [] });
    for (const leak of [ED_NAME, "Quiet plan", ACME]) expect(JSON.stringify(r)).not.toContain(leak);
    // The same rule over REST.
    expect(await jsonRequest(app, "GET", `/nests/${n1}/distill-schedules`, undefined, who.sa.apiKey)).toEqual({ status: 200, data: { schedules: [] } });
  });

  it("EX-67 an org reader cannot create, and sees no schedule of the nest", async () => {
    await makeOrg(n1);
    await schedule(who.ed, n1);
    await writesNothing([n1], async () => expectRefused(await schedules(SERVER, who.orr.apiKey, "create", { nest: n1, name: "X", ...HOURLY }), "UNAUTHORIZED_ACTION", NEED_EDIT));
    expect(expectOk(await schedules(SERVER, who.orr.apiKey, "list", { nest: n1 }))).toEqual({ schedules: [], nest_schedules: [] });
  });

  it("EX-68 for a non-member the nest is not found, for the jobs and for the list", async () => {
    await schedule(who.ed, n1);
    for (const r of [await jobs(SERVER, who.nm.apiKey, { nest: n1 }), await schedules(SERVER, who.nm.apiKey, "list", { nest: n1 })]) {
      expect(r.text).toBe(inaccessible(n1));
      expect(r.isError).toBe(true);
    }
  });

  it("EX-69 a superadmin who is not a member cannot create in the nest or run a schedule of it", async () => {
    const s = await schedule(who.ed, n1);
    await writesNothing([n1], async () => {
      expectRefused(await schedules(SERVER, who.sa.apiKey, "create", { nest: n1, name: "X", ...HOURLY }), "DOCUMENT_NOT_FOUND", NO_NEST);
      expectRefused(await schedules(SERVER, who.sa.apiKey, "run", { id: s }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE);
    });
  });

  it("EX-70 the list on /mcp with no nest has all of the person's schedules, deleted ones too, and no nest_schedules", async () => {
    const s = await schedule(who.ed, n1);
    const t = await schedule(who.ed, n2);
    const d = await schedule(who.ed, n1, { deleted: true });
    await schedule(who.o, n1); // another person's: never listed
    const data = expectOk(await schedules(SERVER, who.ed.apiKey, "list"));
    expect(Object.keys(data)).toEqual(["schedules"]);
    expect(data.schedules.map((x: any) => [x.id, x.status, x.locator])).toEqual([[s, "active", ACME], [t, "active", ACME], [d, "deleted", ACME]]);
    expect(data.schedules.map((x: any) => typeof x.next_due_at)).toEqual(["string", "string", "object"]);
    expect(data.schedules[2].next_due_at).toBeNull();
  });
});

describe("update, delete and restore", () => {
  it("EX-71 an update pauses a schedule, and another changes its time", async () => {
    const s = await schedule(who.ed, n1);
    expect(expectOk(await ed("update", { id: s, enabled: false })).schedule).toMatchObject({ id: s, status: "inactive", next_due_at: null });
    expect(expectOk(await ed("update", { id: s, at_time: "07:30", time_zone: "UTC" })).schedule).toMatchObject({ id: s, at_time: "07:30", time_zone: "UTC", every_minutes: null });
  });

  it("EX-72 a resume clears the failures", async () => {
    const s = await schedule(who.ed, n1, { enabled: false, failures: 3, lastError: "The site answered 500." });
    expect(expectOk(await ed("update", { id: s, enabled: true })).schedule).toMatchObject({ id: s, status: "active", failures: 0, last_error: null });
  });

  it("EX-73 a resume with no model key is refused, and the schedule stays paused", async () => {
    const s = await schedule(who.ed, n1, { enabled: false });
    noModelKey();
    await writesNothing([n1], async () => expectRefused(await ed("update", { id: s, enabled: true }), "VALIDATION_FAILED", null, "needs_server_model"));
    expect(Number((await scheduleRow(s))!.enabled)).toBe(0);
  });

  it("EX-74 delete, restore, delete, delete: the last one is for good", async () => {
    const s = await schedule(who.ed, n1);
    expect(expectOk(await ed("delete", { id: s }))).toEqual({ deleted: true, permanent: false });
    expect(expectOk(await ed("restore", { id: s })).schedule).toMatchObject({ id: s, status: "inactive" });
    expect(expectOk(await ed("delete", { id: s }))).toEqual({ deleted: true, permanent: false });
    expect(expectOk(await ed("delete", { id: s }))).toEqual({ deleted: true, permanent: true });
    expect(expectOk(await ed("list")).schedules).toEqual([]);
  });

  it.each([["update", { name: "x" }], ["run", {}]])("EX-75 %s of a deleted schedule is refused", async (action, args) => {
    const s = await schedule(who.ed, n1, { deleted: true });
    await writesNothing([n1], async () => expectRefused(await ed(action, { id: s, ...args }), "VALIDATION_FAILED", "This schedule is deleted. Restore it first.", "schedule_deleted"));
  });

  it("EX-76 the runs of a deleted schedule stay readable", async () => {
    const s = await schedule(who.ed, n1, { deleted: true });
    const runs = [await pastJob(who.ed, n1, s), await pastJob(who.ed, n1, s)];
    await pastJob(who.ed, n1); // not a run of S
    expect(expectOk(await jobs(nestAddress, who.ed.apiKey, { schedule_id: s })).jobs.map((j: any) => j.id)).toEqual(runs.reverse());
  });

  it("EX-77 after a delete for good the schedule is not found, and its jobs stay in the list", async () => {
    const s = await schedule(who.ed, n1, { deleted: true });
    const runs = [await pastJob(who.ed, n1, s), await pastJob(who.ed, n1, s)];
    expect(expectOk(await ed("delete", { id: s })).permanent).toBe(true);
    expectRefused(await jobs(nestAddress, who.ed.apiKey, { schedule_id: s }), "DOCUMENT_NOT_FOUND", NO_SCHEDULE);
    expect(expectOk(await jobs(nestAddress, who.ed.apiKey)).jobs.map((j: any) => j.id)).toEqual(runs.reverse());
  });

  it("EX-78 a restore over the 20 is refused, and the schedule stays deleted", async () => {
    const s = await schedule(who.ed, n1, { deleted: true });
    await many(20);
    await writesNothing([n1], async () => expectRefused(await ed("restore", { id: s }), "PLAN_LIMIT", TOO_MANY, "schedule_limit"));
    expect((await scheduleRow(s))!.deleted_at).not.toBeNull();
  });

  it("EX-79 a restore of a schedule that is not deleted changes nothing", async () => {
    const s = await schedule(who.ed, n1);
    await writesNothing([n1], async () => expect(expectOk(await ed("restore", { id: s })).schedule).toMatchObject({ id: s, status: "active", every_minutes: 60 }));
  });
});

describe("run", () => {
  it("EX-80 a run starts a job at once, is first in the runs, and writes into the schedule's own folder in UTC", async () => {
    const s = await schedule(who.ed, n1, { name: "Acme docs!" });
    await pastJob(who.ed, n1, s);
    const stamp = () => new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "");
    const from = stamp();
    const job = expectStarted(await ed("run", { id: s }));
    const to = stamp();
    await settle();
    const runs = expectOk(await jobs(nestAddress, who.ed.apiKey, { schedule_id: s })).jobs;
    expect(runs).toHaveLength(2);
    expect(runs[0], runs[0].error).toMatchObject({ id: job.id, status: "done" });
    expect(runs[0].nodes).toHaveLength(2);
    const docs = new Set((await documents(n1)).map((d) => d.id));
    for (const n of runs[0].nodes) {
      const at = /^(?:nodes\/)?distilled\/acme-docs\/(\d{4}-\d\d-\d\d-\d{4})\/[^/]+$/.exec(n.id)?.[1];
      expect([from, to], n.id).toContain(at);
      expect(docs.has(n.id)).toBe(true);
    }
  });

  it("EX-81 a run of a paused schedule starts, and the schedule stays paused", async () => {
    const s = await schedule(who.ed, n1, { enabled: false });
    expectStarted(await ed("run", { id: s }));
    await settle();
    expect(expectOk(await ed("list")).schedules[0]).toMatchObject({ id: s, status: "inactive" });
  });

  it("EX-82 a run after 3 distills in the hour is refused, and the schedule is not marked as failed", async () => {
    await spendRuns(who.ed, n1, 3);
    const s = await schedule(who.ed, n1, { failures: 1, lastError: "The site answered 500." });
    await writesNothing([n1], async () => expectRefused(await ed("run", { id: s }), "VAULT_BUSY", /^You can run 3 distills an hour\./, "hourly_limit"));
    expect(await scheduleRow(s)).toMatchObject({ failures: 1, last_error: "The site answered 500." });
  });

  it("EX-83 a run while a distill of the person runs is refused", async () => {
    const s = await schedule(who.ed, n1);
    const release = holdSite();
    try {
      expect((await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey)).status).toBe(202);
      expectRefused(await ed("run", { id: s }), "VAULT_BUSY", ALREADY_RUNNING, "already_running");
      expect(await jobRows()).toHaveLength(1);
    } finally {
      release();
    }
  });

  it("EX-84 a run with no model key is refused, with no job, and the schedule is not marked as failed", async () => {
    const s = await schedule(who.ed, n1);
    noModelKey();
    await writesNothing([n1], async () => expectRefused(await ed("run", { id: s }), "VALIDATION_FAILED", "This server has no model key for the distill now, so a schedule cannot run.", "needs_server_model"));
    expect((await scheduleRow(s))!.failures).toBe(0);
  });

  it("EX-85 a run after the person became a reader is refused, with no job, and the schedule stays active", async () => {
    const s = await schedule(who.ed, n1);
    await demote(n1, who.ed);
    await writesNothing([n1], async () => expectRefused(await ed("run", { id: s }), "UNAUTHORIZED_ACTION", LOST_EDIT));
    expect(Number((await scheduleRow(s))!.enabled)).toBe(1);
  });

  it("EX-86 the next check pauses the schedule of a person who became a reader, and the list says why", async () => {
    const s = await schedule(who.ed, n1);
    await demote(n1, who.ed);
    expect(await tick(Date.now() + 2 * HOUR)).toEqual([]);
    expect(expectOk(await schedules(SERVER, who.ed.apiKey, "list")).schedules).toMatchObject([{ id: s, enabled: false, status: "inactive", last_error: LOST_EDIT }]);
  });

  it("EX-87 the next check pauses the schedule of a superadmin who is not a member, and starts no job", async () => {
    const s = await schedule(who.sa, n1);
    expect(await tick(Date.now() + 2 * HOUR)).toEqual([]);
    expect(await jobRows()).toEqual([]);
    expect(Number((await scheduleRow(s))!.enabled)).toBe(0);
  });
});

describe("a person who left, a read-only server, and a key for one nest", () => {
  it("EX-88 a person removed from the nest still lists, reads and deletes the own schedule, but not the nest", async () => {
    const s = await schedule(who.ed, n1);
    const j = await pastJob(who.ed, n1, s);
    await removeFrom(n1, who.ed);
    expect(expectOk(await schedules(SERVER, who.ed.apiKey, "list")).schedules.map((x: any) => x.id)).toEqual([s]);
    expect(expectOk(await jobs(SERVER, who.ed.apiKey, { schedule_id: s })).jobs.map((x: any) => x.id)).toEqual([j]);
    expect(expectOk(await schedules(SERVER, who.ed.apiKey, "delete", { id: s }))).toEqual({ deleted: true, permanent: false });
    const r = await schedules(SERVER, who.ed.apiKey, "list", { nest: n1 });
    expect(r.text).toBe(inaccessible(n1));
    expect(r.isError).toBe(true);
  });

  it("EX-89 on a read-only server create, run and restore are refused; update, delete and list work", async () => {
    const s = await schedule(who.ed, n1);
    const d = await schedule(who.ed, n1, { deleted: true });
    await pastFreeTier();
    const on = (action: string, args = {}) => schedules(SERVER, who.ed.apiKey, action, args);
    await writesNothing([n1], async () => {
      for (const r of [await on("create", { nest: n1, name: "X", ...HOURLY }), await on("run", { id: s }), await on("restore", { id: d })]) expectRefused(r, "UNAUTHORIZED_ACTION", READ_ONLY_SERVER, "read_only");
    });
    expect(expectOk(await on("update", { id: s, enabled: false })).schedule).toMatchObject({ id: s, status: "inactive" });
    expect(expectOk(await on("delete", { id: s }))).toEqual({ deleted: true, permanent: false });
    expect(expectOk(await on("list")).schedules.map((x: any) => x.status)).toEqual(["deleted", "deleted"]);
  });

  it("EX-90 a nest-scoped write key creates and updates a schedule of the person in its nest", async () => {
    const key = await nestKey(who.ed, n1, "write");
    const s = expectOk(await schedules(nestAddress, key, "create", { name: "Key made", ...HOURLY })).schedule;
    expect(s.nest_id).toBe(n1);
    expect((await scheduleRows()).map((r) => r.user_id)).toEqual([who.ed.userId]);
    expect((await restSchedules(who.ed)).map((x) => x.id)).toEqual([s.id]);
    expect(expectOk(await schedules(nestAddress, key, "update", { id: s.id, enabled: false })).schedule).toMatchObject({ id: s.id, status: "inactive" });
  });
});
