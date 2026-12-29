/**
 * Service desk (ticket "Service desk back end in Community"): email to a
 * nest's help address becomes a service request that threads, gets replies
 * and is driven by MCP.
 *
 * Built on Email a nest (4.7): the same SES → SNS route, verifier and
 * `nest_email_log` (inbound.ts hands a mail here when an envelope recipient
 * is a help address), the same outbound mailer, and the task/board model — a
 * request is a task node `nodes/requests/sr-<n>` tagged `#service-request`
 * and `#sr:<status>` on the "Service requests" board, numbered from the
 * nest's ticket counters. Status, assignee and priority live on the node
 * (so the board, My Work and every task tool see them); the mail side
 * (requester, SLA clock, thread, held mail) is in the tables of migration 131.
 *
 * Every message is also appended to the node (one version each), so the
 * nest's history and access rules cover the thread. Customer text is quoted
 * and never notifies @mentions.
 *
 * Access: reading needs a person added to the nest (no visibility-only
 * reader); reply, set and note need write; settings need the owner or an
 * admin. A read-only credential reads.
 */
import { randomUUID } from "node:crypto";
import type { Address } from "postal-mime";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { sendEmailToRecipient } from "../notify/email.js";
import { escapeHtml } from "../notify/email-render.js";
import { contentPermission, permissionLevel, resolveNestAccess } from "../shared/access.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { allocateTicketNumber } from "../nodes/ticket-numbers.js";
import { htmlToText, startsQuote } from "./answer.js";
import { mayChangeNestEmailReplies } from "./member.js";
import { nestTakesEmail } from "./replies.js";
import {
  addBusinessMinutes,
  businessMinutesBetween,
  DEFAULT_FIRST_REPLY_MINUTES,
  DEFAULT_NEXT_REPLY_MINUTES,
  slaState,
  type SlaState,
} from "./sla.js";

// ─── Constants ──────────────────────────────────────────────────────────

export const SERVICE_REQUEST_TAG = "#service-request";
export const STATUS_NAMESPACE = "sr";
export const SERVICE_DESK_STATUSES = ["new", "in_progress", "waiting", "resolved"] as const;
export type ServiceStatus = (typeof SERVICE_DESK_STATUSES)[number];
const STATUS_TAG: Record<ServiceStatus, string> = {
  new: "#sr:new",
  in_progress: "#sr:in-progress",
  waiting: "#sr:waiting",
  resolved: "#sr:resolved",
};
const STATUS_LABEL: Record<ServiceStatus, string> = {
  new: "New",
  in_progress: "In progress",
  waiting: "Waiting on customer",
  resolved: "Resolved",
};
export const SERVICE_BOARD_NAME = "Service requests";
const REQUEST_FOLDER = "requests";
/** The counter key in nest_ticket_counters: not a valid task prefix, so it never meets one. */
const COUNTER = "service-request";
/** The help address's local part. */
export const INTAKE_LOCAL = "help";

/** Stored email text, per message. Longer text is cut, and says so. */
export const SD_TEXT_MAX = 20_000;
export const SD_SUBJECT_MAX = 200;
/** A reply or note a person writes. */
export const SD_WRITE_MAX = 20_000;
/** An attachment at or over this is refused with a note (EX-9). */
export const SD_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** Images up to this are kept in the nest's asset store (D1); the rest are listed. */
const SD_IMAGE_KEEP_BYTES = 10 * 1024 * 1024;
const KEEP_IMAGE = /^image\/(png|jpe?g|gif|webp)$/i;
/** Inbound mails one sender may send one nest in an hour before the rest are a loop. */
const SENDER_PER_HOUR = 20;
const MAX_DOMAINS = 50;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL_RE = /^[^\s@<>",]+@[^\s@<>",]+$/;
const CITATION = /\s?\[\d{1,3}\](?!\()/g;

export const NO_TEXT_NOTE = "This nest doesn't store email text, so there's no text to read. Hootie can't suggest an answer.";
export const SD_OFF = "The service desk isn't on for this nest.";
export const SD_NOT_FOUND = "Request not found.";
export const SD_READ_REFUSAL = "Only people added to this nest can see its service requests.";
export const SD_WRITE_REFUSAL = "Replying, adding notes and changing requests needs write access to this nest.";
export const SD_ADMIN_REFUSAL = "Only the nest's owner or an admin can change the service desk settings.";
/** Customer email, names and notes must never reach a reader outside the nest. */
export const SD_PRIVATE_ONLY = "The service desk works only in a private nest: requests hold customers' emails. Make the nest private first.";
export const SD_KEEPS_PRIVATE = "This nest runs a service desk, so it stays private: requests hold customers' emails. Turn the service desk off first.";
export const SD_NO_PUBLIC_LINK = "Service requests hold customers' emails, so they can't be published to the web.";
/** A plain addr-spec: no quotes, commas, spaces or angle brackets (N-5). */
export const PLAIN_ADDRESS = /^[^\s"<>,@]+@[^\s"<>,@]+$/;
/** Open held emails a nest keeps; past it, new ones are refused. */
export const SD_HELD_MAX = 500;
/** One Message-ID, as a reply header carries it: longer ids are dropped. */
const MESSAGE_ID_MAX = 250;

const now = () => new Date().toISOString();
const lower = (s: unknown) => String(s ?? "").trim().toLowerCase();

// ─── Server switch ──────────────────────────────────────────────────────

/** The server can take service desk mail: the switch, a domain and the inbound topic. */
export function serviceDeskConfigured(): boolean {
  return config.SERVICE_DESK_ENABLED && !!config.SERVICE_DESK_DOMAIN && !!config.EMAIL_INBOUND_TOPIC_ARN;
}

// ─── Settings ───────────────────────────────────────────────────────────

interface DeskRow {
  nest_id: string;
  enabled: number;
  intake_slug: string;
  senders: string;
  domains_json: string;
  store_text: number;
  auto_ack: number;
  first_reply_minutes: number;
  next_reply_minutes: number;
  board_id: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface DeskSettings {
  enabled: boolean;
  /** The server is set up for it (switch, domain, inbound topic). */
  available: boolean;
  address: string;
  senders: "any" | "domains";
  domains: string[];
  store_text: boolean;
  auto_ack: boolean;
  first_reply_minutes: number;
  next_reply_minutes: number;
  board_id: string | null;
}

const parseDomains = (raw: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((d) => typeof d === "string") : [];
  } catch {
    return [];
  }
};

export const intakeAddress = (slug: string) => `${INTAKE_LOCAL}@${slug}.${config.SERVICE_DESK_DOMAIN || "localhost"}`;

async function deskRow(nestId: string): Promise<DeskRow | undefined> {
  return (await getDb().get("SELECT * FROM service_desks WHERE nest_id = ?", [nestId])) as DeskRow | undefined;
}

const slugPart = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");

/** A slug for the nest's help address, unique server-wide (not saved). */
async function proposeSlug(nestId: string): Promise<string> {
  const n = (await getDb().get("SELECT name, slug FROM nests WHERE id = ?", [nestId])) as { name: string; slug: string } | undefined;
  const base = slugPart(n?.slug || n?.name || "") || `nest-${nestId.slice(0, 8)}`;
  for (let i = 1; i < 1000; i++) {
    const slug = i === 1 ? base : `${base.slice(0, 36)}-${i}`;
    const taken = await getDb().get("SELECT 1 AS x FROM service_desks WHERE intake_slug = ? AND nest_id <> ?", [slug, nestId]);
    if (!taken) return slug;
  }
  return `nest-${nestId.replace(/-/g, "").slice(0, 16)}`;
}

function view(row: DeskRow | undefined, slug: string): DeskSettings {
  return {
    enabled: !!row && Number(row.enabled) === 1,
    available: serviceDeskConfigured(),
    address: intakeAddress(row?.intake_slug ?? slug),
    senders: row?.senders === "domains" ? "domains" : "any",
    domains: parseDomains(row?.domains_json),
    store_text: row ? Number(row.store_text) === 1 : true,
    auto_ack: row ? Number(row.auto_ack) === 1 : true,
    first_reply_minutes: Number(row?.first_reply_minutes ?? DEFAULT_FIRST_REPLY_MINUTES),
    next_reply_minutes: Number(row?.next_reply_minutes ?? DEFAULT_NEXT_REPLY_MINUTES),
    board_id: row?.board_id ?? null,
  };
}

export async function getDeskSettings(nestId: string): Promise<DeskSettings> {
  const row = await deskRow(nestId);
  return view(row, row ? row.intake_slug : await proposeSlug(nestId));
}

export interface DeskSettingsPatch {
  enabled?: unknown;
  senders?: unknown;
  domains?: unknown;
  store_text?: unknown;
  auto_ack?: unknown;
  first_reply_minutes?: unknown;
  next_reply_minutes?: unknown;
}

const SETTING_KEYS = ["enabled", "senders", "domains", "store_text", "auto_ack", "first_reply_minutes", "next_reply_minutes"] as const;
export const settingsPatchGiven = (p: Record<string, unknown>) => SETTING_KEYS.some((k) => p[k] !== undefined && p[k] !== null);

function minutesArg(v: unknown, name: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 15 || n > 10 * 540) throw new ValidationError(`${name} must be whole business minutes from 15 to 5400 (10 business days).`);
  return n;
}

/** Is the desk on for this nest? (The nest then stays private and API-only publishing is refused.) */
export async function deskIsOn(nestId: string): Promise<boolean> {
  const r = (await getDb().get("SELECT enabled FROM service_desks WHERE nest_id = ?", [nestId])) as { enabled?: number } | undefined;
  return Number(r?.enabled ?? 0) === 1;
}

/** Is this asset an image kept from a request's email? */
export async function isRequestAsset(nestId: string, name: string): Promise<boolean> {
  return !!(await getDb().get("SELECT 1 AS x FROM service_request_assets WHERE nest_id = ? AND asset_name = ?", [nestId, name]));
}

/** Mark a request's kept images, so only the nest's members are served them. */
async function recordAssets(nestId: string, number: number, atts: AttachmentNote[]): Promise<void> {
  for (const a of atts) {
    const name = a.outcome === "kept" && a.url ? a.url.split("/").pop() : undefined;
    if (!name) continue;
    await getDb().run("INSERT INTO service_request_assets (nest_id, asset_name, number) VALUES (?, ?, ?) ON CONFLICT (nest_id, asset_name) DO NOTHING", [
      nestId,
      name,
      number,
    ]);
  }
}

/** Is this node a service request's document? */
export async function isRequestNode(nestId: string, nodeId: string): Promise<boolean> {
  return !!(await getDb().get("SELECT 1 AS x FROM service_requests WHERE nest_id = ? AND node_id = ?", [nestId, nodeId]));
}

/** Save settings (owner/admin; the caller checks). Turning it on makes the board once. */
export async function updateDeskSettings(nestId: string, user: { id: string; email: string }, patch: DeskSettingsPatch): Promise<DeskSettings> {
  const bool = (v: unknown, name: string) => {
    if (typeof v !== "boolean") throw new ValidationError(`${name} must be true or false.`);
    return v ? 1 : 0;
  };
  const fields: Record<string, string | number> = {};
  if (patch.enabled !== undefined) fields.enabled = bool(patch.enabled, "enabled");
  if (patch.store_text !== undefined) fields.store_text = bool(patch.store_text, "store_text");
  if (patch.auto_ack !== undefined) fields.auto_ack = bool(patch.auto_ack, "auto_ack");
  if (patch.senders !== undefined) {
    if (patch.senders !== "any" && patch.senders !== "domains") throw new ValidationError('senders must be "any" or "domains".');
    fields.senders = patch.senders;
  }
  if (patch.domains !== undefined) {
    if (!Array.isArray(patch.domains)) throw new ValidationError("domains must be a list of domains, such as [\"acme.com\"].");
    const list = [...new Set(patch.domains.map((d) => lower(d).replace(/^@/, "")))];
    if (list.length > MAX_DOMAINS) throw new ValidationError(`At most ${MAX_DOMAINS} domains.`);
    const bad = list.find((d) => !DOMAIN_RE.test(d));
    if (bad !== undefined) throw new ValidationError(`"${bad}" isn't a domain. Use the part after the @, such as acme.com.`);
    fields.domains_json = JSON.stringify(list);
  }
  if (patch.first_reply_minutes !== undefined) fields.first_reply_minutes = minutesArg(patch.first_reply_minutes, "first_reply_minutes");
  if (patch.next_reply_minutes !== undefined) fields.next_reply_minutes = minutesArg(patch.next_reply_minutes, "next_reply_minutes");
  const db = getDb();
  if (fields.enabled === 1) {
    const nest = (await db.get("SELECT visibility FROM nests WHERE id = ?", [nestId])) as { visibility?: string } | undefined;
    const { isNestHeadless } = await import("../auth/headless.js");
    if (nest?.visibility !== "private" || (await isNestHeadless(nestId))) throw new ConflictError(SD_PRIVATE_ONLY);
  }
  if (!(await deskRow(nestId))) {
    await db.run(
      "INSERT INTO service_desks (nest_id, intake_slug, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (nest_id) DO NOTHING",
      [nestId, await proposeSlug(nestId), user.email, now()],
    );
  }
  const keys = Object.keys(fields);
  if (keys.length) {
    await db.run(`UPDATE service_desks SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE nest_id = ?`, [
      ...keys.map((k) => fields[k]),
      user.email,
      now(),
      nestId,
    ]);
  }
  const row = (await deskRow(nestId))!;
  if (Number(row.enabled) === 1) await ensureBoard(nestId, user.id, row);
  return getDeskSettings(nestId);
}

/** The "Service requests" board: columns are the `sr:` status tags. Made once. */
async function ensureBoard(nestId: string, userId: string, row: DeskRow): Promise<void> {
  if (row.board_id && (await getDb().get("SELECT 1 AS x FROM boards WHERE id = ? AND nest_id = ?", [row.board_id, nestId]))) return;
  const { createBoard } = await import("../nests/board-service.js");
  const board = await createBoard(nestId, userId, {
    name: SERVICE_BOARD_NAME,
    config: { dimension: "tag", tagNamespace: STATUS_NAMESPACE, filterTags: ["service-request"], tasksOnly: true },
  });
  await getDb().run("UPDATE service_desks SET board_id = ? WHERE nest_id = ?", [board.id, nestId]);
}

// ─── Access ─────────────────────────────────────────────────────────────

export interface DeskCaller {
  userId: string;
  email: string;
  /** A read-only credential (key or OAuth grant). */
  capability?: "read" | "write";
}

async function level(nestId: string, caller: DeskCaller): Promise<{ read: boolean; write: boolean }> {
  if (config.AUTH_MODE === "open") return { read: true, write: caller.capability !== "read" };
  const access = await resolveNestAccess(nestId, caller.userId).catch(() => null);
  if (!access || access.isPublicReader) return { read: false, write: false };
  const p = contentPermission(access, caller.capability);
  return { read: permissionLevel(p) >= permissionLevel("read"), write: permissionLevel(p) >= permissionLevel("write") };
}

export async function requireDeskRead(nestId: string, caller: DeskCaller): Promise<void> {
  if (!(await level(nestId, caller)).read) throw new NotFoundError(SD_READ_REFUSAL);
}
export async function requireDeskWrite(nestId: string, caller: DeskCaller): Promise<void> {
  const l = await level(nestId, caller);
  if (!l.read) throw new NotFoundError(SD_READ_REFUSAL);
  if (!l.write) throw new ForbiddenError(SD_WRITE_REFUSAL);
}
export async function requireDeskAdmin(nestId: string, caller: DeskCaller): Promise<void> {
  if (caller.capability === "read") throw new ForbiddenError(SD_ADMIN_REFUSAL);
  if (config.AUTH_MODE === "open") return;
  if (!(await mayChangeNestEmailReplies(nestId, caller.userId))) throw new ForbiddenError(SD_ADMIN_REFUSAL);
}

// ─── Requests: rows and node ────────────────────────────────────────────

interface RequestRow {
  nest_id: string;
  number: number;
  node_id: string;
  requester_email: string;
  requester_name: string | null;
  subject: string;
  created_at: string;
  updated_at: string;
  first_reply_at: string | null;
  last_customer_at: string | null;
  sla_kind: string | null;
  sla_due_at: string | null;
  sla_paused_minutes: number | null;
}

interface NodeBits {
  status: ServiceStatus;
  assignee: string | null;
  priority: string | null;
  tags: string[];
  archived: boolean;
}

function nodeBits(frontmatterJson: string | null | undefined): NodeBits {
  let fm: { tags?: unknown; metadata?: Record<string, unknown>; archived?: unknown } = {};
  try {
    fm = JSON.parse(frontmatterJson ?? "{}");
  } catch {
    fm = {};
  }
  const tags = Array.isArray(fm.tags) ? (fm.tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
  const statusTag = tags.map((t) => t.replace(/^#/, "").toLowerCase()).find((t) => t.startsWith(`${STATUS_NAMESPACE}:`));
  const key = (statusTag?.slice(STATUS_NAMESPACE.length + 1) ?? "new").replace(/-/g, "_");
  const status = (SERVICE_DESK_STATUSES as readonly string[]).includes(key) ? (key as ServiceStatus) : "new";
  const meta = fm.metadata ?? {};
  return {
    status,
    assignee: typeof meta.assignee === "string" ? meta.assignee : null,
    priority: typeof meta.priority === "string" ? meta.priority : null,
    tags,
    archived: !!fm.archived,
  };
}

async function readNodeBits(nestId: string, nodeId: string): Promise<NodeBits> {
  const r = (await getDb().get("SELECT frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as
    | { frontmatter_json: string }
    | undefined;
  return nodeBits(r?.frontmatter_json);
}

/** "SR-12", "sr-12", "12" or 12 → 12. */
export function parseRequestRef(ref: unknown): number | null {
  const m = /^(?:\[?sr-)?(\d{1,9})\]?$/i.exec(String(ref ?? "").trim());
  return m ? Number(m[1]) : null;
}

async function requestRow(nestId: string, ref: unknown): Promise<RequestRow> {
  const n = parseRequestRef(ref);
  const row = n === null ? undefined : ((await getDb().get("SELECT * FROM service_requests WHERE nest_id = ? AND number = ?", [nestId, n])) as RequestRow | undefined);
  if (!row) throw new NotFoundError(SD_NOT_FOUND);
  return row;
}

async function nestOwnerEmail(nestId: string): Promise<string> {
  const r = (await getDb().get("SELECT u.email FROM nests n JOIN users u ON u.id = n.user_id WHERE n.id = ?", [nestId])) as { email: string } | undefined;
  return r?.email ?? "admin@localhost";
}

/** Team text, quoted, so nothing in it becomes a heading or front matter. */
const quote = (text: string) =>
  text
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/**
 * Customer text as one fenced block: nothing in it renders — no image (a
 * tracking pixel), no link, no [[wikilink]], no heading. The fence is longer
 * than any backtick run in the text, so a fence inside can't close it.
 */
export function fenceText(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/** One line of customer text (a name, a subject) inline: markdown characters escaped. */
export const escapeMd = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/[\\`*_{}[\]()#+\-.!|<>~^=:]/g, (c) => `\\${c}`);

const stamp = (iso: string) => iso.replace("T", " ").slice(0, 16) + " UTC";

async function appendToNode(nestId: string, nodeId: string, section: string, writer: string, mentions: boolean): Promise<void> {
  const { updateNode } = await import("../nodes/service.js");
  await updateNode(nestId, nodeId, { append: section, client: { agent: "service-desk" } }, writer, { notifyMentions: mentions });
}

async function addMessage(
  nestId: string,
  number: number,
  m: { kind: "in" | "ack" | "reply" | "note" | "event"; author: string | null; body: string | null; meta?: Record<string, unknown> | null; messageId?: string | null; at?: string },
): Promise<string> {
  const id = randomUUID();
  await getDb().run(
    "INSERT INTO service_request_messages (id, nest_id, number, kind, author, body, meta_json, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, nestId, number, m.kind, m.author, m.body, m.meta ? JSON.stringify(m.meta) : null, m.messageId ?? null, m.at ?? now()],
  );
  return id;
}

async function setSla(nestId: string, number: number, fields: Partial<Pick<RequestRow, "sla_kind" | "sla_due_at" | "sla_paused_minutes" | "first_reply_at" | "last_customer_at">>) {
  const keys = Object.keys(fields) as Array<keyof typeof fields>;
  await getDb().run(`UPDATE service_requests SET ${[...keys.map((k) => `${k} = ?`), "updated_at = ?"].join(", ")} WHERE nest_id = ? AND number = ?`, [
    ...keys.map((k) => (fields[k] ?? null) as string | number | null),
    now(),
    nestId,
    number,
  ]);
}

// ─── Inbound mail (called by inbound.ts) ────────────────────────────────

/** The nest whose help address is among the envelope recipients, if any. */
export async function deskForRecipients(recipients: string[]): Promise<{ nestId: string; address: string } | null> {
  const domain = config.SERVICE_DESK_DOMAIN;
  if (!config.SERVICE_DESK_ENABLED || !domain) return null;
  for (const r of recipients) {
    const [local, host] = lower(r).split("@");
    if (local !== INTAKE_LOCAL || !host?.endsWith(`.${domain}`)) continue;
    const slug = host.slice(0, -(domain.length + 1));
    if (!slug || slug.includes(".")) continue;
    const row = (await getDb().get("SELECT nest_id FROM service_desks WHERE intake_slug = ?", [slug])) as { nest_id: string } | undefined;
    if (row) return { nestId: row.nest_id, address: intakeAddress(slug) };
  }
  return null;
}

/** Mail from a help address (or the desk's domain) is ours: never taken in. */
export function isDeskDomain(from: string): boolean {
  const domain = config.SERVICE_DESK_DOMAIN;
  return !!domain && (from.endsWith(`@${domain}`) || from.endsWith(`.${domain}`));
}

export interface AttachmentNote {
  filename: string;
  content_type: string;
  bytes: number;
  /** kept: in the nest's asset store (url); listed: named only; refused: over the size limit. */
  outcome: "kept" | "listed" | "refused";
  url?: string;
  note?: string;
}

export interface DeskMail {
  from: string;
  fromName: string | null;
  subject: string;
  /** Sanitized text, or "" when there is none. */
  text: string;
  cut: boolean;
  messageId: string;
  refs: string[];
  attachments: Array<{ filename: string; mimeType: string; content: ArrayBuffer | Uint8Array | string }>;
}

/** Plain text from a parsed mail: HTML sanitized to text, quoted history cut, length capped. */
export function deskText(textPart: string | undefined, htmlPart: string | undefined): { text: string; cut: boolean } {
  const raw = textPart?.trim() ? textPart : htmlPart ? htmlToText(htmlPart) : "";
  // htmlToText decodes entities last, so `&lt;script&gt;` comes back as a tag: drop any left.
  const clean = raw
    .replace(/<\/?[a-z!][^>]*>/gi, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n");
  // The quoted history and signature go (the same rule as an emailed question), not the length.
  const lines = clean.split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length && !startsQuote(lines, i); i++) kept.push(lines[i]);
  const above = kept.join("\n").trim();
  const body = above || clean.trim();
  if (body.length <= SD_TEXT_MAX) return { text: body, cut: false };
  return { text: body.slice(0, SD_TEXT_MAX), cut: true };
}

export const cleanSubject = (s: string | undefined) => {
  const one = String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return (one || "(no subject)").slice(0, SD_SUBJECT_MAX);
};

export function displayName(from: Address | undefined): string | null {
  const n = from && "name" in from ? String(from.name ?? "").replace(/[\r\n<>"]+/g, " ").trim() : "";
  return n ? n.slice(0, 120) : null;
}

/** Senders allowed by the nest's list (any, or the domain is listed; subdomains count). */
function senderAllowed(row: DeskRow, from: string): boolean {
  if (row.senders !== "domains") return true;
  const domain = from.split("@")[1] ?? "";
  return parseDomains(row.domains_json).some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** The request a mail threads onto, only ever the sender's own: its reply headers first, then `[SR-n]` in the subject. */
async function threadOf(nestId: string, mail: DeskMail): Promise<RequestRow | null> {
  const ids = [...new Set(mail.refs)].slice(0, 50);
  if (ids.length) {
    const hit = (await getDb().get(
      `SELECT number FROM service_request_messages WHERE nest_id = ? AND message_id IN (${ids.map(() => "?").join(", ")}) ORDER BY created_at DESC LIMIT 1`,
      [nestId, ...ids],
    )) as { number: number } | undefined;
    const row = hit
      ? ((await getDb().get("SELECT * FROM service_requests WHERE nest_id = ? AND number = ?", [nestId, hit.number])) as RequestRow | undefined)
      : undefined;
    // Reply headers are easy to copy: only the requester threads by them.
    if (row && lower(row.requester_email) === mail.from) return row;
  }
  const m = /\[SR-(\d{1,9})\]/i.exec(mail.subject);
  if (m) {
    const row = (await getDb().get("SELECT * FROM service_requests WHERE nest_id = ? AND number = ?", [nestId, Number(m[1])])) as RequestRow | undefined;
    if (row && lower(row.requester_email) === mail.from) return row;
  }
  return null;
}

export type DeskVerdict = { verdict: "request" | "threaded" | "held" | "unavailable" | "loop" | "duplicate"; reason?: string; number?: number };

/**
 * One authenticated-or-not mail to a help address. `authenticated` is
 * inbound.ts's step h (DMARC pass, one From, no differing Sender): a mail
 * that fails it is held, never a request (EX-9).
 */
export async function intakeDeskMail(nestId: string, address: string, mail: DeskMail, authenticated: boolean): Promise<DeskVerdict> {
  const row = await deskRow(nestId);
  if (!row || Number(row.enabled) !== 1 || !(await nestTakesEmail(nestId))) return { verdict: "unavailable" };
  // A redelivered or resent mail with a Message-ID we already took.
  const db = getDb();
  if (
    (await db.get("SELECT 1 AS x FROM service_request_messages WHERE nest_id = ? AND message_id = ?", [nestId, mail.messageId])) ||
    (await db.get("SELECT 1 AS x FROM service_desk_held WHERE nest_id = ? AND message_id = ?", [nestId, mail.messageId]))
  ) {
    return { verdict: "duplicate" };
  }
  // Held mail counts too: a sender can't fill the held list faster than the desk.
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const taken = (await db.get(
    "SELECT COUNT(*) AS n FROM service_request_messages WHERE nest_id = ? AND kind = 'in' AND author = ? AND created_at >= ?",
    [nestId, mail.from, since],
  )) as { n?: number } | undefined;
  const held = (await db.get("SELECT COUNT(*) AS n FROM service_desk_held WHERE nest_id = ? AND from_email = ? AND received_at >= ?", [
    nestId,
    mail.from || "(unknown)",
    since,
  ])) as { n?: number } | undefined;
  if (Number(taken?.n ?? 0) + Number(held?.n ?? 0) >= SENDER_PER_HOUR) return { verdict: "loop", reason: "sender_rate" };

  if (!authenticated) {
    if (!(await hold(nestId, row, mail, "unauthenticated"))) return { verdict: "loop", reason: "held_full" };
    return { verdict: "held", reason: "unauthenticated" };
  }
  const thread = await threadOf(nestId, mail);
  if (!thread && !senderAllowed(row, mail.from)) {
    if (!(await hold(nestId, row, mail, "not_allowed"))) return { verdict: "loop", reason: "held_full" };
    return { verdict: "held", reason: "not_allowed" };
  }
  try {
    if (thread) {
      await threadCustomerMail(nestId, row, thread, mail);
      return { verdict: "threaded", number: thread.number };
    }
    return { verdict: "request", number: await createRequest(nestId, row, address, mail) };
  } catch (err) {
    // SNS won't send it again. Unless its message was already saved, the team
    // gets it in the held list (an archived request, a document under review).
    if (await db.get("SELECT 1 AS x FROM service_request_messages WHERE nest_id = ? AND message_id = ?", [nestId, mail.messageId])) throw err;
    console.error("[service-desk] mail held after a failure", err instanceof Error ? err.name : "error");
    await hold(nestId, row, mail, "failed");
    return { verdict: "held", reason: "failed" };
  }
}

async function keepAttachments(nestId: string, row: DeskRow, mail: DeskMail): Promise<AttachmentNote[]> {
  const out: AttachmentNote[] = [];
  for (const a of mail.attachments.slice(0, 20)) {
    const bytes = typeof a.content === "string" ? Buffer.byteLength(a.content) : a.content.byteLength;
    const filename = String(a.filename || "attachment").replace(/[\r\n\\/]+/g, "_").slice(0, 120);
    const note: AttachmentNote = { filename, content_type: String(a.mimeType || "application/octet-stream").slice(0, 100), bytes, outcome: "listed" };
    if (bytes >= SD_ATTACHMENT_MAX_BYTES) {
      out.push({ ...note, outcome: "refused", note: "Over 25 MB: not kept. Ask the sender to share a link." });
      continue;
    }
    if (Number(row.store_text) === 1 && KEEP_IMAGE.test(note.content_type) && bytes <= SD_IMAGE_KEEP_BYTES && typeof a.content !== "string") {
      try {
        const { storeAsset } = await import("../nodes/upload-service.js");
        const ext = note.content_type.split("/")[1].replace("jpeg", "jpg");
        const stored = await storeAsset(nestId, { bytes: new Uint8Array(a.content as ArrayBuffer), filename: `${filename.replace(/\.[^.]*$/, "")}.${ext}`, kind: "image" });
        out.push({ ...note, outcome: "kept", url: stored.url });
        continue;
      } catch {
        /* listed instead */
      }
    }
    out.push({ ...note, note: Number(row.store_text) === 1 ? "Listed only: this kind of file isn't kept." : "Not kept: this nest doesn't store email content." });
  }
  return out;
}

function attachmentLines(list: AttachmentNote[]): string {
  if (!list.length) return "";
  const line = (a: AttachmentNote) =>
    a.outcome === "kept" ? `- ![${escapeMd(a.filename)}](${a.url})` : `- ${escapeMd(a.filename)} (${Math.ceil(a.bytes / 1024)} KB): ${a.note ?? ""}`;
  return `\n\nAttachments:\n${list.map(line).join("\n")}`;
}

const requesterLine = (mail: DeskMail) => escapeMd(mail.fromName ? `${mail.fromName} <${mail.from}>` : mail.from);

function customerSection(row: DeskRow, mail: DeskMail, at: string, atts: AttachmentNote[]): string {
  const body =
    Number(row.store_text) !== 1
      ? "_Email text isn't stored in this nest._"
      : mail.text
        ? fenceText(mail.text) + (mail.cut ? "\n\n_The email was longer; the rest wasn't stored._" : "")
        : "_The email had no text._";
  return `### Customer · ${requesterLine(mail)} · ${stamp(at)}\n\n${body}${attachmentLines(atts)}`;
}

async function createRequest(nestId: string, row: DeskRow, address: string, mail: DeskMail): Promise<number> {
  const { createNode } = await import("../nodes/service.js");
  const writer = await nestOwnerEmail(nestId);
  const at = now();
  const atts = await keepAttachments(nestId, row, mail);
  const due = new Date(addBusinessMinutes(Date.now(), Number(row.first_reply_minutes))).toISOString();
  for (let attempt = 0; ; attempt++) {
    const number = await allocateTicketNumber(nestId, COUNTER);
    const nodeId = `nodes/${REQUEST_FOLDER}/sr-${number}`;
    const head = [
      `**Requester:** ${requesterLine(mail)}`,
      `**Subject:** ${escapeMd(mail.subject)}`,
      `**Received at:** ${address}`,
    ].join("  \n");
    try {
      await createNode(
        nestId,
        {
          id: nodeId,
          title: `SR-${number}: ${mail.subject}`.slice(0, 200),
          content: `${head}\n\n${customerSection(row, mail, at, atts)}`,
          type: "task",
          tags: [SERVICE_REQUEST_TAG, STATUS_TAG.new],
          client: { agent: "service-desk" },
        },
        writer,
        { notifyMentions: false, creatorReviews: false },
      );
    } catch (err) {
      if (err instanceof ConflictError && attempt < 3) continue;
      throw err;
    }
    await recordAssets(nestId, number, atts);
    // The node, its row and the mail go together: one that can't be saved takes the node back out.
    try {
      await getDb().run(
        `INSERT INTO service_requests (nest_id, number, node_id, requester_email, requester_name, subject, created_at, updated_at, last_customer_at, sla_kind, sla_due_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'first', ?)`,
        [nestId, number, nodeId, mail.from, mail.fromName, mail.subject, at, at, at, due],
      );
      await addMessage(nestId, number, {
        kind: "in",
        author: mail.from,
        body: Number(row.store_text) === 1 ? mail.text : null,
        meta: { name: mail.fromName, subject: mail.subject, cut: mail.cut, attachments: atts },
        messageId: mail.messageId,
        at,
      });
    } catch (err) {
      const { deleteNode } = await import("../nodes/service.js");
      await deleteNode(nestId, nodeId, writer, { client: { agent: "service-desk" } }).catch(() => undefined);
      throw err;
    }
    if (Number(row.auto_ack) === 1 && PLAIN_ADDRESS.test(mail.from)) await sendAck(nestId, row, address, number, mail);
    return number;
  }
}

/** A fresh clock from now: the first reply when none went out yet, else the next one. */
function freshClock(row: DeskRow, req: RequestRow) {
  const minutes = Number(req.first_reply_at ? row.next_reply_minutes : row.first_reply_minutes);
  return { sla_kind: req.first_reply_at ? "next" : "first", sla_due_at: new Date(addBusinessMinutes(Date.now(), minutes)).toISOString(), sla_paused_minutes: null };
}

async function threadCustomerMail(nestId: string, row: DeskRow, req: RequestRow, mail: DeskMail): Promise<void> {
  const at = now();
  const atts = await keepAttachments(nestId, row, mail);
  await recordAssets(nestId, req.number, atts);
  // The message first, taken back when the document refuses it: a mail that
  // fails is held whole, so accepting it later never adds its text twice.
  const saved = await addMessage(nestId, req.number, {
    kind: "in",
    author: mail.from,
    body: Number(row.store_text) === 1 ? mail.text : null,
    meta: { name: mail.fromName, subject: mail.subject, cut: mail.cut, attachments: atts, threaded: true },
    messageId: mail.messageId,
    at,
  });
  try {
    await appendToNode(nestId, req.node_id, customerSection(row, mail, at, atts), await nestOwnerEmail(nestId), false);
  } catch (err) {
    await getDb().run("DELETE FROM service_request_messages WHERE id = ?", [saved]);
    throw err;
  }
  // The customer wrote: a reply is owed again. Resolved or waiting reopens (EX-2).
  // A reply already owed keeps its due time: writing again never moves it later.
  const bits = await readNodeBits(nestId, req.node_id);
  const owed = !!req.sla_due_at && bits.status !== "resolved" && bits.status !== "waiting";
  await setSla(nestId, req.number, { last_customer_at: at, ...(owed ? {} : freshClock(row, req)) });
  if (bits.status === "resolved" || bits.status === "waiting") {
    const to: ServiceStatus = bits.status === "resolved" ? (bits.assignee ? "in_progress" : "new") : "in_progress";
    await writeStatus(nestId, req.node_id, bits, to, await nestOwnerEmail(nestId));
    await addMessage(nestId, req.number, { kind: "event", author: null, body: `${bits.status === "resolved" ? "Reopened" : "Customer replied"}: ${STATUS_LABEL[to]}` });
  }
}

/** Hold a mail for the team; false when the held list is full. A mail we failed to save is held even then. */
async function hold(nestId: string, row: DeskRow, mail: DeskMail, reason: "not_allowed" | "unauthenticated" | "failed"): Promise<boolean> {
  const open = (await getDb().get("SELECT COUNT(*) AS n FROM service_desk_held WHERE nest_id = ? AND status = 'held'", [nestId])) as { n?: number } | undefined;
  if (reason !== "failed" && Number(open?.n ?? 0) >= SD_HELD_MAX) return false;
  const atts = mail.attachments.slice(0, 20).map((a) => ({
    filename: String(a.filename || "attachment").slice(0, 120),
    content_type: String(a.mimeType || "").slice(0, 100),
    bytes: typeof a.content === "string" ? Buffer.byteLength(a.content) : a.content.byteLength,
  }));
  await getDb().run(
    `INSERT INTO service_desk_held (id, nest_id, from_email, from_name, subject, body, meta_json, message_id, refs, reason, status, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?) ON CONFLICT (nest_id, message_id) DO NOTHING`,
    [
      randomUUID(),
      nestId,
      mail.from || "(unknown)",
      mail.fromName,
      mail.subject,
      Number(row.store_text) === 1 ? mail.text : null,
      JSON.stringify({ cut: mail.cut, attachments: atts }),
      mail.messageId,
      mail.refs.join(" ").slice(0, 4000),
      reason,
      now(),
    ],
  );
  return true;
}

// ─── Outbound ───────────────────────────────────────────────────────────

function mailDomain(): string {
  return (config.SERVICE_DESK_DOMAIN || "localhost").replace(/[^\w.-]/g, "");
}

async function threadIds(nestId: string, number: number): Promise<{ inReplyTo: string | null; references: string }> {
  const rows = (await getDb().all(
    "SELECT message_id, kind FROM service_request_messages WHERE nest_id = ? AND number = ? AND message_id IS NOT NULL ORDER BY created_at ASC",
    [nestId, number],
  )) as Array<{ message_id: string; kind: string }>;
  const ok = (id: string) => id.length <= MESSAGE_ID_MAX && /^<[^<>\s]+>$/.test(id);
  const ids = rows.map((r) => r.message_id).filter(ok);
  const lastIn = [...rows].reverse().find((r) => r.kind === "in" && ok(r.message_id))?.message_id ?? null;
  return { inReplyTo: lastIn, references: [...new Set(ids)].slice(-20).join(" ") };
}

const textToHtml = (t: string) =>
  `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#111827;">${escapeHtml(t)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px;">${p.replace(/\n/g, "<br>")}</p>`)
    .join("")}</div>`;

const reSubject = (number: number, subject: string) => `[SR-${number}] Re: ${subject.replace(/^(\[SR-\d+\]\s*)?(Re:\s*)*/i, "")}`;

async function sendDeskEmail(
  nestId: string,
  address: string,
  number: number,
  o: { to: string; subject: string; text: string; kind: "sd_ack" | "sd_reply"; nodeId: string },
): Promise<{ outcome: string; messageId: string }> {
  const nest = (await getDb().get("SELECT name FROM nests WHERE id = ?", [nestId])) as { name: string } | undefined;
  const messageId = `<sd-${randomUUID()}@${mailDomain()}>`;
  const ids = await threadIds(nestId, number);
  const headers: Record<string, string> = { "X-Auto-Response-Suppress": "All" };
  if (o.kind === "sd_ack") headers["Auto-Submitted"] = "auto-replied";
  if (ids.inReplyTo) headers["In-Reply-To"] = ids.inReplyTo;
  if (ids.references) headers.References = ids.references;
  const outcome = await sendEmailToRecipient(
    o.to,
    { subject: o.subject, text: o.text, html: textToHtml(o.text), fromName: (nest?.name ?? "Support").replace(/[\r\n"<>]+/g, " "), fromAddress: address, replyTo: address, messageId, headers },
    { nestId },
  );
  await getDb().run(
    "INSERT INTO nest_email_log (id, kind, nest_id, thread_root, message_id, subject_sent, verdict, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [randomUUID(), o.kind, nestId, o.nodeId, messageId, o.subject, outcome, o.to.toLowerCase(), now()],
  );
  return { outcome, messageId };
}

export function ackText(number: number, firstReplyMinutes: number): string {
  const hours = Math.round((firstReplyMinutes / 60) * 10) / 10;
  return [
    `We got your request. Its number is SR-${number}.`,
    `We reply within ${hours} business ${hours === 1 ? "hour" : "hours"} (Monday to Friday, 9 to 6 Eastern).`,
    "To add anything, reply to this email.",
  ].join("\n\n");
}

async function sendAck(nestId: string, row: DeskRow, address: string, number: number, mail: DeskMail): Promise<void> {
  const req = (await getDb().get("SELECT node_id FROM service_requests WHERE nest_id = ? AND number = ?", [nestId, number])) as { node_id: string };
  const text = ackText(number, Number(row.first_reply_minutes));
  const subject = reSubject(number, mail.subject);
  const sent = await sendDeskEmail(nestId, address, number, { to: mail.from, subject, text, kind: "sd_ack", nodeId: req.node_id });
  await addMessage(nestId, number, { kind: "ack", author: address, body: text, meta: { subject, email: sent.outcome }, messageId: sent.messageId });
}

// ─── Team actions ───────────────────────────────────────────────────────

async function writeStatus(nestId: string, nodeId: string, bits: NodeBits, to: ServiceStatus, writer: string, extra: { assignee?: string | null } = {}): Promise<void> {
  const { updateNode } = await import("../nodes/service.js");
  const tags = [...bits.tags.filter((t) => !t.replace(/^#/, "").toLowerCase().startsWith(`${STATUS_NAMESPACE}:`)), STATUS_TAG[to]];
  if (!tags.includes(SERVICE_REQUEST_TAG)) tags.push(SERVICE_REQUEST_TAG);
  await updateNode(nestId, nodeId, { tags, ...extra, client: { agent: "service-desk" } }, writer, { notifyMentions: false });
}

/** Move the SLA clock for a status change (waiting pauses it; leaving waiting resumes; resolved stops it; reopening starts a new one). */
async function slaForStatus(nestId: string, req: RequestRow, from: ServiceStatus, to: ServiceStatus): Promise<void> {
  if (from === to) return;
  const t = Date.now();
  if (to === "waiting") {
    const left = req.sla_due_at ? businessMinutesBetween(t, Date.parse(req.sla_due_at)) : null;
    return setSla(nestId, req.number, { sla_due_at: null, sla_paused_minutes: left });
  }
  if (to === "resolved") return setSla(nestId, req.number, { sla_due_at: null, sla_paused_minutes: null });
  if (from === "resolved") {
    const row = await deskRow(nestId);
    if (row) await setSla(nestId, req.number, freshClock(row, req));
    return;
  }
  if (from === "waiting" && req.sla_paused_minutes !== null && req.sla_paused_minutes !== undefined) {
    return setSla(nestId, req.number, { sla_due_at: new Date(addBusinessMinutes(t, Number(req.sla_paused_minutes))).toISOString(), sla_paused_minutes: null });
  }
}

export interface SetPatch {
  status?: unknown;
  assignee?: unknown;
  priority?: unknown;
}

export async function setRequest(nestId: string, caller: DeskCaller, ref: unknown, patch: SetPatch): Promise<RequestView> {
  await requireDeskWrite(nestId, caller);
  const req = await requestRow(nestId, ref);
  const bits = await readNodeBits(nestId, req.node_id);
  const given = (v: unknown) => v !== undefined;
  if (!given(patch.status) && !given(patch.assignee) && !given(patch.priority)) throw new ValidationError("Give status, assignee or priority.");
  let to: ServiceStatus | undefined;
  if (given(patch.status)) {
    const key = lower(patch.status).replace(/[\s-]+/g, "_").replace(/^waiting_on_customer$/, "waiting");
    if (!(SERVICE_DESK_STATUSES as readonly string[]).includes(key)) throw new ValidationError(`status must be one of ${SERVICE_DESK_STATUSES.join(", ")}.`);
    to = key as ServiceStatus;
  }
  let assignee: string | null | undefined;
  if (given(patch.assignee)) {
    const a = patch.assignee === null || patch.assignee === "" ? null : lower(patch.assignee);
    assignee = a === "me" ? lower(caller.email) : a;
    if (assignee !== null && !EMAIL_RE.test(assignee)) throw new ValidationError("assignee must be the email of someone on this nest, \"me\", or null.");
  }
  // In progress with nobody on it: it's yours (the mock's board rule).
  if (to === "in_progress" && !bits.assignee && assignee === undefined) assignee = lower(caller.email);
  const { updateNode } = await import("../nodes/service.js");
  const p: Record<string, unknown> = { client: { agent: "service-desk" } };
  if (to) {
    const tags = [...bits.tags.filter((t) => !t.replace(/^#/, "").toLowerCase().startsWith(`${STATUS_NAMESPACE}:`)), STATUS_TAG[to]];
    if (!tags.includes(SERVICE_REQUEST_TAG)) tags.push(SERVICE_REQUEST_TAG);
    p.tags = tags;
  }
  if (assignee !== undefined) p.assignee = assignee;
  if (given(patch.priority)) p.priority = patch.priority === null || patch.priority === "" ? null : lower(patch.priority);
  await updateNode(nestId, req.node_id, p as never, caller.email, { notifyMentions: false });
  if (to) await slaForStatus(nestId, req, bits.status, to);
  const changed = [
    to && to !== bits.status ? `status ${STATUS_LABEL[to]}` : null,
    assignee !== undefined && assignee !== bits.assignee ? (assignee ? `assignee ${assignee}` : "unassigned") : null,
    given(patch.priority) ? `priority ${p.priority ?? "none"}` : null,
  ].filter(Boolean);
  if (changed.length) await addMessage(nestId, req.number, { kind: "event", author: lower(caller.email), body: `Set ${changed.join(", ")}` });
  await getDb().run("UPDATE service_requests SET updated_at = ? WHERE nest_id = ? AND number = ?", [now(), nestId, req.number]);
  return getRequest(nestId, caller, req.number);
}

function writeText(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new ValidationError(`${what} needs text.`);
  if (v.length > SD_WRITE_MAX) throw new ValidationError(`${what} is at most ${SD_WRITE_MAX} characters.`);
  return v.replace(/\r\n?/g, "\n").trim();
}

/** Citation numbers ([1], [2]) are for the team; the email goes without them. */
export const stripCitations = (t: string) => t.replace(CITATION, "").replace(/[ \t]+\n/g, "\n");

export interface ReplyInput {
  text?: unknown;
  /** Then set the request to this status (the composer's "Then set to Waiting on customer"). */
  then_status?: unknown;
  /** Documents the answer drew on: kept on the request, never in the email. */
  sources?: unknown;
  /** Hootie drafted it; a person edited and sent it. */
  drafted_by_hootie?: unknown;
}

export async function replyToRequest(nestId: string, caller: DeskCaller, ref: unknown, input: ReplyInput): Promise<RequestView & { email: string }> {
  await requireDeskWrite(nestId, caller);
  const req = await requestRow(nestId, ref);
  const row = await deskRow(nestId);
  if (!row || Number(row.enabled) !== 1) throw new ConflictError(SD_OFF);
  const text = writeText(input.text, "A reply");
  const sources = Array.isArray(input.sources) ? input.sources.filter((s): s is string => typeof s === "string").slice(0, 20) : [];
  let then: ServiceStatus | undefined;
  if (input.then_status !== undefined && input.then_status !== null) {
    const key = lower(input.then_status).replace(/[\s-]+/g, "_").replace(/^waiting_on_customer$/, "waiting");
    if (!(SERVICE_DESK_STATUSES as readonly string[]).includes(key)) throw new ValidationError(`then_status must be one of ${SERVICE_DESK_STATUSES.join(", ")}.`);
    then = key as ServiceStatus;
  }
  if (!PLAIN_ADDRESS.test(req.requester_email)) {
    throw new ValidationError(`This request came from "${req.requester_email}", which isn't an address email can go to. Add a note instead.`);
  }
  if ((await readNodeBits(nestId, req.node_id)).archived) throw new ConflictError("This request is archived. Restore it first. Nothing was sent.");
  const emailText = stripCitations(text);
  const address = intakeAddress(row.intake_slug);
  const subject = reSubject(req.number, req.subject);
  const sent = await sendDeskEmail(nestId, address, req.number, { to: req.requester_email, subject, text: emailText, kind: "sd_reply", nodeId: req.node_id });
  if (sent.outcome !== "sent") {
    throw new AppError(502, `The email wasn't sent (${sent.outcome}). Nothing was recorded; try again.`);
  }
  const at = now();
  const drafted = input.drafted_by_hootie === true;
  await addMessage(nestId, req.number, {
    kind: "reply",
    author: lower(caller.email),
    body: emailText,
    meta: { subject, to: req.requester_email, from: address, sources, drafted_by_hootie: drafted },
    messageId: sent.messageId,
    at,
  });
  // First reply met (or late); nothing is owed until the customer writes again.
  await setSla(nestId, req.number, { ...(req.first_reply_at ? {} : { first_reply_at: at }), sla_kind: null, sla_due_at: null, sla_paused_minutes: null });
  const byline = drafted ? `Drafted by Hootie, edited and sent by ${caller.email}` : `Sent by ${caller.email}`;
  const srcLines = sources.length ? `\n\nSources: ${sources.map((s) => `[[${s.replace(/[[\]]/g, "")}]]`).join(", ")}` : "";
  // The customer has the email: a document that can't be written now (under
  // review) must not fail the call, or a retry would email them twice.
  try {
    await appendToNode(nestId, req.node_id, `### Reply · ${byline} · ${stamp(at)}\n\nSent from ${address} to ${req.requester_email}.\n\n${quote(emailText)}${srcLines}`, caller.email, false);
    const bits = await readNodeBits(nestId, req.node_id);
    const to = then ?? (bits.status === "new" ? "in_progress" : undefined);
    if (to && to !== bits.status) {
      await writeStatus(nestId, req.node_id, bits, to, caller.email, !bits.assignee && to === "in_progress" ? { assignee: lower(caller.email) } : {});
      await addMessage(nestId, req.number, { kind: "event", author: lower(caller.email), body: `Set status ${STATUS_LABEL[to]}` });
    }
  } catch (err) {
    console.error("[service-desk] reply sent, document not updated", err instanceof Error ? err.name : "error");
    await addMessage(nestId, req.number, { kind: "event", author: null, body: "The reply was sent, but the request's document or status couldn't be updated." });
  }
  return { ...(await getRequest(nestId, caller, req.number)), email: sent.outcome };
}

export async function noteOnRequest(nestId: string, caller: DeskCaller, ref: unknown, textArg: unknown): Promise<RequestView> {
  await requireDeskWrite(nestId, caller);
  const req = await requestRow(nestId, ref);
  const text = writeText(textArg, "A note");
  const at = now();
  await addMessage(nestId, req.number, { kind: "note", author: lower(caller.email), body: text, at });
  await appendToNode(nestId, req.node_id, `### Internal note · ${caller.email} · ${stamp(at)}\n\n_Only your team sees this. It is never emailed._\n\n${quote(text)}`, caller.email, true);
  return getRequest(nestId, caller, req.number);
}

// ─── Reads ──────────────────────────────────────────────────────────────

export interface RequestSummary {
  id: string;
  number: number;
  node_id: string;
  subject: string;
  requester: { email: string; name: string | null; company: string };
  status: ServiceStatus;
  status_label: string;
  assignee: string | null;
  priority: string | null;
  created_at: string;
  updated_at: string;
  sla: { kind: string | null; due_at: string | null; state: SlaState; paused_minutes: number | null };
}

export interface RequestView extends RequestSummary {
  text_stored: boolean;
  /** EX-8: what Hootie says when there is no text. Null when there is. */
  suggest_note: string | null;
  thread: Array<{ id: string; kind: string; author: string | null; body: string | null; at: string; meta: Record<string, unknown> | null }>;
}

const SLA_ORDER: Record<SlaState, number> = { over: 0, at_risk: 1, on_time: 2, paused: 3, none: 4 };

function summary(r: RequestRow, bits: NodeBits, t: number): RequestSummary {
  return {
    id: `SR-${r.number}`,
    number: Number(r.number),
    node_id: r.node_id,
    subject: r.subject,
    requester: { email: r.requester_email, name: r.requester_name, company: r.requester_email.split("@")[1] ?? "" },
    status: bits.status,
    status_label: STATUS_LABEL[bits.status],
    assignee: bits.assignee,
    priority: bits.priority,
    created_at: r.created_at,
    updated_at: r.updated_at,
    sla: {
      kind: r.sla_kind,
      due_at: r.sla_due_at,
      state: bits.status === "resolved" ? "none" : slaState(r.sla_due_at, bits.status === "waiting", t),
      paused_minutes: r.sla_paused_minutes === null ? null : Number(r.sla_paused_minutes),
    },
  };
}

export interface ListInput {
  status?: unknown;
  scope?: unknown;
  q?: unknown;
  company?: unknown;
  limit?: unknown;
  /** next_cursor from the page before. */
  cursor?: unknown;
}

/** A request's place in the list order: SLA state, then due time, then newest number. */
type ListKey = [order: number, due: string, number: number];
const listKey = (s: RequestSummary): ListKey => [SLA_ORDER[s.sla.state], String(s.sla.due_at ?? "~"), s.number];
const compareKeys = (a: ListKey, b: ListKey) => a[0] - b[0] || a[1].localeCompare(b[1]) || b[2] - a[2];
const encodeCursor = (k: ListKey) => Buffer.from(JSON.stringify(k)).toString("base64url");
function decodeCursor(v: unknown): ListKey | null {
  if (v === undefined || v === null || v === "") return null;
  try {
    const k = JSON.parse(Buffer.from(String(v), "base64url").toString("utf8"));
    if (Array.isArray(k) && k.length === 3 && typeof k[0] === "number" && typeof k[1] === "string" && Number.isInteger(k[2])) return k as ListKey;
  } catch {
    /* refused below */
  }
  throw new ValidationError("cursor isn't one this list gave out. Start again without it.");
}

export async function listRequests(
  nestId: string,
  caller: DeskCaller,
  input: ListInput = {},
): Promise<{ requests: RequestSummary[]; total: number; next_cursor: string | null }> {
  await requireDeskRead(nestId, caller);
  const status = lower(input.status || "open").replace(/[\s-]+/g, "_");
  if (!["open", "any", ...SERVICE_DESK_STATUSES].includes(status)) throw new ValidationError(`status must be open, any, or one of ${SERVICE_DESK_STATUSES.join(", ")}.`);
  const scope = lower(input.scope || "all");
  if (!["mine", "unassigned", "all"].includes(scope)) throw new ValidationError("scope must be mine, unassigned or all.");
  const limit = Math.min(Math.max(Number(input.limit) || 100, 1), 500);
  const after = decodeCursor(input.cursor);
  const rows = (await getDb().all(
    `SELECT r.*, i.frontmatter_json FROM service_requests r LEFT JOIN node_index i ON i.nest_id = r.nest_id AND i.node_id = r.node_id
      WHERE r.nest_id = ? ORDER BY r.number DESC`,
    [nestId],
  )) as Array<RequestRow & { frontmatter_json: string | null }>;
  const { filterAccessible } = await import("../governance/access-guard.js");
  const visible = new Set((await filterAccessible(nestId, caller.userId, caller.email, rows.map((r) => ({ id: r.node_id })))).map((n) => n.id));
  const q = lower(input.q);
  const company = lower(input.company);
  const me = lower(caller.email);
  const t = Date.now();
  const out = rows
    .filter((r) => visible.has(r.node_id))
    .map((r) => summary(r, nodeBits(r.frontmatter_json), t))
    .filter((s) => (status === "any" ? true : status === "open" ? s.status !== "resolved" : s.status === status))
    .filter((s) => (scope === "mine" ? lower(s.assignee) === me : scope === "unassigned" ? !s.assignee : true))
    .filter((s) => !company || s.requester.company === company)
    .filter((s) => !q || `${s.id} ${s.subject} ${s.requester.email} ${s.requester.name ?? ""}`.toLowerCase().includes(q))
    .sort((a, b) => compareKeys(listKey(a), listKey(b)));
  // Keyset paging on the sort order: the rows after the last one handed out.
  const rest = after ? out.filter((s) => compareKeys(listKey(s), after) > 0) : out;
  const page = rest.slice(0, limit);
  const next_cursor = rest.length > limit ? encodeCursor(listKey(page[page.length - 1])) : null;
  return { requests: page, total: out.length, next_cursor };
}

export async function getRequest(nestId: string, caller: DeskCaller, ref: unknown): Promise<RequestView> {
  await requireDeskRead(nestId, caller);
  const req = await requestRow(nestId, ref);
  const { callerCanReadNode } = await import("../governance/access-guard.js");
  if (config.AUTH_MODE !== "open" && !(await callerCanReadNode(nestId, req.node_id, caller.userId))) throw new NotFoundError(SD_NOT_FOUND);
  const bits = await readNodeBits(nestId, req.node_id);
  const msgs = (await getDb().all(
    "SELECT id, kind, author, body, meta_json, created_at FROM service_request_messages WHERE nest_id = ? AND number = ? ORDER BY created_at ASC, id ASC",
    [nestId, req.number],
  )) as Array<{ id: string; kind: string; author: string | null; body: string | null; meta_json: string | null; created_at: string }>;
  const row = await deskRow(nestId);
  const stored = !row || Number(row.store_text) === 1;
  const anyText = msgs.some((m) => m.kind === "in" && !!m.body);
  return {
    ...summary(req, bits, Date.now()),
    text_stored: stored,
    suggest_note: anyText ? null : NO_TEXT_NOTE,
    thread: msgs.map((m) => {
      let meta: Record<string, unknown> | null = null;
      try {
        meta = m.meta_json ? JSON.parse(m.meta_json) : null;
      } catch {
        meta = null;
      }
      return { id: m.id, kind: m.kind, author: m.author, body: m.body, at: m.created_at, meta };
    }),
  };
}

// ─── Held mail ──────────────────────────────────────────────────────────

export interface HeldItem {
  id: string;
  from: string;
  name: string | null;
  subject: string | null;
  text: string | null;
  reason: string;
  reason_text: string;
  received_at: string;
}

const HELD_REASON: Record<string, string> = {
  not_allowed: "The sender's domain isn't on this nest's list.",
  unauthenticated: "The sender couldn't be verified (DMARC failed): it may not be who it says.",
  failed: "It couldn't be added to its request (the request may be archived or under review). Fix that, then accept it.",
};

export async function listHeld(nestId: string, caller: DeskCaller): Promise<{ held: HeldItem[] }> {
  await requireDeskRead(nestId, caller);
  const rows = (await getDb().all(
    "SELECT * FROM service_desk_held WHERE nest_id = ? AND status = 'held' ORDER BY received_at DESC LIMIT 500",
    [nestId],
  )) as Array<Record<string, string | null>>;
  return {
    held: rows.map((r) => ({
      id: String(r.id),
      from: String(r.from_email),
      name: r.from_name,
      subject: r.subject,
      text: r.body,
      reason: String(r.reason),
      reason_text: HELD_REASON[String(r.reason)] ?? String(r.reason),
      received_at: String(r.received_at),
    })),
  };
}

async function heldRow(nestId: string, id: unknown): Promise<Record<string, string | null>> {
  const r = (await getDb().get("SELECT * FROM service_desk_held WHERE nest_id = ? AND id = ? AND status = 'held'", [nestId, String(id ?? "")])) as
    | Record<string, string | null>
    | undefined;
  if (!r) throw new NotFoundError("Held email not found (it may already be accepted or dropped).");
  return r;
}

/** A person accepts held mail: it becomes a request (or joins the one it replies to). */
export async function acceptHeld(nestId: string, caller: DeskCaller, id: unknown): Promise<{ id: string; request: RequestView }> {
  await requireDeskWrite(nestId, caller);
  const h = await heldRow(nestId, id);
  const row = await deskRow(nestId);
  if (!row || Number(row.enabled) !== 1) throw new ConflictError(SD_OFF);
  // Claim it first, so two accepts make one request.
  const claimed = await getDb().run("UPDATE service_desk_held SET status = 'accepted', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'held'", [
    lower(caller.email),
    now(),
    h.id,
  ]);
  if (!claimed.changes) throw new NotFoundError("Held email not found (it may already be accepted or dropped).");
  let meta: { cut?: boolean } = {};
  try {
    meta = JSON.parse(h.meta_json ?? "{}");
  } catch {
    meta = {};
  }
  const mail: DeskMail = {
    from: lower(h.from_email),
    fromName: h.from_name,
    subject: h.subject ?? "(no subject)",
    text: h.body ?? "",
    cut: !!meta.cut,
    messageId: h.message_id ?? `<held-${h.id}@${mailDomain()}>`,
    refs: String(h.refs ?? "").split(/\s+/).filter(Boolean),
    attachments: [],
  };
  const thread = await threadOf(nestId, mail);
  let number: number;
  try {
    if (thread) {
      await threadCustomerMail(nestId, row, thread, mail);
      number = thread.number;
    } else {
      number = await createRequest(nestId, row, intakeAddress(row.intake_slug), mail);
    }
  } catch (err) {
    await getDb().run("UPDATE service_desk_held SET status = 'held', decided_by = NULL, decided_at = NULL WHERE id = ?", [h.id]);
    throw err;
  }
  await getDb().run("UPDATE service_desk_held SET request_number = ? WHERE id = ?", [number, h.id]);
  await addMessage(nestId, number, { kind: "event", author: lower(caller.email), body: `Accepted from the held list (${HELD_REASON[String(h.reason)] ?? h.reason})` });
  return { id: String(h.id), request: await getRequest(nestId, caller, number) };
}

export async function dropHeld(nestId: string, caller: DeskCaller, id: unknown): Promise<{ id: string; dropped: true }> {
  await requireDeskWrite(nestId, caller);
  const h = await heldRow(nestId, id);
  await getDb().run("UPDATE service_desk_held SET status = 'dropped', body = NULL, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'held'", [
    lower(caller.email),
    now(),
    h.id,
  ]);
  return { id: String(h.id), dropped: true };
}
