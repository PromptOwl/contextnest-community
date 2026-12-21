/**
 * PostHog product analytics, on whenever the server hands out a project key:
 * PromptOwl's project by default, or the operator's own POSTHOG_KEY. The
 * server sends none while usage telemetry is switched off.
 *
 * posthog-js is imported dynamically so an instance with analytics off never
 * downloads it. The key arrives with /health, one round-trip after the app
 * mounts, so events fired before that — the first page view, always — are
 * buffered rather than dropped, and flushed once init resolves. A session that
 * never gets a key discards the buffer.
 *
 * Privacy: nest content never leaves the browser through analytics. No session
 * recording, no autocapture, no page text or element attributes, no page
 * title, and every same-origin URL is cut to its route shape (`/nest/:id`, no
 * query or fragment, where document ids live). A signed-in person is
 * identified by a SHA-256 hash of this server's origin and their email (never
 * the email, and not linkable across servers), with no person
 * properties. Events carry kinds and counts only, never names or titles.
 */
type Loaded = {
  capture: (e: string, p?: Record<string, unknown>) => void;
  identify: (id: string) => void;
  reset: () => void;
  register?: (props: Record<string, unknown>) => void;
  get_property?: (key: string) => unknown;
};

type Props = Record<string, unknown>;

let ready: Promise<Loaded | null> | null = null;
/** Events fired before init resolved. Bounded — analytics must never grow
 *  without limit on an instance that has no key configured. */
const pending: Array<[string, Props | undefined]> = [];
const MAX_PENDING = 50;
/** The identity last sent (normalized email), so a re-render is a no-op. */
let identified: string | null = null;
/** This server's origin, set at init: the scrub origin and the email-hash salt. */
let origin = "";

const TITLE_KEYS = new Set(["title", "$title"]);
const ID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f-]{4,}$/i;

/** A same-origin URL cut to its route shape: the segment after `/nest/` and
 *  any UUID-like segment become `:id`; the query and fragment go. Other
 *  origins' URLs (a referrer) are returned unchanged. */
export function routeShape(value: string, origin: string): string {
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return value;
  }
  if (url.origin !== origin) return value;
  const segs = url.pathname.split("/");
  const path = segs
    .map((seg, i) => (seg && (segs[i - 1] === "nest" || ID_SEGMENT.test(seg)) ? ":id" : seg))
    .join("/");
  return value.startsWith("/") ? path : origin + path;
}

function scrubProps(props: Props, origin: string) {
  for (const [key, v] of Object.entries(props)) {
    if (TITLE_KEYS.has(key)) delete props[key];
    // posthog-js reads utm_* from the URL itself, also as $initial_utm_* and $session_entry_utm_*.
    else if (typeof v === "string" && /utm_[a-z]+$/.test(key) && !TAG_VALUE.test(v)) delete props[key];
    else if (typeof v === "string" && (v.startsWith(origin) || (key.endsWith("pathname") && v.startsWith("/"))))
      props[key] = routeShape(v, origin);
    // Nested objects too: $set, and web-vitals entries carry their own $current_url.
    else if (v && typeof v === "object") scrubProps(v as Props, origin);
  }
}

/** PostHog `before_send`: drop titles and free-text UTMs, and cut every
 *  same-origin URL in the event to its route, at any depth ($set and
 *  $set_once sit beside `properties`). */
export function scrubEvent<T extends { properties?: Props } | null>(event: T, origin: string): T {
  if (event) scrubProps(event as Props, origin);
  return event;
}

/** Marketing parameters a visitor can arrive with from contextnest.ai. */
export const ATTRIBUTION_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const ATTRIBUTION_STORE = "cn_attribution";
/** A PostHog distinct id the marketing site hands over (`ph_did`) — only sent
 *  there when the visitor accepted analytics cookies. posthog-js gives an
 *  anonymous visitor a random UUID, so anything else is ignored. */
const DISTINCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** UTM and `ref` values are campaign tags, not free text: one that holds any
 *  other character (an email's `@`, a space, markup) is dropped whole rather
 *  than sent to PostHog. */
const TAG_VALUE = /^[A-Za-z0-9._~:/+-]{1,200}$/;

export interface Attribution {
  utm: Partial<Record<(typeof ATTRIBUTION_KEYS)[number], string>>;
  /** `ref` on the link (e.g. "contextnest.ai", "share"). */
  ref?: string;
  /** The marketing site's PostHog distinct id, to join the visit to the sign-up. */
  siteDistinctId?: string;
  /** Internal test traffic (`ph_test=1`), tagged so it can be filtered out. */
  test?: boolean;
}

/** Read the arrival parameters from a query string. Values are trimmed; a
 *  value that is not a plain campaign tag (see TAG_VALUE) is left out. */
export function parseAttribution(search: string): Attribution {
  const q = new URLSearchParams(search);
  const cap = (v: string | null) => {
    const t = v ? v.trim() : "";
    return TAG_VALUE.test(t) ? t : "";
  };
  const utm: Attribution["utm"] = {};
  for (const k of ATTRIBUTION_KEYS) {
    const v = cap(q.get(k));
    if (v) utm[k] = v;
  }
  const out: Attribution = { utm };
  const ref = cap(q.get("ref"));
  if (ref) out.ref = ref;
  const did = (q.get("ph_did") || "").trim();
  if (DISTINCT_ID.test(did)) out.siteDistinctId = did;
  if (q.get("ph_test") === "1") out.test = true;
  return out;
}

const LANDING_SENT = "cn_landing_sent";
/** True after the first call in this tab (app_landing is sent once per tab). */
function landingSent(): boolean {
  try {
    if (sessionStorage.getItem(LANDING_SENT)) return true;
    sessionStorage.setItem(LANDING_SENT, "1");
  } catch {
    // No storage: send it, at worst once per page load.
  }
  return false;
}

const isEmpty = (a: Attribution) => !Object.keys(a.utm).length && !a.ref && !a.siteDistinctId && !a.test;

/** A stored arrival, checked again on the way out: anything that would not
 *  have passed parseAttribution is dropped. */
function checkedAttribution(raw: unknown): Attribution {
  const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const tag = (v: unknown) => (typeof v === "string" && TAG_VALUE.test(v) ? v : undefined);
  const utmIn = (a.utm && typeof a.utm === "object" ? a.utm : {}) as Record<string, unknown>;
  const utm: Attribution["utm"] = {};
  for (const k of ATTRIBUTION_KEYS) {
    const v = tag(utmIn[k]);
    if (v) utm[k] = v;
  }
  const out: Attribution = { utm };
  const ref = tag(a.ref);
  if (ref) out.ref = ref;
  if (typeof a.siteDistinctId === "string" && DISTINCT_ID.test(a.siteDistinctId)) out.siteDistinctId = a.siteDistinctId;
  if (a.test === true) out.test = true;
  return out;
}

/** The arrival parameters of this browser tab, kept in sessionStorage because
 *  the address bar changes and a sign-in reloads the page. `ph_did` is taken
 *  out of the address bar once stored, so a copied link never carries it. */
export function landingAttribution(): Attribution {
  if (typeof window === "undefined") return { utm: {} };
  const fresh = parseAttribution(window.location.search);
  try {
    const kept = checkedAttribution(JSON.parse(sessionStorage.getItem(ATTRIBUTION_STORE) ?? "null"));
    if (isEmpty(fresh)) return kept;
    fresh.siteDistinctId ??= kept.siteDistinctId;
    sessionStorage.setItem(ATTRIBUTION_STORE, JSON.stringify(fresh));
    const url = new URL(window.location.href);
    if (url.searchParams.has("ph_did")) {
      url.searchParams.delete("ph_did");
      window.history.replaceState(window.history.state, "", url);
    }
  } catch {
    // Storage blocked (private mode): use what the address bar has.
  }
  return fresh;
}

/** Event properties for the arrival: UTM tags, ref, and whether the link
 *  carried a contextnest.ai visitor id. */
export function attributionProps(a: Attribution): Props {
  return { ...a.utm, ...(a.ref ? { ref: a.ref } : {}), from_site: !!a.siteDistinctId };
}

export function initAnalytics(key: string | null | undefined, host?: string) {
  if (!key) {
    // No analytics on this server: nothing will ever flush the buffer.
    pending.length = 0;
    return;
  }
  if (ready) return;
  origin = typeof window !== "undefined" ? window.location.origin : "";
  const arrival = landingAttribution();
  let siteId = arrival.siteDistinctId;
  ready = import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(key, {
        // A visitor who came from contextnest.ai (and accepted analytics there)
        // keeps that id, so identify() joins the site visit to the account.
        // posthog-js asks for an id only when this browser has none stored
        // (`bootstrap` would replace a stored one), and again on reset().
        get_device_id: (uuid) => siteId ?? uuid,
        // The flags request carries the raw URL and skips before_send; the app uses no flags.
        advanced_disable_flags: true,
        api_host: host || "https://us.i.posthog.com",
        // Self-hosted installs have no accounts on the PostHog side — only
        // identify someone when the app deliberately calls identify().
        person_profiles: "identified_only",
        // The app sends its own $pageview per view (the SPA keeps one URL).
        capture_pageview: false,
        capture_pageleave: false,
        // Nothing that could carry nest content: no clicks with their text,
        // no recordings, no heatmaps, no surveys. Web vitals and exception
        // capture can be turned on from the PostHog project, so pin them off.
        autocapture: false,
        disable_session_recording: true,
        enable_heatmaps: false,
        capture_dead_clicks: false,
        disable_surveys: true,
        // PromptOwl's project runs the Conversations chat widget on its website;
        // it must not pop up inside the app.
        disable_conversations: true,
        capture_performance: false,
        capture_exceptions: false,
        mask_all_text: true,
        mask_all_element_attributes: true,
        before_send: (event) => scrubEvent(event, origin),
      });
      siteId = undefined; // Used once: a sign-out must get a fresh id.
      // PromptOwl's project is shared with its marketing sites: tag ours. Same
      // property as the contextnest.ai attribution work (PO-1898). Internal
      // test traffic (`ph_test=1`) is marked so the funnel can leave it out.
      // The mark lasts for the tab (see landingAttribution): open a new tab
      // for a clean session after a test link. register() persists in the
      // browser, so a tab without the mark takes it off again.
      posthog.register({ site: "contextnest_app", ...(arrival.test ? { is_test: true } : {}) });
      if (!arrival.test) posthog.unregister("is_test");
      for (const [event, props] of pending.splice(0)) posthog.capture(event, props);
      // Once per tab: where this visitor came from, as the first funnel step.
      if (!isEmpty(arrival) && !landingSent()) posthog.capture("app_landing", attributionProps(arrival));
      return posthog as unknown as Loaded;
    })
    .catch((e) => {
      console.warn("[analytics] PostHog failed to load", e);
      pending.length = 0;
      return null;
    });
}

/** The $pageview for what is on screen, and the key that decides when the
 *  next one fires: every app page, nest tab, nest and document is a view of
 *  its own. `gate` names a screen drawn in place of the view (sign-in, license
 *  setup). Ids stay out of the props; the route-shaped URL carries them. */
export function pageviewFor(
  view: { page: string; tab?: string; nestId?: string; nodeId?: string },
  gate?: string | null,
): { key: string; props: Props } {
  if (gate) return { key: gate, props: { page: gate } };
  return {
    key: [view.page, view.tab, view.nestId, view.nodeId].join("|"),
    props: view.tab ? { page: view.page, tab: view.tab } : { page: view.page },
  };
}

/** Fire an event; buffered until init, and dropped when analytics is off. */
export function track(event: string, props?: Props) {
  if (!ready) {
    if (pending.length < MAX_PENDING) pending.push([event, props]);
    return;
  }
  void ready.then((ph) => ph?.capture(event, props));
}

/** Hex SHA-256 of the salt and the trimmed, lower-cased email. */
export async function hashEmail(email: string, salt = ""): Promise<string> {
  const bytes = new TextEncoder().encode(salt + "\n" + email.trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Tie later events to the signed-in person by a hash of their email; null
 *  (signed out) forgets the identity. No-op while analytics is off. */
export function identifyUser(email: string | null | undefined) {
  if (!ready) return;
  const next = email ? email.trim().toLowerCase() : null;
  if (next && next === identified) return;
  const previous = identified;
  identified = next;
  void ready.then(async (ph) => {
    if (!ph) return;
    if (next) ph.identify(await hashEmail(next, origin));
    // PostHog keeps the identity across reloads, so ask it, not only this page.
    else if (previous || ph.get_property?.("$user_state") === "identified") ph.reset();
  });
}

/** Test seam: forget the loaded client, the identity and buffered events. */
export function resetAnalyticsForTests() {
  try {
    sessionStorage.removeItem(ATTRIBUTION_STORE);
    sessionStorage.removeItem(LANDING_SENT);
  } catch {
    // No storage in this test environment.
  }
  ready = null;
  identified = null;
  pending.length = 0;
}
