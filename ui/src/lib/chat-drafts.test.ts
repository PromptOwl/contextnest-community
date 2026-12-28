/**
 * PO-1540 EX-B: where a draft in the chat is kept (ui/src/lib/chat-drafts.ts),
 * as plain functions on a browser's storage. A draft belongs to one person on
 * one device: it is found by who writes, the nest, the conversation and the
 * thread, and all of them go when that person signs out. That the page uses
 * them is the e2e suite tests/features/chat-everyday-messages.
 */
import { beforeEach, describe, expect, it } from "vitest";

interface ChatDraftPlace {
  /** The login of the person who writes. */
  me: string;
  nestId: string;
  /** A channel's name, or a conversation's key. */
  container: string;
  /** The post that is answered; none for the conversation's own box. */
  thread?: string | null;
}
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
interface ChatDrafts {
  readChatDraft: (place: ChatDraftPlace, store?: Store) => string;
  /** False when the browser would not keep it. Blank text removes the draft. */
  writeChatDraft: (place: ChatDraftPlace, text: string, store?: Store) => boolean;
  /** Every person's: what signing out calls. */
  clearChatDrafts: (store?: Store) => void;
}

const found = import.meta.glob<ChatDrafts>("./chat-drafts.ts");
let drafts: ChatDrafts;

class MemoryStore implements Store {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const AT: ChatDraftPlace = { me: "olivia@fernhill.test", nestId: "fernhill", container: "general" };

describe("PO-1540 a draft in the chat", () => {
  let store: MemoryStore;
  beforeEach(async () => {
    const load = found["./chat-drafts.ts"];
    if (!load) throw new Error("ui/src/lib/chat-drafts.ts does not exist yet: nothing keeps a draft");
    drafts = await load();
    store = new MemoryStore();
  });

  it("EX-B2 is read back as it was written, line breaks and spaces included", () => {
    expect(drafts.readChatDraft(AT, store)).toBe("");
    expect(drafts.writeChatDraft(AT, "Two lines,\n  the second one in ", store)).toBe(true);
    expect(drafts.readChatDraft(AT, store)).toBe("Two lines,\n  the second one in ");
  });

  it.each<[string, Partial<ChatDraftPlace>]>([
    ["another nest", { nestId: "juniper" }],
    ["another channel", { container: "garden" }],
    ["a direct message", { container: "~0b6f1c1e-0000-4000-8000-000000000001" }],
    ["a thread in the same channel", { thread: "post-1" }],
    ["another person", { me: "ed@fernhill.test" }],
  ])("EX-B3 is not the draft of %s", (_where, other) => {
    drafts.writeChatDraft(AT, "Mine, here", store);
    expect(drafts.readChatDraft({ ...AT, ...other }, store)).toBe("");
    drafts.writeChatDraft({ ...AT, ...other }, "Something else", store);
    expect(drafts.readChatDraft(AT, store)).toBe("Mine, here");
  });

  it("EX-B3 names that run into each other stay apart", () => {
    drafts.writeChatDraft({ ...AT, container: "a", thread: "b:c" }, "one", store);
    drafts.writeChatDraft({ ...AT, container: "a:b", thread: "c" }, "two", store);
    expect(drafts.readChatDraft({ ...AT, container: "a", thread: "b:c" }, store)).toBe("one");
  });

  it("EX-B4 is found by the same login in capitals", () => {
    drafts.writeChatDraft(AT, "Half a sentence", store);
    expect(drafts.readChatDraft({ ...AT, me: "Olivia@Fernhill.test" }, store)).toBe("Half a sentence");
  });

  it.each(["", "   ", "\n"])("EX-B6 emptied (%j) leaves nothing in the storage", (blank) => {
    drafts.writeChatDraft(AT, "On second thought", store);
    drafts.writeChatDraft(AT, blank, store);
    expect(drafts.readChatDraft(AT, store)).toBe("");
    expect(store.length).toBe(0);
  });

  it("EX-B5 signing out removes every chat draft, and nothing else", () => {
    store.setItem("contextnest:draft:fernhill:nodes/plan", "an unsaved document");
    store.setItem("theme", "light");
    for (let i = 0; i < 5; i++) drafts.writeChatDraft({ ...AT, container: `room-${i}` }, `draft ${i}`, store);
    drafts.writeChatDraft({ ...AT, me: "ed@fernhill.test" }, "his", store);
    drafts.clearChatDrafts(store);
    expect([...store.map.keys()].sort()).toEqual(["contextnest:draft:fernhill:nodes/plan", "theme"]);
  });

  it("a browser that keeps nothing breaks nothing: writing says so", () => {
    const refuse = () => {
      throw new DOMException("no", "QuotaExceededError");
    };
    const blocked: Store = { length: 0, key: refuse, getItem: refuse, setItem: refuse, removeItem: refuse };
    expect(drafts.writeChatDraft(AT, "words", blocked)).toBe(false);
    expect(drafts.readChatDraft(AT, blocked)).toBe("");
    expect(() => drafts.clearChatDrafts(blocked)).not.toThrow();
  });
});
