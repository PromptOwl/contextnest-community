/**
 * The one-time enable notice (AC-CRD-12, AC-CRD-11): posted exactly once per
 * binding, the first time it is enabled — never on a later re-enable (the
 * claim column survives removal and re-creation of the same binding row).
 * Besides proposal cards and their in-place updates, it is the only message
 * the bot posts in a channel.
 */
import { getDb } from "../../db/client.js";
import { getConnector } from "../registry.js";
import { SERVER_ADMIN_DISCLOSURE } from "../core/guard.js";
import { getBindingRow } from "./binding-service.js";
import { getInstall } from "./install-store.js";
import { nestName, bindingRef } from "./card-service.js";
import { escapeMrkdwn } from "../adapters/slack/blockkit.js";
import { aboutSurfacesUrl } from "../about-page.js";
import { getSettings } from "./settings-service.js";
import { errorCode } from "../log.js";
import type { Surface } from "../contract.js";

/** Nest names are capped in the notice so a long one can't crowd out the disclosure and the link. */
export const NOTICE_NEST_MAX = 80;
const capName = (s: string) => (s.length > NOTICE_NEST_MAX ? `${s.slice(0, NOTICE_NEST_MAX - 1)}…` : s);

/** How to ask Nest to keep something, and how to stop it in a channel, by surface. */
const ASK_LINE: Record<Surface, string> = {
  slack: "React 🧠 to a message to ask Nest to keep it.",
  teams: 'To ask Nest to keep a thread, mention Nest in it and say "remember this".',
  email: "",
};
const STOP_LINE: Record<Surface, string> = {
  slack: "To stop it in this channel, type /nest leave.",
  teams: "To stop it in this channel, ask a team owner to remove the Nest app from the team.",
  email: "",
};

/** A mention by Slack id, so any app name (or a later rename) reads right. */
const botMention = (botUserId: string | null) => (botUserId && /^[A-Z0-9]+$/.test(botUserId) ? `<@${botUserId}>` : null);

/**
 * po-1186 CR3: the notice ends with a link to the public member explainer
 * (GET /about/surfaces) when this server has a public base URL to link to.
 * The retention it states is the server's own `buffer_ttl_hours`, the same
 * number that page shows. Every argument is required, so no caller can state
 * a default retention by leaving one out.
 */
export const enableNotice = (nest: string, aboutUrl: string | null, ttlHours: number, botUserId: string | null, surface: Surface = "slack") =>
  `${botMention(botUserId) ?? "This app"} is now listening here for ${escapeMrkdwn(capName(nest))}. It stays quiet unless something looks worth keeping, and then proposes it for a named person to approve. ` +
  `What it keeps: only summaries a named person approves; messages are cleared within ${ttlHours} hours. ` +
  `${ASK_LINE[surface]} Mention ${botMention(botUserId) ?? "this app"} and say "skip me" and it won't use your messages. ${SERVER_ADMIN_DISCLOSURE}` +
  (aboutUrl ? ` <${aboutUrl}|How Nest handles your messages>` : "");

/**
 * What happened to a binding's one notice:
 *   posted          — posted now;
 *   already_posted  — it went out earlier (e.g. a removed channel bound again);
 *   not_needed      — no notice for this binding (a DM, not active, capture
 *                     not safe, or a surface without notices);
 *   failed          — not posted (Slack refused, or the settings couldn't be
 *                     read); the claim is released, so the next create retries.
 */
export type NoticeOutcome = "posted" | "already_posted" | "not_needed" | "failed";

export async function postEnableNotice(bindingId: string): Promise<NoticeOutcome> {
  const b = await getBindingRow(bindingId);
  if (!b || b.conversation_kind === "dm" || b.status !== "active" || !b.capture_ok) return "not_needed";
  const install = await getInstall(b.install_id);
  const c = install ? getConnector(install.surface) : null;
  if (!c?.postNotice) return "not_needed";
  const claim = await getDb().run("UPDATE surface_bindings SET notice_posted_at = ? WHERE id = ? AND notice_posted_at IS NULL", [new Date().toISOString(), b.id]);
  if (claim.changes === 0) return "already_posted";
  try {
    // The retention is a privacy claim: if the settings can't be read, post
    // nothing now (the claim is released below, as when Slack refuses) rather
    // than state a default that may not hold here.
    const ttl = (await getSettings()).buffer_ttl_hours;
    await c.postNotice(bindingRef(b), enableNotice(await nestName(b.nest_id), aboutSurfacesUrl(), ttl, install!.bot_user_id, install!.surface));
    return "posted";
  } catch (err) {
    // No message text or names: the binding id and the error's code only (po-1447).
    console.warn(`[surfaces] enable notice not posted for binding ${b.id}: code=${errorCode(err)}`);
    await getDb().run("UPDATE surface_bindings SET notice_posted_at = NULL WHERE id = ?", [b.id]);
    return "failed";
  }
}

/**
 * Cold start story 6 (PO-1554, EX-2): someone who joins a connected channel
 * after the enable notice is told once, privately, that Nest listens and how
 * to stop it (for themselves, or for the channel). Once per person per
 * binding: a `stream_marks` row (user `surface:<install>:<user>`, kind
 * `surface_join_notice`, ref the binding) is the claim, so two processes
 * handling the same event send it once. Best effort: a failure is logged
 * with a code only and the claim is released.
 */
const joinNotice = (nest: string, aboutUrl: string | null, ttlHours: number, botUserId: string | null, surface: Surface = "slack") =>
  `${botMention(botUserId) ?? "This app"} listens in this channel for ${escapeMrkdwn(capName(nest))}. It stays quiet unless something looks worth keeping, and then proposes it for a named person to approve. ` +
  `What it keeps: only summaries a named person approves; messages are cleared within ${ttlHours} hours. ` +
  `To leave yourself out, mention ${botMention(botUserId) ?? "this app"} and say "skip me". ${STOP_LINE[surface]} ${SERVER_ADMIN_DISCLOSURE}` +
  (aboutUrl ? ` <${aboutUrl}|How Nest handles your messages>` : "");

export async function noticeJoiner(installId: string, conversationId: string, surfaceUserId: string): Promise<"sent" | "already" | "not_needed" | "failed"> {
  const install = await getInstall(installId);
  if (!install || install.status !== "active" || !surfaceUserId || surfaceUserId === install.bot_user_id) return "not_needed";
  const b = (await getDb().get(
    "SELECT * FROM surface_bindings WHERE install_id = ? AND conversation_id = ? AND status = 'active' AND capture_ok = 1 AND conversation_kind <> 'dm'",
    [installId, conversationId],
  )) as Awaited<ReturnType<typeof getBindingRow>> | undefined;
  if (!b) return "not_needed";
  const c = getConnector(install.surface);
  if (!c?.sendNote) return "not_needed";
  const who = `surface:${installId}:${surfaceUserId}`;
  const claim = await getDb().run(
    `INSERT INTO stream_marks (user_id, nest_id, kind, ref, subject, at) VALUES (?, ?, 'surface_join_notice', ?, '', ?)
     ON CONFLICT (user_id, nest_id, kind, ref, subject) DO NOTHING`,
    [who, b.nest_id, b.id, new Date().toISOString()],
  );
  if (claim.changes !== 1) return "already";
  try {
    const ttl = (await getSettings()).buffer_ttl_hours;
    await c.sendNote(bindingRef(b), surfaceUserId, joinNotice(await nestName(b.nest_id), aboutSurfacesUrl(), ttl, install.bot_user_id, install.surface));
    return "sent";
  } catch (err) {
    console.warn(`[surfaces] join notice not sent for binding ${b.id}: code=${errorCode(err)}`);
    await getDb().run("DELETE FROM stream_marks WHERE user_id = ? AND nest_id = ? AND kind = 'surface_join_notice' AND ref = ?", [who, b.nest_id, b.id]);
    return "failed";
  }
}
