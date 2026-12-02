import { describe, it, expect, vi } from "vitest";
import { createIdentityTracker, hardReset } from "./identity-switch";

// EX-4..EX-7 on the ticket "[Community Nest] Switching accounts drops
// everything the old account had open".

describe("identity tracker", () => {
  it("EX-5: a sign-in as a different person than the last one seen reloads", () => {
    const t = createIdentityTracker();
    t.seen("a@example.com");
    expect(t.signInNeedsReset("b@example.com")).toBe(true);
  });

  it("EX-5: the last identity is kept through a 401 that cleared the screen (me: null)", () => {
    const t = createIdentityTracker();
    t.seen("a@example.com");
    t.seen(null); // session expired → me: null
    expect(t.signInNeedsReset("b@example.com")).toBe(true);
  });

  it("EX-6: the same person signing in again does not reload (case-insensitive)", () => {
    const t = createIdentityTracker();
    t.seen("a@example.com");
    t.seen(null);
    expect(t.signInNeedsReset("A@Example.com")).toBe(false);
  });

  it("a first sign-in on a fresh page does not reload", () => {
    const t = createIdentityTracker();
    expect(t.signInNeedsReset("a@example.com")).toBe(false);
  });

  it("EX-7: a sibling tab's change reloads when the identity changed, also to signed out", () => {
    const t = createIdentityTracker();
    t.seen("a@example.com");
    expect(t.siblingNeedsReset("a@example.com")).toBe(false);
    expect(t.siblingNeedsReset(null)).toBe(true);
    expect(t.siblingNeedsReset("b@example.com")).toBe(true);
  });

  it("EX-6: after a 401, the same person signing back in from a sibling tab does not reload", () => {
    const t = createIdentityTracker();
    t.seen("a@example.com");
    t.seen(null); // this tab's session expired
    expect(t.siblingNeedsReset("A@example.com")).toBe(false);
    expect(t.siblingNeedsReset("b@example.com")).toBe(true);
  });

  it("EX-7: seen() flags a switch to a different signed-in person, also across a 401", () => {
    const t = createIdentityTracker();
    expect(t.seen("a@example.com")).toBe(false);
    expect(t.seen("a@example.com")).toBe(false);
    expect(t.seen(null)).toBe(false);
    expect(t.seen("a@example.com")).toBe(false);
    expect(t.seen("b@example.com")).toBe(true);
  });

  it("a sibling change on a page that never had anyone signed in does not reload", () => {
    const t = createIdentityTracker();
    expect(t.siblingNeedsReset(null)).toBe(false);
  });
});

describe("hardReset", () => {
  it("EX-4: navigates the whole page, so streams, timers and state of the old identity end", () => {
    const assign = vi.fn();
    hardReset({ location: { assign } } as unknown as Window, "/");
    expect(assign).toHaveBeenCalledWith("/");
  });
});
