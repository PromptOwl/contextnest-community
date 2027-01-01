import { describe, it, expect, vi, afterEach } from "vitest";
import { addCollaborator, addTeamMember, BILLING_CONFIRM_EVENT, type BillingConfirmRequest } from "./api";
import { BILLING_CLASS_LABEL } from "../components/BillingConfirmDialog";

// CU-wdqcq04t06 — a role change that raises someone's billed class asks first:
// the 409 billing_confirm goes to the host, and a yes resends with the header.

const CHANGES = [{ email: "rita@x.com", from: "viewer", to: "user" }];

function stub(answer: boolean | null) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const confirmed = (init.headers as Record<string, string>)["X-Confirm-Billing"] === "true";
    return confirmed
      ? new Response(JSON.stringify({ ok: true }), { status: 201 })
      : new Response(JSON.stringify({ error: "raise", code: "billing_confirm", changes: CHANGES }), { status: 409 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const win = new EventTarget();
  const seen: BillingConfirmRequest[] = [];
  if (answer !== null) {
    win.addEventListener(BILLING_CONFIRM_EVENT, (e) => {
      e.preventDefault();
      const req = (e as CustomEvent<BillingConfirmRequest>).detail;
      seen.push(req);
      req.resolve(answer);
    });
  }
  vi.stubGlobal("window", win);
  return { fetchMock, seen };
}

describe("billing confirm on a raise", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resends with X-Confirm-Billing once the user confirms", async () => {
    const { fetchMock, seen } = stub(true);
    await expect(addCollaborator("n1", { email: "rita@x.com", permission: "write" })).resolves.toEqual({ ok: true });
    expect(seen[0].changes).toEqual(CHANGES);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("saves nothing and says so when the user cancels", async () => {
    const { fetchMock } = stub(false);
    await expect(addCollaborator("n1", { email: "rita@x.com", permission: "write" })).rejects.toThrow(/Cancelled/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses without resending when no dialog host is mounted", async () => {
    const { fetchMock } = stub(null);
    await expect(addCollaborator("n1", { email: "rita@x.com", permission: "write" })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Hosted Team invite confirmation", () => {
  afterEach(() => vi.unstubAllGlobals());
  const invite = { email: "rita@x.com", permission: "write", welcome_email: true, note: "Welcome" };
  const required = (canManageSubscription = true) => Response.json(
    { code: "team_membership_required", canManageSubscription, error: "Team membership required" }, { status: 409 },
  );

  it("confirms once, adds the member and resends the original Nest invite", async () => {
    const { fetchMock, seen } = stub(true);
    fetchMock.mockResolvedValueOnce(required()).mockResolvedValueOnce(Response.json({ members: [invite.email] }));
    await addCollaborator("n1", invite);
    expect(seen).toHaveLength(1);
    expect(seen[0].teamInvite).toEqual({ email: invite.email, permission: invite.permission });
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      expect.stringMatching(/nests\/n1\/collaborators$/),
      expect.stringMatching(/hosted-subscription\/members$/),
      expect.stringMatching(/nests\/n1\/collaborators$/),
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1].body))).toEqual(invite);
  });

  it("adds to Hosted Team before adding to the selected Team with the chosen role", async () => {
    const { fetchMock, seen } = stub(true);
    const member = { email: invite.email, role: "viewer" as const };
    fetchMock.mockResolvedValueOnce(required())
      .mockResolvedValueOnce(Response.json({ members: [invite.email] }))
      .mockResolvedValueOnce(Response.json({ team: { id: "g1", name: "Design", owner_id: "me", members: [] } }));
    await addTeamMember("g1", member, "Design");
    expect(seen).toHaveLength(1);
    expect(seen[0].teamInvite).toEqual({ email: member.email, permission: "viewer", teamName: "Design" });
    expect(fetchMock.mock.calls[1][0]).toMatch(/hosted-subscription\/members$/);
    expect(fetchMock.mock.calls[2][0]).toMatch(/teams\/g1\/members$/);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1].body))).toEqual(member);
  });

  it("does not add a member on cancel or offer the action to a non-owner", async () => {
    const { fetchMock, seen } = stub(false);
    fetchMock.mockResolvedValueOnce(required()).mockResolvedValueOnce(required(false));
    await expect(addCollaborator("n1", invite)).rejects.toThrow(/Cancelled/);
    await expect(addCollaborator("n1", invite)).rejects.toThrow(/Team membership required/);
    expect(seen).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops when the last seat is taken before confirmation", async () => {
    const { fetchMock } = stub(true);
    fetchMock.mockResolvedValueOnce(required()).mockResolvedValueOnce(Response.json({ error: "Full" }, { status: 400 }));
    await expect(addCollaborator("n1", invite)).rejects.toThrow("Full");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("PO-1807 billing confirm wording", () => {
  it("EX-1 the billing confirm reads \"Viewer → Seat\"", () => {
    expect(BILLING_CLASS_LABEL.viewer).toBe("Viewer");
    expect(BILLING_CLASS_LABEL.user).toBe("Seat");
  });
});
