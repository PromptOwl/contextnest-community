/**
 * Service desk back end (Engineering Ops ticket "Service desk back end in
 * Community", EX-1..EX-9). Email to a nest's help address becomes a service
 * request that threads, gets replies and notes, and is driven by MCP.
 *
 * Public surfaces only: inbound mail through `POST /email/inbound/sns` as a
 * signed SNS notification wrapping a fake SES receipt (the 4.7 helpers; AWS is
 * never called), outbound mail captured from a stubbed nodemailer transport
 * (no real email), the REST routes and the MCP tools.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  clearEnv,
  clearR2Env,
  r2Env,
  installAwsFetchStub,
  uninstallAwsFetchStub,
  sendInbound,
  waitFor,
  mailsSince,
  header,
  messageIdOf,
  callTool,
  dbGet,
  type Mail,
} from "./email-nest-r2-helpers.js";
import { addBusinessMinutes, businessMinutesBetween, slaState } from "../src/email-nest/sla.js";
import { deskText, stripCitations } from "../src/email-nest/service-desk.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const DESK_DOMAIN = "desk.example.com";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; userId: string; email: string };
let agent: { apiKey: string; userId: string; email: string };
let reader: { apiKey: string; userId: string; email: string };

function deskEnv() {
  r2Env();
  process.env.SERVICE_DESK_ENABLED = "true";
  process.env.SERVICE_DESK_DOMAIN = DESK_DOMAIN;
}

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  deskEnv();
  installAwsFetchStub();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com" });
  owner = { ...(await registerUser(app, "priya@acme-services.com", "Priya Nair")), email: "priya@acme-services.com" } as any;
  agent = { ...(await registerUser(app, "sam@acme-services.com", "Sam Lee")), email: "sam@acme-services.com" } as any;
  reader = { ...(await registerUser(app, "rita@acme-services.com", "Rita Reader")), email: "rita@acme-services.com" } as any;
  await resetAuthRateLimit();
});

afterAll(async () => {
  uninstallAwsFetchStub();
  clearEnv();
  clearR2Env();
  delete process.env.SERVICE_DESK_ENABLED;
  delete process.env.SERVICE_DESK_DOMAIN;
  await env.cleanup();
});

beforeEach(() => deskEnv());

const tag = () => randomUUID().slice(0, 6);

/** A nest with the desk on, Sam as a writer and Rita as a reader. */
async function deskNest(settings: Record<string, unknown> = {}) {
  const made = await jsonRequest(app, "POST", "/nests", { name: `Client Services ${tag()}` }, owner.apiKey);
  expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
  const nestId = made.data.nest.id as string;
  for (const [u, permission] of [
    [agent, "write"],
    [reader, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const s = await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: true, ...settings }, owner.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBe(200);
  return { nestId, address: s.data.address as string, settings: s.data };
}

/** Wait for the inbound row's final service-desk verdict: "desk_request|", "desk_held|not_allowed", … */
async function deskOutcome(sesId: string): Promise<string> {
  const row = await waitFor(
    async () => {
      const r = await dbGet("SELECT verdict, reason FROM nest_email_log WHERE ses_message_id = ?", [sesId]).catch(() => null);
      return r && r.verdict !== "received" ? r : null;
    },
    10000,
    `a verdict on ${sesId}`,
  );
  return `${row.verdict}|${row.reason ?? ""}`;
}

async function email(address: string, o: { from?: string; subject?: string; text?: string; html?: string; inReplyTo?: string; references?: string; dmarc?: "PASS" | "FAIL"; attachment?: any } = {}) {
  const r = await sendInbound(app, {
    from: o.from ?? "Dana Diaz <dana@globex.com>",
    recipients: [address],
    subject: o.subject ?? "Export to CSV is broken",
    text: o.text,
    html: o.html,
    inReplyTo: o.inReplyTo,
    references: o.references,
    dmarc: o.dmarc ?? "PASS",
    attachment: o.attachment,
  });
  expect(r.status).toBe(200);
  return { ...r, outcome: await deskOutcome(r.sesId) };
}

const list = async (nestId: string, key: string, q = "status=any") => jsonRequest(app, "GET", `/nests/${nestId}/service-desk/requests?${q}`, undefined, key);
const get = async (nestId: string, ref: string, key = owner.apiKey) => jsonRequest(app, "GET", `/nests/${nestId}/service-desk/requests/${ref}`, undefined, key);
const sentTo = (since: number, to: string) => mailsSince(sendMail, since, to);
const fromOf = (m: Mail) => JSON.stringify(m.from);

// ─── SLA clock (pure) ────────────────────────────────────────────────────

describe("business-hours clock", () => {
  it("adds 4 business hours inside a day, and rolls over evenings and weekends", () => {
    // Monday 2026-12-07 10:00 Eastern = 15:00Z.
    const mon10 = Date.parse("2026-12-07T15:00:00Z");
    expect(new Date(addBusinessMinutes(mon10, 240)).toISOString()).toBe("2026-12-07T19:00:00.000Z");
    // Friday 16:00 Eastern + 4h → Monday 11:00 Eastern (2 h Friday, 2 h Monday).
    const fri16 = Date.parse("2026-12-11T21:00:00Z");
    expect(new Date(addBusinessMinutes(fri16, 240)).toISOString()).toBe("2026-12-14T16:00:00.000Z");
    // Saturday counts from Monday 9:00.
    const sat = Date.parse("2026-12-12T15:00:00Z");
    expect(new Date(addBusinessMinutes(sat, 60)).toISOString()).toBe("2026-12-14T15:00:00.000Z");
    expect(businessMinutesBetween(fri16, Date.parse("2026-12-14T16:00:00Z"))).toBe(240);
  });
  it("names the state: over, at risk under an hour, on time, paused", () => {
    const t = Date.parse("2026-12-07T15:00:00Z");
    expect(slaState("2026-12-07T14:00:00Z", false, t)).toBe("over");
    expect(slaState("2026-12-07T15:30:00Z", false, t)).toBe("at_risk");
    expect(slaState("2026-12-07T19:00:00Z", false, t)).toBe("on_time");
    expect(slaState("2026-12-07T19:00:00Z", true, t)).toBe("paused");
  });
});

describe("text handling (EX-9)", () => {
  it("sanitizes HTML to text, drops scripts and decoded tags, and caps the length", () => {
    const { text } = deskText(undefined, `<p>Hi</p><script>alert(1)</script><p>&lt;img src=x onerror=alert(2)&gt; ok</p>`);
    expect(text).not.toMatch(/<|script|onerror/i);
    expect(text).toMatch(/Hi/);
    expect(text).toMatch(/ok/);
    const long = deskText("x".repeat(30_000), undefined);
    expect(long.cut).toBe(true);
    expect(long.text.length).toBe(20_000);
  });
  it("takes citation numbers out of a sent email", () => {
    expect(stripCitations("Use the export menu [1] and pick CSV [2].")).toBe("Use the export menu and pick CSV.");
  });
});

// ─── EX-1 ───────────────────────────────────────────────────────────────

describe("EX-1 anyone emails the help address", () => {
  it("creates SR-1 on the Service requests board with requester, subject, body, status New and SLA due; acknowledges and logs it", async () => {
    const { nestId, address, settings } = await deskNest();
    expect(address).toMatch(new RegExp(`^help@[a-z0-9-]+\\.${DESK_DOMAIN.replace(/\./g, "\\.")}$`));
    expect(settings.senders).toBe("any");
    expect(settings.board_id).toBeTruthy();
    const boards = await jsonRequest(app, "GET", `/nests/${nestId}/boards`, undefined, owner.apiKey);
    expect(boards.data.boards.map((b: any) => b.name)).toContain("Service requests");

    const since = sendMail.mock.calls.length;
    const r = await email(address, { text: "When I export to CSV the file is empty.\n\nThanks, Dana" });
    expect(r.outcome).toBe("desk_request|");

    const l = await list(nestId, owner.apiKey);
    expect(l.status).toBe(200);
    expect(l.data.requests).toHaveLength(1);
    const sr = l.data.requests[0];
    expect(sr).toMatchObject({ id: "SR-1", node_id: "nodes/requests/sr-1", subject: "Export to CSV is broken", status: "new" });
    expect(sr.requester).toMatchObject({ email: "dana@globex.com", name: "Dana Diaz", company: "globex.com" });
    expect(sr.sla.kind).toBe("first");
    expect(Date.parse(sr.sla.due_at)).toBeGreaterThan(Date.now());

    const node = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/requests/sr-1")}`, undefined, owner.apiKey);
    expect(node.status).toBe(200);
    const n = node.data.node ?? node.data;
    expect(n.type).toBe("task");
    expect(n.tags).toEqual(expect.arrayContaining(["#service-request", "#sr:new"]));
    expect(JSON.stringify(n)).toMatch(/the file is empty/);

    const ack = await waitFor(() => sentTo(since, "dana@globex.com")[0], 8000, "the acknowledgement");
    expect(ack.subject).toBe("[SR-1] Re: Export to CSV is broken");
    expect(ack.text).toMatch(/SR-1/);
    expect(fromOf(ack)).toContain(address);
    expect(String(ack.replyTo)).toContain(address);
    const logged = await dbGet("SELECT verdict FROM nest_email_log WHERE kind = 'sd_ack' AND nest_id = ?", [nestId]);
    expect(logged?.verdict).toBe("sent");
    const got = await get(nestId, "SR-1");
    expect(got.data.thread.map((m: any) => m.kind)).toEqual(["in", "ack"]);
  });

  it("sends no acknowledgement when auto-acknowledge is off", async () => {
    const { address } = await deskNest({ auto_ack: false });
    const since = sendMail.mock.calls.length;
    expect((await email(address, { from: "lee@initech.com", text: "Hello" })).outcome).toBe("desk_request|");
    expect(sentTo(since, "lee@initech.com")).toHaveLength(0);
  });

  it("ignores mail to a help address whose nest has the desk off", async () => {
    const { nestId, address } = await deskNest();
    await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: false }, owner.apiKey);
    expect((await email(address, { text: "Anyone?" })).outcome).toBe("desk_unavailable|");
  });
});

// ─── EX-2 ───────────────────────────────────────────────────────────────

describe("EX-2 the customer replies", () => {
  it("threads by In-Reply-To/References onto the same request", async () => {
    const { nestId, address } = await deskNest();
    const since = sendMail.mock.calls.length;
    await email(address, { text: "First message" });
    const ack = await waitFor(() => sentTo(since, "dana@globex.com")[0], 8000, "ack");
    const r = await email(address, { subject: "Re: [SR-1] Re: Export to CSV is broken", text: "Here is more detail.", inReplyTo: messageIdOf(ack), references: messageIdOf(ack) });
    expect(r.outcome).toBe("desk_threaded|");
    const l = await list(nestId, owner.apiKey);
    expect(l.data.requests).toHaveLength(1);
    const got = await get(nestId, "SR-1");
    expect(got.data.thread.filter((m: any) => m.kind === "in").map((m: any) => m.body)).toEqual(["First message", "Here is more detail."]);
  });

  it("threads by [SR-n] in the subject from the requester, and reopens a Resolved request with its SLA restarted", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    const resolved = await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/requests/SR-1`, { status: "resolved" }, agent.apiKey);
    expect(resolved.status, JSON.stringify(resolved.data)).toBe(200);
    expect(resolved.data.status).toBe("resolved");
    expect(resolved.data.sla.due_at).toBeNull();
    const r = await email(address, { subject: "Still broken [SR-1]", text: "It happened again." });
    expect(r.outcome).toBe("desk_threaded|");
    const got = await get(nestId, "SR-1");
    expect(got.data.status).not.toBe("resolved");
    expect(Date.parse(got.data.sla.due_at)).toBeGreaterThan(Date.now());
  });

  it("does not thread [SR-n] from a stranger: it becomes its own request", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Mine" });
    const r = await email(address, { from: "eve@evil.example", subject: "Re: [SR-1]", text: "Injected" });
    expect(r.outcome).toBe("desk_request|");
    expect((await get(nestId, "SR-1")).data.thread.some((m: any) => m.body === "Injected")).toBe(false);
  });

  it("takes a redelivered message once", async () => {
    const { nestId, address } = await deskNest();
    const id = `<${randomUUID()}@globex.com>`;
    await sendInbound(app, { from: "dana@globex.com", recipients: [address], subject: "Once", text: "One", messageId: id });
    await waitFor(async () => (await list(nestId, owner.apiKey)).data.requests.length === 1, 8000, "first");
    const again = await sendInbound(app, { from: "dana@globex.com", recipients: [address], subject: "Once", text: "One", messageId: id });
    expect(await deskOutcome(again.sesId)).toBe("duplicate|");
    expect((await list(nestId, owner.apiKey)).data.requests).toHaveLength(1);
  });
});

// ─── EX-3 ───────────────────────────────────────────────────────────────

describe("EX-3 a domain allowlist is on", () => {
  it("holds mail from an unknown sender; accept turns it into a request; drop removes it", async () => {
    const { nestId, address } = await deskNest({ senders: "domains", domains: ["globex.com"] });
    expect((await email(address, { from: "dana@globex.com", text: "Allowed" })).outcome).toBe("desk_request|");
    const since = sendMail.mock.calls.length;
    expect((await email(address, { from: "max@unknown.io", subject: "Pricing?", text: "Hi" })).outcome).toBe("desk_held|not_allowed");
    expect((await email(address, { from: "zed@unknown.io", subject: "Spam-ish", text: "Hey" })).outcome).toBe("desk_held|not_allowed");
    expect(sentTo(since, "max@unknown.io")).toHaveLength(0);
    expect((await list(nestId, owner.apiKey)).data.requests).toHaveLength(1);

    const held = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_held_list", {}, agent.apiKey);
    expect(held.isError, held.text).toBe(false);
    expect(held.data.held.map((h: any) => h.from).sort()).toEqual(["max@unknown.io", "zed@unknown.io"]);
    const max = held.data.held.find((h: any) => h.from === "max@unknown.io");
    expect(max.reason).toBe("not_allowed");

    const acc = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_held_accept", { id: max.id }, agent.apiKey);
    expect(acc.isError, acc.text).toBe(false);
    expect(acc.data.request).toMatchObject({ id: "SR-2", subject: "Pricing?", status: "new" });
    await waitFor(() => sentTo(since, "max@unknown.io")[0], 8000, "ack on accept");
    const zed = held.data.held.find((h: any) => h.from === "zed@unknown.io");
    const drop = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_held_drop", { id: zed.id }, agent.apiKey);
    expect(drop.isError, drop.text).toBe(false);
    const after = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_held_list", {}, agent.apiKey);
    expect(after.data.held).toHaveLength(0);
    // Accepting again is refused, not a second request.
    expect((await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_held_accept", { id: max.id }, agent.apiKey)).isError).toBe(true);
    expect((await list(nestId, owner.apiKey)).data.requests).toHaveLength(2);
  });

  it("lets subdomains of a listed domain through", async () => {
    const { address } = await deskNest({ senders: "domains", domains: ["globex.com"] });
    expect((await email(address, { from: "ops@eu.globex.com", text: "Hello" })).outcome).toBe("desk_request|");
  });
});

// ─── EX-4 ───────────────────────────────────────────────────────────────

describe("EX-4 a team member replies", () => {
  it("emails the requester from the nest address with [SR-n], logs it on the request, and meets the first-reply SLA", async () => {
    const { nestId, address } = await deskNest();
    const first = await email(address, { text: "Need help" });
    const since = sendMail.mock.calls.length;
    const r = await callTool(
      app,
      `/nests/${nestId}/mcp`,
      "context_service_desk_reply",
      { request: "SR-1", text: "Open Settings, then Export [1], and pick CSV [2].", sources: ["nodes/export-guide"], drafted_by_hootie: true, then_status: "waiting" },
      agent.apiKey,
    );
    expect(r.isError, r.text).toBe(false);
    const sent = await waitFor(() => sentTo(since, "dana@globex.com")[0], 8000, "the reply");
    expect(sent.subject).toBe("[SR-1] Re: Export to CSV is broken");
    expect(fromOf(sent)).toContain(address);
    expect(sent.text).toBe("Open Settings, then Export, and pick CSV.");
    expect(header(sent, "In-Reply-To")).toBe(first.messageId);
    const got = (await get(nestId, "SR-1")).data;
    const reply = got.thread.find((m: any) => m.kind === "reply");
    expect(reply).toMatchObject({ author: "sam@acme-services.com" });
    expect(reply.meta).toMatchObject({ sources: ["nodes/export-guide"], drafted_by_hootie: true });
    expect(got.status).toBe("waiting");
    expect(got.sla.state).toBe("paused");
    const row = await dbGet("SELECT first_reply_at FROM service_requests WHERE nest_id = ? AND number = 1", [nestId]);
    expect(row.first_reply_at).toBeTruthy();
    expect(Number((await dbGet("SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'sd_reply' AND nest_id = ?", [nestId])).n)).toBe(1);
  });

  it("a reply over REST moves a New request to In progress and assigns the replier", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Help" });
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/reply`, { text: "On it." }, agent.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ status: "in_progress", assignee: "sam@acme-services.com", email: "sent" });
  });
});

// ─── EX-5 ───────────────────────────────────────────────────────────────

describe("EX-5 an internal note", () => {
  it("is stored on the request and never emailed", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Help" });
    const since = sendMail.mock.calls.length;
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_note", { request: "SR-1", text: "Customer is on the old plan." }, agent.apiKey);
    expect(r.isError, r.text).toBe(false);
    await new Promise((res) => setTimeout(res, 300));
    expect(sendMail.mock.calls.length).toBe(since);
    const got = (await get(nestId, "SR-1")).data;
    expect(got.thread.find((m: any) => m.kind === "note")).toMatchObject({ body: "Customer is on the old plan.", author: "sam@acme-services.com" });
  });
});

// ─── EX-6 ───────────────────────────────────────────────────────────────

describe("EX-6 a reader", () => {
  it("can list and read but is refused reply, set and note (403 / tool error)", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Help" });
    expect((await list(nestId, reader.apiKey)).status).toBe(200);
    const since = sendMail.mock.calls.length;
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/reply`, { text: "x" }, reader.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/requests/SR-1`, { status: "resolved" }, reader.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/notes`, { text: "x" }, reader.apiKey)).status).toBe(403);
    for (const [name, args] of [
      ["context_service_desk_reply", { request: "SR-1", text: "x" }],
      ["context_service_desk_set", { request: "SR-1", status: "resolved" }],
      ["context_service_desk_note", { request: "SR-1", text: "x" }],
    ] as const) {
      const r = await callTool(app, `/nests/${nestId}/mcp`, name, args, reader.apiKey);
      expect(r.isError, `${name}: ${r.text}`).toBe(true);
    }
    expect(sentTo(since, "dana@globex.com")).toHaveLength(0);
    expect((await get(nestId, "SR-1")).data.status).toBe("new");
    // Settings: only the owner or an admin changes them.
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { auto_ack: false }, agent.apiKey)).status).toBe(403);
  });

  it("someone outside the nest sees nothing", async () => {
    const { nestId } = await deskNest();
    const stranger = await registerUser(app, `x-${tag()}@else.com`, "X");
    expect((await list(nestId, stranger.apiKey)).status).toBeGreaterThanOrEqual(403);
  });
});

// ─── EX-7 ───────────────────────────────────────────────────────────────

describe("EX-7 an agent over MCP has parity with the app", () => {
  it("lists, gets, sets status/assignee/priority and reads/changes settings; every tool is in API.md", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "One" });
    await email(address, { from: "lee@initech.com", subject: "Two", text: "Two" });
    const tools = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_list", {}, agent.apiKey);
    expect(tools.isError, tools.text).toBe(false);
    expect(tools.data.requests.map((r: any) => r.id).sort()).toEqual(["SR-1", "SR-2"]);

    const set = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_set", { request: "SR-2", status: "in_progress", priority: "high" }, agent.apiKey);
    expect(set.isError, set.text).toBe(false);
    expect(set.data).toMatchObject({ status: "in_progress", priority: "high", assignee: "sam@acme-services.com" });
    const mine = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_list", { scope: "mine" }, agent.apiKey);
    expect(mine.data.requests.map((r: any) => r.id)).toEqual(["SR-2"]);
    const un = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_set", { request: "SR-2", assignee: null }, agent.apiKey);
    expect(un.data.assignee).toBeNull();

    const waiting = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_set", { request: "SR-1", status: "waiting" }, agent.apiKey);
    expect(waiting.data.sla.state).toBe("paused");
    expect(waiting.data.sla.paused_minutes).toBeGreaterThan(0);
    const back = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_set", { request: "SR-1", status: "in_progress" }, agent.apiKey);
    expect(back.data.sla.state).not.toBe("paused");
    expect(back.data.sla.due_at).toBeTruthy();

    const g = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_get", { request: "1" }, agent.apiKey);
    expect(g.data.thread.some((m: any) => m.kind === "event")).toBe(true);

    const s = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_settings", {}, reader.apiKey);
    expect(s.isError, s.text).toBe(false);
    expect(s.data.address).toBe(address);
    const denied = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_settings", { auto_ack: false }, agent.apiKey);
    expect(denied.isError).toBe(true);
    const ok = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_settings", { senders: "domains", domains: ["globex.com"] }, owner.apiKey);
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.data).toMatchObject({ senders: "domains", domains: ["globex.com"] });
    expect((await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_settings", { domains: ["not a domain"] }, owner.apiKey)).isError).toBe(true);

    const { readFileSync } = await import("node:fs");
    const api = readFileSync(new URL("../API.md", import.meta.url), "utf8");
    const { SERVICE_DESK_TOOL_DEFINITIONS } = await import("../src/mcp/service-desk-tools.js");
    for (const t of SERVICE_DESK_TOOL_DEFINITIONS) expect(api, `${t.name} in API.md`).toContain(t.name);
  });
});

// ─── EX-8 ───────────────────────────────────────────────────────────────

describe("EX-8 email-text storage is off", () => {
  it("stores only sender, subject and dates; Hootie's suggestion says it has no text to read", async () => {
    const { nestId, address } = await deskNest({ store_text: false });
    await email(address, { text: "SECRET_BODY_TEXT do not keep" });
    const got = (await get(nestId, "SR-1")).data;
    expect(got.text_stored).toBe(false);
    expect(got.subject).toBe("Export to CSV is broken");
    expect(got.requester.email).toBe("dana@globex.com");
    expect(got.thread.find((m: any) => m.kind === "in").body).toBeNull();
    expect(got.suggest_note).toMatch(/no text to read/);
    const node = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/requests/sr-1")}`, undefined, owner.apiKey);
    expect(JSON.stringify(node.data)).not.toContain("SECRET_BODY_TEXT");
    const stored = await dbGet("SELECT COUNT(*) AS n FROM service_request_messages WHERE nest_id = ? AND body LIKE '%SECRET_BODY_TEXT%'", [nestId]);
    expect(Number(stored.n)).toBe(0);
  });
});

// ─── EX-9 ───────────────────────────────────────────────────────────────

describe("EX-9 a large or malicious email", () => {
  it("sanitizes HTML to text in the request", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { html: `<html><head><style>p{}</style></head><body><p>Hello <b>team</b></p><script>steal()</script><img src=x onerror="steal()"></body></html>` });
    const got = (await get(nestId, "SR-1")).data;
    const body = got.thread.find((m: any) => m.kind === "in").body;
    expect(body).toMatch(/Hello team/);
    expect(body).not.toMatch(/script|steal|onerror|<[a-z]/i);
  });

  it("a spoofed From that fails DMARC goes to held, not to a request", async () => {
    const { nestId, address } = await deskNest();
    const since = sendMail.mock.calls.length;
    expect((await email(address, { from: "ceo@globex.com", text: "Wire money", dmarc: "FAIL" })).outcome).toBe("desk_held|unauthenticated");
    expect((await list(nestId, owner.apiKey)).data.requests).toHaveLength(0);
    expect(sentTo(since, "ceo@globex.com")).toHaveLength(0);
    const held = await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/held`, undefined, owner.apiKey);
    expect(held.data.held[0]).toMatchObject({ from: "ceo@globex.com", reason: "unauthenticated" });
  });

  it("lists an attachment the nest doesn't keep with a note, and never stores a script", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "See file", attachment: { filename: "run.js", contentType: "application/javascript", content: Buffer.from("alert(1)") } });
    const got = (await get(nestId, "SR-1")).data;
    const atts = got.thread.find((m: any) => m.kind === "in").meta.attachments;
    expect(atts).toEqual([expect.objectContaining({ filename: "run.js", outcome: "listed" })]);
  });

  it("drops mail from the desk's own domain as a loop", async () => {
    const { address } = await deskNest();
    expect((await email(address, { from: `help@other.${DESK_DOMAIN}`, text: "loop" })).outcome).toBe("loop|");
  });
});

describe("server switch", () => {
  it("without SERVICE_DESK_ENABLED the routes and tools don't exist", async () => {
    const { nestId } = await deskNest();
    process.env.SERVICE_DESK_ENABLED = "false";
    expect((await list(nestId, owner.apiKey)).status).toBe(404);
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_list", {}, owner.apiKey);
    expect(r.isError).toBe(true);
  });
});
