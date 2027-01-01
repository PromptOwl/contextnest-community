import { afterEach, expect, it, vi } from "vitest";
import { assertHostedCanGrant } from "../src/auth/hosted-subscription.js";
import { HostedInviteError } from "../src/shared/errors.js";

vi.mock("../src/db/client.js", () => ({
  getDb: () => ({ get: async () => ({ email: "owner@example.test" }) }),
}));
vi.mock("../src/config.js", () => ({
  config: { SHARED_DEPLOYMENT: true, OFFICIAL_COMMUNITY_SSO_SECRET: "test", PROMPTOWL_API_URL: "https://example.test" },
}));
vi.mock("../src/governance/teams-service.js", () => ({}));

afterEach(() => { vi.unstubAllGlobals(); });

it("blocks new local Team seats while Stripe is changing capacity, even with spare seats", async () => {
  const ownerEmail = "owner@example.test";
  vi.stubGlobal("fetch", async () => Response.json({
    ownerEmail, plan: "team", active: true, members: [ownerEmail], seatsAllowed: 3, seatChangePending: true,
  }));
  await expect(assertHostedCanGrant([{ teamOwnerEmail: ownerEmail, next: "user", email: "new@example.test" }]))
    .rejects.toThrow(/seat count is changing/i);
});

function invite(seatsAllowed: number, email = "third@example.test") {
  const members = ["owner@example.test", "second@example.test"];
  vi.stubGlobal("fetch", async () => Response.json({
    ownerEmail: members[0], plan: "team", active: true, members, seatsAllowed, seatsUsed: members.length,
  }));
  return assertHostedCanGrant([{ nestId: "private", next: "user", email }]);
}

it("asks for roster membership without triggering a paywall at 2 of 7", async () => {
  const error = await invite(7).catch((err) => err);
  expect(error.statusCode).toBe(409);
  expect(error.forCaller("OWNER@example.test")).toMatchObject({
    canManageSubscription: true, error: expect.stringContaining("Subscription page"),
  });
  for (const email of ["second@example.test", undefined]) {
    expect(error.forCaller(email)).toMatchObject({
      canManageSubscription: false, error: expect.stringContaining("Ask your team leader"),
    });
  }
});

it("preserves the add-seat instructions when the Team is full", async () => {
  const error = await invite(2).catch((err) => err);
  expect(error).toBeInstanceOf(HostedInviteError);
  expect(error.statusCode).toBe(402);
  expect(error.forCaller("owner@example.test").error).toContain("Add a new seat");
  expect(error.forCaller("second@example.test").error).toContain("Ask your team leader");
});

it("lets an existing member join a nest even when all seats are assigned", async () => {
  await expect(invite(2, "SECOND@example.test")).resolves.toBeUndefined();
});
