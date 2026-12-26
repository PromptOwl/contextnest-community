/**
 * PO-1540 EX-G: what a screen reader is told about one message
 * (ui/src/lib/chat-announce.ts): the writer's name and the words, or nothing.
 * When it is told, and that it is told once, is the e2e suite
 * tests/features/chat-everyday-messages.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ChannelMessage } from "./api";

interface ChatAnnounce {
  messageAnnouncement: (message: ChannelMessage, me: string | null) => string | null;
}

const found = import.meta.glob<ChatAnnounce>("./chat-announce.ts");
let messageAnnouncement: ChatAnnounce["messageAnnouncement"];

const message = (over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id: "m1",
  author: "ed@fernhill.test",
  author_name: "Ed",
  actor: { human: "Ed", agent: null, label: "Ed" },
  body: "The kettle is on",
  created_at: "2026-01-05 09:00:00.000",
  mentions: [],
  cards: [],
  ...over,
} as ChannelMessage);
const ME = "olivia@fernhill.test";

describe("PO-1540 a message, read out", () => {
  beforeEach(async () => {
    const load = found["./chat-announce.ts"];
    if (!load) throw new Error("ui/src/lib/chat-announce.ts does not exist yet: nothing is read out");
    ({ messageAnnouncement } = await load());
  });

  it("EX-G1 says who and what", () => {
    const line = messageAnnouncement(message(), ME);
    expect(line).toContain("Ed");
    expect(line).toContain("The kettle is on");
  });

  it("EX-G1 a person's own message is not read back, whatever the capitals of the login", () => {
    expect(messageAnnouncement(message({ author: "Olivia@Fernhill.test", author_name: "Olivia", actor: { human: "Olivia", agent: null, label: "Olivia" } }), ME)).toBeNull();
  });

  it("EX-G1 an agent that writes under her login is somebody else: read, with the agent's name", () => {
    const line = messageAnnouncement(message({ author: ME, author_name: "Olivia", actor: { human: "Olivia", agent: "planner", label: "planner for Olivia" }, body: "The plan is ready" }), ME);
    expect(line).toContain("planner");
    expect(line).toContain("The plan is ready");
  });

  it("EX-G3 an answer that is still being written is not read; the finished one is", () => {
    expect(messageAnnouncement(message({ streaming: true, body: "The beans" }), ME)).toBeNull();
    expect(messageAnnouncement(message({ body: "The beans are ripe" }), ME)).toContain("The beans are ripe");
  });

  it("a deleted message is not read", () => {
    expect(messageAnnouncement(message({ deleted: true, body: "" }), ME)).toBeNull();
  });
});
