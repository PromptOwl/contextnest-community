/**
 * What happens after a person's message lands in a comment thread — a channel
 * post or a document comment — and what the caller is told about it.
 *
 * ONE function for the REST thread routes and MCP `context_comment`, so the
 * two can't drift (they did: the fan-out used to be copied into each):
 *
 *   1. notify the people it names (and, on a document, the thread's
 *      participants and the document's followers — not in a channel, where
 *      only a mention notifies);
 *   2. index who it tags, for My Work's Mentions;
 *   3. wake the tagged agents that have a webhook target;
 *   4. re-project an artifact's annotations node;
 *
 * and then says, per `@name`, what it reached (PO-1190, AC-AX-04): a person
 * (and whether they were notified), a known agent (and whether a wake-up went
 * out), or nobody. A first name that matches no one used to miss silently.
 *
 * Those outcomes are told only to a caller who may see the nest's roster
 * (`canSeeRoster`: someone on it, or a writer). Commenting is read-tier, so a
 * visitor to a public nest can comment on a published page; answering them
 * "@john reached John Smith" would let anyone enumerate who is on the nest.
 * They get an empty list.
 *
 * Never called for text a model wrote (Hootie, a metacognition agent) or for
 * a server-composed reply (promote): those must not page anyone.
 */
import type { AnnotationThread, CommentOrigin } from "../annotations/types.js";
import { syncAnnotationsNode } from "../annotations/service.js";
import { canOpenNode, notifyComment, notifyCommentFollowers } from "../governance/mention-notify.js";
import { indexPostedMessage, justWritten } from "../mentions/mention-index.js";
import { wakeForPostedMessage, type WakeOutcome } from "../stream/agent-wake.js";
import { canSeeRoster, listNestPeople } from "../nests/people-service.js";
import { channelNameOf, isChannelNode } from "./channel-node.js";
import { normHandle, resolveBodyMentions } from "./message-meta.js";
import { indexBroadcast } from "./broadcast.js";
// Team chat harness C2 (PO-1197): conversations, the live event, 'all' subscribers.
import { isConversationId } from "../chat/containers.js";
import { afterPostedMessage, indexConversationAgents } from "../chat/hooks.js";
import { recordMessageLinks } from "../memory/links.js";
import { onPostedMessage as watchPostedMessage } from "../memory/watcher.js";
import { mentionInviteOffer, type InviteOffer } from "../mentions/invite-offer.js";
import { extractMentions } from "../shared/mentions.js";

export type MentionOutcome =
  | { name: string; kind: "person"; display_name: string; notified: boolean }
  | { name: string; kind: "agent"; wake: WakeOutcome }
  /** `@channel` / `@here` in a channel: how many other members it reached (PO-1196). */
  | { name: string; kind: "everyone"; reached: number }
  | { name: string; kind: "nobody" };

export interface PostedMessage {
  node_id: string;
  thread_id: string;
  /** The message just written (null only if it can't be told apart). */
  comment_id: string | null;
  mentions: MentionOutcome[];
  /** PO-1625/PO-1788: who the message named that lacks access, and what the
   *  poster may do (mentions/invite-offer.ts). Absent when none. */
  invite?: InviteOffer;
}

export async function fanOutPostedMessage(params: {
  nestId: string;
  nodeId: string;
  /** The thread AFTER the message was added. */
  thread: AnnotationThread;
  /** True for a reply, false for the message that opened the thread. */
  isReply: boolean;
  body: string;
  authorEmail: string;
  /** The poster's user id: decides whether they may be told who was reached. */
  authorUserId: string;
  baseUrl?: string;
  /** Set for a public reader's comment, which waits for a steward. */
  origin?: CommentOrigin;
}): Promise<PostedMessage> {
  const { nestId, nodeId, thread, isReply, body, authorEmail, baseUrl } = params;
  // A conversation (C2) is a channel-like container: only mentions notify.
  const conversation = isConversationId(nodeId);
  const channel = conversation || (await isChannelNode(nestId, nodeId));
  const commentId = justWritten(thread, authorEmail);

  if (params.origin === "public_reader") {
    // Nobody has approved it yet: it tells the document's watchers and reviewer
    // stewards, and mentions, wakes and projects nothing.
    await notifyCommentFollowers({ nestId, nodeId, body, actorEmail: authorEmail, baseUrl, exclude: [] });
    return { node_id: nodeId, thread_id: thread.id, comment_id: commentId, mentions: [] };
  }

  await notifyComment({ nestId, nodeId, body, actorEmail: authorEmail, baseUrl, channel, ...(isReply ? { thread } : {}) });
  await indexPostedMessage({ nestId, nodeId, thread, body, authorEmail });
  // `@channel` / `@here`: a row for every other member (channels only; after
  // the named rows, which it skips). Never wakes anyone.
  const reached =
    channel && commentId ? await indexBroadcast({ nestId, nodeId, threadId: thread.id, commentId, body, authorEmail }) : 0;
  // An agent member of a DM is addressed by every message in it (C2; a group
  // needs an explicit @mention).
  if (conversation) await indexConversationAgents({ nestId, nodeId, thread, authorEmail });
  // Reads the index rows just written, so it runs after them.
  const wakes = await wakeForPostedMessage({ nestId, nodeId, thread, authorEmail });
  // Agents the back-and-forth limit held back: said on the message itself, so
  // the room shows "paused" instead of silence (Agents room, PO-1655).
  const held = [...wakes].filter(([, w]) => w === "rate_limited").map(([h]) => h);
  if (held.length && commentId) {
    const { markMessage } = await import("../agents/runs.js");
    await markMessage(nestId, nodeId, thread.id, commentId, { wake_paused: held }).catch(() => {});
  }
  // A conversation has no node to project into.
  if (!conversation) await syncAnnotationsNode(nestId, nodeId, authorEmail);

  const posted: PostedMessage = { node_id: nodeId, thread_id: thread.id, comment_id: commentId, mentions: [] };
  // The live event and the 'all' subscribers (C2); never for a document thread.
  if (channel) await afterPostedMessage({ nestId, nodeId, thread, isReply, authorEmail, commentId });
  // Memory snowball (team chat C6, PO-1199): the nodes this message names
  // become thread→node relations, and a watched channel's agent sees it.
  // Both best effort — never the poster's problem.
  await recordMessageLinks({ nestId, nodeId, threadId: thread.id, messageId: commentId, body, authorEmail, authorUserId: params.authorUserId }).catch((err) =>
    console.warn("[memory] links not recorded", nestId, thread.id, err?.message ?? err),
  );
  await watchPostedMessage({ nestId, nodeId, threadId: thread.id, body }).catch(() => {});
  // "@hootie …" in a channel (C7, PO-1198): the nest answers in the thread, as
  // this person, in the background. Channels only — DMs to Hootie are deferred
  // (C2 conversations). The answer it posts never comes back through here.
  const { hootieAnswersInChannels, isHootieAlias } = await import("../agents/hootie-in-channels.js");
  // Whether this message asks Hootie a question it will answer (PO-1650): its
  // mention outcome then says the wake-up was sent.
  const hootieAsked =
    channel && !conversation && !!commentId && hootieAnswersInChannels() && (await (await import("../agents/ask-nest.js")).hootieWillAnswer(body));
  if (channel && !conversation && commentId) {
    const { triggerHootieForMessage } = await import("../agents/ask-nest.js");
    triggerHootieForMessage({ nestId, nodeId, threadId: thread.id, commentId, body, authorEmail, authorUserId: params.authorUserId, baseUrl });
  }
  const mayKnow = await canSeeRoster(nestId, params.authorUserId, authorEmail, await listNestPeople(nestId)).catch(() => false);
  if (!mayKnow) return posted;

  const author = authorEmail.toLowerCase();
  const mentions = posted.mentions;
  for (const m of (await resolveBodyMentions(nestId, [body], { broadcast: channel, viewer: { userId: params.authorUserId, email: authorEmail } }).catch(() => [[]]))[0] ?? []) {
    if (m.everyone) {
      mentions.push({ name: m.name, kind: "everyone", reached });
      continue;
    }
    if (m.person) {
      const p = m.person;
      const notified =
        !!p.userId && p.email.toLowerCase() !== author && (await canOpenNode(nestId, nodeId, p.userId, p.email).catch(() => false));
      mentions.push({ name: m.name, kind: "person", display_name: p.name?.trim() || p.email, notified });
      continue;
    }
    // The nest agent answers a question it is @mentioned in, in a channel
    // (PO-1550 follow-up): its wake-up is that answer being started. Not for
    // "@agent remember this" (the listener's ask) or a channel where it is off.
    const nestAgent = !!m.agent?.nest_agent && !!m.agent.wakeable;
    const answers =
      nestAgent && channel && !conversation && commentId && (await (await import("../agents/ask-nest.js")).nestAgentWillAnswer(nestId, channelNameOf(nodeId), body));
    // Hootie (PO-1650) and the nest agent (PO-1550) each say "sent" only when they will answer.
    const hootie = isHootieAlias(m.name);
    const wake = hootie
      ? hootieAsked ? "sent" : "skipped"
      : nestAgent ? (answers ? "sent" : "skipped") : wakes.get(normHandle(m.name));
    if (m.agent?.kind === "nest" && !hootie) {
      // A nest agent document answers in-house, in the thread (agents/crew.ts).
      mentions.push({ name: m.name, kind: "agent", wake: channel && !conversation ? "sent" : "no_webhook" });
    } else if (m.agent || wake === "sent") {
      mentions.push({ name: m.name, kind: "agent", wake: wake ?? (m.agent?.wakeable ? "skipped" : "no_webhook") });
    } else {
      mentions.push({ name: m.name, kind: "nobody" });
    }
  }
  // A dm's agent is addressed without an @: its outcome too, so a held-back wake isn't silent.
  const listed = new Set(mentions.map((m) => normHandle(m.name)));
  for (const [handle, wake] of wakes) if (!listed.has(handle)) mentions.push({ name: handle, kind: "agent", wake });
  // PO-1625: who it named that is not in the nest, and the explicit invite on offer.
  // A DM (conversation) has its own member list: not offered there.
  if (!conversation) {
    const offer = await mentionInviteOffer({ nestId, nodeId, names: extractMentions(body || ""), actorEmail: authorEmail, actorUserId: params.authorUserId });
    if (offer) posted.invite = offer;
  }
  return posted;
}


/** The outcomes in one line, for a tool's text result; "" when none. */
export function mentionsLine(mentions: MentionOutcome[]): string {
  if (mentions.length === 0) return "";
  const parts = mentions.map((m) => {
    if (m.kind === "person") return `@${m.name} reached ${m.display_name}${m.notified ? "" : " (not notified: it is you, or they can't open this)"}`;
    if (m.kind === "everyone") return `@${m.name} reached ${m.reached} other ${m.reached === 1 ? "person" : "people"} added to the nest`;
    if (m.kind === "agent") {
      return m.wake === "sent"
        ? `@${m.name} is an agent, wake-up sent`
        : m.wake === "no_webhook"
          ? `@${m.name} is an agent with no webhook (it finds this in its context_my_work)`
          : m.wake === "rate_limited"
            ? `@${m.name} is an agent, rate limit reached: no wake-up for now (it finds this in its context_my_work)`
            : `@${m.name} is an agent, no wake-up sent this time`;
    }
    return `@${m.name} matched nobody`;
  });
  return `Mentions: ${parts.join("; ")}.`;
}
