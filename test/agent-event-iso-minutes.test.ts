/**
 * PO-1811 EX-12: ISO times with hours and minutes but no seconds keep the
 * development contract after the zod upgrade (4.4.3 → 4.6.7).
 *
 * zod 4.5+ refuses `2026-12-18T10:00Z` and `2026-12-18T10:00+05:30` in
 * `z.iso.datetime({ offset: true })`; zod 4.4.3 accepted them. The requester
 * kept zod 4.6.7 and asked for the old contract (2026-12-19):
 *
 * Given the upgraded zod, when a caller sends a time with hours and minutes,
 * no seconds, and Z or an offset to the ledger filters `from` / `to` (REST and
 * MCP) or to `started_at` on POST /nests/:id/run/:agent, then it is accepted as
 * on development, with the same meaning as the time with `:00` seconds. A value
 * development refused (no zone, a bad date, garbage) is still refused with the
 * same status and shape.
 *
 * Layers: the schemas (unit), the REST routes (API) and the MCP tools (MCP),
 * all in process. The access rules are unchanged and stay covered by
 * test/control-room-cr1.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { AGENT_MCP_INPUTS, AgentRunStartBody, LedgerExportQuery, LedgerQuery, RollupsQuery, mcpInputSchema, parseOr422 } from "../src/workflow/agent-event-schema.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const floorMin = (ms: number) => Math.floor(ms / MIN) * MIN;

/** The instant `ms` written as `YYYY-MM-DDThh:mm` plus the zone `zone` ("Z", "+05:30", "-05:00"): no seconds. */
function hhmm(ms: number, zone: string): string {
  if (zone === "Z") return new Date(ms).toISOString().slice(0, 16) + "Z";
  const sign = zone[0] === "+" ? 1 : -1;
  const [h, m] = zone.slice(1).split(":").map(Number);
  return new Date(ms + sign * (h * 60 + m) * MIN).toISOString().slice(0, 16) + zone;
}

/** The same text with `:00` seconds inserted after hh:mm. */
const withSeconds = (s: string) => s.replace(/T(\d\d:\d\d)(?=[Z+-])/, "T$1:00");

const ZONES = ["Z", "+05:30", "-05:00"] as const;

// ─── The schemas, by field ─────────────────────────────────────────────────

/** Every schema that carries the ledger filters from / to: the REST queries and every MCP input that uses them. */
const RANGE_SCHEMAS: Array<[string, any]> = [
  ["LedgerQuery", LedgerQuery],
  ["LedgerExportQuery", LedgerExportQuery],
  ["RollupsQuery", RollupsQuery],
  ["context_agent_ledger", AGENT_MCP_INPUTS.context_agent_ledger],
  ["context_agent_ledger_export", AGENT_MCP_INPUTS.context_agent_ledger_export],
  ["context_agent_rollups", AGENT_MCP_INPUTS.context_agent_rollups],
  ["context_agent_ledger_org", AGENT_MCP_INPUTS.context_agent_ledger_org],
  ["context_agent_rollups_org", AGENT_MCP_INPUTS.context_agent_rollups_org],
];

/** Every schema that carries started_at, with the other fields it needs to pass. */
const START_SCHEMAS: Array<[string, any, Record<string, unknown>]> = [
  ["AgentRunStartBody", AgentRunStartBody, { report_only: true }],
  ["context_agent_run_start", AGENT_MCP_INPUTS.context_agent_run_start, { agent: "nodes/agents/minutes" }],
];

/** Each (schema, field) pair under test, with a body that is valid apart from the field. */
const FIELD_CASES: Array<{ label: string; schema: any; field: string; base: Record<string, unknown> }> = [
  ...RANGE_SCHEMAS.flatMap(([name, schema]) => ["from", "to"].map((field) => ({ label: `${name}.${field}`, schema, field, base: {} }))),
  ...START_SCHEMAS.map(([name, schema, base]) => ({ label: `${name}.started_at`, schema, field: "started_at", base })),
];

/** hh:mm with a zone, all accepted by zod 4.4.3: the plain forms, a date change in UTC, a leap day and the extreme offsets. */
const ACCEPTED = [
  "2026-12-18T10:00Z",
  "2026-12-18T10:00+05:30",
  "2026-12-18T10:00-05:00",
  "2026-12-18T23:59-12:00",
  "2024-02-29T10:00Z",
  "2026-12-18T10:00-00:00",
  "2026-12-18T10:00+23:59",
];

/** Strings zod 4.4.3 refused with "Invalid ISO datetime" (checked against node_modules zod 4.4.3). */
const REFUSED = [
  "2026-12-18T10:00", // no zone
  "2026-12-18", // a date alone
  "garbage",
  "",
  "2026-13-01T10:00Z", // month 13
  "2026-02-30T10:00Z", // 30 February
  "2026-12-18T25:00Z", // hour 25
  "2026-12-18T10:60Z", // minute 60
  "2026-12-18T10:00+24:00", // offset hour 24
  "2026-12-18T10:00+0530", // offset without a colon
  "2026-12-18t10:00z", // lower-case t and z
  "2026-12-18T10:00Z ", // trailing space
  "2026-12-18 10:00Z", // space instead of T
  // Also refused by 4.4.3: shapes a shim that only adds ":00" could let through.
  "2026-12-18T10:00.5Z", // a fraction with no seconds (+":00" would give a valid 10:00:00.5Z)
  "2026-12-18T10:00+05", // offset hours only
  "2026-12-18T10:00+05:60", // offset minute 60
  "2026-12-18T10:0Z", // one minute digit
  "2026-12-18T10Z", // hours only
  "2026-12-18T10:00Z\n", // trailing line break
  "2026-12-18T10:00ZZ",
];

/** Not strings: zod's type message, the same in 4.4.3 and 4.6.7. */
const NOT_STRINGS: Array<[unknown, string]> = [
  [42, "number"],
  [null, "null"],
  [true, "boolean"],
];

/** What parseOr422 throws, reduced to what a caller sees; null when it parses. */
function refusal(schema: any, body: unknown) {
  try {
    parseOr422(schema, body);
    return null;
  } catch (e: any) {
    return { status: e.statusCode, code: e.code, field: e.extra?.field, message: e.message };
  }
}

describe("PO-1811 EX-12 ISO times without seconds (schemas)", () => {
  it("EX-12 from and to on LedgerQuery, LedgerExportQuery, RollupsQuery and every ledger MCP input accept hh:mm with Z or an offset, as the same instant as hh:mm:00", () => {
    for (const { label, schema, field, base } of FIELD_CASES.filter((c) => c.field !== "started_at")) {
      for (const value of ACCEPTED) {
        // Given the upgraded zod, when the value is parsed, then it passes...
        expect(refusal(schema, { ...base, [field]: value })?.message ?? null, `${label} = ${value}`).toBeNull();
        const out = parseOr422(schema, { ...base, [field]: value }) as Record<string, unknown>;
        // ...still as a string, meaning the same instant as the :00 form.
        expect(typeof out[field], `${label} = ${value}`).toBe("string");
        expect(Date.parse(out[field] as string), `${label} = ${value}`).toBe(Date.parse(withSeconds(value)));
      }
    }
  });

  it("EX-12 started_at on AgentRunStartBody and context_agent_run_start accepts hh:mm with Z or an offset, as the same instant as hh:mm:00", () => {
    for (const { label, schema, field, base } of FIELD_CASES.filter((c) => c.field === "started_at")) {
      for (const value of ACCEPTED) {
        expect(refusal(schema, { ...base, [field]: value })?.message ?? null, `${label} = ${value}`).toBeNull();
        const out = parseOr422(schema, { ...base, [field]: value }) as Record<string, unknown>;
        expect(typeof out[field], `${label} = ${value}`).toBe("string");
        expect(Date.parse(out[field] as string), `${label} = ${value}`).toBe(Date.parse(withSeconds(value)));
      }
    }
  });

  it("EX-12 values development refused are still a 422 invalid_field naming the field with the same message", () => {
    for (const { label, schema, field, base } of FIELD_CASES) {
      for (const value of REFUSED) {
        expect(refusal(schema, { ...base, [field]: value }), `${label} = ${JSON.stringify(value)}`).toEqual({
          status: 422,
          code: "invalid_field",
          field,
          message: `${field}: Invalid ISO datetime`,
        });
      }
      for (const [value, type] of NOT_STRINGS) {
        expect(refusal(schema, { ...base, [field]: value }), `${label} = ${JSON.stringify(value)}`).toEqual({
          status: 422,
          code: "invalid_field",
          field,
          message: `${field}: Invalid input: expected string, received ${type}`,
        });
      }
    }
  });

  it("EX-12 the JSON Schema generated for from, to and started_at keeps type string and format date-time and stays optional", () => {
    const tools: Array<[keyof typeof AGENT_MCP_INPUTS, string[]]> = [
      ["context_agent_ledger", ["from", "to"]],
      ["context_agent_ledger_export", ["from", "to"]],
      ["context_agent_rollups", ["from", "to"]],
      ["context_agent_ledger_org", ["from", "to"]],
      ["context_agent_rollups_org", ["from", "to"]],
      ["context_agent_run_start", ["started_at"]],
    ];
    for (const [tool, fields] of tools) {
      const js = mcpInputSchema(AGENT_MCP_INPUTS[tool] as any);
      for (const f of fields) {
        expect(js.properties[f], `${tool}.${f}`).toMatchObject({ type: "string", format: "date-time" });
        expect(js.required, `${tool}.${f}`).not.toContain(f);
      }
    }
  });
});

// ─── The routes and the MCP tools ──────────────────────────────────────────

const OWNER = "po1811-minutes-owner@example.com";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; userId: string; email: string };
let N: string; // the nest
let writeKey: string; // nest-scoped write key (the external agent)
let readKey: string; // nest-scoped read key
let agentNode: string; // the registered agent's node id
let T0: number; // a whole minute three hours ago: the ledger range starts here
let previousPlane: string | undefined;

async function req(method: string, path: string, body: unknown, key: string, headers: Record<string, string> = {}) {
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

async function mcp(nestId: string | null, key: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(nestId ? `/nests/${nestId}/mcp` : "/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json();
  const text: string = body?.result?.content?.[0]?.text ?? JSON.stringify(body);
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { text, data, isError: body?.result?.isError === true || !!body?.error };
}

const qs = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

const runStart = (body: Record<string, unknown>, key?: string) =>
  req("POST", `/nests/${N}/run/${agentNode}`, { report_only: true, ...body }, writeKey, key ? { "Idempotency-Key": key } : {});

const closeRun = (id: string) => req("PATCH", `/runs/${id}`, { status: "succeeded" }, writeKey);

/** The ledger range [T0, T0 + 1 h) written as hh:mm in `zone`, and the same with :00 seconds. */
function ranges(zone: string) {
  const minutes = { from: hhmm(T0, zone), to: hhmm(T0 + HOUR, zone) };
  const seconds = { from: withSeconds(minutes.from), to: withSeconds(minutes.to) };
  return { minutes, seconds };
}

beforeAll(async () => {
  previousPlane = process.env.FEATURE_WORKFLOW_PLANE;
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: [OWNER] });
  owner = await registerUser(app, OWNER, "Owner");
  N = (await jsonRequest(app, "POST", "/nests", { name: "PO-1811 minutes" }, owner.apiKey)).data.nest.id;
  writeKey = (await jsonRequest(app, "POST", "/auth/keys", { label: "minutes-agent", nest_id: N }, owner.apiKey)).data.api_key;
  readKey = (await jsonRequest(app, "POST", "/auth/keys", { label: "minutes-ro", nest_id: N, capability: "read" }, owner.apiKey)).data.api_key;
  const reg = await req("POST", `/nests/${N}/agents`, { name: "Minutes Agent", runtime: "claude-code" }, writeKey);
  expect(reg.status).toBe(201);
  agentNode = reg.data.node_id;
  // Two closed runs inside [T0, T0 + 1 h), started with full ISO times (these
  // pass on both zod versions), so the range comparisons below are not empty.
  T0 = floorMin(Date.now() - 3 * HOUR);
  for (const offset of [5 * MIN, 30 * MIN]) {
    const s = await runStart({ started_at: new Date(T0 + offset).toISOString() });
    expect(s.status).toBe(201);
    expect((await closeRun(s.data.run_id)).status).toBe(200);
  }
});

afterAll(async () => {
  if (previousPlane === undefined) delete process.env.FEATURE_WORKFLOW_PLANE;
  else process.env.FEATURE_WORKFLOW_PLANE = previousPlane;
  await env?.cleanup();
});

beforeEach(async () => {
  // Ledger reads and run starts are limited per minute; this file makes many.
  await resetAuthRateLimit();
});

describe("PO-1811 EX-12 ISO times without seconds (REST)", () => {
  it("EX-12 GET /nests/:id/ledger with from/to as hh:mm plus Z or an offset answers 200 with the same range as the :00 request", async () => {
    for (const zone of ZONES) {
      const { minutes, seconds } = ranges(zone);
      // Given the :00 request (accepted by both zod versions)...
      const ref = await req("GET", `/nests/${N}/ledger?${qs(seconds)}`, undefined, readKey);
      expect(ref.status, `${zone} :00`).toBe(200);
      expect(ref.data.totals.entries, `${zone} :00`).toBeGreaterThanOrEqual(2);
      // ...when the same range is sent as hh:mm...
      const got = await req("GET", `/nests/${N}/ledger?${qs(minutes)}`, undefined, readKey);
      // ...then it is a 200 with the same range, rows and totals.
      expect(got.status, `${zone} ${minutes.from}: ${got.text.slice(0, 200)}`).toBe(200);
      expect(got.data.range, zone).toEqual(ref.data.range);
      expect(Date.parse(got.data.range.from), zone).toBe(T0);
      expect(Date.parse(got.data.range.to), zone).toBe(T0 + HOUR);
      expect(got.data.totals, zone).toEqual(ref.data.totals);
      expect(got.data.entries.map((e: any) => e.entry_id), zone).toEqual(ref.data.entries.map((e: any) => e.entry_id));
    }
  });

  it("EX-12 ledger export, nest rollups, /ledger and /rollups accept hh:mm with a zone, with the same answer as the :00 request", async () => {
    // Export is limited to 6 an hour per user: two zones, two requests each.
    const cases: Array<[string, string[], (r: any) => unknown]> = [
      [`/nests/${N}/ledger/export`, ["Z", "+05:30"], (r) => r.text],
      [`/nests/${N}/rollups`, [...ZONES], (r) => ({ range: r.data.range, rows: r.data.rows, totals: r.data.totals })],
      [`/ledger`, [...ZONES], (r) => ({ range: r.data.range, entries: r.data.entries.map((e: any) => e.entry_id), totals: r.data.totals })],
      [`/rollups`, [...ZONES], (r) => ({ range: r.data.range, rows: r.data.rows, totals: r.data.totals })],
    ];
    for (const [path, zones, view] of cases) {
      for (const zone of zones) {
        const { minutes, seconds } = ranges(zone);
        const ref = await req("GET", `${path}?${qs(seconds)}`, undefined, readKey);
        expect(ref.status, `${path} ${zone} :00`).toBe(200);
        const got = await req("GET", `${path}?${qs(minutes)}`, undefined, readKey);
        expect(got.status, `${path} ${minutes.from}: ${got.text.slice(0, 200)}`).toBe(200);
        expect(view(got), `${path} ${zone}`).toEqual(view(ref));
      }
      await resetAuthRateLimit();
    }
  });

  it("EX-12 POST /nests/:id/run/:agent with started_at hh:mmZ or hh:mm+05:30 answers 201 and stores the :00.000Z instant; the same Idempotency-Key sent with the :00 form is an idempotent replay (200)", async () => {
    // One hour ago, on a whole minute: inside the 24-hour window.
    const T1 = floorMin(Date.now() - HOUR);
    for (const zone of ["Z", "+05:30"]) {
      const key = `po1811-minutes-${zone === "Z" ? "z" : "ist"}`;
      const startedAt = hhmm(T1, zone);
      // When the run is started with hh:mm and a zone...
      const start = await runStart({ started_at: startedAt }, key);
      // ...then it is created...
      expect(start.status, `${startedAt}: ${start.text.slice(0, 200)}`).toBe(201);
      const runId = start.data.run_id;
      expect(runId).toMatch(/^run_/);
      // ...and stored at the same instant as the :00 form, read back through REST.
      const stored = await req("GET", `/runs/${runId}`, undefined, writeKey);
      expect(stored.status).toBe(200);
      expect(stored.data.run.started_at, startedAt).toBe(new Date(T1).toISOString());
      // The same key with the :00 form means the same request: a replay.
      const replay = await runStart({ started_at: withSeconds(startedAt) }, key);
      expect(replay.status, `${withSeconds(startedAt)}: ${replay.text.slice(0, 200)}`).toBe(200);
      expect(replay.data).toMatchObject({ run_id: runId, idempotent_replay: true });
      expect((await closeRun(runId)).status).toBe(200);
    }
  });

  it("EX-12 a time with no zone is still 422 {code: invalid_field, field, error: '<field>: Invalid ISO datetime'} on GET /nests/:id/ledger (from) and POST /nests/:id/run/:agent (started_at)", async () => {
    for (const from of ["2026-12-18T10:00", "2026-12-18T10:00+0530", "2026-12-18 10:00Z"]) {
      const r = await req("GET", `/nests/${N}/ledger?${qs({ from })}`, undefined, readKey);
      expect(r.status, from).toBe(422);
      expect(r.data, from).toMatchObject({ code: "invalid_field", field: "from", error: "from: Invalid ISO datetime" });
    }
    const runsBefore = (await req("GET", `/nests/${N}/runs?limit=200`, undefined, writeKey)).data;
    const noZone = hhmm(floorMin(Date.now() - HOUR), "Z").slice(0, -1);
    const r = await runStart({ started_at: noZone }, "po1811-minutes-nozone");
    expect(r.status, noZone).toBe(422);
    expect(r.data, noZone).toMatchObject({ code: "invalid_field", field: "started_at", error: "started_at: Invalid ISO datetime" });
    // Nothing was stored.
    const runsAfter = (await req("GET", `/nests/${N}/runs?limit=200`, undefined, writeKey)).data;
    expect(runsAfter).toEqual(runsBefore);
  });
});

describe("PO-1811 EX-12 ISO times without seconds (MCP)", () => {
  it("EX-12 context_agent_ledger (per nest) and context_agent_rollups_org (/mcp) accept hh:mm with a zone, with the same range as the :00 form; context_agent_run_start accepts started_at hh:mmZ", async () => {
    for (const zone of ZONES) {
      const { minutes, seconds } = ranges(zone);
      const ref = await mcp(N, readKey, "context_agent_ledger", seconds);
      expect(ref.data?.totals?.entries, `${zone} :00: ${ref.text.slice(0, 200)}`).toBeGreaterThanOrEqual(2);
      const got = await mcp(N, readKey, "context_agent_ledger", minutes);
      expect(got.isError, `context_agent_ledger ${minutes.from}: ${got.text.slice(0, 200)}`).toBe(false);
      expect(got.data?.range, zone).toEqual(ref.data.range);
      expect(got.data?.totals, zone).toEqual(ref.data.totals);

      const refOrg = await mcp(null, owner.apiKey, "context_agent_rollups_org", { ...seconds, nest_id: N });
      expect(refOrg.isError, `${zone} :00: ${refOrg.text.slice(0, 200)}`).toBe(false);
      const gotOrg = await mcp(null, owner.apiKey, "context_agent_rollups_org", { ...minutes, nest_id: N });
      expect(gotOrg.isError, `context_agent_rollups_org ${minutes.from}: ${gotOrg.text.slice(0, 200)}`).toBe(false);
      expect(gotOrg.data?.range, zone).toEqual(refOrg.data.range);
      expect(gotOrg.data?.rows, zone).toEqual(refOrg.data.rows);
      expect(gotOrg.data?.totals, zone).toEqual(refOrg.data.totals);
    }

    const T2 = floorMin(Date.now() - 2 * HOUR);
    const startedAt = hhmm(T2, "Z");
    const st = await mcp(N, writeKey, "context_agent_run_start", { agent: agentNode, started_at: startedAt, idempotency_key: "po1811-minutes-mcp" });
    expect(st.isError, `context_agent_run_start ${startedAt}: ${st.text.slice(0, 200)}`).toBe(false);
    expect(st.data?.run_id).toMatch(/^run_/);
    const stored = await req("GET", `/runs/${st.data.run_id}`, undefined, writeKey);
    expect(stored.data.run.started_at).toBe(new Date(T2).toISOString());
    expect((await closeRun(st.data.run_id)).status).toBe(200);
  });

  it("EX-12 context_agent_ledger with from having no zone is a tool error whose text carries 'from: Invalid ISO datetime'", async () => {
    const r = await mcp(N, readKey, "context_agent_ledger", { from: "2026-12-18T10:00" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("from: Invalid ISO datetime");
    expect(r.data?.entries).toBeUndefined();
  });
});
