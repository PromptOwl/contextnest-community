import { describe, it, expect, vi, beforeEach } from "vitest";

const capture = vi.fn();
const init = vi.fn();
const identify = vi.fn();
const reset = vi.fn();
vi.mock("posthog-js", () => ({ default: { init, capture, identify, reset } }));

import {
  initAnalytics,
  track,
  identifyUser,
  hashEmail,
  scrubEvent,
  routeShape,
  resetAnalyticsForTests,
} from "./analytics";

beforeEach(() => {
  capture.mockClear();
  init.mockClear();
  identify.mockClear();
  reset.mockClear();
  resetAnalyticsForTests();
});

describe("analytics", () => {
  it("flushes events fired before the key arrived", async () => {
    // The first page view fires on mount; the key only arrives with /health,
    // one round-trip later. Dropping it would lose the landing view of every
    // session that never navigates.
    track("$pageview", { page: "dashboard" });
    initAnalytics("phc_test", "https://eu.i.posthog.com");
    await vi.waitFor(() => expect(capture).toHaveBeenCalled());

    expect(init).toHaveBeenCalledWith(
      "phc_test",
      expect.objectContaining({ api_host: "https://eu.i.posthog.com" }),
    );
    expect(capture).toHaveBeenCalledWith("$pageview", { page: "dashboard" });
  });

  it("captures events fired after init", async () => {
    initAnalytics("phc_test");
    track("$pageview", { page: "nest" });
    await vi.waitFor(() => expect(capture).toHaveBeenCalledWith("$pageview", { page: "nest" }));
  });

  it("stays silent when the server configured no key", async () => {
    track("$pageview", { page: "dashboard" });
    initAnalytics(null);
    // Nothing loads, nothing sends — and a later init with a key must not
    // replay events buffered while analytics was off.
    initAnalytics("phc_test");
    await Promise.resolve();
    expect(capture).not.toHaveBeenCalled();
  });

  it("never records sessions, autocaptures clicks or reads page text", async () => {
    // The nest app shows customer documents (sealed nests included): nothing
    // that could carry that content may be sent.
    initAnalytics("phc_test");
    await vi.waitFor(() => expect(init).toHaveBeenCalled());
    const opts = init.mock.calls[0][1];
    expect(opts).toMatchObject({
      autocapture: false,
      disable_session_recording: true,
      capture_pageview: false,
      mask_all_text: true,
      mask_all_element_attributes: true,
      person_profiles: "identified_only",
    });
    expect(typeof opts.before_send).toBe("function");
  });

  it("identifies a signed-in person by an email hash, never the email", async () => {
    initAnalytics("phc_test");
    identifyUser("Ada@Example.com ");
    const hash = await hashEmail("ada@example.com");
    await vi.waitFor(() => expect(identify).toHaveBeenCalledWith(hash));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(identify.mock.calls)).not.toContain("example.com");

    // Same person again is a no-op; signing out forgets the identity.
    identifyUser("ada@example.com");
    identifyUser(null);
    await vi.waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
    expect(identify).toHaveBeenCalledTimes(1);
  });

  it("does nothing on identify while analytics is off", async () => {
    identifyUser("ada@example.com");
    initAnalytics(null);
    await Promise.resolve();
    expect(identify).not.toHaveBeenCalled();
  });
});

describe("scrubEvent", () => {
  const origin = "https://nest.example.com";

  it("cuts same-origin URLs to their route shape and drops titles", () => {
    const event = {
      event: "$pageview",
      properties: {
        page: "nest",
        title: "Q3 board memo — Acme",
        $current_url: `${origin}/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fsecret-plan#h`,
        $pathname: "/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2",
        $referrer: "https://www.google.com/search?q=x",
        $set_once: { $initial_current_url: `${origin}/nest/abc?doc=nodes%2Fx` },
      },
    };
    const out = scrubEvent(event, origin)!.properties!;
    expect(out.title).toBeUndefined();
    expect(out.$current_url).toBe(`${origin}/nest/:id`);
    expect(out.$pathname).toBe("/nest/:id");
    // Other sites' URLs are not ours to rewrite.
    expect(out.$referrer).toBe("https://www.google.com/search?q=x");
    expect((out.$set_once as any).$initial_current_url).toBe(`${origin}/nest/:id`);
    expect(JSON.stringify(out)).not.toMatch(/secret-plan|Acme|0918c6ae/);
  });

  it("keeps plain routes and passes a dropped event through", () => {
    expect(routeShape(`${origin}/auth/reset`, origin)).toBe(`${origin}/auth/reset`);
    expect(scrubEvent(null, origin)).toBeNull();
  });
});
