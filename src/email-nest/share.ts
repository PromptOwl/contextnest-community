/**
 * The one share-email path (PRD §5.1): a direct add, a team share, and a
 * member joining a team that is already shared all come here, one person at a
 * time, `To` only.
 *
 * | Recipient            | welcome_email true | welcome_email false |
 * |----------------------|--------------------|---------------------|
 * | New (is_invited = 1) | the welcome email  | nothing             |
 * | Existing             | today's short email                      |
 * | Opted out, owner, agent, service address | nothing              |
 *
 * The decision and the sharer's daily cap are settled before the add returns;
 * the welcome email's summary and send run afterwards (track), so the add
 * never waits for the model. Just before sending, access is checked again:
 * someone removed meanwhile gets nothing (logged skipped / access_lost).
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { isEmailConfigured, sendEmailToRecipient, fromAddress } from "../notify/email.js";
import { docLink } from "../governance/title-resolver.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { isNestMember } from "../channels/channel-service.js";
import { boundNest, sealedNest } from "../surfaces/sealed.js";
import { agentPrincipalOf } from "../agents/principals.js";
import { effectiveHootieBrand, oneLine } from "../hootie/brand.js";
import { inertEmailText } from "../hootie/inert.js";
import { track } from "../surfaces/services/work.js";
import { connectSlug } from "../shared/connect-copy.js";
import { renderWelcome } from "./welcome.js";
import { audienceCandidates, nestSummary } from "./summary.js";
import { unsubscribeToken } from "./address.js";
import { utcDayStart } from "./schema-ddl.js";

/** What the share response says about the email (`email` on REST and MCP). */
export type ShareEmail = "welcome" | "short" | "not_requested" | "not_sent_daily_limit" | "off" | "none";

export const NOTE_MAX = 500;
export const NOTE_TOO_LONG = "The note can be at most 500 characters.";

/** The pure decision table (§5.1.1). */
export function shareEmailKind(isInvited: boolean, welcome: boolean, optedOut: boolean): "welcome" | "short" | "not_requested" | "none" {
  if (optedOut) return "none";
  if (!isInvited) return "short";
  return welcome ? "welcome" : "not_requested";
}

/** A note from a request body: undefined/null/"" → null; non-string or over 500 → the 400 text. */
export function parseNote(raw: unknown): { note: string | null } | { error: string } {
  if (raw == null || raw === "") return { note: null };
  if (typeof raw !== "string") return { error: "note must be text." };
  if (raw.length > NOTE_MAX) return { error: NOTE_TOO_LONG };
  return { note: raw.trim() || null };
}

/** One sentence for a share's prose reply (MCP), after "Shared …". */
export function shareEmailLine(email: ShareEmail): string {
  switch (email) {
    case "welcome":
      return " A welcome email is on its way.";
    case "short":
      return " They were emailed.";
    case "not_requested":
      return " No welcome email was sent.";
    case "not_sent_daily_limit":
      return ` No welcome email was sent: you've sent today's limit of ${config.WELCOME_EMAILS_PER_SHARER_DAY}.`;
    case "off":
      return " Email isn't set up on this server, so no email was sent.";
    default:
      return "";
  }
}

export async function isOptedOut(nestId: string, userId: string): Promise<boolean> {
  return !!(await getDb().get("SELECT 1 AS x FROM nest_email_optouts WHERE nest_id = ? AND user_id = ?", [nestId, userId]));
}

export async function setOptOut(nestId: string, userId: string, optedOut: boolean): Promise<void> {
  const db = getDb();
  if (!optedOut) {
    await db.run("DELETE FROM nest_email_optouts WHERE nest_id = ? AND user_id = ?", [nestId, userId]);
    return;
  }
  const sql =
    db.dialect === "sqlite"
      ? "INSERT OR IGNORE INTO nest_email_optouts (nest_id, user_id, created_at) VALUES (?, ?, ?)"
      : "INSERT INTO nest_email_optouts (nest_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING";
  await db.run(sql, [nestId, userId, new Date().toISOString()]);
}

export interface ShareEmailOptions {
  permission: string;
  /** Who shared (user id): the sharer named in the email and counted by the cap. */
  by: string | null;
  note: string | null;
  /** The team the access came through, or null for a direct add. */
  viaTeam: string | null;
  welcome: boolean;
  /** Request origin, used when PUBLIC_BASE_URL is unset. */
  baseUrl?: string;
  /** This add created the account (the invite email went out just now). */
  createdNow?: boolean;
}

interface Person {
  id: string;
  email: string;
  name: string | null;
  is_invited: number | null;
  is_service: number | null;
}

async function person(userId: string | null): Promise<Person | undefined> {
  if (!userId) return undefined;
  return (await getDb().get("SELECT id, email, name, is_invited, is_service FROM users WHERE id = ?", [userId])) as Person | undefined;
}

/**
 * The share email for one person. Returns what the response reports; the
 * welcome email itself is sent in the background.
 */
export async function sendShareEmail(nestId: string, userId: string, opts: ShareEmailOptions): Promise<ShareEmail> {
  const db = getDb();
  const nest = (await db.get("SELECT user_id, name FROM nests WHERE id = ?", [nestId])) as { user_id: string; name: string } | undefined;
  const recipient = await person(userId);
  if (!nest || !recipient?.email || nest.user_id === userId || recipient.is_service) return "none";
  if (await agentPrincipalOf(userId)) return "none";
  const sealed = await sealedNest(nestId);
  if (sealed && !sealed.chat) return "none";
  const kind = shareEmailKind(recipient.is_invited === 1, opts.welcome, await isOptedOut(nestId, userId));
  if (kind === "none" || kind === "not_requested") return kind;
  if (!isEmailConfigured()) return "off";
  const sharer = (await person(opts.by)) ?? (await person(nest.user_id));
  const base = config.PUBLIC_BASE_URL || opts.baseUrl || "";

  if (kind === "short") {
    // Today's short email, unchanged (D18), one person at a time.
    const nestLink = docLink(nestId, undefined, base);
    void sendEmailToRecipient(
      recipient.email,
      {
        status: "shared",
        docTitle: nest.name,
        path: nest.name,
        link: nestLink,
        actor: recipient.email,
        permission: opts.permission,
        by: sharer?.email || undefined,
      },
      { nestId },
    );
    return "short";
  }

  const sharerId = opts.by ?? nest.user_id;
  const logId = randomUUID();
  const log = (verdict: string, reason: string | null = null) =>
    db.run(
      "INSERT INTO nest_email_log (id, kind, nest_id, user_id, sharer_id, verdict, reason, created_at) VALUES (?, 'welcome', ?, ?, ?, ?, ?, ?)",
      [logId, nestId, userId, sharerId, verdict, reason, new Date().toISOString()],
    );
  // Every link in the welcome email comes from PUBLIC_BASE_URL, never the
  // request's Host (a forged Host would put the attacker's sign-in page in
  // our email). Unset → no welcome email.
  const welcomeBase = config.PUBLIC_BASE_URL || "";
  if (!welcomeBase) {
    await log("skipped", "no_base_url");
    return "off";
  }
  // The sharer's daily cap, atomically: write this send first, then count
  // the day with it included (each team member counts as one). Over the cap
  // → this row becomes daily_limit. Racers at the edge may both be refused,
  // never both sent.
  await log("queued");
  const sent = (await db.get(
    "SELECT COUNT(*) AS n FROM nest_email_log WHERE kind = 'welcome' AND sharer_id = ? AND created_at >= ? AND verdict NOT IN ('daily_limit', 'skipped')",
    [sharerId, utcDayStart()],
  )) as { n?: number } | undefined;
  if (Number(sent?.n ?? 0) > config.WELCOME_EMAILS_PER_SHARER_DAY) {
    await setVerdict(logId, "daily_limit", null);
    return "not_sent_daily_limit";
  }
  track(deliverWelcome(logId, nestId, recipient, sharer, welcomeBase, opts), "welcome email");
  return "welcome";
}

async function setVerdict(logId: string, verdict: string, reason: string | null, messageId: string | null = null): Promise<void> {
  await getDb().run("UPDATE nest_email_log SET verdict = ?, reason = ?, message_id = COALESCE(?, message_id) WHERE id = ?", [verdict, reason, messageId, logId]);
}

async function deliverWelcome(logId: string, nestId: string, recipient: Person, sharer: Person | undefined, base: string, opts: ShareEmailOptions): Promise<void> {
  const db = getDb();
  const nest = (await db.get("SELECT name, description FROM nests WHERE id = ?", [nestId])) as { name: string; description: string | null } | undefined;
  if (!nest || !(await isNestMember(nestId, recipient.id))) return setVerdict(logId, "skipped", "access_lost");
  const user = { id: recipient.id, email: recipient.email };
  // A bound or chat nest: role, note, Open and connect, no summary or links (§5.2.10).
  const plain = (await boundNest(nestId)) || !!(await sealedNest(nestId))?.chat;
  let summary: string | null = null;
  let start: Array<{ id: string; title: string }> = [];
  if (!plain) {
    const { candidates, total } = await audienceCandidates(nestId, user);
    summary = (
      await nestSummary({ nestId, nestName: nest.name, description: nest.description ?? "", candidates, total, userId: recipient.id }).catch(() => null)
    )?.text ?? null;
    if (summary === null) summary = (await import("./summary.js")).fallbackText(nest.name, nest.description ?? "", candidates, total);
    start = candidates.slice(0, 5);
  }
  // Re-check right before the send: removed meanwhile → nothing.
  if (!(await isNestMember(nestId, recipient.id))) return setVerdict(logId, "skipped", "access_lost");
  const links: Array<{ title: string; url: string }> = [];
  for (const c of start) {
    if (await canOpenNode(nestId, c.id, recipient.id, recipient.email)) links.push({ title: c.title, url: docLink(nestId, c.id, base) });
  }
  const token = await unsubscribeToken(nestId, recipient.id);
  if (!token || !base) return setVerdict(logId, "skipped", "no_base_url");
  const unsubscribeUrl = `${base.replace(/\/$/, "")}/email/unsubscribe/${token}`;
  const sharerName = inertEmailText(oneLine(sharer?.name?.trim() || sharer?.email || "Someone"));
  const brand = effectiveHootieBrand();
  const { subject, text, html } = renderWelcome({
    nestName: nest.name,
    sharerName,
    sharerEmail: sharer?.email ?? "",
    permission: opts.permission,
    note: opts.note ? inertEmailText(opts.note, NOTE_MAX) : null,
    viaTeam: opts.viaTeam,
    summary,
    startLinks: links,
    openUrl: `${docLink(nestId, undefined, base)}&invite=${encodeURIComponent(recipient.email)}`,
    openVariant: opts.createdNow ? "fresh" : "earlier",
    connect: {
      base,
      nestId,
      slug: connectSlug(nest.name),
      oauth: config.MCP_OAUTH_ENABLED && !!config.PUBLIC_BASE_URL,
      hootie: config.HOOTIE_ENABLED,
      openMode: config.AUTH_MODE === "open",
      name: brand.name,
    },
    assistantName: brand.name,
    unsubscribeUrl,
  });
  const domain = (fromAddress(config.NOTIFY_EMAIL_FROM ?? "").split("@")[1] || new URL(base).host).replace(/[^\w.-]/g, "");
  const messageId = `<nest-${randomUUID()}@${domain}>`;
  const outcome = await sendEmailToRecipient(
    recipient.email,
    {
      subject,
      text,
      html,
      fromName: "ContextNest",
      messageId,
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      secrets: [token],
    },
    { nestId },
  );
  await setVerdict(logId, outcome, null, messageId);
}

/**
 * Team members who gained a nest through a team (a team share, or a member
 * joining a team that is already shared): one email each, To only.
 */
export async function sendTeamShareEmails(params: {
  nestIds: string[];
  teamName: string;
  members: Array<{ userId: string; role: string; createdNow?: boolean }>;
  by: string;
  note?: string | null;
  welcome?: boolean;
  baseUrl?: string;
}): Promise<Record<string, ShareEmail>> {
  const { teamRoleToPermission } = await import("../governance/roles.js");
  const out: Record<string, ShareEmail> = {};
  for (const nestId of params.nestIds) {
    for (const m of params.members) {
      if (m.userId === params.by) continue;
      out[m.userId] = await sendShareEmail(nestId, m.userId, {
        permission: teamRoleToPermission(m.role) ?? "read",
        by: params.by,
        note: params.note ?? null,
        viaTeam: params.teamName,
        welcome: params.welcome !== false,
        baseUrl: params.baseUrl,
        createdNow: m.createdNow,
      }).catch(() => "none" as const);
    }
  }
  return out;
}
