import { beforeEach, describe, expect, it, vi } from "vitest";

// PO-1898 against the real posthog-js: which distinct id a browser ends up with,
// and what an event carries once posthog-js has added its own properties.

// posthog-js reads these globals once, at import: make them before it loads, and
// change the same objects per test. fetch answers here, so nothing leaves the machine.
const browser = vi.hoisted(() => {
  const storage = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
      clear: () => m.clear(),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() {
        return m.size;
      },
    };
  };
  const cookies = new Map<string, string>();
  const location = { href: "", origin: "", protocol: "", host: "", hostname: "", port: "", pathname: "", search: "", hash: "" };
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const document = {
    ...listeners,
    URL: "",
    title: "ContextNest",
    referrer: "",
    readyState: "complete",
    visibilityState: "visible",
    location,
    // posthog-js parses an address with an <a>, and adds a <script> for its extras (not loaded here).
    createElement: () => ({
      set href(to: string) {
        const { protocol, host, hostname, port, pathname, search, hash } = new URL(to, location.href);
        Object.assign(this, { protocol, host, hostname, port, pathname, search, hash });
      },
    }),
    querySelectorAll: () => [],
    body: { appendChild() {} },
    head: { appendChild() {} },
    get cookie() {
      return [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(line: string) {
      const [pair, ...attrs] = line.split(";");
      const at = pair.indexOf("=");
      const expires = attrs.map((a) => a.trim()).find((a) => /^expires=/i.test(a));
      if (expires && Date.parse(expires.slice(8)) < Date.now()) cookies.delete(pair.slice(0, at).trim());
      else cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1));
    },
  };
  const go = (to: string) => {
    const u = new URL(to, location.href || undefined);
    for (const k of Object.keys(location) as (keyof typeof location)[]) location[k] = u[k];
    document.URL = u.href;
  };
  const window = {
    ...listeners,
    location,
    document,
    history: { state: null, replaceState: (_s: unknown, _t: string, to?: string | URL | null) => to != null && go(String(to)) },
    navigator: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      vendor: "Google Inc.",
      language: "en-GB",
      onLine: true,
    },
    screen: { width: 1440, height: 900 },
    innerWidth: 1440,
    innerHeight: 900,
    localStorage: storage(),
    sessionStorage: storage(),
    fetch: async () => new Response("{}", { status: 200 }),
  };
  for (const [name, value] of Object.entries({ ...window, window })) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  /** A browser that has never been here. */
  const fresh = () => {
    cookies.clear();
    window.localStorage.clear();
    window.sessionStorage.clear();
  };
  return { go, fresh };
});

const HOME = "https://nest.example.com/";
const X = "0193abcd-ef01-7000-8000-123456789abc";
type Sent = { event: string; properties: Record<string, unknown> };
let events: Sent[] = [];

/** One page load, in the app's order: read the arrival, then start analytics.
 *  With no address it is a reload. posthog-js is a singleton, so each load gets a new one. */
async function load(address?: string) {
  if (address) browser.go(address);
  vi.resetModules();
  const { PostHog } = await vi.importActual<typeof import("posthog-js")>("posthog-js");
  const posthog = new PostHog();
  posthog.on("eventCaptured", (e) => void events.push(e as Sent));
  vi.doMock("posthog-js", () => ({ default: posthog }));
  const app = await import("./analytics");
  app.landingAttribution();
  app.initAnalytics("phc_test");
  await vi.waitFor(() => expect(posthog.get_property("site")).toBe("contextnest_app"));
  return { app, id: () => posthog.get_distinct_id(), state: () => posthog.get_property("$user_state") };
}
type Page = Awaited<ReturnType<typeof load>>;

async function signIn({ app, state }: Page) {
  app.identifyUser("ada@example.com");
  await vi.waitFor(() => expect(state()).toBe("identified"));
}

beforeEach(() => {
  browser.fresh();
  events = [];
});

describe("PO-1898 the visitor's id, with the real posthog-js", () => {
  it("EX-1 a fresh browser that opens a ph_did link gets that distinct id", async () => {
    const page = await load(`${HOME}?ph_did=${X}`);
    expect(page.id()).toBe(X);
  });

  it("EX-2 an anonymous browser with its own id keeps it on a ph_did link", async () => {
    const own = (await load(HOME)).id();
    const page = await load(`${HOME}?ph_did=${X}`);
    expect(page.id()).toBe(own);
    expect(page.state()).toBe("anonymous");
  });

  it("EX-2 an identified browser keeps its id and stays identified on a ph_did link", async () => {
    const before = await load(HOME);
    await signIn(before);
    const own = before.id();
    const page = await load(`${HOME}?ph_did=${X}`);
    expect(page.id()).toBe(own);
    expect(page.state()).toBe("identified");
  });

  it("EX-3 a used ph_did does not come back on a reload after sign-in", async () => {
    const arrival = await load(`${HOME}?ph_did=${X}`);
    await signIn(arrival);
    const person = arrival.id();
    expect(person).not.toBe(X);
    const page = await load();
    expect(page.id()).toBe(person);
    expect(page.state()).toBe("identified");
  });

  it("EX-3 logout gives a fresh id, and a reload keeps that fresh id", async () => {
    const arrival = await load(`${HOME}?ph_did=${X}`);
    await signIn(arrival);
    const person = arrival.id();
    arrival.app.identifyUser(null);
    await vi.waitFor(() => expect(arrival.id()).not.toBe(person));
    const after = arrival.id();
    expect(after).not.toBe(X);
    expect((await load()).id()).toBe(after);
  });
});

describe("PO-1898 campaign tags, with the real posthog-js", () => {
  /** Arrive with this utm_source, view a page, then sign in: every event that was sent. */
  async function visitWith(source: string) {
    const page = await load(`${HOME}?utm_source=${source}`);
    page.app.track("$pageview", { page: "login" });
    await signIn(page);
    await vi.waitFor(() => expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["$pageview", "$identify"])));
    return events;
  }

  it("EX-5 an email in utm_source is on no event, at any level", async () => {
    const sent = await visitWith("jane%40example.com");
    for (const e of sent) expect(JSON.stringify(e), e.event).not.toMatch(/jane(@|%40)/i);
  });

  it("EX-5 a clean utm_source is still sent", async () => {
    const sent = await visitWith("contextnest.ai");
    expect(sent.find((e) => e.event === "app_landing")?.properties.utm_source).toBe("contextnest.ai");
    expect(sent.find((e) => e.event === "$pageview")?.properties.utm_source).toBe("contextnest.ai");
  });
});

describe("PO-1898 the QA mark, with the real posthog-js", () => {
  it("a ph_test link marks this tab's events, and a later tab in the same browser is clean", async () => {
    const qa = await load(`${HOME}?ph_test=1`);
    qa.app.track("$pageview", { page: "login" });
    await vi.waitFor(() => expect(events.find((e) => e.event === "$pageview")?.properties.is_test).toBe(true));
    // A new tab: same browser storage and cookies, a fresh sessionStorage.
    sessionStorage.clear();
    events = [];
    const real = await load(HOME);
    real.app.track("$pageview", { page: "login" });
    await vi.waitFor(() => expect(events.map((e) => e.event)).toContain("$pageview"));
    expect(events.find((e) => e.event === "$pageview")?.properties.is_test).toBeUndefined();
  });
});
