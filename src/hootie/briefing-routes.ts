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
import { listVisibleNests } from "../nests/service.js";
import { trackEvent } from "../telemetry/tracker.js";
import { notASession } from "./session-only.js";
import { buildBriefing, cachedSummary, isProactive, markVisit, setProactive, snooze, summarize } from "./briefing.js";
import { notifyDueTasks } from "./nudges.js";

/** Model rounds one person's Home may cost per window (reopens are free). */
export const BRIEFING_BUDGET = { max: 10, windowMs: 10 * 60_000 };

export async function briefingRoute(c: Context<AuthEnv>) {
  if (!config.HOOTIE_ENABLED) return c.json({ error: "Not found" }, 404);
  if (notASession(c.get("apiKeyId"), c.req.header("Authorization"))) {
    return c.json({ error: "Hootie answers people signed in to the nest, not API keys.", reason: "session_required" }, 403);
  }
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Not signed in" }, 401);
  const body = ((await c.req.json().catch(() => null)) ?? {}) as { proactive?: unknown; snooze?: { nest_id?: unknown; line_id?: unknown } };

  if (typeof body.proactive === "boolean") await setProactive(userId, body.proactive);
  if (body.snooze) {
    const nestId = typeof body.snooze.nest_id === "string" ? body.snooze.nest_id : "";
    const lineId = typeof body.snooze.line_id === "string" ? body.snooze.line_id.slice(0, 600) : "";
    // A nest the person can't see reads like one that doesn't exist.
    if (!lineId || !(await listVisibleNests(userId)).some((n) => n.id === nestId)) return c.json({ error: "Not found" }, 404);
    await snooze(userId, nestId, lineId);
  }
  if (!(await isProactive(userId))) return c.json({ proactive: false });

  const email = await resolveCallerEmail(userId);
  const since = await markVisit(userId);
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
