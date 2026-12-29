import { describe, it, expect, vi, beforeEach } from "vitest";

const capture = vi.fn();
const init = vi.fn();
const identify = vi.fn();
const reset = vi.fn();
const get_property = vi.fn();
const register = vi.fn();
const unregister = vi.fn();
vi.mock("posthog-js", () => ({ default: { init, capture, identify, reset, get_property, register, unregister } }));

import {
  initAnalytics,
  track,
  identifyUser,
  hashEmail,
  scrubEvent,
  routeShape,
  pageviewFor,
  resetAnalyticsForTests,
  parseAttribution,
  attributionProps,
  landingAttribution,
} from "./analytics";

beforeEach(() => {
  capture.mockClear();
  init.mockClear();
  identify.mockClear();
  reset.mockClear();
  get_property.mockReset();
  register.mockClear();
  vi.unstubAllGlobals();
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
    await vi.waitFor(() => expect(register).toHaveBeenCalledWith({ site: "contextnest_app" }));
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

// The unit tests run in node: give the module the two browser globals it reads.
function visit(search: string) {
  const store = new Map<string, string>();
  const location = { href: "", origin: "", pathname: "", search: "", hash: "" };
  const go = (to: string) => {
    const { href, origin, pathname, search, hash } = new URL(to, location.href || undefined);
    Object.assign(location, { href, origin, pathname, search, hash });
  };
  go(`https://nest.example.com/nest/n1${search}`);
  const history = { state: null, replaceState: (_s: unknown, _t: string, to?: string | URL | null) => to != null && go(String(to)) };
  vi.stubGlobal("window", { location, history });
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", history);
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
}

describe("attribution from contextnest.ai", () => {
  it("reads UTMs, the site's PostHog id and the test flag", () => {
    const a = parseAttribution("?signup=1&utm_source=contextnest.ai&utm_medium=site&utm_content=hero&ph_did=0193abcd-ef01-7000-8000-123456789abc&ph_test=1&ref=x");
    expect(a.utm).toEqual({ utm_source: "contextnest.ai", utm_medium: "site", utm_content: "hero" });
    expect(a.siteDistinctId).toBe("0193abcd-ef01-7000-8000-123456789abc");
    expect(a.test).toBe(true);
    expect(attributionProps(a)).toEqual({ utm_source: "contextnest.ai", utm_medium: "site", utm_content: "hero", ref: "x", from_site: true });
  });

  it("ignores a malformed id, so a crafted link can't pick someone's identity", () => {
    expect(parseAttribution("?ph_did=bad id<script>").siteDistinctId).toBeUndefined();
    expect(parseAttribution("?ph_did=short").siteDistinctId).toBeUndefined();
    // Long enough and harmless-looking, but not the random UUID posthog-js gives a visitor.
    expect(parseAttribution("?ph_did=someone.else_42").siteDistinctId).toBeUndefined();
  });

  it("drops a UTM or ref value that isn't a plain campaign tag", () => {
    const a = parseAttribution(
      "?utm_source=jane%40example.com&utm_medium=Jane%20Doe&utm_campaign=%3Cb%3Ex%3C%2Fb%3E&utm_content=hero_v2&ref=a%40b.co",
    );
    expect(a.utm).toEqual({ utm_content: "hero_v2" });
    expect(a.ref).toBeUndefined();
    expect(parseAttribution(`?utm_term=${"a".repeat(201)}`).utm).toEqual({});
  });

  it("joins the site's visitor, tags the app and sends one landing event", async () => {
    visit("?signup=1&utm_source=contextnest.ai&ph_did=0193abcd-ef01-7000-8000-123456789abc&ph_test=1");
    initAnalytics("phc_test");
    await vi.waitFor(() => expect(capture).toHaveBeenCalledWith("app_landing", expect.objectContaining({ utm_source: "contextnest.ai", from_site: true })));
    expect(register).toHaveBeenCalledWith({ site: "contextnest_app", is_test: true });
  });

  it("PO-1898 EX-4 ph_did leaves the address bar, the rest of the address stays, and the arrival still counts as from the site", async () => {
    visit("?tab=stream&ph_did=0193abcd-ef01-7000-8000-123456789abc&utm_source=contextnest.ai#notes");
    const arrival = { utm_source: "contextnest.ai", from_site: true };
    expect(attributionProps(landingAttribution())).toEqual(arrival);
    expect(window.location.href).toBe("https://nest.example.com/nest/n1?tab=stream&utm_source=contextnest.ai#notes");

    // app_landing and signup_page_arrival both read the arrival again.
    initAnalytics("phc_test");
    await vi.waitFor(() => expect(capture).toHaveBeenCalledWith("app_landing", arrival));
    expect(attributionProps(landingAttribution())).toEqual(arrival);

    // A reload: a new module, the same tab storage, the cleaned address.
    vi.resetModules();
    const reloaded = await import("./analytics");
    expect(reloaded.attributionProps(reloaded.landingAttribution())).toEqual(arrival);
  });

  it("keeps the arrival for the tab after the address bar changes", async () => {
    visit("?utm_source=contextnest.ai&utm_content=hero");
    initAnalytics("phc_test");
    await vi.waitFor(() => expect(capture).toHaveBeenCalledWith("app_landing", expect.anything()));
    (window as any).location.search = "";
    expect(landingAttribution().utm).toEqual({ utm_source: "contextnest.ai", utm_content: "hero" });
  });

  it("checks a stored arrival again before using it", async () => {
    visit("");
    sessionStorage.setItem(
      "cn_attribution",
      JSON.stringify({ utm: { utm_source: "a@b.com", utm_medium: "site" }, ref: "x y", siteDistinctId: "someone.else_42", test: "yes" }),
    );
    expect(landingAttribution()).toEqual({ utm: { utm_medium: "site" } });
  });

  it("sends no landing event for a plain visit", async () => {
    visit("");
    initAnalytics("phc_test");
    await vi.waitFor(() => expect(register).toHaveBeenCalledWith({ site: "contextnest_app" }));
    expect(capture).not.toHaveBeenCalledWith("app_landing", expect.anything());
    expect(init.mock.calls[0][1].bootstrap).toBeUndefined();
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

  it("PO-1898 EX-6 cuts same-origin URLs in the event's own $set and $set_once", () => {
    const secret = `${origin}/nest/abc?doc=nodes%2Fsecret-plan`;
    const out = scrubEvent(
      { event: "$identify", properties: {}, $set: { $current_url: secret }, $set_once: { $initial_current_url: secret, $initial_referrer: "https://www.google.com/" } },
      origin,
    );
    expect(out.$set).toEqual({ $current_url: `${origin}/nest/:id` });
    expect(out.$set_once).toEqual({ $initial_current_url: `${origin}/nest/:id`, $initial_referrer: "https://www.google.com/" });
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
