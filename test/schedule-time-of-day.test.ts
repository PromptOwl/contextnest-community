/**
 * PO-1558 EX-1 and EX-9: a schedule at a time of day ("Mondays 8:00") in the
 * owner's time zone, kept at 8:00 local across a daylight-saving change.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { nextAt, nextDueMs } from "../src/workflow/schedule-time.js";

const NY = "America/New_York";
const MON_8 = { at_time: "08:00", weekday: 1, time_zone: NY };

describe("po-1558 nextAt", () => {
  it("EX-1: the next Monday 8:00 in her time zone", () => {
    // Fri 2026-02-27 10:00 EST → Mon 2026-03-02 08:00 EST (13:00Z).
    expect(new Date(nextAt(MON_8, Date.parse("2026-02-27T15:00:00Z"))).toISOString()).toBe("2026-03-02T13:00:00.000Z");
  });

  it("EX-9: still 8:00 local after the clocks go forward (8 Mar 2026) and back (1 Nov 2026)", () => {
    // After Mon 2 Mar 08:00 EST, next is Mon 9 Mar 08:00 EDT = 12:00Z.
    expect(new Date(nextAt(MON_8, Date.parse("2026-03-02T13:00:00Z"))).toISOString()).toBe("2026-03-09T12:00:00.000Z");
    // After Mon 26 Oct 08:00 EDT, next is Mon 2 Nov 08:00 EST = 13:00Z.
    expect(new Date(nextAt(MON_8, Date.parse("2026-10-26T12:00:00Z"))).toISOString()).toBe("2026-11-02T13:00:00.000Z");
  });

  it("EX-9: a time the clocks skip (02:30 on 8 Mar 2026) runs just after the gap, at 03:30, never an hour early", () => {
    const daily = { at_time: "02:30", weekday: null, time_zone: NY };
    // Sun 8 Mar 00:00 EST → 03:30 EDT = 07:30Z (01:30 EST would be 06:30Z).
    expect(new Date(nextAt(daily, Date.parse("2026-03-08T05:00:00Z"))).toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  it("a daily time is the next 8:00, today if it has not passed", () => {
    const daily = { ...MON_8, weekday: null };
    expect(new Date(nextAt(daily, Date.parse("2026-06-10T11:00:00Z"))).toISOString()).toBe("2026-06-10T12:00:00.000Z");
    expect(new Date(nextAt(daily, Date.parse("2026-06-10T12:00:00Z"))).toISOString()).toBe("2026-06-11T12:00:00.000Z");
  });

  it("an interval schedule keeps its old rule: due at once, then every N minutes", () => {
    const base = { every_minutes: 60, updated_at: "2026-06-10T00:00:00Z", at_time: null, weekday: null, time_zone: null };
    expect(nextDueMs({ ...base, last_run_at: null }, 5)).toBe(5);
    expect(nextDueMs({ ...base, last_run_at: "2026-06-10T10:00:00Z" }, 0)).toBe(Date.parse("2026-06-10T11:00:00Z"));
  });
});

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: { apiKey: string };
let nestId: string;
const AGENT = "nodes/monday-agent";

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Monday Agent", content: "# Check pricing", type: "agent" }, priya.apiKey);
});

afterAll(() => {
  delete process.env.FEATURE_WORKFLOW_PLANE;
  env.cleanup();
});

describe("po-1558 time-of-day schedules over REST", () => {
  let id: string;

  it("refuses a bad time or time zone", async () => {
    for (const bad of [
      { at_time: "8am", time_zone: NY },
      { at_time: "08:00", time_zone: "Mars/Base" },
      { at_time: "08:00", time_zone: NY, weekday: 7 },
      // Empty or non-string times are refused, not read as "no time of day".
      { at_time: "", time_zone: NY },
      { at_time: 0, time_zone: NY },
      { at_time: "08:00", time_zone: "" },
      // A day or a zone without a time is refused, not ignored.
      { weekday: 1 },
      { time_zone: NY },
    ]) {
      const r = await jsonRequest(app, "POST", `/nests/${nestId}/schedules`, { agent_node: AGENT, every_minutes: 10080, ...bad }, priya.apiKey);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("EX-1: Mondays 8:00 waits for Monday 8:00 in her zone, not now", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/schedules`, { agent_node: AGENT, every_minutes: 10080, ...MON_8 }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const s = r.data.schedule;
    id = s.id;
    expect([s.at_time, s.weekday, s.time_zone]).toEqual(["08:00", 1, NY]);
    const due = Date.parse(s.next_due_at);
    expect(due).toBeGreaterThan(Date.now());
    expect(new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short", hour: "numeric", minute: "2-digit" }).format(due)).toBe("Mon 8:00 AM");
  });

  it("the tick fires it only once the time comes", async () => {
    const { schedulerTick } = await import("../src/workflow/scheduler.js");
    const due = Date.parse((await jsonRequest(app, "GET", `/nests/${nestId}/schedules`, undefined, priya.apiKey)).data.schedules[0].next_due_at);
    expect(await schedulerTick(due - 60_000)).toEqual([]);
    expect(await schedulerTick(due + 1_000)).toHaveLength(1);
  });

  it("clearing at_time goes back to every N minutes", async () => {
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/schedules/${id}`, { at_time: null }, priya.apiKey);
    expect(r.status).toBe(200);
    expect([r.data.schedule.at_time, r.data.schedule.weekday, r.data.schedule.time_zone]).toEqual([null, null, null]);
  });
});
