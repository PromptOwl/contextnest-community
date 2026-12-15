import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// PO-1853 EX-9 (F-2): one add-to-the-nest step, reached from a channel's
// members list, an @mention, or a document, never a trip to Collaboration.

const api = vi.hoisted(() => ({
  namesOf: vi.fn(() => ({})),
  listCollaborators: vi.fn(async () => ({ collaborators: [] })),
  updateCollaborator: vi.fn(async () => ({})),
  addCollaborator: vi.fn(async () => ({})),
  inviteChannelMember: vi.fn(async () => ({})),
}));
vi.mock("./api", () => api);

import { addToNest } from "./add-to-nest";
import { outsiderCandidate } from "../components/chat/Presence";

const sal = { name: "sal@outside.test", email: "sal@outside.test", display_name: "sal@outside.test", in_nest: false, can_add: ["nest" as const] };

describe("PO-1853 EX-9: add someone who is not in the nest, in place", () => {
  beforeEach(() => vi.clearAllMocks());

  it("PO-1853 EX-9: from a channel, Sal is added to the nest (the ordinary share) and then to that channel", async () => {
    const line = await addToNest({ nestId: "n1", nodeId: "nodes/channels/design", level: "read", person: sal });
    expect(api.addCollaborator).toHaveBeenCalledWith("n1", { email: sal.email, permission: "read" }, expect.any(Object));
    expect(api.inviteChannelMember).toHaveBeenCalledWith("n1", "design", sal.email);
    expect(api.addCollaborator.mock.invocationCallOrder[0]).toBeLessThan(api.inviteChannelMember.mock.invocationCallOrder[0]);
    expect(line).toMatch(/#design/);
  });

  it("PO-1853 EX-9: from #general, the nest share alone puts her in it (no second call)", async () => {
    const line = await addToNest({ nestId: "n1", nodeId: "nodes/channels/general", level: "read", person: sal });
    expect(api.addCollaborator).toHaveBeenCalled();
    expect(api.inviteChannelMember).not.toHaveBeenCalled();
    expect(line).toMatch(/#general/);
  });

  it("PO-1853 EX-9: from a document, only the nest share (no channel call)", async () => {
    await addToNest({ nestId: "n1", nodeId: "nodes/plan", level: "write", person: sal });
    expect(api.addCollaborator).toHaveBeenCalledWith("n1", { email: sal.email, permission: "write" }, expect.any(Object));
    expect(api.inviteChannelMember).not.toHaveBeenCalled();
  });

  it("PO-1853 EX-9: the members picker offers a typed address that is not in the nest, and nothing else", () => {
    const people = [{ email: "vic@juniper.test", name: "Vic" }];
    expect(outsiderCandidate("sal@outside.test", people)).toEqual({ kind: "person", email: "sal@outside.test", name: "sal@outside.test" });
    expect(outsiderCandidate("@Sal@Outside.test ", people)?.email).toBe("sal@outside.test");
    expect(outsiderCandidate("vic@juniper.test", people)).toBeNull();
    expect(outsiderCandidate("sal", people)).toBeNull();
  });
});

describe("PO-1853 EX-9: a 409 not_in_nest opens the same add card a mention does", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("PO-1853 EX-9: request() dispatches the offer from the refusal, and still throws", async () => {
    vi.doUnmock("./api");
    vi.resetModules();
    const real = await import("./api");
    const { MENTION_INVITE_EVENT } = await import("./mention-invite");
    const body = { error: "sal isn't in this nest yet.", code: "not_in_nest", needs_access: [sal], node_id: "nodes/channels/general", nest_level: "read" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 409 })));
    const win = new EventTarget();
    const seen: unknown[] = [];
    win.addEventListener(MENTION_INVITE_EVENT, (e) => seen.push((e as CustomEvent).detail));
    vi.stubGlobal("window", win);
    await expect(real.inviteChannelMember("n1", "general", sal.email)).rejects.toThrow(/isn't in this nest/);
    expect(seen).toEqual([expect.objectContaining({ nestId: "n1", nodeId: "nodes/channels/general", nestLevel: "read", people: [expect.objectContaining({ email: sal.email })] })]);
  });
});
