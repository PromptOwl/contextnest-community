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
import JSZip from "jszip";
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
/** The server admin (the licence owner), never added to a nest here. */
let ops: { apiKey: string };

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
  ops = (await registerUser(app, "ops@example.com", "Ops Admin")) as any;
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

// ─── Review round 1 ─────────────────────────────────────────────────────

const nodeBody = async (nestId: string, n = 1) => {
  const r = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent(`nodes/requests/sr-${n}`)}`, undefined, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  const node = r.data.node ?? r.data;
  return String(node.content ?? node.body ?? "");
};
/** The body with every fenced block taken out: what renders as markdown. */
function outsideFences(md: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of md.split("\n")) {
    const m = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
      continue;
    }
    if (m) {
      fence = m[1];
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

describe("review R1-H1: requests never reach readers outside the nest", () => {
  it("refuses to turn the desk on in a public or org nest", async () => {
    for (const visibility of ["public", "org"]) {
      const made = await jsonRequest(app, "POST", "/nests", { name: `Open ${tag()}` }, owner.apiKey);
      const nestId = made.data.nest.id;
      const v = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility, acknowledge_public: true }, owner.apiKey);
      expect(v.status, JSON.stringify(v.data)).toBe(200);
      const s = await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: true }, owner.apiKey);
      expect(s.status, `${visibility}: ${JSON.stringify(s.data)}`).toBe(409);
      expect(s.data.error).toMatch(/private/);
      const m = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_settings", { enabled: true }, owner.apiKey);
      expect(m.isError).toBe(true);
    }
  });

  it("refuses to make a desk nest public, org-wide or headless while the desk is on", async () => {
    const { nestId } = await deskNest();
    for (const visibility of ["public", "org"]) {
      const v = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility, acknowledge_public: true }, owner.apiKey);
      expect(v.status, JSON.stringify(v.data)).toBe(409);
      expect(v.data.error).toMatch(/service desk/i);
    }
    expect((await dbGet("SELECT visibility FROM nests WHERE id = ?", [nestId])).visibility).toBe("private");
    const { setNestHeadless } = await import("../src/auth/headless.js");
    const h = await setNestHeadless(nestId, true);
    expect(h.ok).toBe(false);
    // Turned off, the nest can be opened again.
    await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: false }, owner.apiKey);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "org", acknowledge_public: true }, owner.apiKey)).status).toBe(200);
  });

  it("keeps request documents to people added to the nest, even after the desk is off and the nest opened", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Private details" });
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Handbook", content: "open to all", type: "document" }, owner.apiKey);
    await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: false }, owner.apiKey);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey)).status).toBe(200);
    await resetAuthRateLimit();
    const outsider = { ...(await registerUser(app, `out-${tag()}@else.example`, "Out Sider")) } as any;
    const id = encodeURIComponent("nodes/requests/sr-1");
    const denied = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, outsider.apiKey);
    expect([403, 404]).toContain(denied.status);
    expect(JSON.stringify(denied.data)).not.toContain("Private details");
    const listed = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, outsider.apiKey);
    expect(JSON.stringify(listed.data)).not.toContain("nodes/requests/sr-1");
    const got = await callTool(app, `/nests/${nestId}/mcp`, "context_get", { id: "nodes/requests/sr-1" }, outsider.apiKey);
    expect(got.text).not.toContain("Private details");
    // A member still reads it.
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, reader.apiKey)).status).toBe(200);
  });

  it("refuses a public link to a request", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Private details" });
    const p = await jsonRequest(app, "POST", `/nests/${nestId}/publications`, { node_id: "nodes/requests/sr-1", access_mode: "public" }, owner.apiKey);
    expect(p.status, JSON.stringify(p.data)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(p.data)).toMatch(/service request/i);
  });
});

describe("review R1-M2: a stranger can't thread onto someone else's request", () => {
  it("a reply-header match from another sender becomes its own request", async () => {
    const { nestId, address } = await deskNest();
    const since = sendMail.mock.calls.length;
    await email(address, { text: "Mine" });
    const ack = await waitFor(() => sentTo(since, "dana@globex.com")[0], 8000, "ack");
    const r = await email(address, { from: "eve@evil.example", subject: "Re: Export", text: "Injected", inReplyTo: messageIdOf(ack), references: messageIdOf(ack) });
    expect(r.outcome).toBe("desk_request|");
    expect((await get(nestId, "SR-1")).data.thread.some((m: any) => m.body === "Injected")).toBe(false);
    expect((await get(nestId, "SR-2")).data.requester.email).toBe("eve@evil.example");
  });
});

describe("review R1-M3: customer text never renders as markdown", () => {
  it("fences the text and escapes name and subject: no image pixel, no javascript: link, no wikilink", async () => {
    const { nestId, address } = await deskNest();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Secret Doc", content: "secret" }, owner.apiKey);
    const text = [
      "Look ![p](https://evil.example/p.gif)",
      "[click](javascript:alert(1))",
      "[[Secret Doc]]",
      "```",
      "![q](https://evil.example/q.gif) [[Secret Doc]]",
      "```",
      "# Heading",
    ].join("\n");
    await email(address, { from: "Eve [[Secret Doc]] ![x](https://evil.example/x.gif) <eve@globex.com>", subject: "[[Secret Doc]] [go](javascript:alert(1))", text });
    const body = await nodeBody(nestId);
    expect(body).toContain("https://evil.example/q.gif");
    const live = outsideFences(body);
    expect(live).not.toMatch(/(^|[^\\])!\[/);
    expect(live).not.toMatch(/(^|[^\\])\]\(/);
    expect(live).not.toMatch(/(^|[^\\])\[\[/);
    expect(live).not.toMatch(/^# Heading/m);
    const edges = await dbGet("SELECT COUNT(*) AS n FROM edges WHERE nest_id = ? AND from_node = ?", [nestId, "nodes/requests/sr-1"]);
    expect(Number(edges.n)).toBe(0);
  });
});

describe("review R1-M4: held mail is rate limited, capped and deduplicated", () => {
  it("counts held mail in the sender's hourly limit", async () => {
    const { nestId, address } = await deskNest({ senders: "domains", domains: ["globex.com"] });
    for (let i = 0; i < 20; i++) expect((await email(address, { from: "max@unknown.io", subject: `n${i}`, text: "x" })).outcome).toBe("desk_held|not_allowed");
    expect((await email(address, { from: "max@unknown.io", subject: "n20", text: "x" })).outcome).toBe("desk_loop|sender_rate");
    expect(Number((await dbGet("SELECT COUNT(*) AS n FROM service_desk_held WHERE nest_id = ?", [nestId])).n)).toBe(20);
  });

  it("keeps at most 500 open held emails per nest", async () => {
    const { nestId, address } = await deskNest({ senders: "domains", domains: ["globex.com"] });
    const { getDb } = await import("../src/db/client.js");
    const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
    for (let i = 0; i < 500; i++) {
      await getDb().run("INSERT INTO service_desk_held (id, nest_id, from_email, subject, reason, status, message_id, received_at) VALUES (?, ?, ?, 's', 'not_allowed', 'held', ?, ?)", [
        randomUUID(),
        nestId,
        `p${i}@unknown.io`,
        `<f${i}@unknown.io>`,
        at,
      ]);
    }
    expect((await email(address, { from: "new@unknown.io", text: "x" })).outcome).toBe("desk_loop|held_full");
  });

  it("holds one message once", async () => {
    const { nestId, address } = await deskNest({ senders: "domains", domains: ["globex.com"] });
    const id = `<${randomUUID()}@unknown.io>`;
    const a = await sendInbound(app, { from: "max@unknown.io", recipients: [address], subject: "Once", text: "x", messageId: id });
    expect(await deskOutcome(a.sesId)).toBe("desk_held|not_allowed");
    const b = await sendInbound(app, { from: "max@unknown.io", recipients: [address], subject: "Once", text: "x", messageId: id });
    expect(await deskOutcome(b.sesId)).toBe("duplicate|");
    expect(Number((await dbGet("SELECT COUNT(*) AS n FROM service_desk_held WHERE nest_id = ?", [nestId])).n)).toBe(1);
  });
});

describe("review R1 low findings", () => {
  it("L5 accepting held mail from an address that isn't plain makes the request without an acknowledgement", async () => {
    const { nestId } = await deskNest();
    const id = randomUUID();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("INSERT INTO service_desk_held (id, nest_id, from_email, subject, reason, status, message_id, received_at) VALUES (?, ?, ?, 'Hi', 'unauthenticated', 'held', ?, ?)", [
      id,
      nestId,
      "a@b@evil.example",
      `<${id}@x>`,
      new Date().toISOString(),
    ]);
    const since = sendMail.mock.calls.length;
    const acc = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_held_accept", { id }, agent.apiKey);
    expect(acc.isError, acc.text).toBe(false);
    await new Promise((res) => setTimeout(res, 300));
    expect(sendMail.mock.calls.length).toBe(since);
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/reply`, { text: "Hi" }, agent.apiKey);
    expect(r.status).toBe(400);
    expect(sendMail.mock.calls.length).toBe(since);
  });

  it("L6 a reply never carries an oversized In-Reply-To", async () => {
    const { nestId, address } = await deskNest();
    const huge = `<${"a".repeat(1500)}@globex.com>`;
    await sendInbound(app, { from: "dana@globex.com", recipients: [address], subject: "Long id", text: "x", messageId: huge, references: `<${"b".repeat(1500)}@x>` });
    await waitFor(async () => (await list(nestId, owner.apiKey)).data.requests.length === 1, 8000, "request");
    const since = sendMail.mock.calls.length;
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/reply`, { text: "Hi" }, agent.apiKey)).status).toBe(200);
    const sent = await waitFor(() => sentTo(since, "dana@globex.com")[0], 8000, "reply");
    expect(String(header(sent, "In-Reply-To") ?? "").length).toBeLessThan(300);
    expect(String(header(sent, "References") ?? "").length).toBeLessThan(998);
  });

  it("L7 deleting a request's node deletes its thread", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "x" });
    const d = await jsonRequest(app, "DELETE", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/requests/sr-1")}`, undefined, owner.apiKey);
    expect(d.status, JSON.stringify(d.data)).toBeLessThan(300);
    expect(Number((await dbGet("SELECT COUNT(*) AS n FROM service_request_messages WHERE nest_id = ?", [nestId])).n)).toBe(0);
    expect((await get(nestId, "SR-1")).status).toBe(404);
  });

  it("L8 a request whose row can't be saved leaves no node behind", async () => {
    const { nestId, address } = await deskNest();
    const { getDb } = await import("../src/db/client.js");
    const t = new Date().toISOString();
    await getDb().run("INSERT INTO service_requests (nest_id, number, node_id, requester_email, subject, created_at, updated_at) VALUES (?, 1, 'nodes/other', 'x@y.z', 's', ?, ?)", [nestId, t, t]);
    const r = await email(address, { text: "x" });
    expect(r.outcome).toBe("desk_held|failed");
    const n = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/requests/sr-1")}`, undefined, owner.apiKey);
    expect(n.status).toBe(404);
  });

  it("L9 priority must be one of the nest's levels and the assignee on the roster", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "x" });
    const p = await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/requests/SR-1`, { priority: "bogus" }, agent.apiKey);
    expect(p.status).toBe(400);
    expect(p.data.error).toMatch(/urgent/);
    const a = await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/requests/SR-1`, { assignee: "nobody@else.com" }, agent.apiKey);
    expect(a.status).toBe(400);
    expect(a.data.error).toMatch(/nest/);
  });

  it("refuses an attachment of 25 MB or more with a note", async () => {
    const { nestId, address } = await deskNest();
    const { intakeDeskMail } = await import("../src/email-nest/service-desk.js");
    const r = await intakeDeskMail(
      nestId,
      address,
      {
        from: "dana@globex.com",
        fromName: null,
        subject: "Big file",
        text: "Attached",
        cut: false,
        messageId: `<${randomUUID()}@globex.com>`,
        refs: [],
        attachments: [{ filename: "dump.zip", mimeType: "application/zip", content: new ArrayBuffer(25 * 1024 * 1024) }],
      },
      true,
    );
    expect(r.verdict).toBe("request");
    const att = (await get(nestId, "SR-1")).data.thread.find((m: any) => m.kind === "in").meta.attachments[0];
    expect(att).toMatchObject({ filename: "dump.zip", outcome: "refused" });
    expect(att.note).toMatch(/25 MB/);
  });
});

// ─── Review round 3 (lows) ──────────────────────────────────────────────

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

describe("review R3: lows", () => {
  it("R3-1 a [[wikilink]] inside fenced code makes no graph link, fences of any length", async () => {
    const { extractWikiTargets } = await import("../src/nodes/graph-service.js");
    expect(extractWikiTargets("```text\n[[A]]\n```\n[[B]]")).toEqual(["B"]);
    expect(extractWikiTargets("````text\n```\n[[C]]\n```\n[[D]]\n````\nafter [[E]]")).toEqual(["E"]);
    expect(extractWikiTargets("~~~\n[[F]]\n~~~\n[[G]]")).toEqual(["G"]);
    expect(extractWikiTargets("```\n[[H]] never closed")).toEqual([]);
  });

  it("R3-1 a request's customer [[wikilink]] is not an edge in the nest graph", async () => {
    const { nestId, address } = await deskNest();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Secret Doc", content: "secret" }, owner.apiKey);
    await email(address, { text: "see [[Secret Doc]]" });
    const g = await jsonRequest(app, "GET", `/nests/${nestId}/graph`, undefined, owner.apiKey);
    expect(g.status, JSON.stringify(g.data)).toBe(200);
    const edges = (g.data.edges ?? g.data.links ?? []) as Array<{ source: string; target: string }>;
    expect(edges.some((e) => String(e.source).includes("nodes/requests/sr-1") || String(e.target).includes("nodes/requests/sr-1"))).toBe(false);
  });

  it("R3-2 a request's image is served only to people added to the nest, even after the nest is opened", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Screenshot", attachment: { filename: "shot.png", contentType: "image/png", content: PNG_1PX } });
    const att = (await get(nestId, "SR-1")).data.thread.find((m: any) => m.kind === "in").meta.attachments[0];
    expect(att.outcome).toBe("kept");
    const url = String(att.url);
    const fetchAsset = async (key: string) => (await app.request(url, { headers: { Authorization: `Bearer ${key}` } })).status;
    expect(await fetchAsset(reader.apiKey)).toBe(200);
    await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: false }, owner.apiKey);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey)).status).toBe(200);
    await resetAuthRateLimit();
    const outsider = (await registerUser(app, `out-${tag()}@else.example`, "Out Sider")) as any;
    expect([403, 404]).toContain(await fetchAsset(outsider.apiKey));
    expect(await fetchAsset(reader.apiKey)).toBe(200);
  });

  it("R3-4 set goes through the node's own checks: an unknown priority or an assignee off the roster is refused and nothing changes", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "x" });
    const before = (await get(nestId, "SR-1")).data;
    const p = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_set", { request: "SR-1", priority: "bogus" }, agent.apiKey);
    expect(p.isError).toBe(true);
    const a = await callTool(app, `/nests/${nestId}/mcp`, "context_service_desk_set", { request: "SR-1", assignee: "nobody@else.com" }, agent.apiKey);
    expect(a.isError).toBe(true);
    const after = (await get(nestId, "SR-1")).data;
    expect(after.priority ?? null).toBe(before.priority ?? null);
    expect(after.assignee ?? null).toBe(before.assignee ?? null);
    expect(after.thread.filter((m: any) => m.kind === "event").length).toBe(before.thread.filter((m: any) => m.kind === "event").length);
    // A real level and a member are taken.
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/requests/SR-1`, { priority: "high", assignee: reader.email }, agent.apiKey)).status).toBe(200);
  });
});

// ─── PR #847 app review: the server-level /mcp and paging ──────────────

const DESK_TOOL_NAMES = [
  "context_service_desk_list",
  "context_service_desk_get",
  "context_service_desk_set",
  "context_service_desk_reply",
  "context_service_desk_note",
  "context_service_desk_held_list",
  "context_service_desk_held_accept",
  "context_service_desk_held_drop",
  "context_service_desk_settings",
];

async function serverTools(key: string): Promise<any[]> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  const body = line ? JSON.parse(line.slice(6)) : JSON.parse(text);
  return body?.result?.tools ?? [];
}

describe("PR847: the desk tools on the server-level /mcp", () => {
  it("lists all nine with a required nest argument; a read-only key sees the reads and settings", async () => {
    const tools = await serverTools(agent.apiKey);
    for (const name of DESK_TOOL_NAMES) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeTruthy();
      expect(t.inputSchema.required, name).toContain("nest");
    }
    const { mintKey } = await import("./email-nest-r1-helpers.js");
    const { nestId } = await deskNest();
    const ro = await mintKey(app, reader.apiKey, { capability: "read", nest_id: nestId });
    const roNames = (await serverTools(ro)).map((t) => t.name).filter((n: string) => n.startsWith("context_service_desk_"));
    expect(roNames.sort()).toEqual(["context_service_desk_get", "context_service_desk_held_list", "context_service_desk_list", "context_service_desk_settings"]);
  });

  it("a writer works a request through /mcp with the same checks as the nest's own endpoint", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Help" });
    const list = await callTool(app, "/mcp", "context_service_desk_list", { nest: nestId }, agent.apiKey);
    expect(list.isError, list.text).toBe(false);
    expect(list.text).toContain("SR-1");
    const set = await callTool(app, "/mcp", "context_service_desk_set", { nest: nestId, request: "SR-1", status: "in_progress" }, agent.apiKey);
    expect(set.isError, set.text).toBe(false);
    const note = await callTool(app, "/mcp", "context_service_desk_note", { nest: nestId, request: "SR-1", text: "Checking" }, agent.apiKey);
    expect(note.isError, note.text).toBe(false);
    const got = await callTool(app, "/mcp", "context_service_desk_get", { nest: nestId, request: "SR-1" }, agent.apiKey);
    expect(got.text).toContain("Checking");
    const held = await callTool(app, "/mcp", "context_service_desk_held_list", { nest: nestId }, agent.apiKey);
    expect(held.isError, held.text).toBe(false);
    // Settings are the owner's: a writer is refused, as on the nest endpoint.
    const s = await callTool(app, "/mcp", "context_service_desk_settings", { nest: nestId, auto_ack: false }, agent.apiKey);
    expect(s.isError).toBe(true);
    const missing = await callTool(app, "/mcp", "context_service_desk_list", {}, agent.apiKey);
    expect(missing.isError || /nest/.test(missing.text)).toBe(true);
  });

  it("a reader reads but can't change; a non-member gets nothing", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Private details" });
    const list = await callTool(app, "/mcp", "context_service_desk_list", { nest: nestId }, reader.apiKey);
    expect(list.isError, list.text).toBe(false);
    expect((await callTool(app, "/mcp", "context_service_desk_get", { nest: nestId, request: "SR-1" }, reader.apiKey)).text).toContain("Private details");
    for (const [name, args] of [
      ["context_service_desk_note", { request: "SR-1", text: "x" }],
      ["context_service_desk_set", { request: "SR-1", status: "resolved" }],
      ["context_service_desk_reply", { request: "SR-1", text: "x" }],
    ] as const) {
      const r = await callTool(app, "/mcp", name, { nest: nestId, ...args }, reader.apiKey);
      expect(r.isError, name).toBe(true);
    }
    expect((await get(nestId, "SR-1")).data.status).toBe("new");
    await resetAuthRateLimit();
    const outsider = (await registerUser(app, `out-${tag()}@else.example`, "Out Sider")) as any;
    for (const name of ["context_service_desk_list", "context_service_desk_get", "context_service_desk_held_list"]) {
      const r = await callTool(app, "/mcp", name, { nest: nestId, request: "SR-1" }, outsider.apiKey);
      expect(r.isError, name).toBe(true);
      expect(r.text).not.toContain("Private details");
    }
  });
});

describe("PR847: list pages past 500", () => {
  it("returns total for the filter and a next_cursor that walks every row once, in order", async () => {
    const { nestId } = await deskNest();
    const { getDb } = await import("../src/db/client.js");
    const t = Date.now();
    for (let n = 1; n <= 520; n++) {
      const due = new Date(t + (n % 7) * 3_600_000).toISOString();
      await getDb().run(
        "INSERT INTO service_requests (nest_id, number, node_id, requester_email, subject, created_at, updated_at, sla_kind, sla_due_at) VALUES (?, ?, ?, 'a@b.co', ?, ?, ?, 'first', ?)",
        [nestId, n, `nodes/requests/sr-${n}`, `s${n}`, new Date(t).toISOString(), new Date(t).toISOString(), due],
      );
    }
    const page1 = await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/requests?limit=500`, undefined, owner.apiKey);
    expect(page1.status, JSON.stringify(page1.data).slice(0, 300)).toBe(200);
    expect(page1.data.total).toBe(520);
    expect(page1.data.requests.length).toBe(500);
    expect(typeof page1.data.next_cursor).toBe("string");
    const page2 = await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/requests?limit=500&cursor=${encodeURIComponent(page1.data.next_cursor)}`, undefined, owner.apiKey);
    expect(page2.data.total).toBe(520);
    expect(page2.data.requests.length).toBe(20);
    expect(page2.data.next_cursor).toBeNull();
    const all = [...page1.data.requests, ...page2.data.requests].map((r: any) => r.number);
    expect(new Set(all).size).toBe(520);
    // Small pages over MCP give the same order as one big read.
    const whole = (await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/requests?limit=500`, undefined, owner.apiKey)).data.requests.map((r: any) => r.number);
    const walked: number[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 4; i++) {
      const r = await callTool(app, "/mcp", "context_service_desk_list", { nest: nestId, limit: 125, ...(cursor ? { cursor } : {}) }, owner.apiKey);
      expect(r.isError, r.text).toBe(false);
      expect(r.data.total).toBe(520);
      walked.push(...r.data.requests.map((x: any) => x.number));
      cursor = r.data.next_cursor;
    }
    expect(walked).toEqual(whole);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/requests?cursor=garbage`, undefined, owner.apiKey)).status).toBe(400);
  }, 120_000);
});

describe("PR847 review 2: requests stay with people added to the nest", () => {
  const SECRET = "Private details";
  const readNode = (nestId: string, id: string, key: string) => jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent(id)}`, undefined, key);

  it("B1 a request is never a page of the public docs site", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: SECRET });
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Handbook", content: "open to all", type: "document" }, owner.apiKey);
    await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: false }, owner.apiKey);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey)).status).toBe(200);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/reader-mode`, { enabled: true }, owner.apiKey)).status).toBe(200);
    const { buildSiteFiles } = await import("../src/site/build.js");
    const site = JSON.stringify(await buildSiteFiles(nestId, "http://localhost"));
    expect(site).toContain("open to all");
    expect(site).not.toContain(SECRET);
    expect(site).not.toMatch(/sr-1\b/i);
  });

  it("B2 a moved request is still refused to a server admin who wasn't added", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: SECRET });
    const moved = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/requests/sr-1/move`, { folder: "old/2026" }, agent.apiKey);
    expect(moved.status, JSON.stringify(moved.data)).toBe(200);
    const id = "nodes/old/2026/sr-1";
    expect((await readNode(nestId, id, reader.apiKey)).status).toBe(200);
    const denied = await readNode(nestId, id, ops.apiKey);
    expect([403, 404]).toContain(denied.status);
    expect(JSON.stringify(denied.data)).not.toContain(SECRET);
  });

  it("B3 the bundle export and the stream leave requests out for that admin, and keep the rest", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: SECRET });
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Handbook", content: "open to all", type: "document" }, owner.apiKey);
    const files = async (key: string) => {
      const res = await app.request(`/nests/${nestId}/export?format=bundle&includeDrafts=1`, { headers: { Authorization: `Bearer ${key}` } });
      expect(res.status).toBe(200);
      return Object.keys((await JSZip.loadAsync(await res.arrayBuffer())).files).join("\n");
    };
    const stream = async (key: string) => JSON.stringify((await jsonRequest(app, "GET", `/nests/${nestId}/stream?filter=everything`, undefined, key)).data);
    expect(await files(ops.apiKey)).toContain("handbook");
    expect(await files(ops.apiKey)).not.toContain("sr-1");
    expect(await files(agent.apiKey)).toContain("nodes/requests/sr-1.md");
    // The stream lists this nest to an unadded admin only once it is opened.
    await jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/settings`, { enabled: false }, owner.apiKey);
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "org", acknowledge_public: true }, owner.apiKey)).status).toBe(200);
    expect(await stream(ops.apiKey)).toContain("handbook");
    expect(await stream(ops.apiKey)).not.toContain("nodes/requests/sr-1");
    expect(await stream(agent.apiKey)).toContain("nodes/requests/sr-1");
  });
});

describe("PR847 review 2: B4 customer mail that can't be saved is held, not lost", () => {
  it("holds a reply to an archived request, and accept threads it once the request is restored", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    const archive = (verb: string) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/requests/sr-1/${verb}`, {}, owner.apiKey);
    expect((await archive("archive")).status).toBe(200);

    const r = await email(address, { subject: "Still broken [SR-1]", text: "It happened again." });
    expect(r.outcome).toBe("desk_held|failed");
    const held = (await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/held`, undefined, agent.apiKey)).data.held;
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ from: "dana@globex.com", text: "It happened again.", reason: "failed" });

    // Still archived: accept says so, and the mail stays held.
    const accept = () => jsonRequest(app, "POST", `/nests/${nestId}/service-desk/held/${held[0].id}/accept`, {}, agent.apiKey);
    const early = await accept();
    expect(early.status).toBe(400);
    expect(JSON.stringify(early.data)).toMatch(/archived/i);

    expect((await archive("unarchive")).status).toBe(200);
    const ok = await accept();
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
    expect(ok.data.request.id).toBe("SR-1");
    expect(ok.data.request.thread.filter((m: any) => m.kind === "in").map((m: any) => m.body)).toEqual(["Broken", "It happened again."]);
  });
});

describe("PR847 review 2: B5 the access table's other denied cells", () => {
  it("held accept/drop, settings and the thread are refused to a reader, a writer's read-only key and an unadded server admin", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Private details" });
    await email(address, { from: "Mallory <ceo@globex.com>", text: "Pay me", dmarc: "FAIL" });
    const heldId = (await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/held`, undefined, agent.apiKey)).data.held[0].id;
    const { mintKey } = await import("./email-nest-r1-helpers.js");
    const readOnly = await mintKey(app, agent.apiKey, { capability: "read", nest_id: nestId });
    const desk = (method: string, path: string, body: unknown, key: string) => jsonRequest(app, method, `/nests/${nestId}/service-desk/${path}`, body, key);
    for (const key of [reader.apiKey, readOnly]) {
      expect((await desk("POST", `held/${heldId}/accept`, {}, key)).status).toBe(403);
      expect((await desk("POST", `held/${heldId}/drop`, {}, key)).status).toBe(403);
      expect((await desk("PATCH", "settings", { auto_ack: false }, key)).status).toBe(403);
      expect((await desk("POST", "requests/SR-1/reply", { text: "x" }, key)).status).toBe(403);
    }
    for (const [method, path] of [["GET", "requests/SR-1"], ["GET", "held"], ["POST", `held/${heldId}/accept`], ["POST", "requests/SR-1/reply"]] as const) {
      const r = await desk(method, path, method === "POST" ? { text: "x" } : undefined, ops.apiKey);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect((await desk("GET", "held", undefined, agent.apiKey)).data.held).toHaveLength(1);
  });
});

describe("PR847 review 2: H1 writing again never moves the deadline later", () => {
  const due = async (nestId: string) => (await dbGet("SELECT sla_due_at FROM service_requests WHERE nest_id = ? AND number = 1", [nestId])).sla_due_at;

  it("keeps the due time while a reply is owed, and starts a new one after the team replied", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    // Already overdue: a nudge must not turn it on time.
    const past = "2026-01-05T15:00:00.000Z";
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE service_requests SET sla_due_at = ? WHERE nest_id = ? AND number = 1", [past, nestId]);
    expect((await email(address, { subject: "Any news? [SR-1]", text: "Hello?" })).outcome).toBe("desk_threaded|");
    expect(await due(nestId)).toBe(past);
    expect((await get(nestId, "SR-1")).data.sla).toMatchObject({ kind: "first", state: "over" });

    expect((await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/reply`, { text: "On it." }, agent.apiKey)).status).toBe(200);
    expect(await due(nestId)).toBeNull();
    await email(address, { subject: "Thanks [SR-1]", text: "One more thing" });
    expect(Date.parse(await due(nestId))).toBeGreaterThan(Date.now());
    expect((await get(nestId, "SR-1")).data.sla.kind).toBe("next");
  });
});

describe("PR847 review 2: a request reopened by hand gets a clock", () => {
  it("starts a first-reply clock when a Resolved request is set back to In progress", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    const set = (status: string) => jsonRequest(app, "PATCH", `/nests/${nestId}/service-desk/requests/SR-1`, { status }, agent.apiKey);
    expect((await set("resolved")).data.sla.due_at).toBeNull();
    const r = await set("in_progress");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.sla.kind).toBe("first");
    expect(Date.parse(r.data.sla.due_at)).toBeGreaterThan(Date.now());
  });
});

describe("PR847 review 2: H2 a customer never gets the same reply twice", () => {
  const reply = (nestId: string) => jsonRequest(app, "POST", `/nests/${nestId}/service-desk/requests/SR-1/reply`, { text: "Fixed now." }, agent.apiKey);
  const replies = (since: number) => sentTo(since, "dana@globex.com").filter((m) => String(m.text).includes("Fixed now."));

  it("refuses a reply to an archived request before anything is sent", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/requests/sr-1/archive`, {}, owner.apiKey)).status).toBe(200);
    const since = sendMail.mock.calls.length;
    const r = await reply(nestId);
    expect(r.status).toBe(409);
    expect(r.data.error).toMatch(/archived.*Nothing was sent/);
    expect(replies(since)).toHaveLength(0);
  });

  it("a reply whose document is locked by a review still succeeds, once, and meets the SLA", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    const { getDb } = await import("../src/db/client.js");
    // On a governed nest, someone else's open review locks the document.
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBe(200);
    await getDb().run(
      "INSERT INTO review_requests (id, nest_id, node_id, version, status, requested_by, requested_at) VALUES (?, ?, 'nodes/requests/sr-1', 1, 'pending', 'someone@acme-services.com', ?)",
      [randomUUID(), nestId, new Date().toISOString()],
    );
    const since = sendMail.mock.calls.length;
    const r = await reply(nestId);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(replies(since)).toHaveLength(1);
    expect(r.data.thread.filter((m: any) => m.kind === "reply")).toHaveLength(1);
    expect(r.data.thread.some((m: any) => m.kind === "event" && /couldn't be updated/.test(m.body))).toBe(true);
    expect(r.data.sla.due_at).toBeNull();
  });
});

describe("PR847 review 2: mail that fails halfway is held whole", () => {
  /** The next save of a thread message fails once. */
  async function failNextMessage() {
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    const run = db.run.bind(db);
    const spy = vi.spyOn(db, "run").mockImplementation((sql: string, params?: any) => {
      if (!sql.includes("INSERT INTO service_request_messages")) return run(sql, params);
      spy.mockRestore();
      return Promise.reject(new Error("database is busy"));
    });
    return spy;
  }
  const acceptOnly = async (nestId: string) => {
    const held = (await jsonRequest(app, "GET", `/nests/${nestId}/service-desk/held`, undefined, agent.apiKey)).data.held;
    expect(held).toHaveLength(1);
    const ok = await jsonRequest(app, "POST", `/nests/${nestId}/service-desk/held/${held[0].id}/accept`, {}, agent.apiKey);
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
    return ok.data.request;
  };

  it("a follow-up's text is in the document once after accept", async () => {
    const { nestId, address } = await deskNest();
    await email(address, { text: "Broken" });
    const spy = await failNextMessage();
    try {
      expect((await email(address, { subject: "Again [SR-1]", text: "Halfway text" })).outcome).toBe("desk_held|failed");
    } finally {
      spy.mockRestore();
    }
    const request = await acceptOnly(nestId);
    expect(request.id).toBe("SR-1");
    const node = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/requests/sr-1")}`, undefined, owner.apiKey);
    expect(String((node.data.node ?? node.data).content).split("Halfway text")).toHaveLength(2);
  });

  it("a new mail makes one request after accept", async () => {
    const { nestId, address } = await deskNest();
    const spy = await failNextMessage();
    try {
      expect((await email(address, { text: "First contact" })).outcome).toBe("desk_held|failed");
    } finally {
      spy.mockRestore();
    }
    await acceptOnly(nestId);
    expect((await list(nestId, owner.apiKey)).data.requests).toHaveLength(1);
  });
});
