import { describe, it, expect, vi, beforeEach } from "vitest";

const capture = vi.fn();
const init = vi.fn();
const identify = vi.fn();
const reset = vi.fn();
const get_property = vi.fn();
const register = vi.fn();
vi.mock("posthog-js", () => ({ default: { init, capture, identify, reset, get_property, register } }));

import {
  initAnalytics,
  track,
  identifyUser,
  hashEmail,
  scrubEvent,
  routeShape,
  pageviewFor,
  resetAnalyticsForTests,
} from "./analytics";

beforeEach(() => {
  capture.mockClear();
  init.mockClear();
  identify.mockClear();
  reset.mockClear();
  get_property.mockReset();
  register.mockClear();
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

  it("tags every event as this app's", async () => {
    // Installs share PromptOwl's project with its website.
    initAnalytics("phc_test");
    await vi.waitFor(() => expect(register).toHaveBeenCalledWith({ app: "contextnest-community" }));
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
      capture_performance: false,
      capture_exceptions: false,
      capture_pageview: false,
      // PromptOwl's project runs a chat widget on its website.
      disable_conversations: true,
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

  it("forgets an identity PostHog kept from before a reload", async () => {
    // A new page knows nobody, but PostHog's storage still holds the last person.
    get_property.mockReturnValue("identified");
    initAnalytics("phc_test");
    identifyUser(null);
    await vi.waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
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

  it("cuts URLs nested in any object, such as a web-vitals entry", () => {
    const event = {
      properties: { $web_vitals_LCP_event: { name: "LCP", $current_url: `${origin}/nest/abc?doc=nodes%2Fsecret-plan` } },
    };
    const out = scrubEvent(event, origin)!.properties!;
    expect((out.$web_vitals_LCP_event as any).$current_url).toBe(`${origin}/nest/:id`);
  });

  it("salts the email hash, so two servers give two ids", async () => {
    expect(await hashEmail("ada@example.com", "https://a.test")).not.toBe(await hashEmail("ada@example.com", "https://b.test"));
  });

  it("keeps plain routes and passes a dropped event through", () => {
    expect(routeShape(`${origin}/auth/reset`, origin)).toBe(`${origin}/auth/reset`);
    expect(scrubEvent(null, origin)).toBeNull();
  });
});

describe("pageviewFor", () => {
  it("counts every app page, nest tab, nest and document as its own view", () => {
    // Keyed on view.page alone, the 18 app pages (all "dashboard") and every
    // document switch went uncounted.
    const keys = [
      { page: "dashboard", tab: "home" },
      { page: "dashboard", tab: "settings" },
      { page: "nest", nestId: "n1" },
      { page: "nest", nestId: "n1", tab: "browse" },
      { page: "nest", nestId: "n2" },
      { page: "document", nestId: "n1", nodeId: "a" },
      { page: "document", nestId: "n1", nodeId: "b" },
    ].map((v) => pageviewFor(v).key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(pageviewFor({ page: "dashboard", tab: "settings" }).props).toEqual({ page: "dashboard", tab: "settings" });
  });

  it("names a gate instead of the view behind it, and sends no ids", () => {
    // The sign-in screen on a nest link used to report as that nest's view.
    const login = pageviewFor({ page: "nest", nestId: "n1" }, "login");
    expect(login).toEqual({ key: "login", props: { page: "login" } });
    expect(pageviewFor({ page: "document", nestId: "n1", nodeId: "a" }).props).toEqual({ page: "document" });
  });
});
