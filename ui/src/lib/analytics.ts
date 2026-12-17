/**
 * PostHog product analytics, off unless the server hands out a project key
 * (POSTHOG_KEY, cleared whenever usage telemetry is switched off).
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

/** An API path cut to its route words, for events that name the call that
 *  failed (plan_limit_hit). REST paths alternate collection and id
 *  (`/nests/:id/members/:id`), so every second segment becomes `:id`, and a
 *  collection segment that is not a plain lower-case word does too. That drops
 *  nest, team, tag and user names, encoded document ids, emails and job ids,
 *  so no name from a nest reaches PostHog. The query goes. */
export function apiShape(path: string): string {
  const segs = path.split(/[?#]/)[0].split("/");
  return segs
    .map((seg, i) => (seg && (i % 2 === 0 || !/^[a-z][a-z_-]*$/.test(seg)) ? ":id" : seg))
    .join("/");
}

function scrubProps(props: Props, origin: string) {
  for (const [key, v] of Object.entries(props)) {
    if (TITLE_KEYS.has(key)) delete props[key];
    else if (typeof v === "string" && (v.startsWith(origin) || (key.endsWith("pathname") && v.startsWith("/"))))
      props[key] = routeShape(v, origin);
    // Nested objects too: $set, and web-vitals entries carry their own $current_url.
    else if (v && typeof v === "object") scrubProps(v as Props, origin);
  }
}

/** PostHog `before_send`: drop titles and cut every same-origin URL in the
 *  event, at any depth, to its route. */
export function scrubEvent<T extends { properties?: Props } | null>(event: T, origin: string): T {
  if (event?.properties) scrubProps(event.properties, origin);
  return event;
}

/** Marketing parameters a visitor can arrive with from contextnest.ai. */
export const ATTRIBUTION_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const ATTRIBUTION_STORE = "cn_attribution";
/** A PostHog distinct id the marketing site hands over (`ph_did`) — only sent
 *  there when the visitor accepted analytics cookies. Anything else is ignored. */
const DISTINCT_ID = /^[A-Za-z0-9_.:-]{8,128}$/;

export interface Attribution {
  utm: Partial<Record<(typeof ATTRIBUTION_KEYS)[number], string>>;
  /** `ref` on the link (e.g. "contextnest.ai", "share"). */
  ref?: string;
  /** The marketing site's PostHog distinct id, to join the visit to the sign-up. */
  siteDistinctId?: string;
  /** Internal test traffic (`ph_test=1`), tagged so it can be filtered out. */
  test?: boolean;
}

/** Read the arrival parameters from a query string. Values are trimmed and capped. */
export function parseAttribution(search: string): Attribution {
  const q = new URLSearchParams(search);
  const cap = (v: string | null) => (v ? v.trim().slice(0, 200) : "");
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

/** The arrival parameters of this browser tab. The app rewrites its address
 *  bar as people move around, and a sign-in reloads the page, so the first
 *  values seen are kept in sessionStorage for the rest of the tab. */
export function landingAttribution(): Attribution {
  if (typeof window === "undefined") return { utm: {} };
  const fresh = parseAttribution(window.location.search);
  try {
    if (!isEmpty(fresh)) {
      sessionStorage.setItem(ATTRIBUTION_STORE, JSON.stringify(fresh));
      return fresh;
    }
    const kept = sessionStorage.getItem(ATTRIBUTION_STORE);
    if (kept) {
      const a = JSON.parse(kept) as Partial<Attribution>;
      return { ...a, utm: a.utm ?? {} };
    }
  } catch {
    // Storage blocked (private mode): use what the address bar has.
  }
  return fresh;
}

/** Event properties for the arrival: UTM tags, ref, and whether the visit was
 *  joined to a contextnest.ai session. */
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
  ready = import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(key, {
        // A visitor who came from contextnest.ai (and accepted analytics there)
        // keeps that anonymous id, so the later identify() joins the site visit
        // to the account in one PostHog person. Ignored when this browser
        // already has an id of its own. Accepted risk: a link carrying someone
        // else's id would join this browser's events to theirs, but the ids are
        // random UUIDs that only the site's own links carry.
        ...(arrival.siteDistinctId ? { bootstrap: { distinctID: arrival.siteDistinctId } } : {}),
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
        capture_performance: false,
        capture_exceptions: false,
        mask_all_text: true,
        mask_all_element_attributes: true,
        before_send: (event) => scrubEvent(event, origin),
      });
      // The PostHog project is shared with the marketing sites: tag every event
      // from the nest app, and mark internal test traffic for filtering.
      posthog.register?.({ site: "contextnest_app", ...(arrival.test ? { is_test: true } : {}) });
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
