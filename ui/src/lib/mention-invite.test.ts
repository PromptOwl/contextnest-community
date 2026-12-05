import { describe, it, expect } from "vitest";
import { actionLabel, mentionInviteFrom, promptLine } from "./mention-invite";

const sal = { name: "sal@fernhill.test", email: "sal@fernhill.test", display_name: "Sal Outsider" };

describe("PO-1625: the mention invite prompt", () => {
  it("EX-1: a post that names someone outside the nest offers Invite", () => {
    const o = mentionInviteFrom("/nests/n1/nodes/nodes%2Fchannels%2Fbuilds/annotations", "POST", {
      not_in_nest: [sal],
      invite_action: "share",
    });
    expect(o).toEqual({ nestId: "n1", people: [sal], action: "share" });
    expect(promptLine(sal)).toBe("Sal isn't in this nest. Invite Sal?");
    expect(actionLabel(sal, "share")).toBe("Invite Sal");
  });

  it("EX-3: a viewer is offered to ask an owner", () => {
    const o = mentionInviteFrom("/nests/n1/nodes/x", "PATCH", { not_in_nest: [sal], invite_action: "ask" });
    expect(o?.action).toBe("ask");
    expect(actionLabel(sal, "ask")).toBe("Ask an owner to invite Sal");
  });

  it("no offer: a read, an empty list, no action (EX-9, EX-10, EX-11), or a path outside a nest", () => {
    expect(mentionInviteFrom("/nests/n1/x", "GET", { not_in_nest: [sal], invite_action: "share" })).toBeNull();
    expect(mentionInviteFrom("/nests/n1/x", "POST", { not_in_nest: [], invite_action: "share" })).toBeNull();
    expect(mentionInviteFrom("/nests/n1/x", "POST", { not_in_nest: [sal], invite_action: null })).toBeNull();
    expect(mentionInviteFrom("/me/x", "POST", { not_in_nest: [sal], invite_action: "share" })).toBeNull();
  });

  it("an email-only person is named by the email", () => {
    const p = { name: "x@y.test", email: "x@y.test", display_name: "x@y.test" };
    expect(promptLine(p)).toBe("x@y.test isn't in this nest. Invite x@y.test?");
  });
});
