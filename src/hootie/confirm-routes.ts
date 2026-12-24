/**
 * POST /hootie/confirm — the person's answer to a confirm card (confirm.ts).
 *
 * Body: `{ batch, approve: [{ id, edits? }], strong? }`. The approved
 * actions run once, as the person, through the same MCP op an MCP client
 * would call; the rest of the batch is dropped. `approve: []` cancels. An
 * action that removes something needs `strong: true` (the card's second
 * step); without it nothing runs and the answer is 409 `confirm_strong`.
 *
 * Session only, like the chat. No model call. A batch that is not this
 * person's reads exactly like one that expired (404 `expired`).
 */
import type { Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { config } from "../config.js";
import { tryConsume } from "../shared/rate-limit.js";
import { notASession } from "./session-only.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { requestBaseUrl } from "../shared/base-url.js";

/** Confirms one person may send per window: a click, not an API. */
const CONFIRM_BUDGET = { max: 60, windowMs: 5 * 60_000 };

export async function confirmRoute(c: Context<AuthEnv>) {
  if (!config.HOOTIE_ENABLED) return c.json({ error: "Not found" }, 404);
  if (notASession(c.get("apiKeyId"), c.req.header("Authorization"))) {
    return c.json({ error: "Hootie answers people signed in to the nest, not API keys.", reason: "session_required" }, 403);
  }
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Not signed in" }, 401);
  if (!tryConsume(`hootie-confirm:${userId}`, CONFIRM_BUDGET)) return c.json({ error: "Too many confirmations; wait a moment." }, 429);

  const body = (await c.req.json().catch(() => null)) as { batch?: unknown; approve?: unknown; strong?: unknown } | null;
  if (!body || typeof body.batch !== "string" || !Array.isArray(body.approve)) {
    return c.json({ error: "Expected { batch, approve: [{ id, edits? }] }" }, 400);
  }
  const approve: Array<{ id: string; edits?: Record<string, unknown> }> = [];
  for (const a of body.approve as unknown[]) {
    const o = a as { id?: unknown; edits?: unknown };
    if (!o || typeof o.id !== "string") return c.json({ error: "Each approved action needs its id." }, 400);
    const edits = o.edits && typeof o.edits === "object" && !Array.isArray(o.edits) ? (o.edits as Record<string, unknown>) : undefined;
    approve.push({ id: o.id, ...(edits ? { edits } : {}) });
  }

  // The providers register how their proposals run.
  const [{ confirmBatch }, { canStillAsk }] = await Promise.all([import("./confirm.js"), import("./access.js"), import("./providers/index.js").then((p) => p.PROVIDERS())]);
  // Each action's nest, asked live right before it runs: not the whole
  // index, and not as it was when the card was drawn.
  const outcome = await confirmBatch({
    who: { userId, email: await resolveCallerEmail(userId), baseUrl: requestBaseUrl(c.req.url) },
    batch: body.batch,
    approve,
    strong: body.strong === true,
    stillInScope: async (nestId) => nestId === null || (await canStillAsk(nestId, userId).catch(() => false)),
  });
  if (outcome.status === "expired") return c.json({ error: "This card has expired. Ask Hootie again.", reason: "expired" }, 404);
  if (outcome.status === "needs_strong") return c.json({ error: "This removes something or changes who can see it: confirm it a second time.", reason: "confirm_strong" }, 409);
  if (outcome.status === "cancelled") return c.json({ status: "cancelled", results: [], text: "Cancelled. Nothing was changed." });
  if (outcome.status === "not_saved") {
    const { NOT_SAVED } = await import("./confirm.js");
    return c.json({ error: NOT_SAVED, reason: "not_saved", detail: outcome.reason }, 409);
  }
  return c.json({ status: "done", results: outcome.results });
}
