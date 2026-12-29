/**
 * Email a nest, rollup 2 — S2 threads and address binding: a thread belongs to
 * its reply address, earlier answers are reused only while their citations
 * stay readable, and an address expires, is superseded, or is revoked only
 * when the person has no other way in (prd.md §5.3.2, §5.3.4, §5.3.5 i–l,
 * §5.3.6, §7.5, §8, §10.3).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  BASE,
  TEST_GATEWAY,
  model,
  installModelMock,
  uninstallModelMock,
  clearEnv,
  clearR2Env,
  r2Env,
  installAwsFetchStub,
  uninstallAwsFetchStub,
  outcome,
  sleep,
  waitFor,
  s2Fixtures,
  mailsSince,
  modelInputSince,
  header,
  messageIdOf,
  replyAddressOf,
  unsubscribeUrl,
  pathOf,
  dbGet,
  userIdOf,
  optedOut,
  type Mail,
  type Member,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Person;
const fx = s2Fixtures({ app: () => app, sendMail });
const QUIET_MS = 500;

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
  installModelMock();
  installAwsFetchStub();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com", features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  await resetAuthRateLimit();
});

afterAll(async () => {
  uninstallModelMock();
  uninstallAwsFetchStub();
  clearEnv();
  clearR2Env();
  await env.cleanup();
});

beforeEach(() => {
  model.reset();
  model.text = "The Team tier is 12 dollars. See [[2027 pricing tiers]].";
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
});

const tag = () => randomUUID().slice(0, 6);
async function nestFor(t = tag()) {
  return fx.makeNest(priya, `Pricing research ${t}`, [
    { title: "2027 pricing tiers", content: "The Team tier is 12 dollars a seat. The Pro tier is 30 dollars a seat." },
    { title: "Decision log", content: "We decided to keep three tiers." },
  ]);
}
async function reTo(email: string, since: number, label = "a reply"): Promise<Mail> {
  return waitFor(() => fx.reMails(email, since)[0], 12000, `${label} to ${email}`);
}
async function addressRow(nestId: string, email: string): Promise<any> {
  return dbGet("SELECT * FROM nest_email_addresses WHERE nest_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1", [nestId, await userIdOf(email)]);
}
async function removeCollaborator(nestId: string, email: string) {
  const list = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, priya.apiKey);
  const rows = (list.data.collaborators ?? list.data) as any[];
  const row = rows.find((c: any) => String(c.email ?? c.user_email ?? "").toLowerCase() === email.toLowerCase());
  expect(row, `${email}'s collaborator row`).toBeTruthy();
  const del = await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, priya.apiKey);
  expect(del.status, JSON.stringify(del.data)).toBeLessThan(300);
}
async function team(name: string, members: Array<[string, string]>) {
  const t = await jsonRequest(app, "POST", "/teams", { name }, priya.apiKey);
  expect(t.status, JSON.stringify(t.data)).toBe(201);
  for (const [email, role] of members) {
    const m = await jsonRequest(app, "POST", `/teams/${t.data.team.id}/members`, { email, role }, priya.apiKey);
    expect(m.status, JSON.stringify(m.data)).toBe(201);
  }
  return t.data.team.id as string;
}
function memberFrom(email: string, n: { id: string; name: string }, welcome: Mail): Member {
  return { email, nestId: n.id, nestName: n.name, address: replyAddressOf(welcome), rootId: messageIdOf(welcome), subject: welcome.subject, welcome };
}

// ─── Conversation (§5.3.6, §5.3.8) ───────────────────────────────────────

describe("S2 a thread continues its own conversation", () => {
  it("EX-31 Dana got an answer in thread T and replies 'And the Pro tier?': the conversation holds T's earlier Q&A, fenced; the answer continues T", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    model.text = "FIRST_ANSWER_SENTINEL The Team tier is 12 dollars. See [[2027 pricing tiers]].";
    let since = fx.mark();
    const r1 = await fx.reply(dana, "What did we decide on the Team tier?");
    const a1 = await reTo(dana.email, since, "the first answer");
    expect(await outcome(r1.sesId)).toMatch(/^answered\|/);

    model.text = "The Pro tier is 30 dollars.";
    const from = model.calls.length;
    since = fx.mark();
    const a1Id = messageIdOf(a1);
    const r2 = await fx.reply(dana, "And the Pro tier?", { inReplyTo: a1Id, references: `${dana.rootId} ${r1.messageId} ${a1Id}`, subject: a1.subject });
    const a2 = await reTo(dana.email, since, "the second answer");
    expect(await outcome(r2.sesId)).toMatch(/^answered\|/);
    const shown = await modelInputSince(from);
    expect(shown).toContain("What did we decide on the Team tier?");
    expect(shown).toContain("FIRST_ANSWER_SENTINEL");
    expect(shown).toContain("And the Pro tier?");
    expect(a2.subject).toBe(`Re: ${dana.subject}`);
    expect(String(header(a2, "References") ?? "").trim().split(/\s+/)[0]).toBe(dana.rootId);
    expect(header(a2, "In-Reply-To")).toContain(r2.messageId);
  });

  it("EX-31 (thread root) both inbound rows of the thread share one thread_root, on Dana's address", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    let since = fx.mark();
    const r1 = await fx.reply(dana, "What did we decide on the Team tier?");
    const a1 = await reTo(dana.email, since);
    since = fx.mark();
    const r2 = await fx.reply(dana, "And the Pro tier?", { inReplyTo: messageIdOf(a1), references: `${dana.rootId} ${messageIdOf(a1)}` });
    await reTo(dana.email, since);
    const row1 = await dbGet("SELECT * FROM nest_email_log WHERE ses_message_id = ?", [r1.sesId]);
    const row2 = await dbGet("SELECT * FROM nest_email_log WHERE ses_message_id = ?", [r2.sesId]);
    expect(row1.thread_root).toBeTruthy();
    expect(row2.thread_root).toBe(row1.thread_root);
    expect(String(row1.thread_root)).toContain(dana.rootId.replace(/[<>]/g, ""));
    expect(row2.address_id).toBe(row1.address_id);
  });

  it("EX-122 Sam's thread S cited Salaries; Dana sends References: <S id> from her own address: the conversation is empty, no text from S, and the subject is the not-ours form", async () => {
    const n = await nestFor();
    const sam = await fx.addNew(n, priya, { email: fx.fresh("sam"), permission: "write" });
    const dana = await fx.addNew(n, priya);
    model.text = "SAM_THREAD_ANSWER_SENTINEL Salaries are private. See [[Decision log]].";
    let since = fx.mark();
    await fx.reply(sam, "SAM_THREAD_QUESTION_SENTINEL what about salaries?");
    const sAnswer = await reTo(sam.email, since, "Sam's answer");
    const sId = messageIdOf(sAnswer);

    model.text = "Here is what I know.";
    const from = model.calls.length;
    since = fx.mark();
    const r = await fx.reply(dana, "Continue please", { inReplyTo: sId, references: `${sam.rootId} ${sId}`, subject: sAnswer.subject });
    const a = await reTo(dana.email, since, "Dana's answer");
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
    const shown = await modelInputSince(from);
    expect(shown).not.toContain("SAM_THREAD_ANSWER_SENTINEL");
    expect(shown).not.toContain("SAM_THREAD_QUESTION_SENTINEL");
    expect(a.subject).toBe(`Re: Your question to "${n.name}"`);
    expect(String(header(a, "References") ?? "")).not.toContain(sam.rootId);
  });

  it("EX-123 thread T cited D; D then becomes unreadable to Dana; she replies in T: the earlier question is kept, the earlier answer dropped, D not cited", async () => {
    const n = await fx.makeNest(priya, `Pricing research ${tag()}`, [
      { title: "Discount policy", content: "DISCOUNT_DOC_SENTINEL Discounts cap at 20 percent." },
      { title: "2027 pricing tiers", content: "The Team tier is 12 dollars a seat." },
    ]);
    const dId = n.nodeIds[0];
    const dana = await fx.addNew(n, priya);
    model.text = "EARLIER_ANSWER_SENTINEL Discounts cap at 20 percent. See [[Discount policy]].";
    let since = fx.mark();
    await fx.reply(dana, "EARLIER_QUESTION_SENTINEL what is the discount cap?");
    const a1 = await reTo(dana.email, since);
    expect(a1.text).toContain(encodeURIComponent(dId));

    // Dana's access to D is removed (modelled as D being deleted: she can no longer open it).
    const del = await jsonRequest(app, "DELETE", `/nests/${n.id}/nodes/${encodeURIComponent(dId)}`, undefined, priya.apiKey);
    expect(del.status, JSON.stringify(del.data)).toBeLessThan(300);

    model.text = "I can only see the tiers. See [[Discount policy]] and [[2027 pricing tiers]].";
    const from = model.calls.length;
    since = fx.mark();
    const r = await fx.reply(dana, "And for Pro?", { inReplyTo: messageIdOf(a1), references: `${dana.rootId} ${messageIdOf(a1)}` });
    const a2 = await reTo(dana.email, since);
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
    const shown = await modelInputSince(from);
    expect(shown).toContain("EARLIER_QUESTION_SENTINEL");
    expect(shown).not.toContain("EARLIER_ANSWER_SENTINEL");
    expect(shown).not.toContain("DISCOUNT_DOC_SENTINEL");
    expect(a2.text).not.toContain(encodeURIComponent(dId));
  });
});

// ─── Address validity (§5.3.4, §5.3.5 j, l; §7.5) ────────────────────────

describe("S2 expired, superseded and lost addresses", () => {
  it("EX-39 Dana was removed and replies: \"You no longer have access to <Nest>, so I can't answer.\" (no Reply-To)", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    await removeCollaborator(n.id, dana.email);
    const calls0 = model.calls.length;
    const since = fx.mark();
    const r = await fx.reply(dana, "What did we decide?");
    const m = await reTo(dana.email, since, "the no_access refusal");
    expect(await outcome(r.sesId)).toMatch(/^no_access\|/);
    expect(m.text).toContain(`You no longer have access to ${n.name}, so I can't answer.`);
    expect(m.subject).toBe(`Re: ${dana.subject}`);
    expect(header(m, "Auto-Submitted")).toBe("auto-replied");
    expect(header(m, "Reply-To")).toBeUndefined();
    expect(header(m, "List-Unsubscribe")).toBeTruthy();
    expect(m.text).toContain("Stop emails about this nest:");
    expect(model.calls.length).toBe(calls0);
  });

  it("EX-40 Dana's address was last used 181 days ago: `expired`, with the Open URL", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    const old = new Date(Date.now() - 181 * 86400_000).toISOString();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE nest_email_addresses SET created_at = ?, last_used_at = ? WHERE nest_id = ? AND user_id = ?", [old, old, n.id, await userIdOf(dana.email)]);
    const since = fx.mark();
    const r = await fx.reply(dana, "What did we decide?");
    const m = await reTo(dana.email, since, "the expired refusal");
    expect(await outcome(r.sesId)).toMatch(/^expired\|/);
    expect(m.text).toContain(`This reply address has expired. Reply to a newer email from ${n.name}, or open the nest to ask there:`);
    expect(m.text).toContain(`${BASE}/?nest=${n.id}`);
    expect(header(m, "Reply-To")).toBeUndefined();
  });

  it("EX-40 (control) an address last used 179 days ago still answers", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    const old = new Date(Date.now() - 179 * 86400_000).toISOString();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE nest_email_addresses SET created_at = ?, last_used_at = ? WHERE nest_id = ? AND user_id = ?", [old, old, n.id, await userIdOf(dana.email)]);
    const since = fx.mark();
    const r = await fx.reply(dana, "What did we decide?");
    await reTo(dana.email, since);
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
    const row = await addressRow(n.id, dana.email);
    expect(new Date(row.last_used_at).getTime()).toBeGreaterThan(Date.now() - 3600_000);
  });

  it("EX-41 Dana's address is `superseded`: `expired`", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE nest_email_addresses SET revoked_at = ?, revoked_reason = 'superseded' WHERE nest_id = ? AND user_id = ?", [new Date().toISOString(), n.id, await userIdOf(dana.email)]);
    const since = fx.mark();
    const r = await fx.reply(dana, "What did we decide?");
    const m = await reTo(dana.email, since, "the expired refusal");
    expect(await outcome(r.sesId)).toMatch(/^expired\|/);
    expect(m.text).toContain("This reply address has expired.");
  });

  it("(binding) one active address per (nest, person): a second email to Dana carries the same Reply-To", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    const since = fx.mark();
    await fx.reply(dana, "What did we decide?");
    const a = await reTo(dana.email, since);
    expect(replyAddressOf(a)).toBe(dana.address);
    const { getDb } = await import("../src/db/client.js");
    const rows = (await getDb().all("SELECT * FROM nest_email_addresses WHERE nest_id = ? AND user_id = ? AND revoked_at IS NULL", [n.id, await userIdOf(dana.email)])) as any[];
    expect(rows).toHaveLength(1);
    expect(dana.address).toMatch(new RegExp(`^n[a-z2-7]{29}@`));
  });

  it("EX-67 Growth is unshared and Sam's only access was through Growth: Sam replies → `no_access`; the address has revoked_reason='lost_access'", async () => {
    const n = await nestFor();
    const sam = fx.fresh("sam");
    const growth = await team(`Growth ${tag()}`, [[sam, "viewer"]]);
    const s = await jsonRequest(app, "POST", `/nests/${n.id}/teams`, { team_id: growth }, priya.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBe(201);
    const w = await waitFor(() => mailsSince(sendMail, 0, sam).find((m) => m.subject.includes(n.name)), 10000, "Sam's welcome");
    const member = memberFrom(sam, n, w);
    const un = await jsonRequest(app, "DELETE", `/nests/${n.id}/teams/${growth}`, undefined, priya.apiKey);
    expect(un.status, JSON.stringify(un.data)).toBeLessThan(300);
    await sleep(QUIET_MS);
    const row = await addressRow(n.id, sam);
    expect(row.revoked_reason).toBe("lost_access");
    expect(row.revoked_at).toBeTruthy();
    const since = fx.mark();
    const r = await fx.reply(member, "What did we decide?");
    const m = await reTo(sam, since, "the no_access refusal");
    expect(await outcome(r.sesId)).toMatch(/^no_access\|/);
    expect(m.text).toContain(`You no longer have access to ${n.name}, so I can't answer.`);
  });

  it("EX-133 Dana is a direct reader and also in Growth; Growth is unshared: her address stays active", async () => {
    const n = await nestFor();
    const email = fx.fresh("dana");
    const growth = await team(`Growth ${tag()}`, [[email, "viewer"]]);
    const s = await jsonRequest(app, "POST", `/nests/${n.id}/teams`, { team_id: growth }, priya.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBe(201);
    const direct = await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email, permission: "read" }, priya.apiKey);
    expect(direct.status, JSON.stringify(direct.data)).toBeLessThan(300);
    const w = await waitFor(() => mailsSince(sendMail, 0, email).find((m) => m.subject.includes(n.name)), 10000, "Dana's welcome");
    const member = memberFrom(email, n, w);
    const un = await jsonRequest(app, "DELETE", `/nests/${n.id}/teams/${growth}`, undefined, priya.apiKey);
    expect(un.status).toBeLessThan(300);
    await sleep(QUIET_MS);
    const row = await addressRow(n.id, email);
    expect(row.revoked_at).toBeNull();
    const since = fx.mark();
    const r = await fx.reply(member, "Still here?");
    await reTo(email, since);
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
  });

  it("EX-137 Dana's address is revoked; she POSTs the unsubscribe link from an old email: it works", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    await removeCollaborator(n.id, dana.email);
    await sleep(QUIET_MS);
    const row = await addressRow(n.id, dana.email);
    expect(row.revoked_at).toBeTruthy();
    const res = await app.request(pathOf(unsubscribeUrl(dana.welcome)), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "" });
    expect(res.status).toBe(200);
    expect(await optedOut(n.id, await userIdOf(dana.email))).toBe(true);
  });
});
