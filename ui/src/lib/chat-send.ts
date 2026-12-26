/**
 * The one way the chat sends (PO-1540). A message leaves the box at once and
 * stands here until the list shows it: sent one at a time per conversation,
 * in the order written, also after the person has moved on. Each has a name
 * of its own (`client.nonce`), so asking again after a lost answer makes
 * nothing new on the server.
 *
 * "Not sent" is said only when it is certain: the server refused it, or there
 * was no connection to send it over. With no answer it may be there, so the
 * page asks again and then leaves Retry to the person.
 *
 * Kept in memory only: a reload loses it (the browser asks first), and
 * signing out drops it.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { onlineManager } from "@tanstack/react-query";
import { toast } from "sonner";
import * as api from "./api";
import { currentChatDraft, setChatDraft, type ChatDraftPlace } from "./chat-drafts";
import { containerNodeId, parseContainerKey } from "./chat-live";

export interface SendFailure {
  kind: "refused" | "unknown";
  /** The server's reason, for a refusal. */
  reason: string | null;
}

/** A clear no from the server, or no answer to rely on. */
export function sendFailure(error: unknown): SendFailure {
  const { status = 0, message } = (error ?? {}) as Partial<api.ApiError>;
  // 408 comes from something in between that gave up waiting.
  if (status < 400 || status >= 500 || status === 408) return { kind: "unknown", reason: null };
  // Something in between may refuse too, with a web page: no reason to show.
  return { kind: "refused", reason: message && !message.trimStart().startsWith("<") ? message : null };
}

export interface OutgoingMessage extends ChatDraftPlace {
  nonce: string;
  body: string;
  /** When it was written (ISO). */
  at: string;
  /** `waiting`: in line or on its way. `sent`: the server has it, as `id`. `unknown`: no answer came. */
  state: "waiting" | "sent" | "refused" | "offline" | "unknown";
  /** What happened, in a sentence: the server's words where it gave any. */
  reason: string | null;
  /** A try went unanswered, so it may be on the server whatever comes later. */
  unanswered: boolean;
  /** The thread it started, or the reply it is. */
  id: string | null;
  onSent: (mentions: api.PostedMention[] | undefined) => void;
}

/** The waits before asking again after no answer. */
const AGAIN_MS = [1_000, 3_000];
const ANSWER_WITHIN_MS = 30_000;

/** The server says somebody else is signed in: the page asks who. */
export const OTHER_PERSON_EVENT = "chat:other-person";
/** The user id of each login this page knew: whose message it is, for the server. */
const userIds = new Map<string, string>();
let signedIn = "";
/** Who is signed in; null when the session ended. The notices of anybody else
 *  hold their words, so they go. */
export function setSender(me: { email: string; id?: string } | null): void {
  signedIn = me?.email ?? "";
  if (me?.id) userIds.set(me.email, me.id);
  outbox.forEach((m) => m.me !== signedIn && toast.dismiss(m.nonce));
}

let outbox: readonly OutgoingMessage[] = [];
/** Whether this server knows a message by its nonce, as its last answer
 *  showed; null before the first. One that doesn't would post a second try twice. */
let serverKnowsNonce: boolean | null = null;
const busy = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function set(next: readonly OutgoingMessage[]) {
  outbox = next;
  listeners.forEach((l) => l());
}
const patch = (nonce: string, change: Partial<OutgoingMessage>) => set(outbox.map((m) => (m.nonce === nonce ? { ...m, ...change } : m)));
const lineOf = (p: ChatDraftPlace) => JSON.stringify([p.me, p.nestId, p.container]);
const sameConversation = (a: ChatDraftPlace, b: ChatDraftPlace) => lineOf(a) === lineOf(b);

/** The conversations on screen; what fails in any other is said in a notice. */
const onScreen: string[] = [];
export function useOnScreen(place: ChatDraftPlace): void {
  const line = lineOf(place);
  useEffect(() => {
    onScreen.push(line);
    return () => void onScreen.splice(onScreen.indexOf(line), 1);
  }, [line]);
}

function stop(m: OutgoingMessage, change: Pick<OutgoingMessage, "state" | "reason">): void {
  if (!outbox.some((x) => x.nonce === m.nonce)) return;
  patch(m.nonce, change);
  if (m.me !== signedIn || onScreen.includes(lineOf(m))) return;
  const place = parseContainerKey(m.container);
  toast.error(`A message in ${place?.kind === "channel" ? place.name : "a direct message"} ${change.state === "unknown" ? "may not have been" : "was"} not sent`, {
    id: m.nonce,
    description: `“${m.body.slice(0, 80)}” ${change.reason ?? ""}`,
    duration: Infinity,
    closeButton: true,
  });
}

/** Not `crypto.randomUUID`: a server on plain HTTP in a LAN has none. */
const newNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

export const outgoingMessages = () => outbox;

export function sendMessage(place: ChatDraftPlace, body: string, onSent: OutgoingMessage["onSent"]): void {
  set([...outbox, { ...place, nonce: newNonce(), body, at: new Date().toISOString(), state: "waiting", reason: null, unanswered: false, id: null, onSent }]);
  void sendWaiting(place);
}

export function retryMessage(m: OutgoingMessage): void {
  toast.dismiss(m.nonce);
  patch(m.nonce, { state: "waiting", reason: null });
  void sendWaiting(m);
}

export function dropMessage(nonce: string): void {
  toast.dismiss(nonce);
  set(outbox.filter((m) => m.nonce !== nonce));
}

/** Signing out, or somebody else signing in: nothing more is sent. */
export function clearOutbox(): void {
  outbox.forEach((m) => toast.dismiss(m.nonce));
  set([]);
}

async function sendWaiting(place: ChatDraftPlace): Promise<void> {
  const line = lineOf(place);
  if (busy.has(line)) return;
  busy.add(line);
  for (let m; (m = outbox.find((x) => x.state === "waiting" && sameConversation(x, place))); ) await deliver(m);
  busy.delete(line);
}

async function deliver(m: OutgoingMessage): Promise<void> {
  for (let tries = 0; outbox.some((x) => x.nonce === m.nonce); tries++) {
    const online = onlineManager.isOnline();
    const { unanswered } = outbox.find((x) => x.nonce === m.nonce)!;
    let answer;
    try {
      answer = await post(m);
    } catch (e) {
      const { status, body, name } = (e ?? {}) as Partial<api.ApiError>;
      if (status === 401) return sessionEnded(m);
      const { kind, reason } = sendFailure(e);
      if (kind === "refused") {
        stop(m, { state: unanswered ? "unknown" : "refused", reason });
        if ((body as { code?: string } | undefined)?.code === "other_person") window.dispatchEvent(new Event(OTHER_PERSON_EVENT));
        return;
      }
      if (!online && !unanswered && !status && name !== "TimeoutError") return stop(m, { state: "offline", reason: "There is no connection." });
      patch(m.nonce, { unanswered: true });
      if (serverKnowsNonce === false || !online || tries === AGAIN_MS.length)
        return stop(m, { state: "unknown", reason: status ? "The server had a problem." : "The server did not answer." });
      await new Promise((r) => setTimeout(r, AGAIN_MS[tries]));
      continue;
    }
    patch(m.nonce, { state: "sent", id: answer.id });
    return m.onSent(answer.mentions);
  }
}

async function post(m: OutgoingMessage) {
  const node = containerNodeId(parseContainerKey(m.container)!);
  const client = { nonce: m.nonce };
  const options = { signal: AbortSignal.timeout(ANSWER_WITHIN_MS), sentBy: userIds.get(m.me) };
  const { thread, comment_id, mentions } = await (m.thread
    ? api.replyAnnotation(m.nestId, node, m.thread, m.body, client, options)
    : api.createAnnotation(m.nestId, node, { body: m.body, anchor: null, client }, options));
  // A 200 from something in between (a Wi-Fi sign-in page) is no answer.
  if (!thread || !comment_id) throw new Error("Not the server's answer");
  serverKnowsNonce = thread.comments.some((c) => c.client?.nonce === m.nonce);
  return { id: m.thread ? comment_id : thread.id, mentions };
}

/** The session ended: what waits here goes back where it was written, ahead
 *  of anything typed since, and is there after signing in again. One that may
 *  be on the server stays a message, so that Retry sends it under its name. */
function sessionEnded(m: OutgoingMessage): void {
  const waiting = outbox.filter((x) => x.state === "waiting" && sameConversation(x, m));
  const back = waiting.filter((x) => !x.unanswered);
  set(outbox.filter((x) => !back.includes(x)).map((x) => (waiting.includes(x) ? { ...x, state: "unknown", reason: "You were signed out." } : x)));
  for (const x of back.reverse()) setChatDraft(x, [x.body, currentChatDraft(x)].filter(Boolean).join("\n"));
}

/** This conversation's messages that the list does not show yet, oldest first. */
export function useOutgoing({ me, nestId, container }: ChatDraftPlace): OutgoingMessage[] {
  const all = useSyncExternalStore(subscribe, outgoingMessages, outgoingMessages);
  return useMemo(() => all.filter((m) => sameConversation(m, { me, nestId, container })), [all, me, nestId, container]);
}

if (typeof window !== "undefined") {
  window.addEventListener?.("beforeunload", (e) => {
    if (outbox.some((m) => m.state !== "sent")) e.preventDefault();
  });
}
