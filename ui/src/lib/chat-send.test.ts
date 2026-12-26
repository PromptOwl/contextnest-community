/**
 * PO-1540 EX-A: what the page may say when a message did not go through
 * (ui/src/lib/chat-send.ts). A clear no from the server is "refused", with
 * the server's reason. No answer, or an answer from something in between, is
 * "unknown": the message may be there, so the page asks again with the same
 * `client.nonce` instead of saying it was not sent. The browser's own error
 * words are never shown.
 */
import { beforeEach, describe, expect, it } from "vitest";

interface SendFailure {
  kind: "refused" | "unknown";
  /** The server's reason, for a refusal. */
  reason: string | null;
}
interface ChatSend {
  sendFailure: (error: unknown) => SendFailure;
}

const found = import.meta.glob<ChatSend>("./chat-send.ts");
let sendFailure: ChatSend["sendFailure"];

/** An error as `request()` in lib/api.ts throws it. */
const answered = (status: number, message: string) => Object.assign(new Error(message), { status, body: { error: message } });

describe("PO-1540 a message that did not go through", () => {
  beforeEach(async () => {
    const load = found["./chat-send.ts"];
    if (!load) throw new Error("ui/src/lib/chat-send.ts does not exist yet: a lost answer and a refusal look the same");
    ({ sendFailure } = await load());
  });

  it.each([
    [400, "Write something first."],
    [403, "This channel is archived."],
    [404, "There is no such channel."],
    [413, "The message is too long."],
    [429, "You have reached everyone several times in the last few minutes."],
  ])("EX-A5 HTTP %i is a refusal, with the server's reason", (status, reason) => {
    expect(sendFailure(answered(status, reason))).toEqual({ kind: "refused", reason });
  });

  it.each(["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."])("EX-A1 no answer (%s) is unknown, and those words are not shown", (words) => {
    expect(sendFailure(new TypeError(words))).toEqual({ kind: "unknown", reason: null });
  });

  it.each([
    [500, "Internal error"],
    [502, "<html>Bad gateway</html>"],
    [503, "Service unavailable"],
    [504, "upstream request timeout"],
  ])("EX-A1 HTTP %i can come after the message was saved: unknown", (status, words) => {
    expect(sendFailure(answered(status, words))).toEqual({ kind: "unknown", reason: null });
  });

  it("something that is no error at all is unknown", () => {
    expect(sendFailure(undefined)).toEqual({ kind: "unknown", reason: null });
  });
});
