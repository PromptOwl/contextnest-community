/**
 * Mention notifications — tell someone their name came up.
 *
 * Two entry points over one resolver: `notifyMentions` for a document body
 * (only what a save ADDS notifies) and `notifyCommentMentions` for a comment
 * (every name in the new comment, since the text is new). Both land an inbox
 * row and, when channels are configured, a message — the queue and the ping
 * are the same event delivered twice.
 *
 * Its own module rather than part of notify-service: resolving a mention needs
 * the nest's people, and that lookup sits on the teams-service →
 * notify-service import chain.
 *
 * Best-effort by the same contract the rest of the fan-outs keep: a
 * notification failure must never fail the save or the comment that triggered
 * it.
 */
import { getDb } from "../db/client.js";
import { listNestPeople, findDirectoryPerson } from "../nests/people-service.js";
import {
  MAX_MENTION_RECIPIENTS,
  extractMentions,
  newMentions,
  resolveMention,
} from "../shared/mentions.js";
import { buildDocContext } from "./title-resolver.js";
import { filterMentionRecipients } from "../chat/preferences.js";
import { config } from "../config.js";
import { canReadNode } from "./access-guard.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import { isChannelId } from "../channels/channel-node.js";
import { isConversationId } from "../chat/containers.js";
import { resolveNodeGrant } from "./grants-service.js";
import { dispatchEvent, hasAnyConnector } from "../notify/dispatch.js";
import { tryConsume } from "../shared/rate-limit.js";
import { insertNotification, personLabel } from "../notify/inbox.js";
import { listWatchers } from "./notify-service.js";
import { resolveStewardsForNode } from "./stewardship-service.js";

/**
 * Can this person open this document at all?
 *
 * canReadNode is an open read on a nest without stewardship, which is right
 * for a member but wrong for someone whose only way in is a share grant: their
 * scoping lives in the request middleware (resolveNodeGrant per node), not in
 * that helper. So a grant holder is checked against their grants directly —
 * otherwise a mention would announce a document, and its title, to someone
 * granted a different one. Every fan-out that names a document (mentions,
 * replies, follower comments, review SLA escalation) gates on this.
 */
export async function canOpenNode(
  nestId: string,
  nodeId: string,
  userId: string,
  email: string,
): Promise<boolean> {
  const access = await resolveNestAccess(nestId, userId);
  // A channel or a conversation is for people added to the nest. Its member
  // list is share rows, and a row outlives the person's place in the nest:
  // someone removed was still told about its mentions (PO-1726).
  // (Open mode has no members: everyone is the one local user, as in chat/containers.ts.)
  if (config.AUTH_MODE !== "open" && (isChannelId(nodeId) || isConversationId(nodeId)) && !isChatMember(access)) return false;
  if (access.permission === "none") {
    return (await resolveNodeGrant(nestId, userId, nodeId)) !== null;
  }
  return canReadNode(nestId, nodeId, userId, email);
}

interface Recipient {
  email: string;
  userId: string;
}

/**
 * The people a list of written `@names` actually reaches: resolved against the
 * nest's roster, deduped, minus the author, minus anyone who can't open the
 * document, and capped at MAX_MENTION_RECIPIENTS. A name that matches nobody
 * reaches nobody — the editor already draws it as unresolved.
 */
async function resolveRecipients(params: {
  nestId: string;
  nodeId: string;
  names: string[];
  actorEmail: string;
}): Promise<Recipient[]> {
  const { nestId, nodeId, names, actorEmail } = params;
  if (names.length === 0) return [];

  const roster = await listNestPeople(nestId);
  const actor = actorEmail.toLowerCase();
  const candidates = new Map<string, Recipient>();
  for (const name of names) {
    // Roster first so a directory namesake can't make a member's name ambiguous.
    const member = resolveMention(roster, name);
    const person = member ?? (await findDirectoryPerson(name));
    // No account means no inbox to read — a steward invited by email who
    // never signed up hears about it when they're actually a user.
    if (!person?.userId) continue;
    const key = person.email.toLowerCase();
    if (key === actor || candidates.has(key)) continue;
    // PO-1597: a mention never changes who can read the nest. Someone off
    // the nest (a directory match, a removed member, a server admin never
    // added) is still a candidate here, and canOpenNode below drops them.
    // Sharing is the collaborators screen or context_share_nest, nothing else.
    candidates.set(key, { email: person.email, userId: person.userId });
    // Capped here rather than after the loop: everything past this point —
    // one access check, one row, one email per candidate — is work this write
    // causes, and the point of the cap is to bound it. Names are visited in
    // order of appearance, so the first people named are the ones notified.
    if (candidates.size >= MAX_MENTION_RECIPIENTS) break;
  }

  // Access-checked in parallel: each check is a couple of independent reads,
  // and a comment naming a handful of people shouldn't serialise all of them.
  const checked = await Promise.all(
    [...candidates.values()].map(async (r) => ({
      r,
      allowed: await canOpenNode(nestId, nodeId, r.userId, r.email),
    })),
  );
  // Team chat C2 (PO-1197): someone who muted this channel or conversation
  // (level "none") is not pinged; a document comment is never filtered.
  return filterMentionRecipients(
    nestId,
    nodeId,
    checked.filter((c) => c.allowed).map((c) => c.r),
  );
}

/** Inbox row per recipient. `subject_id` is the node id: listNotifications
 *  resolves a 'mention' row's document straight from it (there is no request
 *  row to join), so the queue entry links to the document. */
async function insertInboxRows(params: {
  nestId: string;
  nodeId: string;
  recipients: Recipient[];
  message: string;
  /** 'mention' (named in the text), 'comment_reply' (a thread you're in) or
   *  'comment' (a document you watch or review). */
  kind?: "mention" | "comment_reply" | "comment";
  /** Who wrote the text — the sender in the message log. */
  actorEmail?: string;
}): Promise<number> {
  const now = new Date().toISOString();
  let created = 0;
  for (const r of params.recipients) {
    await insertNotification(
      {
        nestId: params.nestId,
        userEmail: r.email,
        kind: params.kind ?? "mention",
        subjectId: params.nodeId,
        message: params.message,
        createdAt: now,
      },
      { from: params.actorEmail, nodeId: params.nodeId },
    );
    created++;
  }
  return created;
}

/**
 * The outbound half: the configured connectors (server-wide Slack/Teams webhook
 * or a per-nest connector row). Fire-and-forget by their own contract.
 *
 * The person named hears through their inbox row, which the email gate puts in
 * a grouped "needs you" email or their digest (prd-s4 §3.1): there is no
 * direct email here any more, so no per-actor email budget either; the gate's
 * window and daily cap bound what a comment loop can send.
 *
 * The connector message is the team-channel half, so it is written in the
 * third person and names its recipients — but carries no comment text: a
 * channel's audience is configured per nest, not derived from who can read
 * the document, and commenting is deliberately read-tier.
 */
async function deliverMentionMessages(params: {
  nestId: string;
  nodeId: string;
  recipients: Recipient[];
  /** What the event is, in the third person — a connector posts to a channel,
   *  where the inbox row's "mentioned you" would address the wrong reader. */
  channelMessage: string;
  actorEmail: string;
}): Promise<void> {
  const { nestId, nodeId, channelMessage, actorEmail } = params;
  // Asked before the token is spent: on a nest with no connector there is
  // nothing to post, so charging the channel budget would bill a no-op.
  if (!(await hasAnyConnector(nestId, "mention"))) return;
  if (!canPostToChannel(nestId, actorEmail)) {
    // Logged, not silent: the inbox rows landed, so nobody lost the mention —
    // but an operator seeing this repeatedly is looking at someone hammering
    // the fan-out, which is worth knowing.
    console.warn(`[notify] mention channel budget exhausted for ${actorEmail} in ${nestId} — 1 outbound message skipped; inbox rows unaffected`);
    return;
  }
  void dispatchEvent({ kind: "mention", nestId, subjectId: nodeId, actor: actorEmail, message: channelMessage });
}

/**
 * Channel posts one person may cause in one nest per window. Commenting is
 * read-tier and unthrottled, so only the post that leaves the server is
 * rationed. Keyed per nest: a heavy day in one shouldn't ration another.
 */
export const MENTION_CHANNEL_BUDGET = { max: 25, windowMs: 5 * 60_000 };

function canPostToChannel(nestId: string, actorEmail: string): boolean {
  return tryConsume(`mention-channel:${nestId}:${actorEmail.toLowerCase()}`, MENTION_CHANNEL_BUDGET);
}

/** "X mentioned A and B in *Doc*" — the channel's third-person form of the
 *  same event each recipient reads as "X mentioned you in …". */
function channelSentence(
  actorEmail: string,
  recipients: Recipient[],
  /** Where it happened, as the rest of the sentence: `in *Doc*`, or
   *  `in a comment on *Doc*`. */
  where: string,
): string {
  const names = recipients.map((r) => r.email).join(", ");
  return `${actorEmail} mentioned ${names} ${where}`;
}

/**
 * Drop a notification for everyone newly mentioned in a document body.
 *
 * Only NEW mentions notify: the same `@name` surviving a dozen saves is one
 * event, not a dozen. The author never hears about their own mention.
 */
export async function notifyMentions(params: {
  nestId: string;
  nodeId: string;
  /** Body before this save; "" for a document being created. */
  previousBody: string;
  nextBody: string;
  /** Who wrote the mention. */
  actorEmail: string;
  baseUrl?: string;
}): Promise<number> {
  const { nestId, nodeId, previousBody, nextBody, actorEmail, baseUrl } = params;
  try {
    const names = newMentions(previousBody, nextBody);
    const recipients = await resolveRecipients({ nestId, nodeId, names, actorEmail });
    if (recipients.length === 0) return 0;

    const ctx = await buildDocContext(nestId, nodeId, baseUrl);
    const message = `${await personLabel(actorEmail)} mentioned you in "${ctx.label}"`;
    const created = await insertInboxRows({ nestId, nodeId, recipients, message, actorEmail });
    await deliverMentionMessages({
      nestId,
      nodeId,
      recipients,
      channelMessage: channelSentence(
        actorEmail,
        recipients,
        `in *${ctx.label}*`,
      ),
      actorEmail,
    });
    return created;
  } catch (err) {
    console.error("[notify] mention fan-out failed", nestId, nodeId, err);
    return 0;
  }
}

const COMMENT_MENTION_TEXT = "mentioned you in a comment on";

/** A comment's "mentioned you" inbox row, not a document-body one (PO-1180:
 *  My Work's Mentions section carries the former, so the inbox drops it). */
export function isCommentMentionNotice(n: { kind: string; message?: string | null }): boolean {
  return n.kind === "mention" && !!n.message?.includes(COMMENT_MENTION_TEXT);
}

/**
 * Drop a notification for everyone named in a comment.
 *
 * Unlike a document save there is no "previous" text to diff against: the
 * comment itself is the new thing, so every name in it notifies — including
 * one already named upthread. A reply that adds no name adds no notification.
 */
export async function notifyCommentMentions(params: {
  nestId: string;
  nodeId: string;
  body: string;
  /** Who wrote the comment. */
  actorEmail: string;
  baseUrl?: string;
}): Promise<number> {
  return (await commentMentionFanOut(params)).length;
}

/** notifyCommentMentions' body, returning WHO was notified so a reply can
 *  leave those people out of its participant fan-out. */
async function commentMentionFanOut(params: {
  nestId: string;
  nodeId: string;
  body: string;
  actorEmail: string;
  baseUrl?: string;
  /** Notify only these of the body's @names (an edit: the names it added,
   *  PO-1196). Unset: every name. */
  onlyNames?: string[];
}): Promise<Recipient[]> {
  const { nestId, nodeId, body, actorEmail, baseUrl } = params;
  try {
    const only = params.onlyNames ? new Set(params.onlyNames.map((n) => n.toLowerCase())) : null;
    const names = extractMentions(body || "").filter((n) => !only || only.has(n.toLowerCase()));
    const recipients = await resolveRecipients({ nestId, nodeId, names, actorEmail });
    if (recipients.length === 0) return [];

    const ctx = await buildDocContext(nestId, nodeId, baseUrl);
    const message = `${await personLabel(actorEmail)} ${COMMENT_MENTION_TEXT} "${ctx.label}"`;
    await insertInboxRows({ nestId, nodeId, recipients, message, actorEmail });
    await deliverMentionMessages({
      nestId,
      nodeId,
      recipients,
      channelMessage: channelSentence(
        actorEmail,
        recipients,
        `in a comment on *${ctx.label}*`,
      ),
      actorEmail,
    });
    return recipients;
  } catch (err) {
    console.error("[notify] comment mention fan-out failed", nestId, nodeId, err);
    return [];
  }
}

/**
 * A reply on a comment thread: the @mentions in it notify exactly as
 * notifyCommentMentions does, and everyone who already took part in the
 * thread (its opener and every earlier replier) hears about the reply too —
 * otherwise a question answered in a thread reaches nobody unless the
 * replier remembered to tag the asker.
 *
 * A participant is skipped when they are the replier, or when this same
 * reply already notified them through an @mention (one event, one row). The
 * same open-the-document check and recipient cap apply as for a mention.
 *
 * Inbox row (kind 'comment_reply', linking the document) + a direct email
 * when SMTP is configured, drawing on the same per-actor email budget as
 * mentions. No team-channel post: a reply is addressed to the people in the
 * thread, and posting every reply to the nest's channel (including the
 * server-wide webhook) would be noise the channel never asked for.
 */
export async function notifyCommentReply(params: {
  nestId: string;
  nodeId: string;
  /** The thread AFTER the reply was added — its opener and comment authors
   *  are the participants. */
  thread: { createdBy: string; comments: Array<{ author: string }> };
  body: string;
  /** Who wrote the reply. */
  actorEmail: string;
  baseUrl?: string;
}): Promise<{ mentioned: number; participants: number }> {
  const mentioned = await commentMentionFanOut(params);
  const participants = await notifyThreadParticipants({
    ...params,
    exclude: mentioned.map((r) => r.email),
  });
  return { mentioned: mentioned.length, participants: participants.length };
}

/** notifyCommentReply's participant fan-out, returning WHO was notified so
 *  notifyComment can keep its follower fan-out from pinging them again. */
async function notifyThreadParticipants(params: {
  nestId: string;
  nodeId: string;
  thread: { createdBy: string; comments: Array<{ author: string }> };
  body: string;
  actorEmail: string;
  baseUrl?: string;
  exclude: string[];
}): Promise<Recipient[]> {
  const { nestId, nodeId, thread, body, actorEmail, baseUrl } = params;
  try {
    const skip = new Set<string>(
      [actorEmail, ...params.exclude].map((e) => e.toLowerCase()),
    );
    const emails: string[] = [];
    for (const e of [thread.createdBy, ...thread.comments.map((c) => c.author)]) {
      const key = (e || "").toLowerCase();
      if (!key || skip.has(key)) continue;
      skip.add(key);
      emails.push(key);
      if (emails.length >= MAX_MENTION_RECIPIENTS) break;
    }
    if (emails.length === 0) return [];

    const db = getDb();
    const candidates: Recipient[] = [];
    for (const email of emails) {
      // No account means no inbox (e.g. an anonymous OPEN-mode author).
      const user = (await db.get(
        "SELECT id, email FROM users WHERE LOWER(email) = LOWER(?)",
        [email],
      )) as { id: string; email: string } | undefined;
      if (user) candidates.push({ email: user.email, userId: user.id });
    }
    // Someone who has since lost access to the document hears nothing about
    // it — the same rule a mention keeps.
    const checked = await Promise.all(
      candidates.map(async (r) => ({
        r,
        allowed: await canOpenNode(nestId, nodeId, r.userId, r.email),
      })),
    );
    const recipients = checked.filter((c) => c.allowed).map((c) => c.r);
    if (recipients.length === 0) return [];

    const ctx = await buildDocContext(nestId, nodeId, baseUrl);
    const message = `${await personLabel(actorEmail)} replied to a comment thread on "${ctx.label}"`;
    await insertInboxRows({
      nestId,
      nodeId,
      recipients,
      message,
      kind: "comment_reply",
      actorEmail,
    });
    return recipients;
  } catch (err) {
    console.error("[notify] comment reply fan-out failed", nestId, nodeId, err);
    return [];
  }
}

/**
 * Upper bound on watcher + reviewer recipients one comment can reach. Both
 * lists are admin-curated, so this is a backstop, not a policy: it bounds the
 * inbox rows and emails a single read-tier write can cause.
 */
export const MAX_COMMENT_FOLLOWERS = 50;

/**
 * Everything a new comment notifies: the people named in it (mentions, as
 * before) AND the people who follow the document — the person it is assigned
 * to, its watchers and its reviewer stewards (document, tag and nest scope).
 *
 * Followers get a plain "X commented on Doc" row (kind `comment`), which the
 * email gate puts in their digest. Never the comment's author,
 * never someone the comment already reached as a mention (one comment, one
 * notification each), never anyone who can't open the document, never an
 * address with no account.
 *
 * No team-channel post: a comment is read-tier and frequent, and the channel
 * rule above (no comment prose to a channel whose audience isn't derived from
 * who can read the document) applies to followers too.
 *
 * Best-effort like every fan-out: never throws, never fails the comment.
 */
export async function notifyComment(params: {
  nestId: string;
  nodeId: string;
  body: string;
  /** Who wrote the comment. */
  actorEmail: string;
  baseUrl?: string;
  /** Set for a reply: the thread AFTER the reply was added. Its participants
   *  hear about it first (kind 'comment_reply', as notifyCommentReply). */
  thread?: { createdBy: string; comments: Array<{ author: string }> };
  /**
   * The message was posted in a channel (agent team stream). A channel is a
   * conversation, not a review thread: only the people a message NAMES get an
   * inbox row. Thread participants and reviewer stewards are not notified of
   * every reply (a 35-reply thread put 22 "replied to a comment thread" rows
   * in one bell); the channel's unread count carries that instead. People
   * who chose to watch the channel node still hear about it (PO-1189,
   * AC-UX-14).
   */
  channel?: boolean;
  /** Notify only these @names (an edit's newly added ones; PO-1196). */
  onlyNames?: string[];
}): Promise<{ mentioned: number; participants: number; followers: number }> {
  const mentioned = await commentMentionFanOut(params);
  const reached = mentioned.map((r) => r.email);
  const participants = params.thread && !params.channel
    ? await notifyThreadParticipants({ ...params, thread: params.thread, exclude: reached })
    : [];
  const followers = await notifyCommentFollowers({
    ...params,
    watchersOnly: params.channel === true,
    exclude: [...reached, ...participants.map((r) => r.email)],
  });
  return { mentioned: mentioned.length, participants: participants.length, followers };
}

async function notifyCommentFollowers(params: {
  nestId: string;
  nodeId: string;
  body: string;
  actorEmail: string;
  baseUrl?: string;
  exclude: string[];
  /** Leave the reviewer stewards out (a channel post; see notifyComment). */
  watchersOnly?: boolean;
}): Promise<number> {
  const { nestId, nodeId, body, actorEmail, baseUrl } = params;
  try {
    const skip = new Set(
      [actorEmail, ...params.exclude].map((e) => e.toLowerCase()),
    );
    const [watchers, stewards, task] = await Promise.all([
      listWatchers(nestId, nodeId),
      params.watchersOnly ? [] : resolveStewardsForNode(nestId, nodeId),
      getDb().get("SELECT assignee FROM node_index WHERE nest_id = ? AND node_id = ?", [nestId, nodeId]) as Promise<{ assignee: string | null } | undefined>,
    ]);
    const emails: string[] = [];
    for (const e of [
      // The person the task is assigned to (PO-2195), first so the cap never drops them.
      ...(task?.assignee ? [task.assignee] : []),
      ...watchers.map((w) => w.user_email),
      ...stewards
        .filter((s) => s.steward.role === "reviewer")
        .map((s) => s.steward.userEmail),
    ]) {
      const key = e.toLowerCase();
      if (skip.has(key)) continue;
      skip.add(key);
      emails.push(key);
      if (emails.length >= MAX_COMMENT_FOLLOWERS) break;
    }
    if (emails.length === 0) return 0;

    // Account lookup in one read: a watcher or steward invited by email who
    // never signed up has no inbox to read.
    const users = (await getDb().all(
      `SELECT id, LOWER(email) AS email FROM users
        WHERE LOWER(email) IN (${emails.map(() => "?").join(",")})`,
      emails,
    )) as Array<{ id: string; email: string }>;
    const byEmail = new Map(users.map((u) => [u.email, u.id]));
    const candidates: Recipient[] = emails
      .filter((e) => byEmail.has(e))
      .map((e) => ({ email: e, userId: byEmail.get(e)! }));

    // A watcher row outlives the access that justified it; check access now.
    const checked = await Promise.all(
      candidates.map(async (r) => ({
        r,
        allowed: await canOpenNode(nestId, nodeId, r.userId, r.email),
      })),
    );
    const recipients = checked.filter((c) => c.allowed).map((c) => c.r);
    if (recipients.length === 0) return 0;

    const ctx = await buildDocContext(nestId, nodeId, baseUrl);
    // subject_id is the node id, as for a mention: listNotifications links
    // a 'comment' row straight to the document.
    await insertInboxRows({
      nestId,
      nodeId,
      recipients,
      message: `${await personLabel(actorEmail)} commented on "${ctx.label}"`,
      kind: "comment",
      actorEmail,
    });

    return recipients.length;
  } catch (err) {
    console.error("[notify] comment follower fan-out failed", nestId, nodeId, err);
    return 0;
  }
}
