/**
 * Email to a nest (PRD §5.3.5–5.3.10): a person replies to one of our emails
 * and Hootie answers by email, from the documents they can read.
 *
 * SES receives the mail and publishes it to an SNS topic, which posts it to
 * `POST /email/inbound/sns` (routes.ts). The route verifies the SNS envelope
 * (sns.ts, step a), confirms our subscription (b), acks 200 (c) and hands the
 * SES notification to `handleInbound` here, under `track`.
 *
 * `handleInbound` runs steps d–q in order; the first failure decides. Every
 * inbound mail gets one `nest_email_log` row (kind `in`), keyed by the SES
 * message id (d: a second delivery inserts nothing), whose verdict and reason
 * are written once, together, at the end. Nothing here logs a body, a
 * question, an answer or a token.
 *
 * The turn itself is `askNest` with no place (read-only by construction:
 * no write tools, no proposals), surface `email`, so the email sub-caps and
 * the shared burst budget apply (ask-caps.ts, PRD §5.4).
 */
import { randomUUID } from "node:crypto";
import PostalMime, { addressParser, type Address } from "postal-mime";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { fromAddress, sendEmailToRecipient } from "../notify/email.js";
import { docLink } from "../governance/title-resolver.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { isNestMember } from "../channels/channel-service.js";
import { teamCredential } from "../shared/team-credential.js";
import { resolveModelCredential } from "../shared/model-credential.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { AccessLostError } from "../hootie/agent.js";
import { NoModelKeyError } from "../hootie/runner.js";
import { AppError } from "../shared/errors.js";
import { isOptedOut } from "../notify/email-prefs.js";
import { parseReplyToken, verifyReplyMac, unsubscribeToken } from "./address.js";
import { REPLY_ADDRESS_TTL_MS, REPLY_SECRET_MIN_BYTES, nestTakesEmail } from "./replies.js";
import { PLAIN_ADDRESS, cleanSubject, deskForRecipients, deskText, displayName, intakeDeskMail, isDeskDomain } from "./service-desk.js";
import { extractQuestion, htmlToText, renderAnswer, renderRefusal, type RefusalKind } from "./answer.js";

/** The largest request body the inbound route reads. */
export const INBOUND_MAX_BYTES = 300 * 1024;
/** Inbound mails a thread may get in an hour before the rest are `loop`. */
const THREAD_PER_HOUR = 10;
/** The conversation a thread carries into the turn (PRD §5.3.8). */
const CONVERSATION_PAIRS = 10;
const CONVERSATION_CHARS = 8000;

/** The SES "Received" notification, as far as we read it. */
interface SesReceipt {
  mail?: {
    messageId?: string;
    source?: string;
    commonHeaders?: { from?: string[]; sender?: string | string[]; returnPath?: string };
  };
  receipt?: {
    recipients?: string[];
    spamVerdict?: { status?: string };
    virusVerdict?: { status?: string };
    dmarcVerdict?: { status?: string };
  };
  content?: string;
}

interface AddressRow {
  id: string;
  nest_id: string;
  user_id: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
}

const lower = (s: string | undefined | null) => String(s ?? "").trim().toLowerCase();
const now = () => new Date().toISOString();
const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString();

/** Every bare address in a header value (or list of them). */
function addressesIn(v: string | string[] | undefined): string[] {
  const list = Array.isArray(v) ? v : v ? [v] : [];
  const out: string[] = [];
  for (const one of list) {
    for (const a of addressParser(one, { flatten: true })) if (a.address) out.push(lower(a.address));
  }
  return out;
}

/** A Message-ID longer than this isn't one we thread on or echo back. */
const MESSAGE_ID_MAX = 250;
/** Message-ids in References / In-Reply-To, in order. */
const messageIds = (v: string | undefined) => ((v ?? "").match(/<[^<>\s]+>/g) ?? []).filter((id) => id.length <= MESSAGE_ID_MAX);
const OUR_ROOT = /^<nest-[0-9a-f-]{36}@[^>]+>$/i;

/** The verdict row for one inbound mail; written once, at the end. */
class InboundLog {
  constructor(readonly id: string) {}
  async set(fields: Record<string, string | null>): Promise<void> {
    const keys = Object.keys(fields);
    await getDb().run(`UPDATE nest_email_log SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => fields[k]), this.id]);
  }
  finish(verdict: string, reason: string | null = null): Promise<void> {
    return this.set({ verdict, reason });
  }
}
/** A plain addr-spec: no quotes, commas, spaces or angle brackets (N-5). */
const DAY_MS = 86_400_000;
/** Retention (prd.md §5.7, SF-4): text nulled after 90 days, rows kept a year;
 *  mail that never reached an owner (spam, loops, no address) kept a week,
 *  long enough to stop an SNS redelivery, never for good. */
export const EMAIL_LOG_TEXT_DAYS = 90;
export const EMAIL_LOG_ROW_DAYS = 365;
export const EMAIL_LOG_JUNK_DAYS = 7;

/** One retention pass over nest_email_log. */
export async function sweepEmailLog(nowMs = Date.now()): Promise<void> {
  const db = getDb();
  const before = (days: number) => new Date(nowMs - days * DAY_MS).toISOString();
  await db.run(
    "UPDATE nest_email_log SET question_text = NULL, answer_text = NULL, cited_json = NULL WHERE created_at < ? AND (question_text IS NOT NULL OR answer_text IS NOT NULL OR cited_json IS NOT NULL)",
    [before(EMAIL_LOG_TEXT_DAYS)],
  );
  await db.run("DELETE FROM nest_email_log WHERE created_at < ?", [before(EMAIL_LOG_ROW_DAYS)]);
  await db.run("DELETE FROM nest_email_log WHERE kind = 'in' AND user_id IS NULL AND created_at < ?", [before(EMAIL_LOG_JUNK_DAYS)]);
}

/** Steps d–q for one verified SES notification. Never throws. */
export async function handleInbound(message: string): Promise<void> {
  let ses: SesReceipt;
  try {
    ses = JSON.parse(message) as SesReceipt;
  } catch {
    return;
  }
  const sesId = String(ses.mail?.messageId ?? "");
  if (!sesId) return;
  const db = getDb();
  // d. One row per SES message: a second delivery inserts nothing.
  const logId = randomUUID();
  const ins = await db.run(
    "INSERT INTO nest_email_log (id, kind, ses_message_id, verdict, created_at) VALUES (?, 'in', ?, 'received', ?) ON CONFLICT DO NOTHING",
    [logId, sesId, now()],
  );
  if (!ins.changes) return;
  const log = new InboundLog(logId);
  try {
    await decide(ses, log);
  } catch (err) {
    console.error("[email-in] failed", err instanceof Error ? err.name : "error");
    await log.finish("failed", "error").catch(() => undefined);
  }
}

async function decide(ses: SesReceipt, log: InboundLog): Promise<void> {
  const receipt = ses.receipt ?? {};
  // e. Spam or virus.
  if (lower(receipt.spamVerdict?.status) === "fail" || lower(receipt.virusVerdict?.status) === "fail") return log.finish("spam");

  const raw = Buffer.from(String(ses.content ?? ""), "base64");
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const header = (name: string) => mail.headers.find((h) => h.key === name)?.value;
  const fromList = [
    ...addressesIn(ses.mail?.commonHeaders?.from),
    ...(ses.mail?.commonHeaders?.from ? [] : addressesIn(header("from"))),
  ];
  const from = fromList[0] ?? "";

  // f. Loops and bulk mail.
  const auto = header("auto-submitted");
  const precedence = lower(header("precedence"));
  const returnPath = lower(ses.mail?.commonHeaders?.returnPath ?? ses.mail?.source ?? header("return-path")).replace(/[<>]/g, "");
  const ours = lower(fromAddress(config.NOTIFY_EMAIL_FROM ?? ""));
  const replyDomain = lower(config.EMAIL_REPLY_DOMAIN);
  if (
    (auto !== undefined && lower(auto) !== "no") ||
    ["bulk", "junk", "list"].includes(precedence) ||
    header("x-autoreply") !== undefined ||
    header("x-autorespond") !== undefined ||
    header("list-id") !== undefined ||
    !returnPath ||
    returnPath.startsWith("mailer-daemon") ||
    (!!ours && from === ours) ||
    (!!replyDomain && from.endsWith(`@${replyDomain}`)) ||
    isDeskDomain(from)
  ) {
    return log.finish("loop");
  }

  // Service desk: mail to a nest's help address becomes a request (or is held).
  const desk = await deskForRecipients(receipt.recipients ?? []);
  if (desk) {
    await log.set({ nest_id: desk.nestId });
    const given = mail.messageId ? (mail.messageId.startsWith("<") ? mail.messageId : `<${mail.messageId}>`) : "";
    const inboundId = given && messageIds(given)[0] === given ? given : `<${randomUUID()}@inbound>`;
    const { text, cut } = deskText(mail.text, mail.html);
    const r = await intakeDeskMail(
      desk.nestId,
      desk.address,
      {
        from,
        fromName: displayName(mail.from),
        subject: cleanSubject(mail.subject),
        text,
        cut,
        messageId: inboundId,
        refs: [...messageIds(mail.references), ...messageIds(mail.inReplyTo)],
        attachments: mail.attachments.map((a) => ({ filename: a.filename ?? "", mimeType: a.mimeType, content: a.content })),
      },
      authentic(ses, mail, fromList, from),
    );
    await log.set({ message_id: inboundId, thread_root: r.number ? `sr-${r.number}` : null });
    return log.finish(r.verdict === "duplicate" ? "duplicate" : `desk_${r.verdict}`, r.reason ?? null);
  }
  // Reply addresses exist only while email replies are configured.
  if (!config.EMAIL_NEST_REPLIES || Buffer.byteLength(config.EMAIL_REPLY_SECRET, "utf8") < REPLY_SECRET_MIN_BYTES) return log.finish("no_address");

  // g. Exactly one verifying reply address among the envelope recipients.
  const found: Array<{ row: AddressRow; address: string }> = [];
  for (const r of receipt.recipients ?? []) {
    const address = lower(r);
    const [local, domain] = address.split("@");
    if (!local || domain !== replyDomain) continue;
    const parsed = parseReplyToken(local);
    if (!parsed) continue;
    const row = (await getDb().get("SELECT * FROM nest_email_addresses WHERE id = ?", [parsed.rowId])) as AddressRow | undefined;
    if (row && verifyReplyMac(row.id, row.nest_id, row.user_id, parsed.mac) && !found.some((f) => f.row.id === row.id)) found.push({ row, address });
  }
  if (found.length !== 1) return log.finish("no_address");
  const { row: addr, address } = found[0];
  const inboundId = mail.messageId ? (mail.messageId.startsWith("<") ? mail.messageId : `<${mail.messageId}>`) : `<${randomUUID()}@inbound>`;
  const root = await threadRoot(addr, [...messageIds(mail.references), ...messageIds(mail.inReplyTo)], inboundId);
  await log.set({ nest_id: addr.nest_id, address_id: addr.id, thread_root: root.id, message_id: inboundId });

  // h. Authenticated: DMARC pass, one From, no differing Sender.
  if (!authentic(ses, mail, fromList, from)) return log.finish("unauthenticated");

  const owner = (await getDb().get("SELECT id, email FROM users WHERE id = ?", [addr.user_id])) as { id: string; email: string } | undefined;
  const nestRow = (await getDb().get("SELECT name FROM nests WHERE id = ?", [addr.nest_id])) as { name: string } | undefined;
  const base = (config.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const ctx: ReplyCtx = { log, addr, address, from, inboundId, root, nestName: nestRow?.name ?? "", base };

  // i. Only the owner of the address is answered.
  if (!owner || lower(owner.email) !== from) return refuse(ctx, "not_yours");
  await log.set({ user_id: owner.id });

  // The thread's own loop guard (step f), counted on the owner's mail only.
  const recent = (await getDb().get(
    "SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'in' AND address_id = ? AND thread_root = ? AND user_id IS NOT NULL AND id <> ? AND created_at >= ?",
    [addr.id, root.id, log.id, hourAgo()],
  )) as { n?: number } | undefined;
  if (Number(recent?.n ?? 0) >= THREAD_PER_HOUR) return log.finish("loop");

  // j. The address is valid.
  if (addr.revoked_at) return refuse(ctx, addr.revoked_reason === "lost_access" ? "no_access" : "expired");
  const lastMs = Date.parse(addr.last_used_at ?? addr.created_at);
  if (!Number.isFinite(lastMs) || Date.now() - lastMs > REPLY_ADDRESS_TTL_MS) return refuse(ctx, "expired");

  // k. The nest exists, isn't archived, and is ordinary.
  const nest = await nestTakesEmail(addr.nest_id);
  if (!nest) return log.finish("unavailable");
  // l. The person is still added.
  if (!(await isNestMember(addr.nest_id, owner.id))) return refuse(ctx, "no_access");
  // m. The feature, Hootie, and the nest's switch.
  if (!config.EMAIL_NEST_REPLIES || !config.HOOTIE_ENABLED || !nest.emailReplies) return refuse(ctx, "off");
  // n. A model.
  if (!resolveModelCredential() && !(await teamCredential({ userId: owner.id }).catch(() => null))) return log.finish("no_model");
  // Every link in an answer comes from PUBLIC_BASE_URL: without it nothing can be sent, so spend nothing (N-2).
  if (!base) return log.finish("failed", "no_base_url");
  await getDb().run("UPDATE nest_email_addresses SET last_used_at = ? WHERE id = ?", [now(), addr.id]);

  // p. The question (checked before the caps so an empty mail spends nothing).
  const text = mail.text?.trim() ? mail.text : mail.html ? htmlToText(mail.html) : "";
  const { question, cut } = extractQuestion(text);
  if (!question.trim()) return refuse(ctx, "empty");
  await log.set({ question_text: question });

  // o + q. The caps (inside askNest, surface email), then the turn.
  const { askNest } = await import("../agents/ask-nest.js");
  const conversation = await threadConversation(addr, owner.id, root.id, log.id);
  let result: Awaited<ReturnType<typeof askNest>>;
  try {
    result = await askNest(
      { nestId: addr.nest_id, userId: owner.id, userEmail: owner.email, baseUrl: base, surface: "email" },
      { question, conversation },
    );
  } catch (err) {
    if (err instanceof AccessLostError) return log.finish("access_lost");
    if (err instanceof NoModelKeyError) return log.finish("no_model");
    if (err instanceof AppError && err.statusCode === 429) return refuse(ctx, "capped", err.message);
    if (err instanceof AppError && err.statusCode === 404) return refuse(ctx, "no_access");
    throw err;
  }
  // The person may have lost the nest while the turn ran: nothing is sent.
  if (!(await isNestMember(addr.nest_id, owner.id))) return log.finish("access_lost");
  if (result.failed) {
    await log.set({ answer_text: result.answer });
    return refuse(ctx, "failed", result.answer, { limited: false });
  }
  const sources: Array<{ title: string; url: string }> = [];
  for (const c of result.cited) sources.push({ title: c.title, url: docLink(addr.nest_id, c.id, base) });
  const flat = (list: Address[] | undefined) => (list ?? []).flatMap((a) => (a.address ? [lower(a.address)] : (a.group ?? []).map((m) => lower(m.address))));
  const others = [...flat(mail.to), ...flat(mail.cc)].some((a) => a && a !== address);
  const token = await unsubscribeToken(addr.nest_id, owner.id);
  if (!token || !base) return log.finish("failed", "no_base_url");
  const unsubscribeUrl = `${base}/email/unsubscribe/${token}`;
  const { text: body, html } = renderAnswer({
    answer: result.answer,
    sources,
    othersAddressed: others,
    attachments: mail.attachments.length > 0,
    cut,
    assistant: effectiveHootieBrand().name,
    openUrl: docLink(addr.nest_id, undefined, base),
    unsubscribeUrl,
  });
  const sent = await send(ctx, owner.email, {
    subject: subjectFor(root, ctx.nestName),
    text: body,
    html,
    replyTo: address,
    references: true,
    unsubscribe: null,
    secrets: [token, address.split("@")[0]],
    kind: "answer",
    toOwner: true,
  });
  await log.set({ answer_text: result.answer, cited_json: JSON.stringify(result.cited.map((c) => c.id)) });
  return log.finish(sent === "sent" ? "answered" : "failed", sent === "sent" ? null : `send_${sent}`);
}

/**
 * Step h: DMARC passed, one From, no differing Sender. SF-6: and the raw
 * message agrees: exactly one From header, whose address is the one SES
 * reports, and at most one Sender, so DMARC and we can't have judged
 * different senders. Shared with the service desk, which holds what fails.
 */
function authentic(ses: SesReceipt, mail: Awaited<ReturnType<typeof PostalMime.parse>>, fromList: string[], from: string): boolean {
  const header = (name: string) => mail.headers.find((h) => h.key === name)?.value;
  const senders = [...addressesIn(ses.mail?.commonHeaders?.sender), ...(ses.mail?.commonHeaders?.sender ? [] : addressesIn(header("sender")))];
  const rawFroms = mail.headers.filter((h) => h.key === "from").length;
  const rawSenders = mail.headers.filter((h) => h.key === "sender").length;
  const parsedFrom = lower(mail.from && "address" in mail.from ? mail.from.address : "");
  return !(
    lower(ses.receipt?.dmarcVerdict?.status) !== "pass" ||
    fromList.length !== 1 ||
    senders.some((s) => s !== from) ||
    rawFroms !== 1 ||
    rawSenders > 1 ||
    parsedFrom !== from ||
    !PLAIN_ADDRESS.test(from)
  );
}

// ─── Threads ────────────────────────────────────────────────────────────

interface Root {
  /** The thread's root Message-ID. */
  id: string;
  /** The subject of our email that roots it; null when the root isn't ours. */
  subject: string | null;
}

/**
 * The thread root (PRD §5.3.6): the first of our own Message-IDs in
 * References / In-Reply-To that went out on this same address. A reply to an
 * answer joins that answer's thread. Otherwise the inbound mail roots a new one.
 */
async function threadRoot(addr: AddressRow, refs: string[], inboundId: string): Promise<Root> {
  for (const id of refs) {
    if (!OUR_ROOT.test(id)) continue;
    const row = (await getDb().get(
      "SELECT thread_root, subject_sent FROM nest_email_log WHERE message_id = ? AND address_id = ? AND nest_id = ? AND user_id = ? AND kind <> 'in' LIMIT 1",
      [id, addr.id, addr.nest_id, addr.user_id],
    )) as { thread_root: string | null; subject_sent: string | null } | undefined;
    if (!row) continue;
    if (row.thread_root) {
      const top = (await getDb().get("SELECT subject_sent FROM nest_email_log WHERE message_id = ? AND address_id = ? AND kind <> 'in' LIMIT 1", [row.thread_root, addr.id])) as
        | { subject_sent: string | null }
        | undefined;
      return { id: row.thread_root, subject: top?.subject_sent ?? row.subject_sent ?? null };
    }
    return { id, subject: row.subject_sent };
  }
  return { id: inboundId, subject: null };
}

const subjectFor = (root: Root, nestName: string) =>
  root.subject ? `Re: ${root.subject.replace(/^(Re:\s*)+/i, "")}` : `Re: Your question to "${nestName.replace(/[\r\n"]+/g, " ").trim()}"`;

/**
 * The thread's earlier questions and answers, for the turn's fence. An answer
 * that cited a document the person can no longer open is left out; its
 * question stays.
 */
async function threadConversation(addr: AddressRow, userId: string, rootId: string, exceptId: string): Promise<string> {
  const rows = (await getDb().all(
    `SELECT question_text, answer_text, cited_json FROM nest_email_log
      WHERE kind = 'in' AND verdict = 'answered' AND address_id = ? AND user_id = ? AND nest_id = ? AND thread_root = ? AND id <> ?
      ORDER BY created_at DESC LIMIT ${CONVERSATION_PAIRS}`,
    [addr.id, userId, addr.nest_id, rootId, exceptId],
  )) as Array<{ question_text: string | null; answer_text: string | null; cited_json: string | null }>;
  if (!rows.length) return "";
  const email = ((await getDb().get("SELECT email FROM users WHERE id = ?", [userId])) as { email?: string } | undefined)?.email ?? "";
  const pairs: string[] = [];
  let total = 0;
  for (const r of rows) {
    let answer = r.answer_text ?? "";
    let cited: string[] = [];
    try {
      cited = JSON.parse(r.cited_json ?? "[]") as string[];
    } catch {
      cited = [];
    }
    for (const id of cited) {
      const exists = await getDb().get("SELECT 1 AS x FROM node_index WHERE nest_id = ? AND node_id = ?", [addr.nest_id, id]);
      if (!exists || !(await canOpenNode(addr.nest_id, id, userId, email))) {
        answer = "";
        break;
      }
    }
    const pair = `Question: ${(r.question_text ?? "").replace(/\s+/g, " ").trim()}${answer ? `\nAnswer: ${answer.replace(/\s+/g, " ").trim()}` : ""}`;
    if (total + pair.length > CONVERSATION_CHARS) break;
    pairs.unshift(pair);
    total += pair.length;
  }
  return pairs.join("\n");
}

// ─── Sending ────────────────────────────────────────────────────────────

interface ReplyCtx {
  log: InboundLog;
  addr: AddressRow;
  address: string;
  /** The sender, lowercased. */
  from: string;
  inboundId: string;
  root: Root;
  nestName: string;
  base: string;
}

interface Outgoing {
  subject: string;
  text: string;
  html: string;
  replyTo: string | null;
  references: boolean;
  unsubscribe: string | null;
  secrets: string[];
  kind: "answer" | "refusal";
  /** Sent to the address's owner (everything but not_yours). */
  toOwner: boolean;
}

async function send(ctx: ReplyCtx, to: string, o: Outgoing): Promise<string> {
  const domain = (lower(fromAddress(config.NOTIFY_EMAIL_FROM ?? "")).split("@")[1] || (ctx.base ? new URL(ctx.base).host : "localhost")).replace(/[^\w.-]/g, "");
  const messageId = `<nest-${randomUUID()}@${domain}>`;
  const headers: Record<string, string> = { "Auto-Submitted": "auto-replied", "In-Reply-To": ctx.inboundId };
  if (o.kind === "answer") headers["X-Auto-Response-Suppress"] = "All";
  if (o.references) headers.References = ctx.root.id === ctx.inboundId ? ctx.inboundId : `${ctx.root.id} ${ctx.inboundId}`;
  if (o.unsubscribe) {
    headers["List-Unsubscribe"] = `<${o.unsubscribe}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  const outcome = await sendEmailToRecipient(
    to,
    { subject: o.subject, text: o.text, html: o.html, fromName: "ContextNest", messageId, ...(o.replyTo ? { replyTo: o.replyTo } : {}), headers, secrets: o.secrets },
    { nestId: ctx.addr.nest_id },
  );
  // Our own row: what a later reply on this address threads on, and what the refusal limits count.
  await getDb().run(
    "INSERT INTO nest_email_log (id, kind, nest_id, user_id, address_id, thread_root, message_id, subject_sent, verdict, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      randomUUID(),
      o.kind,
      ctx.addr.nest_id,
      o.toOwner ? ctx.addr.user_id : null,
      ctx.addr.id,
      ctx.root.id,
      messageId,
      o.subject,
      outcome,
      o.kind === "refusal" ? to.toLowerCase() : null,
      now(),
    ],
  );
  return outcome;
}

/**
 * Over a refusal limit (PRD §5.3.10): 1 per sender per nest per hour, 5 per
 * address per hour, EMAIL_REFUSALS_PER_SERVER_HOUR per server, and 10
 * `not_yours` per sender domain per day. Refusal rows keep the recipient in
 * `reason`.
 */
async function overRefusalLimit(ctx: ReplyCtx, kind: RefusalKind): Promise<boolean> {
  const db = getDb();
  const n = async (sql: string, params: string[]) => Number(((await db.get(sql, params)) as { n?: number } | undefined)?.n ?? 0);
  const since = hourAgo();
  if ((await n("SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'refusal' AND reason = ? AND nest_id = ? AND created_at >= ?", [ctx.from, ctx.addr.nest_id, since])) >= 1) return true;
  if ((await n("SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'refusal' AND address_id = ? AND created_at >= ?", [ctx.addr.id, since])) >= 5) return true;
  if ((await n("SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'refusal' AND created_at >= ?", [since])) >= config.EMAIL_REFUSALS_PER_SERVER_HOUR) return true;
  if (kind === "not_yours") {
    const domain = ctx.from.split("@")[1] ?? "";
    const day = new Date(Date.now() - 86_400_000).toISOString();
    if ((await n("SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'refusal' AND subject_sent = ? AND reason LIKE ? AND created_at >= ?", [NOT_YOURS_SUBJECT, `%@${domain}`, day])) >= 10) return true;
  }
  return false;
}

const NOT_YOURS_SUBJECT = "Your email wasn't answered";

/** Send (or suppress) a refusal and write the verdict. */
async function refuse(ctx: ReplyCtx, kind: RefusalKind, message?: string, o: { limited?: boolean } = {}): Promise<void> {
  if (o.limited !== false && (await overRefusalLimit(ctx, kind))) return ctx.log.finish(kind, "refusal_suppressed");
  if (kind === "not_yours") {
    const { text, html } = renderRefusal({ kind, nestName: "", openUrl: "", unsubscribeUrl: null, replies: false });
    const sent = await send(ctx, ctx.from, { subject: NOT_YOURS_SUBJECT, text, html, replyTo: null, references: false, unsubscribe: null, secrets: [ctx.address.split("@")[0]], kind: "refusal", toOwner: false });
    return ctx.log.finish(kind, sent === "sent" ? null : `send_${sent}`);
  }
  // The person opted out of this nest: no refusals (answers still go).
  if (kind !== "failed" && (await isOptedOut(ctx.addr.nest_id, ctx.addr.user_id))) return ctx.log.finish(kind, "opted_out");
  const token = await unsubscribeToken(ctx.addr.nest_id, ctx.addr.user_id);
  if (!token || !ctx.base) return ctx.log.finish(kind, "no_base_url");
  const unsubscribeUrl = `${ctx.base}/email/unsubscribe/${token}`;
  const replies = kind === "capped" || kind === "empty";
  const { text, html } = renderRefusal({ kind, nestName: ctx.nestName, openUrl: docLink(ctx.addr.nest_id, undefined, ctx.base), message, unsubscribeUrl, replies });
  const sent = await send(ctx, ctx.from, {
    subject: subjectFor(ctx.root, ctx.nestName),
    text,
    html,
    replyTo: replies ? ctx.address : null,
    references: true,
    unsubscribe: unsubscribeUrl,
    secrets: [token, ctx.address.split("@")[0]],
    kind: "refusal",
    toOwner: true,
  });
  return ctx.log.finish(kind, sent === "sent" ? null : `send_${sent}`);
}
