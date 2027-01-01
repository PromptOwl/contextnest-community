/**
 * Saved distills with a schedule (src/distill/schedules.ts). Each example
 * S1 … S19, N1 … N6, R1, R2, E1 and A1 is one test with the same id.
 *
 * The app is real. The sites are a fake behind guardedFetch, the model is a
 * fake behind createTurn, and the check runs with a fake `now`
 * (distillScheduleTick(now)).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import { createTestApp, jsonRequest, registerUser, resetAuthRateLimit, settleSeals, setupTestEnv, testDbDriver } from "./helpers";
import { runFolder } from "../src/distill/schedules.js";
import { newSections, sectionHash } from "../src/distill/service.js";

// ─── the fake sites ─────────────────────────────────────────────────────────

const html = (title: string, text: string, links: string[] = []) =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p>${links.map((l) => `<a href="${l}">more</a>`).join("")}</body></html>`;

const site = {
  pages: new Map<string, { status?: number; body: string }>(),
  async fetch(input: string | URL): Promise<Response> {
    const page = site.pages.get(String(input));
    if (!page) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    return new Response(page.body, { status: page.status ?? 200, headers: { "content-type": "text/html" } });
  },
};

const ROOT_TEXT = "Acme makes blue widgets for bakeries. ".repeat(10);
const ALPHA_TEXT = "Alpha page: the parts of a widget and how they fit. ".repeat(10);
function defaultSite() {
  site.pages.clear();
  site.pages.set("https://acme.test/", { body: html("Acme", ROOT_TEXT, ["/a"]) });
  site.pages.set("https://acme.test/a", { body: html("Alpha", ALPHA_TEXT) });
}

// ─── the fake model ─────────────────────────────────────────────────────────

const model = {
  requests: [] as any[],
  run: 0,
  /** When set, every call throws it (the out-of-credits test). */
  fail: null as Error | null,
  /** The source text of each pass-1 call. */
  extracts: () => model.requests.filter((r) => /PASS 1 of 2/.test(r.system)).map((r) => JSON.stringify(r.messages)).join("\n"),
};

// ─── the app ────────────────────────────────────────────────────────────────

const SITE = { kind: "site", url: "https://acme.test/" };
const MODEL_ENV = { ANTHROPIC_API_KEY: "sk-own-gateway", ANTHROPIC_BASE_URL: "https://llm.own.test" };
const shellKeys = Object.fromEntries(Object.keys(MODEL_ENV).map((k) => [k, process.env[k]]));

type Person = Awaited<ReturnType<typeof registerUser>> & { nestId: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let people = 0;

beforeAll(async () => {
  vi.doMock("../src/metacognition/net.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/net.js")>("../src/metacognition/net.js")),
    guardedFetch: () => site.fetch,
  }));
  vi.doMock("../src/metacognition/model.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/model.js")>("../src/metacognition/model.js")),
    createTurn: async (params: any) => {
      model.requests.push(JSON.parse(JSON.stringify(params.request)));
      if (model.fail) throw model.fail;
      const reply = /PASS 2 of 2/.test(params.request.system)
        ? {
            nodes: [
              { title: `Widgets overview ${++model.run}`, type: "overview", tags: ["widgets"], body: "Acme makes widgets." },
              { title: `Parts ${model.run}`, type: "component", tags: ["parts"], body: "The parts fit together." },
            ],
          }
        : { notes: [{ type: "overview", title: "Acme", facts: ["Acme makes widgets"], source: "https://acme.test/" }] };
      return { content: [{ type: "text", text: JSON.stringify(reply) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    },
  }));
  env = setupTestEnv();
  Object.assign(process.env, MODEL_ENV);
  app = await createTestApp("key");
});
afterAll(async () => {
  await settle();
  await settleSeals();
  vi.doUnmock("../src/metacognition/net.js");
  vi.doUnmock("../src/metacognition/model.js");
  for (const [k, v] of Object.entries(shellKeys)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await env.cleanup();
});
beforeEach(async () => {
  // The check starts every due row of every person: each test sees only its own rows.
  await run("DELETE FROM distill_schedules", []);
  Object.assign(process.env, MODEL_ENV);
  delete process.env.DISTILL_ENABLED;
  defaultSite();
  model.requests = [];
  await resetAuthRateLimit();
});
afterEach(() => settle());

async function settle() {
  const { settleDistills } = await import("../src/distill/service.js");
  await settleDistills();
}
const db = async () => (await import("../src/db/client.js")).getDb();
const all = async (sql: string, params: unknown[] = []) => (await (await db()).all(sql, params as any)) as Array<Record<string, any>>;
const run = async (sql: string, params: unknown[]) => (await db()).run(sql, params as any);
const rowOf = async (id: string) => (await all("SELECT * FROM distill_schedules WHERE id = ?", [id]))[0]!;

async function person(name?: string): Promise<Person> {
  await resetAuthRateLimit();
  const p = await registerUser(app, `s${++people}@schedules.test`, name);
  return { ...p, nestId: (await jsonRequest(app, "POST", "/onboarding/nest", {}, p.apiKey)).data.nest.id };
}
const create = (p: Person, body: Record<string, unknown> = {}, key = p.apiKey) =>
  jsonRequest(app, "POST", "/distill/schedules", { name: "Acme notes", nest_id: p.nestId, source: SITE, every_minutes: 60, ...body }, key);
async function schedule(p: Person, body: Record<string, unknown> = {}) {
  const r = await create(p, body);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.schedule;
}
/** One pass of the check at `now`, then the jobs that it started. */
async function tick(now: number): Promise<string[]> {
  await resetAuthRateLimit();
  const { distillScheduleTick } = await import("../src/distill/schedules.js");
  const ids = await distillScheduleTick(now);
  await settle();
  return ids;
}
async function runNow(p: Person, id: string) {
  await resetAuthRateLimit();
  const r = await jsonRequest(app, "POST", `/distill/schedules/${id}/run`, {}, p.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(202);
  await settle();
  return (await jsonRequest(app, "GET", `/distill/jobs/${r.data.job.id}`, undefined, p.apiKey)).data.job;
}
const listOf = async (p: Person) => (await jsonRequest(app, "GET", "/distill/schedules", undefined, p.apiKey)).data.schedules as any[];
const patch = (p: Person, id: string, body: Record<string, unknown>) => jsonRequest(app, "PATCH", `/distill/schedules/${id}`, body, p.apiKey);
const del = (p: Person, id: string) => jsonRequest(app, "DELETE", `/distill/schedules/${id}`, undefined, p.apiKey);
const restore = (p: Person, id: string) => jsonRequest(app, "POST", `/distill/schedules/${id}/restore`, {}, p.apiKey);
/** GET /nests/:nestId/distill-schedules with a key. */
const nestList = (key: string, nestId: string) => jsonRequest(app, "GET", `/nests/${nestId}/distill-schedules`, undefined, key);
const share = async (owner: Person, who: Person, permission: "read" | "write") => {
  const r = await jsonRequest(app, "POST", `/nests/${owner.nestId}/collaborators`, { email: who.email, permission }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
};
const jobsOf = (p: Person) => all("SELECT id FROM distill_jobs WHERE user_id = ?", [p.userId]);
const T0 = Date.parse("2026-06-10T08:05:00Z");

// ─── the examples ───────────────────────────────────────────────────────────

describe("distill schedules", () => {
  it("S1 a person saves a schedule every 60 minutes, and the list shows it with next_due_at, locator and enabled", async () => {
    const p = await person();
    const s = await schedule(p);
    const list = await listOf(p);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: s.id,
      name: "Acme notes",
      nest_id: p.nestId,
      source: SITE,
      locator: "https://acme.test/",
      every_minutes: 60,
      at_time: null,
      enabled: true,
      last_run_at: null,
      last_error: null,
      failures: 0,
    });
    expect(Number.isNaN(Date.parse(list[0].next_due_at))).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["an empty name", { name: "" }],
    ["a name of spaces", { name: "   " }],
    ["every_minutes 30", { every_minutes: 30 }],
    ["every_minutes 20000", { every_minutes: 20000 }],
    ['at_time "9:00"', { at_time: "9:00", time_zone: "Europe/London" }],
    ["a bad time_zone", { at_time: "09:00", time_zone: "Mars/Base" }],
    ["weekday 7", { at_time: "09:00", time_zone: "Europe/London", weekday: 7 }],
  ])("S2 refuses %s with 400", async (_name, body) => {
    const p = await person();
    const r = await create(p, body);
    expect(r.status, JSON.stringify(r.data)).toBe(400);
    expect(await listOf(p)).toEqual([]);
  });

  it("S2 refuses an agent-only source (kind mcp) with 400 and code needs_server_read", async () => {
    const p = await person();
    const r = await create(p, { source: { kind: "mcp", what: 'the Notion page "Roadmap"' } });
    expect(r.status).toBe(400);
    expect(r.data.code).toBe("needs_server_read");
  });

  it("S2 refuses with 409 and code needs_server_model when the nest has no model key", async () => {
    const p = await person();
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const r = await create(p);
      expect(r.status).toBe(409);
      expect(r.data.code).toBe("needs_server_model");
    } finally {
      Object.assign(process.env, MODEL_ENV);
    }
    expect(await listOf(p)).toEqual([]);
  });

  it("S2 refuses a person with read access to the nest with 403", async () => {
    const owner = await person();
    const reader = await person();
    const share = await jsonRequest(app, "POST", `/nests/${owner.nestId}/collaborators`, { email: reader.email, permission: "read" }, owner.apiKey);
    expect(share.status, JSON.stringify(share.data)).toBeLessThan(300);
    const r = await create({ ...reader, nestId: owner.nestId });
    expect(r.status).toBe(403);
    expect(await listOf(reader)).toEqual([]);
  });

  it("S2 refuses the 21st schedule of one person with 409", async () => {
    const p = await person();
    for (let i = 1; i <= 20; i++) expect((await create(p, { name: `Notes ${i}` })).status).toBe(201);
    const r = await create(p, { name: "Notes 21" });
    expect(r.status).toBe(409);
    expect(await listOf(p)).toHaveLength(20);
  });

  it("S3 the check starts a due interval schedule as its owner, stamps last_run_at, and a second check at the same time starts nothing", async () => {
    const p = await person();
    const s = await schedule(p);
    const ids = await tick(T0);
    expect(ids).toHaveLength(1);
    const job = (await all("SELECT * FROM distill_jobs WHERE id = ?", [ids[0]]))[0]!;
    expect(job).toMatchObject({ user_id: p.userId, nest_id: p.nestId, source_kind: "site", url: "https://acme.test/", status: "done" });
    const row = await rowOf(s.id);
    expect(row.last_run_at).toBe(new Date(T0).toISOString());
    expect(row.last_job_id).toBe(ids[0]);
    expect(row.last_drafts).toBe(2);

    expect(await tick(T0)).toEqual([]);
    expect(await all("SELECT id FROM distill_jobs WHERE user_id = ?", [p.userId])).toHaveLength(1);
  });

  it("S4 a time-of-day schedule does not start before its time and starts after it", async () => {
    const p = await person();
    const s = await schedule(p, { every_minutes: undefined, at_time: "09:00", time_zone: "Europe/London" });
    expect(s).toMatchObject({ every_minutes: null, at_time: "09:00", weekday: null, time_zone: "Europe/London" });
    const due = Date.parse(s.next_due_at);
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(due);
    expect(local).toBe("09:00");

    expect(await tick(due - 60_000)).toEqual([]);
    expect((await rowOf(s.id)).last_run_at).toBeNull();
    expect(await tick(due + 60_000)).toHaveLength(1);
    expect((await rowOf(s.id)).last_run_at).toBe(new Date(due + 60_000).toISOString());
  });

  it("S5 when the owner has a running distill, the check gives the row back, and a later check starts it", async () => {
    const p = await person();
    const s = await schedule(p);
    const before = await rowOf(s.id);
    const busy = randomUUID();
    const now = new Date().toISOString();
    await run(
      "INSERT INTO distill_jobs (id, nest_id, user_id, url, source_kind, status, phase, done_steps, total_steps, nodes_json, created_at, updated_at) VALUES (?, ?, ?, 'https://other.test/', 'site', 'running', 'extracting', 0, 0, '[]', ?, ?)",
      [busy, p.nestId, p.userId, now, now],
    );
    expect(await tick(T0)).toEqual([]);
    const after = await rowOf(s.id);
    expect(after).toMatchObject({ last_run_at: null, updated_at: before.updated_at, failures: 0, last_error: null, enabled: 1 });

    await run("UPDATE distill_jobs SET status = 'done', phase = 'done' WHERE id = ?", [busy]);
    expect(await tick(T0 + 60_000)).toHaveLength(1);
    expect((await rowOf(s.id)).last_run_at).toBe(new Date(T0 + 60_000).toISOString());
  });

  it("S6 the drafts of a scheduled run land in distilled/<slug of name>/<YYYY-MM-DD-HHMM>", async () => {
    const p = await person();
    await schedule(p, { name: "Weekly Acme notes!" });
    const [jobId] = await tick(T0);
    const job = (await jsonRequest(app, "GET", `/distill/jobs/${jobId}`, undefined, p.apiKey)).data.job;
    expect(job.status, job.error).toBe("done");
    expect(job.nodes).toHaveLength(2);
    // An interval row has no time zone: the folder is in UTC.
    for (const n of job.nodes) expect(n.id).toMatch(/^(nodes\/)?distilled\/weekly-acme-notes\/2026-06-10-0805\/[^/]+$/);
  });

  it("S6 runFolder names the folder from the name and the wall clock of the time zone", () => {
    expect(runFolder("Weekly Acme notes!", T0, null)).toBe("distilled/weekly-acme-notes/2026-06-10-0805");
    expect(runFolder("Weekly Acme notes!", T0, "America/New_York")).toBe("distilled/weekly-acme-notes/2026-06-10-0405");
    // The next day in Tokyo, and 00:15 (not 24:15) in London.
    expect(runFolder("Notes", Date.parse("2026-06-10T20:30:00Z"), "Asia/Tokyo")).toBe("distilled/notes/2026-06-11-0530");
    expect(runFolder("Notes", Date.parse("2026-06-10T23:15:00Z"), "Europe/London")).toBe("distilled/notes/2026-06-11-0015");
    expect(runFolder("!!!", T0, null)).toBe("distilled/schedule/2026-06-10-0805");
  });

  it("S7 a second run of an unchanged source ends as a done job with 0 nodes and makes no model call", async () => {
    const p = await person();
    const s = await schedule(p);
    const first = await runNow(p, s.id);
    expect(first.status, first.error).toBe("done");
    expect(first.nodes).toHaveLength(2);
    expect(model.requests.length).toBeGreaterThan(0);

    model.requests = [];
    const second = await runNow(p, s.id);
    expect(second).toMatchObject({ status: "done", nodes: [], error: null });
    expect(model.requests).toEqual([]);
    expect((await listOf(p))[0]).toMatchObject({ last_drafts: 0, last_error: null, failures: 0, last_job_id: second.id });
  });

  it("S8 newSections gives only the sections that are not seen, in order, within the budget", () => {
    const a = { locator: "https://x.test/a", text: "Alpha text" };
    const b = { locator: "https://x.test/b", text: "Beta text" };
    const c = { locator: "https://x.test/c", text: "Gamma text" };
    const seen = new Set([sectionHash(a), sectionHash(c)]);
    expect(newSections([a, b, c], seen, 1_000)).toEqual([{ section: b, hash: sectionHash(b) }]);
    // A changed text or a moved section is new.
    expect(sectionHash({ ...a, text: "Alpha text 2" })).not.toBe(sectionHash(a));
    expect(sectionHash({ ...a, locator: "https://x.test/z" })).not.toBe(sectionHash(a));
    // Always at least one section, then no more than the budget.
    const big = { locator: "l1", text: "x".repeat(100) };
    const big2 = { locator: "l2", text: "y".repeat(100) };
    expect(newSections([big, big2], new Set(), 50).map((x) => x.section)).toEqual([big]);
    expect(newSections([big, big2], new Set(), 200)).toHaveLength(2);
    expect(newSections([a, c], seen, 1_000)).toEqual([]);
  });

  it("S8 a second run with one changed section sends only that section to the model", async () => {
    const p = await person();
    const s = await schedule(p);
    const first = await runNow(p, s.id);
    expect(first.status, first.error).toBe("done");
    expect(model.extracts()).toContain("Acme makes blue widgets");
    expect(model.extracts()).toContain("Alpha page");

    const changed = "Alpha page, version two: the parts are now green. ".repeat(10);
    site.pages.set("https://acme.test/a", { body: html("Alpha", changed) });
    model.requests = [];
    const second = await runNow(p, s.id);
    expect(second.status, second.error).toBe("done");
    expect(second.nodes).toHaveLength(2);
    expect(model.extracts()).toContain("version two: the parts are now green");
    expect(model.extracts()).not.toContain("Acme makes blue widgets");
    expect(model.extracts()).not.toContain("Alpha page: the parts of a widget");
  });

  it("S9 three failed runs in a row pause the schedule, and PATCH enabled: true clears the failures", async () => {
    const p = await person();
    site.pages.set("https://broken.test/", { status: 500, body: "oops" });
    const s = await schedule(p, { source: { kind: "site", url: "https://broken.test/" } });
    let now = T0;
    for (let i = 1; i <= 3; i++) {
      expect(await tick(now), `run ${i}`).toHaveLength(1);
      const row = await rowOf(s.id);
      expect(row.failures, `run ${i}`).toBe(i);
      expect(Number(row.enabled), `run ${i}`).toBe(i < 3 ? 1 : 0);
      expect(row.last_error).toMatch(/answered 500/);
      now += 61 * 60_000;
    }
    // Paused: the check skips it.
    expect(await tick(now)).toEqual([]);
    expect((await listOf(p))[0]).toMatchObject({ enabled: false, next_due_at: null, failures: 3 });

    const patch = await jsonRequest(app, "PATCH", `/distill/schedules/${s.id}`, { enabled: true }, p.apiKey);
    expect(patch.status, JSON.stringify(patch.data)).toBe(200);
    expect(patch.data.schedule).toMatchObject({ enabled: true, failures: 0, last_error: null });
  });

  it("PO-1865 out-of-credits runs never pause the schedule (never latched)", async () => {
    const { OutOfCreditsError } = await import("../src/shared/out-of-credits.js");
    const p = await person();
    const s = await schedule(p);
    model.fail = new OutOfCreditsError();
    try {
      let now = T0;
      for (let i = 1; i <= 4; i++) {
        expect(await tick(now), `run ${i}`).toHaveLength(1);
        now += 61 * 60_000;
      }
      const row = await rowOf(s.id);
      expect(row.failures).toBe(0);
      expect(Number(row.enabled)).toBe(1);
      expect(row.last_error).toMatch(/AI is paused/);
    } finally {
      model.fail = null;
    }
  });

  it("S10 the check starts nothing for a schedule in an archived nest", async () => {
    const p = await person();
    const s = await schedule(p);
    await run("UPDATE nests SET archived_at = ? WHERE id = ?", [new Date().toISOString(), p.nestId]);
    expect(await tick(T0)).toEqual([]);
    expect(await rowOf(s.id)).toMatchObject({ last_run_at: null, failures: 0, last_error: null });
  });

  it('S10 the check starts nothing when DISTILL_ENABLED is "false"', async () => {
    const p = await person();
    const s = await schedule(p);
    process.env.DISTILL_ENABLED = "false";
    try {
      expect(await tick(T0)).toEqual([]);
    } finally {
      delete process.env.DISTILL_ENABLED;
    }
    expect(await rowOf(s.id)).toMatchObject({ last_run_at: null, failures: 0 });
    expect(await all("SELECT id FROM distill_jobs WHERE user_id = ?", [p.userId])).toEqual([]);
  });

  it("S10 the check records a failure when the owner user row is gone", async () => {
    const p = await person();
    const s = await schedule(p);
    // The nest stays: only the users row of the owner is missing.
    await run("UPDATE distill_schedules SET user_id = ? WHERE id = ?", [`gone-${randomUUID()}`, s.id]);
    expect(await tick(T0)).toEqual([]);
    const row = await rowOf(s.id);
    expect(row.failures).toBe(1);
    expect(row.last_error).toMatch(/no longer exists/);
    expect(row.last_run_at).toBe(new Date(T0).toISOString());
    // Access lost: the row pauses at once, not after 3 failures.
    expect(Number(row.enabled)).toBe(0);
  });

  it.each<[string, (owner: Person, collabId: string) => Promise<{ status: number; data: any }>]>([
    ["demoted to read", (owner, id) => jsonRequest(app, "PATCH", `/nests/${owner.nestId}/collaborators/${id}`, { permission: "read" }, owner.apiKey)],
    ["removed from the nest", (owner, id) => jsonRequest(app, "DELETE", `/nests/${owner.nestId}/collaborators/${id}`, undefined, owner.apiKey)],
  ])("A1 an editor who is %s: the next check starts no job and pauses the schedule at once, and Run now is refused", async (_name, lose) => {
    const owner = await person();
    const editor = await person();
    await share(owner, editor, "write");
    const s = await schedule({ ...editor, nestId: owner.nestId });
    const [collab] = await all("SELECT id FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [owner.nestId, editor.userId]);
    const r = await lose(owner, collab!.id);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);

    expect(await tick(T0)).toEqual([]);
    expect(await jobsOf(editor)).toEqual([]);
    const row = await rowOf(s.id);
    expect(Number(row.enabled)).toBe(0);
    expect(row.failures).toBe(1);
    expect(row.last_error).toMatch(/can no longer edit its nest/);
    expect((await listOf(editor))[0]).toMatchObject({ enabled: false, next_due_at: null });
    // Paused: a later check skips it.
    expect(await tick(T0 + 2 * 3_600_000)).toEqual([]);

    await resetAuthRateLimit();
    const now = await jsonRequest(app, "POST", `/distill/schedules/${s.id}/run`, {}, editor.apiKey);
    expect(now.status).toBe(403);
    expect(now.data.error).toMatch(/can no longer edit its nest/);
    expect(await jobsOf(editor)).toEqual([]);
  });

  it("S11 the owner runs a schedule now (202); another person gets 404 for run, PATCH and DELETE, and does not see it", async () => {
    const p = await person();
    const other = await person();
    const s = await schedule(p);
    const started = await jsonRequest(app, "POST", `/distill/schedules/${s.id}/run`, {}, p.apiKey);
    expect(started.status, JSON.stringify(started.data)).toBe(202);
    expect(started.data).toMatchObject({ mode: "server", job: { source_kind: "site", url: "https://acme.test/" } });
    await settle();
    expect((await rowOf(s.id)).last_job_id).toBe(started.data.job.id);

    expect((await jsonRequest(app, "POST", `/distill/schedules/${s.id}/run`, {}, other.apiKey)).status).toBe(404);
    expect((await jsonRequest(app, "PATCH", `/distill/schedules/${s.id}`, { enabled: false }, other.apiKey)).status).toBe(404);
    expect((await jsonRequest(app, "DELETE", `/distill/schedules/${s.id}`, undefined, other.apiKey)).status).toBe(404);
    expect(await listOf(other)).toEqual([]);
    expect(await rowOf(s.id)).toMatchObject({ enabled: 1, user_id: p.userId });
  });

  it("S12 a nest-scoped key and a read-only key are refused by the personal gate", async () => {
    const p = await person();
    const s = await schedule(p);
    const writes = (key: string) => [
      create(p, { name: "By key" }, key),
      jsonRequest(app, "PATCH", `/distill/schedules/${s.id}`, { enabled: false }, key),
      jsonRequest(app, "DELETE", `/distill/schedules/${s.id}`, undefined, key),
      jsonRequest(app, "POST", `/distill/schedules/${s.id}/run`, {}, key),
      jsonRequest(app, "POST", `/distill/schedules/${s.id}/restore`, {}, key),
    ];
    for (const capability of ["read", "write"]) {
      const k = await jsonRequest(app, "POST", "/auth/keys", { label: `k-${capability}`, nest_id: p.nestId, capability }, p.apiKey);
      const key = k.data.api_key ?? k.data.key;
      expect((await jsonRequest(app, "GET", "/distill/schedules", undefined, key)).status, capability).toBe(403);
      expect((await Promise.all(writes(key))).map((r) => r.status), capability).toEqual([403, 403, 403, 403, 403]);
    }
    // The key route makes no read-only personal key now. A row in the database can hold one.
    const ro = await jsonRequest(app, "POST", "/auth/keys", { label: "ro" }, p.apiKey);
    await run("UPDATE api_keys SET capability = 'read' WHERE id = ?", [ro.data.id]);
    expect((await Promise.all(writes(ro.data.api_key))).map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);

    expect(await listOf(p)).toHaveLength(1);
    expect(await rowOf(s.id)).toMatchObject({ enabled: 1, last_run_at: null, last_job_id: null });
  });

  // ─── status, soft delete and restore ─────────────────────────────────────

  it("S13 GET lists the status of an active, a paused and a deleted row; next_due_at is null for the paused and the deleted row", async () => {
    const p = await person();
    const active = await schedule(p, { name: "Active one" });
    const paused = await schedule(p, { name: "Paused one" });
    const gone = await schedule(p, { name: "Deleted one" });
    expect((await patch(p, paused.id, { enabled: false })).status).toBe(200);
    expect((await del(p, gone.id)).status).toBe(200);

    const list = await listOf(p);
    expect(list).toHaveLength(3);
    // The order is created_at, then id: rows of one millisecond come in id order.
    const [a, b, c] = [active.id, paused.id, gone.id].map((id) => list.find((x) => x.id === id));
    expect(a).toMatchObject({ status: "active", enabled: true, deleted_at: null });
    expect(Number.isNaN(Date.parse(a.next_due_at))).toBe(false);
    expect(b).toMatchObject({ status: "inactive", enabled: false, deleted_at: null, next_due_at: null });
    expect(c).toMatchObject({ status: "deleted", enabled: false, next_due_at: null });
    expect(Number.isNaN(Date.parse(c.deleted_at))).toBe(false);
  });

  it("S14 the first DELETE keeps the row as deleted (permanent: false); a second DELETE removes it (permanent: true)", async () => {
    const p = await person();
    const s = await schedule(p);
    expect(await del(p, s.id)).toEqual({ status: 200, data: { deleted: true, permanent: false } });
    const kept = await rowOf(s.id);
    expect(Number(kept.enabled)).toBe(0);
    expect(Number.isNaN(Date.parse(kept.deleted_at))).toBe(false);
    expect(await listOf(p)).toEqual([expect.objectContaining({ id: s.id, status: "deleted", deleted_at: kept.deleted_at })]);

    expect(await del(p, s.id)).toEqual({ status: 200, data: { deleted: true, permanent: true } });
    expect(await all("SELECT id FROM distill_schedules WHERE id = ?", [s.id])).toEqual([]);
    expect(await listOf(p)).toEqual([]);
    expect((await del(p, s.id)).status).toBe(404);
  });

  it("S15 restore brings a deleted row back inactive; PATCH enabled: true runs the create checks and makes it active; restore of a row that is not deleted changes nothing", async () => {
    const p = await person();
    const s = await schedule(p);
    await del(p, s.id);
    const back = await restore(p, s.id);
    expect(back.status, JSON.stringify(back.data)).toBe(200);
    expect(back.data.schedule).toMatchObject({ id: s.id, status: "inactive", enabled: false, deleted_at: null, next_due_at: null });

    // The resume checks the schedule again, as a create does.
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const refused = await patch(p, s.id, { enabled: true });
      expect(refused.status).toBe(409);
      expect(refused.data.code).toBe("needs_server_model");
    } finally {
      Object.assign(process.env, MODEL_ENV);
    }
    expect((await listOf(p))[0]).toMatchObject({ status: "inactive" });
    const resumed = await patch(p, s.id, { enabled: true });
    expect(resumed.status, JSON.stringify(resumed.data)).toBe(200);
    expect(resumed.data.schedule).toMatchObject({ status: "active", enabled: true, failures: 0, deleted_at: null });

    const before = await rowOf(s.id);
    const again = await restore(p, s.id);
    expect(again.status).toBe(200);
    expect(again.data.schedule).toMatchObject({ id: s.id, status: "active", enabled: true });
    expect(await rowOf(s.id)).toEqual(before);
  });

  it("S16 PATCH and POST /:id/run on a deleted row are 409 with code schedule_deleted", async () => {
    const p = await person();
    const s = await schedule(p);
    await del(p, s.id);
    for (const body of [{ enabled: true }, { name: "New name" }, { every_minutes: 120 }]) {
      const r = await patch(p, s.id, body);
      expect([r.status, r.data.code], JSON.stringify(body)).toEqual([409, "schedule_deleted"]);
    }
    const r = await jsonRequest(app, "POST", `/distill/schedules/${s.id}/run`, {}, p.apiKey);
    expect([r.status, r.data.code]).toEqual([409, "schedule_deleted"]);
    expect(await rowOf(s.id)).toMatchObject({ name: "Acme notes", every_minutes: 60, enabled: 0, last_job_id: null });
    expect(await jobsOf(p)).toEqual([]);
  });

  it("S17 the check does not start a deleted row, even when it is due and enabled is set to 1 by hand", async () => {
    const p = await person();
    const s = await schedule(p);
    await del(p, s.id);
    await run("UPDATE distill_schedules SET enabled = 1 WHERE id = ?", [s.id]);
    expect(await tick(T0)).toEqual([]);
    expect(await rowOf(s.id)).toMatchObject({ last_run_at: null, failures: 0 });
    expect(await jobsOf(p)).toEqual([]);

    // Only deleted_at holds it back.
    await run("UPDATE distill_schedules SET deleted_at = NULL WHERE id = ?", [s.id]);
    expect(await tick(T0)).toHaveLength(1);
  });

  it("S18 deleted rows do not count against 20; with 20 rows that are not deleted, a create and a restore are 409", async () => {
    const p = await person();
    const ids: string[] = [];
    for (let i = 1; i <= 20; i++) ids.push((await schedule(p, { name: `Notes ${i}` })).id);
    await del(p, ids[0]!);
    // 19 rows that are not deleted, and 1 deleted row.
    expect((await create(p, { name: "Notes 21" })).status).toBe(201);

    const full = await create(p, { name: "Notes 22" });
    expect(full.status).toBe(409);
    const back = await restore(p, ids[0]!);
    expect(back.status).toBe(409);
    expect((await rowOf(ids[0]!)).deleted_at).toEqual(expect.any(String));

    await del(p, ids[1]!);
    expect((await create(p, { name: "Notes 22" })).status).toBe(201);
    const list = await listOf(p);
    expect(list).toHaveLength(22);
    expect(list.filter((x) => x.status !== "deleted")).toHaveLength(20);
  });

  it("S19 another person gets 404 for restore, and the row stays deleted", async () => {
    const p = await person();
    const other = await person();
    const s = await schedule(p);
    await del(p, s.id);
    expect((await restore(other, s.id)).status).toBe(404);
    expect((await rowOf(s.id)).deleted_at).toEqual(expect.any(String));
    expect(await listOf(other)).toEqual([]);
  });

  it("migration 113 adds the column deleted_at to distill_schedules, and R2 migration 114 adds distill_jobs.schedule_id", async () => {
    await expect(all("SELECT deleted_at FROM distill_schedules LIMIT 1")).resolves.toEqual(expect.any(Array));
    await expect(all("SELECT schedule_id FROM distill_jobs LIMIT 1")).resolves.toEqual(expect.any(Array));
    if (testDbDriver() === "sqlite") {
      expect((await all("PRAGMA table_info(distill_schedules)")).map((c) => c.name)).toContain("deleted_at");
      expect((await all("PRAGMA table_info(distill_jobs)")).map((c) => c.name)).toContain("schedule_id");
      expect((await all("PRAGMA index_list(distill_jobs)")).map((c) => c.name)).toContain("idx_distill_jobs_schedule");
      expect(await all("SELECT id FROM schema_migrations WHERE id IN ('113_distill_schedule_deleted', '114_distill_job_schedule') ORDER BY id")).toHaveLength(2);
    }
  });

  // ─── the schedules that write into a nest ────────────────────────────────

  it("N1 the nest owner sees their own schedule with mine: true, owner_name: null and its locator", async () => {
    const p = await person();
    const s = await schedule(p);
    const r = await nestList(p.apiKey, p.nestId);
    expect(r.status).toBe(200);
    // Exactly these fields: no source, no user id.
    expect(r.data.schedules).toEqual([
      {
        id: s.id,
        name: "Acme notes",
        status: "active",
        every_minutes: 60,
        at_time: null,
        weekday: null,
        time_zone: null,
        next_due_at: expect.any(String),
        source_kind: "site",
        mine: true,
        owner_name: null,
        locator: "https://acme.test/",
        last_success_at: null,
        last_drafts: null,
      },
    ]);
  });

  it("N2 an editor's schedule shows to the owner with the editor's name and no locator, and to the editor as theirs", async () => {
    const owner = await person("Olive Owner");
    const editor = await person("Eddie Editor");
    await share(owner, editor, "write");
    const own = await schedule(owner, { name: "Owner notes" });
    const theirs = await schedule({ ...editor, nestId: owner.nestId }, { name: "Editor notes", source: { kind: "site", url: "https://private-notes.example.test/" } });

    const seenByOwner = (await nestList(owner.apiKey, owner.nestId)).data.schedules as any[];
    expect(seenByOwner).toHaveLength(2);
    expect(seenByOwner.find((x) => x.id === own.id)).toMatchObject({ mine: true, owner_name: null, locator: "https://acme.test/" });
    expect(seenByOwner.find((x) => x.id === theirs.id)).toMatchObject({ name: "Editor notes", mine: false, owner_name: "Eddie Editor", locator: null, source_kind: "site" });
    expect(JSON.stringify(seenByOwner)).not.toContain("private-notes.example.test");

    const seenByEditor = (await nestList(editor.apiKey, owner.nestId)).data.schedules as any[];
    expect(seenByEditor.find((x) => x.id === theirs.id)).toMatchObject({ mine: true, owner_name: null, locator: "https://private-notes.example.test/" });
    expect(seenByEditor.find((x) => x.id === own.id)).toMatchObject({ mine: false, owner_name: "Olive Owner", locator: null });

    // A person with no name shows as "Another member".
    await run("UPDATE users SET name = '' WHERE id = ?", [editor.userId]);
    expect(((await nestList(owner.apiKey, owner.nestId)).data.schedules as any[]).find((x) => x.id === theirs.id)).toMatchObject({ owner_name: "Another member" });
  });

  it("N3 a person with read access gets an empty list; a person with no access gets 404 from the nest access check", async () => {
    const owner = await person();
    const reader = await person();
    const outsider = await person();
    await share(owner, reader, "read");
    await schedule(owner);
    expect((await nestList(owner.apiKey, owner.nestId)).data.schedules).toHaveLength(1);

    expect(await nestList(reader.apiKey, owner.nestId)).toEqual({ status: 200, data: { schedules: [] } });
    const refused = await nestList(outsider.apiKey, owner.nestId);
    expect(refused.status).toBe(404);
    expect(refused.data.error).toBe("Nest not found");
    expect(JSON.stringify(refused.data)).not.toContain("Acme notes");
    // The same answer as for a nest that does not exist.
    expect((await nestList(outsider.apiKey, "no-such-nest")).data).toEqual(refused.data);
  });

  it("N4 a deleted schedule is not listed; a paused one is listed as inactive with next_due_at null", async () => {
    const p = await person();
    const kept = await schedule(p, { name: "Paused notes" });
    const gone = await schedule(p, { name: "Deleted notes" });
    expect((await patch(p, kept.id, { enabled: false })).status).toBe(200);
    expect((await del(p, gone.id)).data.permanent).toBe(false);
    const list = (await nestList(p.apiKey, p.nestId)).data.schedules as any[];
    expect(list.map((x) => x.id)).toEqual([kept.id]);
    expect(list[0]).toMatchObject({ status: "inactive", next_due_at: null });
  });

  it("N5 the schedules of other nests are not listed", async () => {
    const p = await person();
    const other = await jsonRequest(app, "POST", "/nests", { name: `Other nest ${people}` }, p.apiKey);
    expect(other.status, JSON.stringify(other.data)).toBeLessThan(300);
    const otherId = other.data.nest?.id ?? other.data.id;
    const here = await schedule(p, { name: "Here" });
    const there = await schedule({ ...p, nestId: otherId }, { name: "There" });
    expect(((await nestList(p.apiKey, p.nestId)).data.schedules as any[]).map((x) => x.id)).toEqual([here.id]);
    expect(((await nestList(p.apiKey, otherId)).data.schedules as any[]).map((x) => x.id)).toEqual([there.id]);
  });

  it("N6 a nest-scoped write key lists the schedules of its nest; a nest-scoped read key gets an empty list", async () => {
    const p = await person();
    const s = await schedule(p);
    const keyFor = async (capability: "read" | "write") =>
      (await jsonRequest(app, "POST", "/auth/keys", { label: `k-${capability}`, nest_id: p.nestId, capability }, p.apiKey)).data.api_key as string;
    // What the route gives now: the key acts for its maker, so the maker's own schedule is "mine", with its locator.
    const write = await nestList(await keyFor("write"), p.nestId);
    expect(write.status).toBe(200);
    expect(write.data.schedules).toEqual([expect.objectContaining({ id: s.id, mine: true, owner_name: null, locator: "https://acme.test/" })]);
    // A read key is capped at read: no list.
    expect(await nestList(await keyFor("read"), p.nestId)).toEqual({ status: 200, data: { schedules: [] } });
  });

  // ─── run history and edit ────────────────────────────────────────────────

  it("R1 the runs of a schedule (by the check and by Run now) carry schedule_id, and GET /:id/runs lists them newest first, at most 20, for the owner only", async () => {
    const p = await person();
    const other = await person();
    const s = await schedule(p);
    const [byTick] = await tick(T0);
    expect(byTick).toBeTruthy();
    const byHand = await runNow(p, s.id);
    await resetAuthRateLimit();
    const manual = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: p.nestId, source: SITE }, p.apiKey);
    expect(manual.status, JSON.stringify(manual.data)).toBe(202);
    await settle();
    const ids = Object.fromEntries((await all("SELECT id, schedule_id FROM distill_jobs WHERE user_id = ?", [p.userId])).map((r) => [r.id, r.schedule_id]));
    expect(ids).toEqual({ [byTick!]: s.id, [byHand.id]: s.id, [manual.data.job.id]: null });

    const runsOf = (who: Person) => jsonRequest(app, "GET", `/distill/schedules/${s.id}/runs`, undefined, who.apiKey);
    const runs = await runsOf(p);
    expect(runs.status).toBe(200);
    expect((runs.data.jobs as any[]).map((j) => j.id)).toEqual([byHand.id, byTick]);
    expect(runs.data.jobs[0]).toMatchObject({ status: "done", source_kind: "site", url: "https://acme.test/" });
    expect((await runsOf(other)).status).toBe(404);

    // At most 20, the newest first.
    const base = Date.now() + 60_000;
    for (let i = 0; i < 21; i++) {
      const at = new Date(base + i * 1_000).toISOString();
      await run(
        "INSERT INTO distill_jobs (id, nest_id, user_id, url, source_kind, schedule_id, status, phase, done_steps, total_steps, nodes_json, created_at, updated_at) VALUES (?, ?, ?, 'https://acme.test/', 'site', ?, 'done', 'done', 0, 0, '[]', ?, ?)",
        [`old-run-${String(i).padStart(2, "0")}`, p.nestId, p.userId, s.id, at, at],
      );
    }
    const many = (await runsOf(p)).data.jobs as any[];
    expect(many).toHaveLength(20);
    expect(many[0].id).toBe("old-run-20");
    expect(many.map((j) => j.id)).not.toContain(manual.data.job.id);

    // A deleted schedule keeps its history for its owner; a schedule deleted for good has none.
    await del(p, s.id);
    expect(((await runsOf(p)).data.jobs as any[])).toHaveLength(20);
    expect((await runsOf(other)).status).toBe(404);
    await del(p, s.id);
    expect((await runsOf(p)).status).toBe(404);
  });

  it("E1 PATCH changes the name and the timing, from an interval to a time of day and back, and the list shows it", async () => {
    const p = await person();
    const s = await schedule(p);
    const local = (iso: string, tz: string) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(iso));

    const toDay = await patch(p, s.id, { name: "Tuesday notes", at_time: "08:30", time_zone: "Europe/London", weekday: 2 });
    expect(toDay.status, JSON.stringify(toDay.data)).toBe(200);
    expect(toDay.data.schedule).toMatchObject({ name: "Tuesday notes", every_minutes: null, at_time: "08:30", weekday: 2, time_zone: "Europe/London", status: "active" });
    expect(local(toDay.data.schedule.next_due_at, "Europe/London")).toBe("Tuesday 08:30");
    expect((await listOf(p))[0]).toMatchObject({ name: "Tuesday notes", at_time: "08:30", weekday: 2, next_due_at: toDay.data.schedule.next_due_at });

    const back = await patch(p, s.id, { name: "Two-hourly notes", every_minutes: 120 });
    expect(back.status, JSON.stringify(back.data)).toBe(200);
    expect(back.data.schedule).toMatchObject({ name: "Two-hourly notes", every_minutes: 120, at_time: null, weekday: null, time_zone: null, status: "active" });
    expect(Number.isNaN(Date.parse(back.data.schedule.next_due_at))).toBe(false);
    expect((await listOf(p))[0]).toMatchObject({ name: "Two-hourly notes", every_minutes: 120, at_time: null });

    // A bad edit changes nothing.
    expect((await patch(p, s.id, { at_time: "25:00", time_zone: "Europe/London" })).status).toBe(400);
    expect((await listOf(p))[0]).toMatchObject({ name: "Two-hourly notes", every_minutes: 120 });
  });
});

