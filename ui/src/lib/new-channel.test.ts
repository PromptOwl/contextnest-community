/** PO-1612: a new channel can be made private, with its members picked in
 *  the same form. The examples (EX-n) are the ticket's rows. */
import { describe, expect, it } from "vitest";
import { createChannelWithMembers } from "./chat-harness";

type Call = { op: "create"; name: string; purpose: string; isPrivate: boolean } | { op: "invite"; channel: string; member: string };

function fakeOps(failFor: Record<string, string> = {}) {
  const calls: Call[] = [];
  return {
    calls,
    ops: {
      create: async (name: string, purpose: string, isPrivate: boolean) => {
        calls.push({ op: "create", name, purpose, isPrivate });
        return { name, private: isPrivate };
      },
      invite: async (channel: string, member: string) => {
        calls.push({ op: "invite", channel, member });
        if (failFor[member]) throw new Error(failFor[member]);
      },
    },
  };
}

describe("po-1612 createChannelWithMembers", () => {
  it("EX-3: Private with Alex makes the channel private in the create call, then invites Alex", async () => {
    const f = fakeOps();
    const r = await createChannelWithMembers(f.ops, { name: "leads", purpose: "Sales leads", isPrivate: true, members: ["alex@fernhill.test"] });
    expect(f.calls[0]).toEqual({ op: "create", name: "leads", purpose: "Sales leads", isPrivate: true });
    expect(f.calls[1]).toEqual({ op: "invite", channel: "leads", member: "alex@fernhill.test" });
    expect(r.channel).toEqual({ name: "leads", private: true });
    expect(r.notAdded).toEqual([]);
  });

  it("EX-5: Private with nobody added makes a private channel and invites nobody", async () => {
    const f = fakeOps();
    const r = await createChannelWithMembers(f.ops, { name: "leads", purpose: "", isPrivate: true, members: [] });
    expect(f.calls).toEqual([{ op: "create", name: "leads", purpose: "", isPrivate: true }]);
    expect(r.notAdded).toEqual([]);
  });

  it("EX-6: Everyone in the nest makes a public channel, as before", async () => {
    const f = fakeOps();
    await createChannelWithMembers(f.ops, { name: "launch", purpose: "", isPrivate: false, members: [] });
    expect(f.calls).toEqual([{ op: "create", name: "launch", purpose: "", isPrivate: false }]);
  });

  it("EX-8: people picked before switching back to Everyone are not invited", async () => {
    const f = fakeOps();
    await createChannelWithMembers(f.ops, { name: "launch", purpose: "", isPrivate: false, members: ["alex@fernhill.test"] });
    expect(f.calls.filter((c) => c.op === "invite")).toEqual([]);
  });

  it("EX-7: an invite that fails keeps the channel and names who was not added and why", async () => {
    const f = fakeOps({ "@grok": "No agent @grok in this nest" });
    const r = await createChannelWithMembers(f.ops, { name: "leads", purpose: "", isPrivate: true, members: ["@grok", "alex@fernhill.test"] });
    expect(r.channel.name).toBe("leads");
    expect(r.notAdded).toEqual([{ member: "@grok", reason: "No agent @grok in this nest" }]);
    // The failure does not stop the next invite.
    expect(f.calls.filter((c) => c.op === "invite").map((c) => (c as { member: string }).member)).toEqual(["@grok", "alex@fernhill.test"]);
  });

  it("a create that fails rejects, and nobody is invited", async () => {
    const calls: string[] = [];
    const ops = {
      create: async () => {
        throw new Error("A channel or document already exists at nodes/channels/leads.");
      },
      invite: async (_c: string, m: string) => {
        calls.push(m);
      },
    };
    await expect(createChannelWithMembers(ops, { name: "leads", purpose: "", isPrivate: true, members: ["alex@fernhill.test"] })).rejects.toThrow(/already exists/);
    expect(calls).toEqual([]);
  });

  it("PO-1555: private with its own nest creates the nest in the same call and confirms each invite", async () => {
    const seen: unknown[][] = [];
    const ops = {
      create: async (...a: [string, string, boolean, boolean?]) => (seen.push(["create", ...a]), { name: a[0] }),
      invite: async (...a: [string, string, boolean?]) => void seen.push(["invite", ...a]),
    };
    await createChannelWithMembers(ops, { name: "leads", purpose: "", isPrivate: true, ownNest: true, members: ["alex@fernhill.test"] });
    expect(seen).toEqual([
      ["create", "leads", "", true, true],
      ["invite", "leads", "alex@fernhill.test", true],
    ]);
  });
});
