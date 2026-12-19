/**
 * Email a nest, rollup 1 routes.
 *
 * - `emailPublicRoutes` (mounted at /email, before auth): the unsubscribe
 *   page. GET shows one button and writes nothing (link scanners GET every
 *   URL); POST — the button, or a mail client's one-click
 *   `List-Unsubscribe=One-Click` — writes the opt-out. A bad token is a 404.
 *   Unauthenticated, so lightly rate limited per IP.
 * - `emailMeRoutes` (mounted at /nests/:nestId): `GET/PUT /email/me`
 *   `{ subscribed }`, a person's own switch for emails about the nest (the
 *   Connect modal's "Emails about this nest"; MCP `context_nest_email`).
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { getDb } from "../db/client.js";
import { escapeHtml } from "../notify/email-render.js";
import { ValidationError } from "../shared/errors.js";
import { parseUnsubscribeToken, verifyUnsubscribeMac } from "./address.js";
import { isOptedOut, setOptOut } from "./share.js";
import { tryConsume } from "../shared/rate-limit.js";
import { clientIp } from "../shared/request-ip.js";

export const BAD_LINK = "This link isn't valid. Change nest emails from the Connect panel in the nest.";

/** The (nest, person) a token names, or null. */
async function resolveToken(token: string): Promise<{ nestId: string; nestName: string; userId: string } | null> {
  const parsed = parseUnsubscribeToken(token);
  if (!parsed) return null;
  const db = getDb();
  const nests = (await db.all("SELECT id, name FROM nests WHERE id LIKE ?", [`${parsed.nestPrefix}%`])) as Array<{ id: string; name: string }>;
  const users = (await db.all("SELECT id FROM users WHERE id LIKE ? AND is_service = 0", [`${parsed.userPrefix}%`])) as Array<{ id: string }>;
  for (const n of nests) {
    for (const u of users) {
      if (await verifyUnsubscribeMac(n.id, u.id, parsed.mac)) return { nestId: n.id, nestName: n.name, userId: u.id };
    }
  }
  return null;
}

/** A self-contained page: no app shell, no script. */
function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:48px 16px;background:#f6f8fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
<main style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px;">
<div style="font-size:12px;font-weight:700;color:#6b7280;letter-spacing:0.06em;text-transform:uppercase;margin-bottom:12px;">ContextNest</div>
${body}
</main></body></html>`;
}

export const emailPublicRoutes = new Hono();

/** Per IP: generous for a person and a mail client's one-click, a bound on floods. */
const UNSUBSCRIBE_LIMIT = { max: 60, windowMs: 10 * 60_000 };
export const UNSUBSCRIBE_SLOW_DOWN = "Too many requests. Try again in a few minutes.";

emailPublicRoutes.use("/unsubscribe/*", async (c, next) => {
  if (!tryConsume(`email-unsubscribe:ip:${clientIp(c)}`, UNSUBSCRIBE_LIMIT)) {
    return c.html(page("Try again later", `<p style="font-size:15px;line-height:1.6;">${escapeHtml(UNSUBSCRIBE_SLOW_DOWN)}</p>`), 429);
  }
  await next();
});

emailPublicRoutes.get("/unsubscribe/:token", async (c) => {
  const target = await resolveToken(c.req.param("token"));
  if (!target) return c.html(page("Link not valid", `<p style="font-size:15px;line-height:1.6;">${escapeHtml(BAD_LINK)}</p>`), 404);
  const nest = escapeHtml(target.nestName);
  return c.html(
    page(
      "Stop emails",
      `<h1 style="font-size:19px;margin:0 0 12px;">Stop emails about ${nest}?</h1>
<p style="font-size:14px;line-height:1.6;color:#374151;">You won't get emails when you're added to ${nest} or when something there is for you. You can turn them back on from the Connect panel in the nest.</p>
<form method="post" style="margin-top:20px;"><button type="submit" style="padding:10px 18px;font-size:14px;font-weight:600;color:#fff;background:#111827;border:0;border-radius:6px;cursor:pointer;">Stop emails about ${nest}</button></form>`,
    ),
  );
});

emailPublicRoutes.post("/unsubscribe/:token", async (c) => {
  const target = await resolveToken(c.req.param("token"));
  if (!target) return c.html(page("Link not valid", `<p style="font-size:15px;line-height:1.6;">${escapeHtml(BAD_LINK)}</p>`), 404);
  await setOptOut(target.nestId, target.userId, true);
  return c.html(
    page(
      "Emails stopped",
      `<p style="font-size:15px;line-height:1.6;">You won't get emails about ${escapeHtml(target.nestName)} any more.</p>
<p style="font-size:13px;line-height:1.6;color:#6b7280;">Changed your mind? Turn them back on from the Connect panel in the nest.</p>`,
    ),
  );
});

export const emailMeRoutes = new Hono<AuthEnv>();

emailMeRoutes.get("/email/me", async (c) => {
  return c.json({ subscribed: !(await isOptedOut(c.req.param("nestId")!, c.get("userId"))) });
});

emailMeRoutes.put("/email/me", async (c) => {
  const body = await c.req.json<{ subscribed?: unknown }>().catch(() => ({}) as { subscribed?: unknown });
  if (typeof body.subscribed !== "boolean") throw new ValidationError("subscribed must be true or false.");
  const nestId = c.req.param("nestId")!;
  await setOptOut(nestId, c.get("userId"), !body.subscribed);
  return c.json({ subscribed: body.subscribed });
});
