/**
 * Switching accounts in one tab must leave nothing of the previous account
 * behind. Clearing the query cache is not enough: a live chat stream, a timer,
 * an in-flight read or a component's own state opened as the previous person
 * outlives it and can paint that person's data on the next person's screen.
 * The one reset that ends all of them is a full page load, so an identity
 * change navigates the page.
 *
 * The tracker remembers the last signed-in person, through a 401 that blanks
 * the screen (me: null), so that signing back in as someone else still resets.
 * Signing in again as the same person (an expired session) does not reload, so
 * an editor's unsaved text survives that case.
 */
import { clearOutbox } from "./chat-send";

const norm = (email: string | null | undefined) => (email ? email.trim().toLowerCase() : null);

export function createIdentityTracker() {
  let current: string | null = null;
  let last: string | null = null;
  return {
    /** What /auth/admin-status (or a sign-in) says is current. True when it
     *  is a different signed-in person than the last one: reset. */
    seen(email: string | null | undefined): boolean {
      current = norm(email);
      const switched = current !== null && last !== null && current !== last;
      if (current) last = current;
      return switched;
    },
    /** A sign-in as `email`: reset when someone else was signed in before. */
    signInNeedsReset(email: string): boolean {
      const next = norm(email);
      return last !== null && next !== last;
    },
    /** Another tab changed auth and the server now says `email`. */
    siblingNeedsReset(email: string | null | undefined): boolean {
      // After a 401 (current null) compare with the last person, so the same
      // person signing back in elsewhere does not reload this tab.
      const base = current ?? last;
      return base !== null && norm(email) !== base;
    },
  };
}

/** What waits to be sent was the last person's, so it goes.
 *  A full page load to `to`: every stream, timer and state of this page ends. */
export function hardReset(win: Window = window, to = "/"): void {
  clearOutbox();
  win.location.assign(to);
}
