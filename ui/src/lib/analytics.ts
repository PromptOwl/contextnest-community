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

export function initAnalytics(key: string | null | undefined, host?: string) {
  if (!key) {
    // No analytics on this server: nothing will ever flush the buffer.
    pending.length = 0;
    return;
  }
  if (ready) return;
  origin = typeof window !== "undefined" ? window.location.origin : "";
  ready = import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(key, {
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
      // PromptOwl's project is shared with its marketing sites: tag ours. Same
      // property as the contextnest.ai attribution work (PO-1898).
      posthog.register({ site: "contextnest_app" });
      for (const [event, props] of pending.splice(0)) posthog.capture(event, props);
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
  ready = null;
  identified = null;
  pending.length = 0;
}
