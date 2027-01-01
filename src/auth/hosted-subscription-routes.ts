import { Hono } from "hono";
import type { AuthEnv } from "./middleware.js";
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { ForbiddenError, ValidationError } from "../shared/errors.js";
import {
  addHostedMember,
  fetchHostedSubscription,
  removeHostedMember,
  syncHostedRoster,
  withHostedSeatUsage,
} from "./hosted-subscription.js";

export const hostedSubscriptionRoutes = new Hono<AuthEnv>();

async function caller(c: { get: (k: "userId") => string }) {
  const userId = c.get("userId");
  const row = (await getDb().get("SELECT id, email FROM users WHERE id = ?", [userId])) as
    | { id: string; email: string }
    | undefined;
  if (!row?.email) throw new ForbiddenError("Sign in to see the subscription.");
  return row;
}

hostedSubscriptionRoutes.use("*", async (c, next) => {
  if (!config.SHARED_DEPLOYMENT) return c.json({ error: "Not found" }, 404);
  await next();
});

hostedSubscriptionRoutes.get("/", async (c) => {
  const user = await caller(c);
  const sub = await fetchHostedSubscription(user.email);
  await syncHostedRoster(sub);
  return c.json(await withHostedSeatUsage(sub));
});

hostedSubscriptionRoutes.post("/members", async (c) => {
  const user = await caller(c);
  const body = await c.req.json<{ email?: string }>().catch(() => ({ email: undefined }));
  if (!body.email) throw new ValidationError("email is required");
  const sub = await addHostedMember(user.email, body.email);
  await syncHostedRoster(sub);
  return c.json(await withHostedSeatUsage(sub));
});

hostedSubscriptionRoutes.get("/usage", async (c) => {
  const user = await caller(c);
  // Credit values are still placeholders.
  const sub = await withHostedSeatUsage(await fetchHostedSubscription(user.email));
  return c.json({
    credits_used: 125000,
    credits_limit: sub.plan === "team" ? 500000 : 10000,
    period_end: new Date(Date.now() + 1000 * 60 * 60 * 24 * 20).toISOString(),
    overage_rate: "$2.50/1K",
    estimated_overage: 0,
    seats_used: sub.seatsUsed,
    seats_allowed: sub.seatsAllowed,
  });
});

hostedSubscriptionRoutes.delete("/members", async (c) => {
  const user = await caller(c);
  const body = await c.req.json<{ email?: string }>().catch(() => ({ email: undefined }));
  if (!body.email) throw new ValidationError("email is required");
  const sub = await removeHostedMember(user.email, body.email);
  await syncHostedRoster(sub);
  return c.json(await withHostedSeatUsage(sub));
});
