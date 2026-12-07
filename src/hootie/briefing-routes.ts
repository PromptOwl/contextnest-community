/**
 * POST /hootie/briefing — the person opened Home (PO-1654; One nest shape
 * EX-21, EX-22). One route:
 *
 *   {}                               mark the visit, write due-task nudges,
 *                                    return the facts and the paragraph
 *   { proactive: false | true }      turn Hootie speaking first off (or on)
 *                                    for this person, then answer as above
 *   { snooze: { nest_id, line_id } } hide one line until tomorrow, then
 *                                    answer as above
 *
 * Only the first is a visit: Later and the switch are clicks on a Home that
 * is already open, so "since your last visit" stays where it was (PO-1711).
 * A snooze names a line that is on the person's briefing now, in that nest;
 * anything else is 404, and snoozes are rate-limited (PO-1710).
 *
 * The paragraph costs a model round only when the facts changed since it was
 * last written (briefing.ts summarize); a reopened Home reads the cache, and
 * nothing new is one fixed line. A signed-in person's, like the chat: an API
 * key is refused before anything runs. An agent reads the same lines with
 * MCP context_my_work { sections: ["briefing"] }.
 */
import type { Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { config } from "../config.js";
import { tryConsume } from "../shared/rate-limit.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { trackEvent } from "../telemetry/tracker.js";
import { notASession } from "./session-only.js";
import { buildBriefing, cachedSummary, currentSince, isProactive, markVisit, setProactive, snooze, summarize } from "./briefing.js";
import { notifyDueTasks } from "./nudges.js";

/** Model rounds one person's Home may cost per window (reopens are free). */
export const BRIEFING_BUDGET = { max: 10, windowMs: 10 * 60_000 };

/** Laters one person may press per window: a click, not an API. */
export const SNOOZE_BUDGET = { max: 60, windowMs: 5 * 60_000 };

export async function briefingRoute(c: Context<AuthEnv>) {
  if (!config.HOOTIE_ENABLED) return c.json({ error: "Not found" }, 404);
  if (notASession(c.get("apiKeyId"), c.req.header("Authorization"))) {
    return c.json({ error: "Hootie answers people signed in to the nest, not API keys.", reason: "session_required" }, 403);
  }
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Not signed in" }, 401);
  const body = ((await c.req.json().catch(() => null)) ?? {}) as { proactive?: unknown; snooze?: { nest_id?: unknown; line_id?: unknown } };

  const email = await resolveCallerEmail(userId);
  const click = !!body.snooze || typeof body.proactive === "boolean";

  if (typeof body.proactive === "boolean") await setProactive(userId, body.proactive);
  if (body.snooze) {
    if (!tryConsume(`hootie-snooze:${userId}`, SNOOZE_BUDGET)) return c.json({ error: "Too many at once; wait a moment." }, 429);
    const { nest_id: nestId, line_id: lineId } = body.snooze;
    // Only a line this person's briefing shows now, in that nest: a line
    // that isn't there, and a nest they can't see, read the same.
    const now = await buildBriefing({ userId, email, since: await currentSince(userId) });
    if (![...now.waiting, ...now.changed].some((l) => l.id === lineId && l.nest_id === nestId)) return c.json({ error: "Not found" }, 404);
    await snooze(userId, nestId as string, lineId as string);
  }
  if (!(await isProactive(userId))) return c.json({ proactive: false });

  const since = click ? await currentSince(userId) : await markVisit(userId);
  const b = await buildBriefing({ userId, email, since });
  // Due tasks become inbox rows now: the person is here (nudges.ts).
  await notifyDueTasks(email, b.waiting, new Date().toISOString().slice(0, 10));
  const cached = b.quiet || !!(await cachedSummary(userId, b.key));
  let summary: string | null = null;
  if (cached || tryConsume(`hootie-briefing:${userId}`, BRIEFING_BUDGET)) {
    const ctrl = new AbortController();
    c.req.raw.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    summary = await summarize(userId, b, ctrl.signal).catch((err) => {
      console.error("[hootie] briefing summary failed", err);
      return null;
    });
  }
  trackEvent("hootie.briefing", { waiting: b.waiting.length, changed: b.changed_total, quiet: b.quiet, cached });
  return c.json({ ...b, proactive: true, summary });
}
