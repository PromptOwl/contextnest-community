/**
 * PO-1955, EX-1 to EX-24: starting a distill over MCP. The fixtures are in
 * harness.ts; the examples are in the PRD (Distill over MCP, v2.1).
 */
import { readFileSync } from "fs";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ACME, ALREADY_RUNNING, app, boot, call, connectGoogle, CONNECT_HINT, distill, documents, DRAFT_TEXT, expectOk, expectRefused, expectStarted, F1, fresh, holdSite,
  HTTPS_ONLY, jobRows, jobs, jsonRequest, MARK, nestMcp, noModelKey, ontology, pastFreeTier, PRIVATE_ADDRESS, PRIVATE_HOST, READ_ONLY_SERVER, register, schedules, SECRET, SERVER,
  settle, share, shutdown, SITE, spendRuns, who, world, writesNothing,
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

const BUNDLED = readFileSync(join(process.cwd(), "seeds", "distill-ontology.md"), "utf8").trim();
const NO_MODEL = "This server has no model key for the distill, so your own agent runs the distill.";
const HOURLY = /^You can run 3 distills an hour\./;

/** A finished job, read back over MCP. */
async function finished(key: string, id: string) {
  await settle();
  return expectOk(await jobs(nestAddress, key, { job_id: id })).job;
}

describe("context_distill on a nest's MCP address and on /mcp", () => {
  it("EX-1 a URL on the nest's address starts a server job in that nest, and the text names context_distill_jobs", async () => {
    const job = expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }));
    expect(job).toMatchObject({ nest_id: n1, url: ACME, source_kind: "site", status: "running", phase: "fetching" });
  });

  it("EX-2 the finished job lists 2 documents, both drafts in the nest under distilled/acme-test/", async () => {
    const id = expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME })).id;
    const job = await finished(who.ed.apiKey, id);
    expect(job, job.error).toMatchObject({ id, status: "done" });
    expect(job.nodes).toHaveLength(2);
    const docs = new Map((await documents(n1)).map((d) => [d.id, d]));
    for (const n of job.nodes) {
      expect(n.id).toMatch(/^(nodes\/)?distilled\/acme-test\/[^/]+$/);
      expect(docs.get(n.id)?.status, n.id).toBe("draft");
    }
  });

  it("EX-3 on /mcp the answer still says to poll context_onboarding, which reports the job (DP-14)", async () => {
    const r = await distill(SERVER, who.ed.apiKey, { nest: n1, url: ACME });
    expect(r.text).toMatch(/Distill started \(job [0-9a-f-]{36}\)\. Poll context_onboarding with job_id/);
    const id = /job ([0-9a-f-]{36})/.exec(r.text)![1]!;
    await settle();
    const seen = await call(SERVER, who.ed.apiKey, "context_onboarding", { job_id: id });
    expect(seen.text).toMatch(/Distill done: done, \d+\/\d+ steps, 2 documents written as drafts/);
    expect(seen.data.job).toMatchObject({ id, nest_id: n1, status: "done" });
  });

  it("EX-4 a GitHub source with a ref starts a job for that branch", async () => {
    const job = expectStarted(await distill(nestAddress, who.ed.apiKey, { source: { kind: "github", repo: "acme/widgets", ref: "v2" } }));
    expect(job).toMatchObject({ nest_id: n1, source_kind: "github", url: "https://github.com/acme/widgets/tree/v2" });
  });

  it("EX-5 a Google Drive source starts a job that carries the folder's name", async () => {
    await connectGoogle(who.ed);
    const job = expectStarted(await distill(nestAddress, who.ed.apiKey, { source: { kind: "gdrive", id: F1, name: "Specs" } }));
    expect(job).toMatchObject({ nest_id: n1, source_kind: "gdrive", url: "Google Drive: Specs" });
  });

  it("EX-6 an mcp source gives the agent prompt, writes nothing, and does not count against the 3 runs an hour", async () => {
    await writesNothing([n1, n2], async () => {
      const r = await distill(nestAddress, who.ed.apiKey, { source: { kind: "mcp", what: "the Notion page Roadmap" } });
      const d = expectOk(r);
      expect(d.mode).toBe("agent");
      expect(d.prompt).toContain("Read the Notion page Roadmap with your own tools");
      expect(d.prompt).toContain(BUNDLED);
      expect(d.prompt).toContain("context_create on this MCP address (publish: false)");
      // The nest has no copy of the ontology, so the prompt does not name one.
      expect(d.prompt).not.toContain("It is also in the nest as");
      expect(d.ontology_id).toMatch(/distill\/default-ontology$/);
      expect(r.text).toBe(`${d.reason}\n\n${d.prompt}`);
    });
    for (let i = 0; i < 3; i++) {
      expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }));
      await settle();
    }
    expectRefused(await distill(nestAddress, who.ed.apiKey, { url: ACME }), "VAULT_BUSY", HOURLY, "hourly_limit");
    expect(await jobRows()).toHaveLength(3);
  });

  it("EX-7 the agent prompt carries the approved ontology, never the draft on top of it, and nothing is written", async () => {
    const id = await ontology(n1, true);
    await writesNothing([n1], async () => {
      const d = expectOk(await distill(nestAddress, who.ed.apiKey, { source: { kind: "mcp", what: "Roadmap" } }));
      expect(d.mode).toBe("agent");
      expect(d.prompt).toContain(MARK);
      expect(d.prompt).not.toContain(DRAFT_TEXT);
      expect(d.prompt).toContain(`It is also in the nest as ${id}`);
      expect(d.ontology_id).toBe(id);
    });
    expect((await documents(n1)).find((x) => x.id === id)?.version).toBe(2);
  });

  it("EX-8 a description of 501 characters is refused, and nothing is written", async () => {
    await writesNothing([n1], async () =>
      expectRefused(await distill(SERVER, who.ed.apiKey, { nest: n1, source: { kind: "mcp", what: "x".repeat(501) } }), "VALIDATION_FAILED", "source.what is at most 500 characters."),
    );
  });

  it("EX-9 url and source together are refused", async () => {
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, who.ed.apiKey, { url: ACME, source: SITE }), "VALIDATION_FAILED", "Give url or source, not both."));
  });

  it("EX-10 neither url nor source is refused", async () => {
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, who.ed.apiKey, {}), "VALIDATION_FAILED", "Give url or source."));
  });

  it("EX-11 an http address is refused with no job", async () => {
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, who.ed.apiKey, { url: "http://acme.test/" }), "VALIDATION_FAILED", HTTPS_ONLY));
    expect(world.calls).toEqual([]);
  });

  it("EX-12 a private address is refused with no job", async () => {
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, who.ed.apiKey, { url: "https://10.0.0.1/" }), "VALIDATION_FAILED", PRIVATE_ADDRESS));
    expect(world.calls).toEqual([]);
  });

  it("EX-13 a public name that resolves to a private address: the job fails, and the address check refuses the connection", async () => {
    const { id } = expectStarted(await distill(nestAddress, who.ed.apiKey, { url: `https://${PRIVATE_HOST}/` }));
    expect(await finished(who.ed.apiKey, id)).toMatchObject({ status: "failed", error: PRIVATE_ADDRESS, nodes: [] });
    // The real check in net.ts refused the stubbed DNS answer (10.0.0.5) before a socket opened.
    expect(world.dnsAsked).toBe(1);
    expect(world.blocked).toEqual(["OutboundBlockedError"]);
  });

  it("EX-14 a redirect to a private http address: the job fails, and the second hop is never fetched", async () => {
    world.redirect = "http://169.254.169.254/";
    const { id } = expectStarted(await distill(nestAddress, who.ed.apiKey, { url: ACME }));
    expect(await finished(who.ed.apiKey, id)).toMatchObject({ status: "failed", error: HTTPS_ONLY });
    expect(world.calls.map((c) => c.url)).toEqual([ACME]);
  });

  it("EX-15 a private repository with no connection: the failed job names the Distill page", async () => {
    const { id } = expectStarted(await distill(nestAddress, who.o.apiKey, { source: SECRET }));
    await settle();
    const r = await jobs(nestAddress, who.o.apiKey, { job_id: id });
    expect(expectOk(r).job).toMatchObject({ id, status: "failed", error_code: "github_repo_not_found" });
    expect(r.text.endsWith(CONNECT_HINT), r.text).toBe(true);
  });

  it("EX-16 Google Drive with no connection is refused with the Distill page address, and no job", async () => {
    await connectGoogle(who.ed); // another person's connection does not help
    await writesNothing([n1], async () =>
      expectRefused(await distill(nestAddress, who.o.apiKey, { source: { kind: "gdrive", id: F1 } }), "VALIDATION_FAILED", `Connect Google Drive first, on the Distill page. ${CONNECT_HINT}`, "connection_missing"),
    );
    expect(world.calls).toEqual([]);
  });

  it("EX-17 with no model key the agent gets the prompt, and no document is created", async () => {
    noModelKey();
    await writesNothing([n1], async () => expect(expectOk(await distill(nestAddress, who.ed.apiKey, { url: ACME }))).toMatchObject({ mode: "agent", reason: NO_MODEL }));
  });

  it("EX-18 with no model key a Google Drive source is refused, and no job", async () => {
    noModelKey();
    await connectGoogle(who.ed);
    await writesNothing([n1], async () => expectRefused(await distill(nestAddress, who.ed.apiKey, { source: { kind: "gdrive", id: F1 } }), "VALIDATION_FAILED", null, "private_needs_server_model"));
  });

  it("EX-19 with the server distill off, the agent gets the prompt and the reason", async () => {
    process.env.DISTILL_ENABLED = "false";
    await writesNothing([n1], async () =>
      expect(expectOk(await distill(nestAddress, who.ed.apiKey, { url: ACME }))).toMatchObject({ mode: "agent", reason: "Server-side distill is off on this server, so your own agent runs the distill." }),
    );
  });

  it("EX-20 a second distill while one runs is refused with already_running and 30 seconds", async () => {
    const release = holdSite();
    try {
      expect((await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, who.ed.apiKey)).status).toBe(202);
      const r = await distill(nestAddress, who.ed.apiKey, { url: ACME });
      expectRefused(r, "VAULT_BUSY", ALREADY_RUNNING, "already_running");
      expect(r.data.retry_after).toBe(30);
      expect(await jobRows()).toHaveLength(1);
    } finally {
      release();
    }
  });

  it("EX-21 the 4th distill in an hour is refused with hourly_limit and the seconds to wait", async () => {
    await spendRuns(who.ed, n1, 3);
    const r = await distill(nestAddress, who.ed.apiKey, { url: ACME });
    expectRefused(r, "VAULT_BUSY", HOURLY, "hourly_limit");
    expect(r.data.retry_after).toBeGreaterThanOrEqual(1);
    expect(r.data.retry_after).toBeLessThanOrEqual(3600);
    expect(await jobRows()).toHaveLength(3);
  });

  it("EX-22 while three other people's jobs run, a start is refused with server_busy and 60 seconds", async () => {
    const others = [who.o, await register("busy1@s.test", "Busy One"), await register("busy2@s.test", "Busy Two")];
    for (const p of others.slice(1)) await share(n1, p, "write");
    const release = holdSite();
    try {
      for (const p of others) expect((await jsonRequest(app, "POST", "/distill/jobs", { nest_id: n1, source: SITE }, p.apiKey)).status).toBe(202);
      const r = await distill(nestAddress, who.ed.apiKey, { url: ACME });
      expectRefused(r, "VAULT_BUSY", "The server is busy with other distills. Try again in a minute.", "server_busy");
      expect(r.data.retry_after).toBe(60);
      expect(await jobRows()).toHaveLength(3);
    } finally {
      release();
    }
  });

  it("EX-23 on a read-only server a start on /mcp is a typed refusal in the neutral words, and no job", async () => {
    await pastFreeTier();
    await writesNothing([n1], async () => expectRefused(await distill(SERVER, who.ed.apiKey, { nest: n1, url: ACME }), "UNAUTHORIZED_ACTION", READ_ONLY_SERVER, "read_only"));
    // A source that the server never reads writes through the same gate.
    await writesNothing([n1], async () => expectRefused(await distill(SERVER, who.ed.apiKey, { nest: n1, source: { kind: "mcp", what: "Roadmap" } }), "UNAUTHORIZED_ACTION", READ_ONLY_SERVER, "read_only"));
  });

  it("EX-24 on a read-only server the nest's address answers 503, and both reads work on /mcp", async () => {
    await pastFreeTier();
    for (const r of [await jobs(nestAddress, who.ed.apiKey), await schedules(nestAddress, who.ed.apiKey, "list")]) {
      expect(r.status).toBe(503);
      expect(r.rpcError?.code).toBe(-32000);
    }
    expect(expectOk(await jobs(SERVER, who.ed.apiKey))).toEqual({ jobs: [] });
    expect(expectOk(await schedules(SERVER, who.ed.apiKey, "list"))).toEqual({ schedules: [] });
  });
});
