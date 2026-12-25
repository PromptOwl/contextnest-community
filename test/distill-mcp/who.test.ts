/**
 * PO-1955, EX-25 to EX-41: who may start a distill over MCP, and what each
 * credential is offered. The fixtures are in harness.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, app, boot, call, distill, expectOk, expectRefused, expectStarted, FULL_CREDENTIAL, fresh, grant, inaccessible, jobs, jsonRequest, legacyReadKey, listTools, makeOrg, must, NEED_EDIT, nestKey, nestMcp, NO_NEST,
  offered, pastJob, READ_ONLY_KEY, restJobs, rpc, schedule, schedules, SECRET, SERVER, settle, shutdown, SITE, spendRuns, TOOLS, who, world, writesNothing,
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

const EVERY_HOUR = { name: "X", url: ACME, every_minutes: 60 };
/** Sys: a named system of o's with write on the nest. */
async function systemKey(): Promise<string> {
  return must(await jsonRequest(app, "POST", "/systems", { name: `Sys ${n1.slice(0, 8)}`, capability: "write", nest_ids: [n1] }, who.o.apiKey)).api_key;
}
/** H: a headless key on the nest. */
async function headlessKey(): Promise<string> {
  const { createHeadlessKey, setNestHeadless } = await import("../../src/auth/headless.js");
  await setNestHeadless(n1, true);
  const made = (await createHeadlessKey(n1, "Buyer", who.o.userId)) as any;
  return made.apiKey ?? made.value?.apiKey;
}

/** The list-only view of context_distill_schedules. */
function expectListView(tool: any) {
  expect(tool, "context_distill_schedules is listed").toBeDefined();
  expect(tool.inputSchema.properties.action.enum).toEqual(["list"]);
  expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
}

describe("who may start a distill", () => {
  it("EX-25 a reader of the nest is refused, with no job and no document", async () => {
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, who.rd.apiKey, { url: ACME }), "UNAUTHORIZED_ACTION", NEED_EDIT));
  });

  it("EX-26 an org reader of an org nest is refused on /mcp, with no job and no document", async () => {
    await makeOrg(n1);
    await writesNothing([n1], async () => expectRefused(await distill(SERVER, who.orr.apiKey, { nest: n1, url: ACME }), "UNAUTHORIZED_ACTION", NEED_EDIT));
  });

  it("EX-27 a non-member is told that the nest is not found, and gets 404 from the nest's address", async () => {
    await writesNothing([n1], async () => {
      const r = await distill(SERVER, who.nm.apiKey, { nest: n1, url: ACME });
      expect(r.text).toBe(inaccessible(n1));
      expect(r.isError).toBe(true);
      const { status, body } = await rpc(nestAddress, who.nm.apiKey, "tools/call", { name: "context_distill", arguments: { url: ACME } });
      expect(status).toBe(404);
      expect(body.result).toBeUndefined();
    });
  });

  it("EX-28 a superadmin who is not a member gets Nest not found on both addresses, with no job and no document", async () => {
    await writesNothing([n1], async () => {
      expectRefused(await distill(nestAddress, who.sa.apiKey, { url: ACME }), "DOCUMENT_NOT_FOUND", NO_NEST);
      expectRefused(await distill(SERVER, who.sa.apiKey, { nest: n1, url: ACME }), "DOCUMENT_NOT_FOUND", NO_NEST);
    });
  });

  it.each([
    ["POST /distill/jobs", "/distill/jobs", { source: SITE }],
    ["POST /distill/schedules", "/distill/schedules", { name: "x", source: SITE, every_minutes: 60 }],
  ])("EX-29 a superadmin who is not a member gets 404 from REST %s, and nothing is written", async (_name, path, body) => {
    await writesNothing([n1], async () => {
      expect(await jsonRequest(app, "POST", path, { nest_id: n1, ...body }, who.sa.apiKey)).toEqual({ status: 404, data: { error: NO_NEST } });
    });
  });

  it("EX-30 a superadmin who was added as a reader is a reader over MCP and REST", async () => {
    await writesNothing([n1], async () => {
      expect(await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.sr.apiKey)).toEqual({ status: 403, data: { error: NEED_EDIT } });
      expectRefused(await distill(SERVER, who.sr.apiKey, { nest: n1, url: ACME }), "UNAUTHORIZED_ACTION", NEED_EDIT);
    });
  });

  it("EX-31 a named system with write on the nest is refused, with no job and no call to GitHub", async () => {
    const key = await systemKey();
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, key, { source: SECRET }), "UNAUTHORIZED_ACTION", FULL_CREDENTIAL));
    expect(world.to(/github/)).toEqual([]);
  });

  it("EX-32 a named system reads its own jobs: none", async () => {
    await pastJob(who.ed, n1);
    expect(expectOk(await jobs(nestAddress, await systemKey()))).toEqual({ jobs: [] });
  });

  it("EX-33 a hired agent is offered none of the three tools, and a call by name needs a person's own credential", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    try {
      const key = must(await jsonRequest(app, "POST", `/nests/${n1}/hire`, { kind: "key", handle: "scout", config: { name: "Scout" } }, who.o.apiKey)).api_key;
      expect(await offered(nestAddress, key)).toEqual([]);
      await writesNothing([n1], async () => expectRefused(await distill(nestAddress, key, { url: ACME }), "UNAUTHORIZED_ACTION", FULL_CREDENTIAL));
    } finally {
      delete process.env.TEAM_CHAT_ENABLED;
    }
  });
});

describe("a key for one nest, and read-only credentials", () => {
  it("EX-34 a nest-scoped write key starts a job in its nest, and the job is one of the person's 3 an hour", async () => {
    const key = await nestKey(who.ed, n1, "write");
    const job = expectStarted(await distill(nestAddress, key, { url: ACME }));
    expect(job.nest_id).toBe(n1);
    await settle();
    expect((await restJobs(who.ed)).map((j) => j.id)).toEqual([job.id]);
    // It counts as 1 of 3: two more start, and the next is refused.
    await spendRuns(who.ed, n1, 2);
    expect((await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey)).status).toBe(429);
  });

  it("EX-35 on /mcp a nest-scoped write key starts a job in its nest, and another nest is not accessible", async () => {
    const key = await nestKey(who.ed, n1, "write");
    expect(expectOk(await distill(SERVER, key, { nest: n1, url: ACME })).job.nest_id).toBe(n1);
    await settle();
    await writesNothing([n1, n2], async () => {
      const r = await distill(SERVER, key, { nest: n2, url: ACME });
      expect(r.text).toBe(inaccessible(n2));
      expect(r.isError).toBe(true);
    });
  });

  it("EX-36 a nest-scoped read key is offered the jobs read and a list-only view of the schedules, not context_distill", async () => {
    const tools = await listTools(nestAddress, await nestKey(who.ed, n1, "read"));
    expect(tools.get("context_distill_jobs")?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expectListView(tools.get("context_distill_schedules"));
    expect(tools.has("context_distill")).toBe(false);
  });

  it("EX-37 a nest-scoped read key reads the jobs and schedules of its own nest only", async () => {
    const j1 = await pastJob(who.ed, n1);
    const j2 = await pastJob(who.ed, n2);
    const s = await schedule(who.ed, n1, { name: "In one" });
    const t = await schedule(who.ed, n2, { name: "In two" });
    const key = await nestKey(who.ed, n1, "read");
    const seen = await jobs(nestAddress, key);
    expect(expectOk(seen).jobs.map((j: any) => j.id)).toEqual([j1]);
    expect(JSON.stringify(seen)).not.toContain(j2);
    const list = await schedules(nestAddress, key, "list");
    expect(expectOk(list).schedules.map((x: any) => x.id)).toEqual([s]);
    expect(list.data.nest_schedules).toEqual([]);
    for (const leak of [t, "In two", n2]) expect(JSON.stringify(list)).not.toContain(leak);
  });

  it("EX-38 a nest-scoped read key cannot create a schedule or start a distill", async () => {
    const key = await nestKey(who.ed, n1, "read");
    await writesNothing([n1], async () => {
      expectRefused(await schedules(nestAddress, key, "create", EVERY_HOUR), "UNAUTHORIZED_ACTION", READ_ONLY_KEY);
      expectRefused(await distill(nestAddress, key, { url: ACME }), "UNAUTHORIZED_ACTION", `${READ_ONLY_KEY} ("context_distill" writes.)`);
    });
  });

  it("EX-39 an OAuth grant with nests:read reads jobs and schedules, and a create needs nests:write", async () => {
    const g = await grant(who.ed, "nests:read");
    const j = await pastJob(who.ed, n1);
    const s = await schedule(who.ed, n1);
    expect(expectOk(await jobs(SERVER, g)).jobs.map((x: any) => x.id)).toEqual([j]);
    expect(expectOk(await schedules(SERVER, g, "list")).schedules.map((x: any) => x.id)).toEqual([s]);
    await writesNothing([n1], async () => {
      const needsWrite = (tool: string) => `This connection wasn't authorized for that. "${tool}" needs the nests:write scope — reconnect and approve it to use this tool.`;
      for (const path of [SERVER, `/mcp/nests/${n1}`]) {
        expectRefused(await schedules(path, g, "create", { nest: n1, ...EVERY_HOUR }), "UNAUTHORIZED_ACTION", needsWrite("context_distill_schedules"));
        expectRefused(await distill(path, g, { nest: n1, url: ACME }), "UNAUTHORIZED_ACTION", needsWrite("context_distill"));
      }
    });
  });

  it("EX-40 an old unscoped read key on /mcp is offered the two reads, and reads the person's jobs", async () => {
    const key = await legacyReadKey(who.ed);
    const js = [await pastJob(who.ed, n1), await pastJob(who.ed, n2)];
    const tools = await listTools(SERVER, key);
    expect(tools.has("context_distill_jobs")).toBe(true);
    expectListView(tools.get("context_distill_schedules"));
    expect(tools.has("context_distill")).toBe(false);
    expect(expectOk(await jobs(SERVER, key)).jobs.map((x: any) => x.id)).toEqual(js.reverse());
  });

  it("EX-41 a headless key is offered none of the three tools, and a call gets the refusal of every tool that it does not have", async () => {
    const key = await headlessKey();
    await pastJob(who.ed, n1);
    for (const path of [nestAddress, SERVER]) {
      expect(await offered(path, key), path).toEqual([]);
      // context_comments exists on both addresses and is not for a headless key.
      const known = await call(path, key, "context_comments");
      expect(known.isError).toBe(true);
      for (const tool of TOOLS) {
        const r = await call(path, key, tool);
        expect(r, `${path} ${tool}`).toEqual({ ...known, text: known.text.replace("context_comments", tool) });
      }
    }
  });
});
