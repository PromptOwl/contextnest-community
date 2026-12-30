/**
 * Team chat harness C2 routes (PO-1197).
 *
 *   /nests/:nestId/conversations            conversationRoutes
 *     GET  /                                → { conversations }               (mine, latest activity first)
 *     POST /            { members }         → 201 { conversation, created: true } | 200 { …, created: false }
 *     GET  /:cid[?thread=|since=|limit=|offset=] → { conversation, posts | thread | messages, … }
 *     POST /:cid/read                       → { conversation }
 *     POST /:cid/leave                      → { left: true, conversation }     (group only)
 *     POST /:cid/members { member }         → { conversation }                 (group only)
 *
 *   /nests/:nestId/channels                 channelMembershipRoutes (beside channels/routes.ts)
 *     GET  /:name/members                   → { channel, private, members }
 *     POST /:name/members { member, confirm_nest? } → { channel, private, members } (writers or channel members;
 *                                             409 nest_notice first when the channel keeps its own nest, PO-1555)
 *     POST /:name/remove { member }         → { channel, private, members }    (owner/admin, PO-1555)
 *     POST /:name/join                      → { channel }                      (public channels)
 *     POST /:name/leave                     → { left: true, channel }
 *     POST /:name/private { private }       → { channel }                      (owner/admin)
 *
 *   /nests/:nestId/chat                     chatRoutes (beside Hootie's POST /chat)
 *     GET   /settings                       → { chat, updated_by, updated_at }
 *     PATCH /settings { chat }              → the same                         (owner/admin)
 *     GET   /presence                       → { active: [...] }
 *     POST  /presence { status?, client? }  → { ok, expires_in }
 *     POST  /typing { conversation }        → { ok }
 *     POST  /attachments?conversation=<id>  → 201 { attachment }               (whoever may post there; PO-2017)
 *     GET   /attachments/:id                → the file                         (whoever may read its conversation)
 *     GET   /events                         → text/event-stream
 *
 *   /me/chat                                meChatRoutes
 *     GET /preferences                      → { default, nests }
 *     PUT /preferences { nest_id, conversation?, level } → { preference }
 *     GET /unread                           → { total, mentions, nests }
 *
 * The nest middleware (app.ts) answers 404 for all of these while the server
 * switch or the nest's chat setting is off (except GET/PATCH /chat/settings,
 * gated by the server switch only, so chat can be turned back on), admits
 * the POSTs at read tier (a read collaborator may message; the capability
 * gate still refuses read-only keys), and license-gates them like channels.
 * Each handler checks its own rule through the service, as MCP does.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AuthEnv } from "../auth/middleware.js";
import { config } from "../config.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { attributeRequest } from "../shared/client-metadata.js";
import { NotFoundError, ValidationError } from "../shared/errors.js";
import { channelPostRefusal, isNestMember } from "../channels/channel-service.js";
import { parseByteRange } from "../nests/asset-routes.js";
import { IMAGE_MAX_BYTES, chatFileType, readUploadRequest, supportedTypes } from "../nodes/upload-service.js";
import { attachmentPath, inlineDisposition, saveAttachment, sentAttachment } from "./attachments.js";
import { messageClient, displayNames } from "../channels/message-meta.js";
import {
  addConversationMember,
  findOrCreateConversation,
  leaveConversation,
  listConversations,
  markConversationRead,
  readConversation,
} from "./conversations.js";
import { answerDmNest, askDmNest, dmNestState, stopDmNest } from "./dm-nests.js";
import { inviteChannelMember, joinChannel, leaveChannel, listChannelMembers, removeChannelMember, setChannelPrivate } from "./members.js";
import { getNestChatSettings, nestChatEnabled, setNestChat } from "./settings.js";
import { activePresence, heartbeat, parseStatus, PRESENCE_TTL_MS, typing } from "./presence.js";
import { canReadContainer, getPreferences, setPreference } from "./preferences.js";
import { myAgents } from "./my-agents.js";
import { agentsRoom } from "./agents-room.js";
import { agentRuns } from "../agents/runs.js";
import { chatUnreadSummary } from "./unread.js";
import { mayHearChat } from "../me/work-events.js";
import { serveEventStream } from "../shared/event-stream.js";
import { retryAfterSeconds, tryConsume } from "../shared/rate-limit.js";

/** Unread summaries one person may ask for per minute. */
const UNREAD_BUDGET = { max: 60, windowMs: 60_000 };

export const conversationRoutes = new Hono<AuthEnv>();
export const channelMembershipRoutes = new Hono<AuthEnv>();
export const chatRoutes = new Hono<AuthEnv>();
export const meChatRoutes = new Hono<AuthEnv>();

async function caller(c: any) {
  const userId = c.get("userId") as string;
  return { nestId: c.req.param("nestId") as string, userId, userEmail: await resolveCallerEmail(userId), crossNest: !c.get("nestScope") };
}

async function jsonObject(c: any): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("request body must be a JSON object");
  return body as Record<string, unknown>;
}

function param(c: any, name: string): string {
  const raw = c.req.param(name) as string;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// ─── conversations ──────────────────────────────────────────────────────

conversationRoutes.get("/", async (c) => c.json(await listConversations(await caller(c))));

conversationRoutes.post("/", async (c) => {
  const body = await jsonObject(c);
  const result = await findOrCreateConversation(await caller(c), body.members);
  return c.json(result, result.created ? 201 : 200);
});

conversationRoutes.get("/:cid", async (c) =>
  c.json(
    await readConversation(await caller(c), {
      conversation: param(c, "cid"),
      thread: c.req.query("thread"),
      since: c.req.query("since"),
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
    }),
  ),
);

// PO-1556: a one-on-one's shared nest. GET is the state; POST
// { action: "ask" | "answer" (with yes) | "stop" } from a signed-in browser
// session only (EX-6): an API key, an agent or MCP is refused.
conversationRoutes.get("/:cid/nest", async (c) => c.json(await dmNestState(await caller(c), param(c, "cid"))));
conversationRoutes.post("/:cid/nest", async (c) => {
  const body = await jsonObject(c);
  const who = { ...(await caller(c)), session: c.get("apiKeyId") === null && c.get("principalKind") === "human" };
  const action = String(body.action ?? "");
  if (action === "ask") return c.json(await askDmNest(who, param(c, "cid")));
  if (action === "answer") return c.json(await answerDmNest(who, param(c, "cid"), body.yes));
  if (action === "stop") return c.json(await stopDmNest(who, param(c, "cid")));
  throw new ValidationError('action must be "ask", "answer" or "stop"');
});
conversationRoutes.post("/:cid/read", async (c) => c.json(await markConversationRead(await caller(c), param(c, "cid"))));
conversationRoutes.post("/:cid/leave", async (c) => c.json(await leaveConversation(await caller(c), param(c, "cid"))));
conversationRoutes.post("/:cid/members", async (c) => {
  const body = await jsonObject(c);
  return c.json(await addConversationMember(await caller(c), param(c, "cid"), body.member));
});

// ─── channel membership ─────────────────────────────────────────────────

channelMembershipRoutes.get("/:name/members", async (c) => c.json(await listChannelMembers(await caller(c), param(c, "name"))));
channelMembershipRoutes.post("/:name/members", async (c) => {
  const body = await jsonObject(c);
  return c.json(await inviteChannelMember(await caller(c), param(c, "name"), body.member, { confirmNest: body.confirm_nest }));
});
channelMembershipRoutes.post("/:name/remove", async (c) => {
  const body = await jsonObject(c);
  return c.json(await removeChannelMember(await caller(c), param(c, "name"), body.member));
});
channelMembershipRoutes.post("/:name/join", async (c) => c.json(await joinChannel(await caller(c), param(c, "name"))));
channelMembershipRoutes.post("/:name/leave", async (c) => c.json(await leaveChannel(await caller(c), param(c, "name"))));
channelMembershipRoutes.post("/:name/private", async (c) => {
  const body = await jsonObject(c);
  return c.json(await setChannelPrivate(await caller(c), param(c, "name"), body.private));
});

// ─── chat: settings, presence, typing, events ───────────────────────────

chatRoutes.get("/settings", async (c) => {
  const who = await caller(c);
  // A management read with no message content: members, and the nest's
  // admins — including a server admin who isn't a chat member, so they can
  // still see and flip the switch (PATCH below has the same rule).
  const access = await resolveNestAccess(who.nestId, who.userId);
  if (config.AUTH_MODE !== "open" && !isChatMember(access) && !["owner", "admin"].includes(access.permission)) {
    throw new NotFoundError("Not found");
  }
  return c.json(await getNestChatSettings(who.nestId));
});

chatRoutes.patch("/settings", async (c) => {
  const body = await jsonObject(c);
  const who = await caller(c);
  return c.json(await setNestChat(who.nestId, who.userId, { chat: body.chat }));
});

/** Members only; the same 404 as for a nest the caller can't see. */
async function member(c: any) {
  const who = await caller(c);
  if (!(await isNestMember(who.nestId, who.userId))) throw new NotFoundError("Not found");
  return who;
}

chatRoutes.get("/presence", async (c) => {
  const who = await member(c);
  return c.json({ active: await activePresence(who.nestId), expires_in: PRESENCE_TTL_MS / 1000 });
});

chatRoutes.post("/presence", async (c) => {
  const body = await jsonObject(c);
  const who = await member(c);
  const status = parseStatus(body.status);
  // Shown as the agent only when the caller DECLARED one (message-meta.ts).
  const client = messageClient(attributeRequest(c, body.client), body.client, c.get("apiKeyLabel"));
  if (!heartbeat(who.nestId, { userId: who.userId, email: who.userEmail, agent: client?.agent ?? null }, status)) {
    return c.json({ error: "Too many heartbeats — one every few seconds is plenty." }, 429, { "Retry-After": "10" });
  }
  return c.json({ ok: true, expires_in: PRESENCE_TTL_MS / 1000 });
});

chatRoutes.post("/typing", async (c) => {
  const body = await jsonObject(c);
  const who = await member(c);
  const container = typeof body.conversation === "string" ? body.conversation.trim() : "";
  if (!container) throw new ValidationError("conversation is required — a channel node id or a conversation id.");
  if (!(await canReadContainer(who.nestId, container, who.userId, who.userEmail))) throw new NotFoundError("Conversation not found");
  const client = messageClient(attributeRequest(c, body.client), body.client, c.get("apiKeyLabel"));
  const name = (await displayNames([who.userEmail])).get(who.userEmail.toLowerCase()) ?? who.userEmail;
  if (!typing(who.nestId, container, { userId: who.userId, email: who.userEmail, name, agent: client?.agent ?? null })) {
    return c.json({ error: "Too many typing signals." }, 429, { "Retry-After": "5" });
  }
  return c.json({ ok: true });
});

// ─── files on messages (PO-2017) ────────────────────────────────────────

/** Files one person may upload per minute. */
const UPLOAD_BUDGET = { max: 30, windowMs: 60_000 };

/** The largest upload request: the biggest file allowed, plus its framing. */
export function chatFileMaxRequestBytes(): number {
  return Math.max(config.VIDEO_MAX_BYTES, config.PDF_MAX_BYTES, IMAGE_MAX_BYTES) + 1024 * 1024;
}

export function chatFileTooLargeMessage(): string {
  return `The file is too large. Allowed: ${supportedTypes(["image", "video", "pdf"])}.`;
}

// The conversation is in the address, not the body, so access is settled
// before a file is read. The file belongs to nobody's message until a post or
// reply names it (annotations/routes.ts).
chatRoutes.post(
  "/attachments",
  (c, next) => bodyLimit({ maxSize: chatFileMaxRequestBytes(), onError: (c) => c.json({ error: chatFileTooLargeMessage() }, 413) })(c, next),
  async (c) => {
    const who = await member(c);
    const nodeId = (c.req.query("conversation") ?? "").trim();
    if (!nodeId) throw new ValidationError("conversation is required — a channel node id or a conversation id.");
    if (!(await canReadContainer(who.nestId, nodeId, who.userId, who.userEmail))) throw new NotFoundError("Conversation not found");
    const refusal = await channelPostRefusal(who.nestId, nodeId, who.userId, who.userEmail);
    if (refusal) return c.json({ error: refusal.error }, refusal.status);
    const bucket = `chat-upload:${who.userId}`;
    if (!tryConsume(bucket, UPLOAD_BUDGET)) {
      return c.json({ error: "Too many uploads — wait a moment and try again." }, 429, { "Retry-After": String(retryAfterSeconds(bucket, UPLOAD_BUDGET)) });
    }
    const { upload } = await readUploadRequest(c, "chat");
    const attachment = await saveAttachment({ nestId: who.nestId, nodeId, userId: who.userId }, { ...upload, type: chatFileType(upload) });
    return c.json({ attachment }, 201);
  },
);

// One answer for every reason a file can't be opened: unknown, not sent yet,
// its message deleted, or the caller is not in its conversation. Access is
// checked on every request, so the browser must ask again each time
// (`no-cache`), never `immutable` as the nest's assets are.
chatRoutes.get("/attachments/:id", async (c) => {
  const who = await caller(c);
  const file = (await isNestMember(who.nestId, who.userId)) ? await sentAttachment(who.nestId, param(c, "id")) : undefined;
  if (!file || !(await canReadContainer(who.nestId, file.node_id, who.userId, who.userEmail))) throw new NotFoundError("Attachment not found");
  const path = attachmentPath(who.nestId, file);
  const size = await stat(path).then((s) => s.size, () => null);
  if (size === null) throw new NotFoundError("Attachment not found");
  // The bytes behind an id never change.
  const etag = `"${file.id}"`;
  const headers: Record<string, string> = {
    "Content-Type": file.type,
    "Content-Disposition": inlineDisposition(file.name),
    "Content-Security-Policy": "sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-cache",
    Vary: "Authorization, Cookie",
    "Accept-Ranges": "bytes",
    ETag: etag,
  };
  const known = c.req.header("If-None-Match")?.split(",").map((t) => t.trim());
  if (known?.some((t) => t === etag || t === "*")) return c.body(null, 304, headers);
  const ifRange = c.req.header("If-Range");
  const range = ifRange && ifRange !== etag ? null : parseByteRange(c.req.header("Range"), size);
  if (range === "unsatisfiable") return c.body(null, 416, { ...headers, "Content-Range": `bytes */${size}` });
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const out = {
    ...headers,
    "Content-Length": String(end - start + 1),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
  };
  const status = range ? 206 : 200;
  if (c.req.method === "HEAD" || size === 0) return c.body(null, status, out);
  return c.body(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>, status, out);
});

chatRoutes.get("/events", async (c) => {
  const who = await member(c);
  return serveEventStream(c, {
    topic: who.nestId,
    userId: who.userId,
    hello: { nest_id: who.nestId },
    // The same rule as the chat events /me/events carries (me/work-events.ts mayHearChat).
    canSee: (ev) => mayHearChat(ev, who.userId),
    // Someone removed from the nest, or with chat switched off, stops hearing it.
    stillAllowed: async () => (await isNestMember(who.nestId, who.userId)) && (await nestChatEnabled(who.nestId)),
  });
});

// ─── Stop an agent's work in a thread (Agents room, PO-1655; agents/runs.ts) ──
//   POST /nests/:id/chat/stop { thread } → { stopped }   (its asker, or anyone who may post there)

chatRoutes.post("/stop", async (c) => {
  const who = await caller(c);
  const body = await jsonObject(c);
  if (typeof body.thread !== "string" || !body.thread) throw new ValidationError("thread is required");
  return c.json({ stopped: await agentRuns.stopThread(who, body.thread) });
});

// ─── /me/chat ───────────────────────────────────────────────────────────

meChatRoutes.use("*", async (c, next) => {
  if (!config.TEAM_CHAT_ENABLED) return c.json({ error: "Not found" }, 404);
  await next();
});

meChatRoutes.get("/preferences", async (c) => c.json(await getPreferences(c.get("userId"))));

meChatRoutes.put("/preferences", async (c) => {
  const body = await jsonObject(c);
  const userId = c.get("userId");
  return c.json(await setPreference({ userId, userEmail: await resolveCallerEmail(userId) }, { nest_id: body.nest_id, conversation: body.conversation, level: body.level }));
});

/** What the agents that write under my login have said (One chat 8). */
meChatRoutes.get("/agents", async (c) => {
  const userId = c.get("userId");
  // Its own bucket: reading this list must not use up the unread badge's reads.
  if (!tryConsume(`chat-agents:${userId}`, UNREAD_BUDGET)) {
    return c.json({ error: "Too many reads — every 30 s is plenty." }, 429, { "Retry-After": "10" });
  }
  const email = await resolveCallerEmail(userId);
  // The Agents room (PO-1655): every agent thread I can read, live work included; `?nest=` narrows it.
  const [mine, room] = await Promise.all([myAgents({ userId, email }), agentsRoom({ userId, email, nestId: c.req.query("nest") || null })]);
  return c.json({ ...mine, room });
});

meChatRoutes.get("/unread", async (c) => {
  const userId = c.get("userId");
  if (!tryConsume(`chat-unread:${userId}`, UNREAD_BUDGET)) {
    return c.json({ error: "Too many unread reads — every 30 s is plenty." }, 429, { "Retry-After": "10" });
  }
  return c.json(await chatUnreadSummary({ userId, email: await resolveCallerEmail(userId) }));
});
