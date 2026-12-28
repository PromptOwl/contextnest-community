/**
 * PO-1540: the chat's one way to send (chat-send.ts), and its drafts on the
 * page (chat-drafts.ts), where the browser can't play the case: a server that
 * does not know a message by its nonce, a try without an answer followed by a
 * clear no, a session that ends with several messages waiting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatDraftPlace } from "./chat-drafts";

const AT: ChatDraftPlace = { me: "olivia@fernhill.test", nestId: "fernhill", container: "general" };
const NEVER = () => Promise.reject(new TypeError("Failed to fetch"));
const refuse = (status: number, error: string) => async () => new Response(JSON.stringify({ error }), { status });

let send: typeof import("./chat-send");
let drafts: typeof import("./chat-drafts");
let onlineManager: (typeof import("@tanstack/react-query"))["onlineManager"];
let sent: Array<{ body: string; client: { nonce: string } }>;
let sentBy: Array<string | undefined>;
let toasts: Map<string, string>;
let answers: Array<() => Promise<Response>>;
/** The server; `knows`: it gives the nonce back. */
let knows: boolean;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  sent = [];
  sentBy = [];
  answers = [];
  knows = true;
  toasts = new Map();
  vi.doMock("sonner", () => ({ toast: { error: (title: string, o: { id: string; description: string }) => toasts.set(o.id, `${title}: ${o.description}`), dismiss: (id: string) => toasts.delete(id) } }));
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sentBy.push((init.headers as Record<string, string>)["X-CN-Sent-By"]);
    const body = JSON.parse(init.body as string);
    sent.push(body);
    const answer = answers.shift();
    if (answer) return answer();
    const id = `m${sent.length}`;
    return new Response(JSON.stringify({ thread: { id: `t-${id}`, comments: [{ id, ...(knows ? { client: body.client } : {}) }] }, comment_id: id, mentions: [] }), { status: 201 });
  });
  ({ onlineManager } = await import("@tanstack/react-query"));
  onlineManager.setOnline(true);
  drafts = await import("./chat-drafts");
  send = await import("./chat-send");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const say = (body: string, place = AT) => send.sendMessage(place, body, () => {});
const settle = () => vi.advanceTimersByTimeAsync(60_000);
const states = () => send.outgoingMessages().map((m) => [m.body, m.state]);

describe("PO-1540 sending", () => {
  it("EX-A1 no answer: asks again under the same name, and is done when one comes", async () => {
    answers = [NEVER, refuse(502, "<html>Bad gateway</html>")];
    say("Lunch at 12?");
    await settle();
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((s) => s.client.nonce)).size).toBe(1);
    expect(states()).toEqual([["Lunch at 12?", "sent"]]);
  });

  it("EX-A1 a server that does not know the name is not asked twice: a second try there is a second message", async () => {
    knows = false;
    say("one");
    await settle();
    answers = [NEVER];
    say("two");
    await settle();
    expect(sent.map((s) => s.body)).toEqual(["one", "two"]);
    expect(states()).toEqual([["one", "sent"], ["two", "unknown"]]);
  });

  it("EX-A a page from something in between is no answer, though it says 200", async () => {
    answers = [1, 2, 3].map(() => async () => new Response("<html>Sign in to the Wi-Fi</html>"));
    say("Is this on?");
    await settle();
    expect(states()).toEqual([["Is this on?", "unknown"]]);
  });

  it("EX-A4 \"Not sent\" needs certainty: once a try went unanswered, neither a refusal nor a lost connection says it", async () => {
    answers = [NEVER, refuse(403, "This channel is archived.")];
    say("Maybe there");
    await settle();
    expect(send.outgoingMessages()[0]).toMatchObject({ state: "unknown", reason: "This channel is archived." });
    onlineManager.setOnline(false);
    answers = [NEVER, NEVER, refuse(502, "Bad gateway")];
    send.retryMessage(send.outgoingMessages()[0]);
    say("Surely not there");
    say("Somebody answered");
    await settle();
    expect(states()).toEqual([["Maybe there", "unknown"], ["Surely not there", "offline"], ["Somebody answered", "unknown"]]);
    expect(send.outgoingMessages()[2].reason, "a 502 is not silence").toBe("The server had a problem.");
  });

  it("EX-A4 what fails when its conversation is not on screen is said in a notice", async () => {
    send.setSender({ email: AT.me });
    answers = [refuse(403, "This channel is archived.")];
    say("Lunch?");
    await settle();
    expect([...toasts.values()]).toEqual(["A message in general was not sent: “Lunch?” This channel is archived."]);
    // Signing out: the notice holds the words, so it goes with the message.
    send.clearOutbox();
    expect(toasts.size).toBe(0);
  });

  it("EX-B5 the session ends: the notices go, a refusal that comes after gives none, and the messages are kept", async () => {
    send.setSender({ email: AT.me });
    answers = [refuse(403, "This channel is archived.")];
    say("Lunch?");
    await settle();
    expect(toasts.size).toBe(1);
    answers = [() => new Promise((resolve) => setTimeout(() => void refuse(403, "This channel is archived.")().then(resolve), 5_000))];
    say("Dinner?");
    send.setSender(null);
    expect(toasts.size).toBe(0);
    await settle();
    expect(toasts.size).toBe(0);
    expect(states()).toEqual([["Lunch?", "refused"], ["Dinner?", "refused"]]);
  });

  it("EX-B5 every try says whose message it is; when the server refuses because of that, it is asked no more and the page finds out who is signed in", async () => {
    const asked = vi.fn();
    vi.stubGlobal("window", { dispatchEvent: asked });
    send.setSender({ email: AT.me, id: "u-olivia" });
    answers = [NEVER, async () => new Response(JSON.stringify({ error: "Somebody else is signed in now.", code: "other_person" }), { status: 409 })];
    say("Olivia's words");
    send.setSender({ email: "ed@fernhill.test", id: "u-ed" });
    await settle();
    expect(sentBy).toEqual(["u-olivia", "u-olivia"]);
    expect(states()).toEqual([["Olivia's words", "unknown"]]);
    expect(asked).toHaveBeenCalledOnce();
  });

  it("EX-B4 a lost answer, then the session ends: it stays a message under its name, not a draft", async () => {
    answers = [NEVER, refuse(401, "Not signed in")];
    say("Perhaps there");
    say("never tried");
    await settle();
    expect(states()).toEqual([["Perhaps there", "unknown"]]);
    expect(drafts.readChatDraft(AT)).toBe("never tried");
    send.retryMessage(send.outgoingMessages()[0]);
    await settle();
    expect(sent[sent.length - 1].client.nonce).toBe(sent[0].client.nonce);
  });

  it("EX-B4 the session ends with messages waiting: all go back where they were written, in order, ahead of what was typed since", async () => {
    const thread = { ...AT, thread: "post-1" };
    answers = [refuse(401, "Not signed in")];
    say("one");
    say("in the thread", thread);
    say("two");
    drafts.setChatDraft(AT, "three");
    await settle();
    expect(sent).toHaveLength(1);
    expect(states()).toEqual([]);
    expect(drafts.readChatDraft(AT)).toBe("one\ntwo\nthree");
    expect(drafts.readChatDraft(thread)).toBe("in the thread");
  });

  it("EX-B5 signing out sends nothing more, and what was waiting leaves no draft", async () => {
    answers = [refuse(401, "Not signed in")];
    say("one");
    say("two");
    send.clearOutbox();
    await settle();
    expect(sent).toHaveLength(1);
    expect(localStorage.length).toBe(0);
  });
});

describe("PO-1540 drafts on the page", () => {
  it("EX-B5 somebody signs in: only their own drafts stay", () => {
    const ed = { ...AT, me: "ed@fernhill.test" };
    drafts.setChatDraft(AT, "hers");
    drafts.setChatDraft(ed, "his");
    drafts.keepOnlyChatDraftsOf("Ed@Fernhill.test");
    expect([drafts.readChatDraft(AT), drafts.readChatDraft(ed)]).toEqual(["", "his"]);
  });

  it("EX-B a browser that keeps nothing still shows what is typed, and so does a first space", () => {
    drafts.setChatDraft(AT, " ");
    expect(drafts.currentChatDraft(AT)).toBe(" ");
    localStorage.setItem = () => {
      throw new DOMException("no", "QuotaExceededError");
    };
    drafts.setChatDraft(AT, "words");
    expect(drafts.currentChatDraft(AT)).toBe("words");
    drafts.setChatDraft(AT, "");
    expect(drafts.currentChatDraft(AT)).toBe("");
  });
});
