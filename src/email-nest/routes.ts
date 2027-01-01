/**
 * Email a nest, rollup 1 routes.
 *
 * - `emailPublicRoutes` (mounted at /email, before auth): the unsubscribe
 *   page. GET shows one button and writes nothing (link scanners GET every
 *   URL); POST — the button, or a mail client's one-click
 *   `List-Unsubscribe=One-Click` — writes the opt-out. A bad token is a 404.
 *   Unauthenticated, so lightly rate limited per IP.
 * - `POST /email/inbound/sns` (rollup 2, PRD §5.3.5): SES → SNS delivers
 *   mail sent to a reply address. 404 unless EMAIL_NEST_REPLIES; the SNS
 *   signature is the credential (sns.ts); body at most 300 KB. A verified
 *   message is acked 200 and handled in the background (inbound.ts).
 * - `emailMeRoutes` (mounted at /nests/:nestId): `GET/PUT /email/me`
 *   `{ subscribed }`, a person's own switch for emails about the nest (the
 *   Connect modal's "Emails about this nest"; MCP `context_nest_email`).
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { getDb } from "../db/client.js";
import { escapeHtml } from "../notify/email-render.js";
import { ValidationError } from "../shared/errors.js";
import { parseAnyUnsubscribeToken, verifyAnyUnsubscribeMac } from "./address.js";
import { isNestEmailMode, nestMode, setAccountMode, setNestMode, NEST_MODE_REFUSAL } from "../notify/email-prefs.js";
import { requireNestEmailMember } from "./member.js";
import { tryConsume } from "../shared/rate-limit.js";
import { config } from "../config.js";
import { connectPageUrl } from "../shared/connect-copy.js";
import { clientIp } from "../shared/request-ip.js";
import { emailSettingsView, findMemberNest, SCOPED_KEY_ACCOUNT_REFUSAL, updateEmailSettings } from "../notify/email-settings.js";
import { READ_ONLY_KEY_REFUSAL } from "../mcp/channel-tools.js";
import { getSessionIdFromRequest } from "../auth/sessions.js";
import { track } from "../surfaces/services/work.js";
import { confirmSubscription, verifySns } from "./sns.js";
import { handleInbound, INBOUND_MAX_BYTES } from "./inbound.js";
import { REPLY_SECRET_MIN_BYTES } from "./replies.js";
import { serviceDeskConfigured } from "./service-desk.js";

export const BAD_LINK = "This link isn't valid. Change nest emails from the Connect panel in the nest.";

/** The (nest, person) a token names, or null. An account token (digests) also names the email's main nest. */
async function resolveToken(token: string): Promise<{ nestId: string; nestName: string; userId: string; account: boolean } | null> {
  const parsed = parseAnyUnsubscribeToken(token);
  if (!parsed) return null;
  const db = getDb();
  const nests = (await db.all("SELECT id, name FROM nests WHERE id LIKE ?", [`${parsed.nestPrefix}%`])) as Array<{ id: string; name: string }>;
  const users = (await db.all("SELECT id FROM users WHERE id LIKE ? AND is_service = 0", [`${parsed.userPrefix}%`])) as Array<{ id: string }>;
  for (const n of nests) {
    for (const u of users) {
      if (await verifyAnyUnsubscribeMac(parsed.account, n.id, u.id, parsed.mac)) return { nestId: n.id, nestName: n.name, userId: u.id, account: parsed.account };
    }
  }
  return null;
}

/** A self-contained page: no app shell, no script (mock screen 5). */
function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:64px 16px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
<main style="max-width:440px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:32px;">
<div style="font-size:14px;font-weight:700;color:#111827;margin-bottom:24px;">ContextNest</div>
${body}
</main></body></html>`;
}

/** Where to go next: the nest with Connect open (its email switch), and the account. */
function nextLinks(nestId: string, primary: boolean): string {
  const nest = escapeHtml(connectPageUrl(config.PUBLIC_BASE_URL || "", nestId));
  const button = primary
    ? "display:block;text-align:center;padding:10px 16px;font-size:14px;color:#111827;border:1px solid #d4d4d8;border-radius:6px;text-decoration:none;"
    : "color:#1e3a8a;";
  return primary
    ? `<a href="${nest}" style="${button}margin-top:20px;">Open the nest</a>
<p style="margin:14px 0 0;font-size:13px;text-align:center;"><a href="/account" style="color:#6b7280;">Your account</a></p>`
    : `<p style="margin:16px 0 0;font-size:13px;color:#6b7280;"><a href="${nest}" style="${button}">Open the nest</a> · <a href="/account" style="${button}">Your account</a></p>`;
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

/** SNS deliveries from one IP per minute: generous (SNS posts from many AWS IPs), but bounds cert fetches (SF-5). */
const INBOUND_IP_LIMIT = { max: 600, windowMs: 60_000 };
/** /me/seen writes a session's last_active_at at most this often. */
const SEEN_WRITE_MS = 30_000;

/**
 * The body, read with a running count: null past `max` bytes, the read stopped
 * there (SF-1). Neither a declared nor a missing Content-Length is trusted.
 */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

emailPublicRoutes.post("/inbound/sns", async (c) => {
  // Off, or its MAC key too short to trust (N-10): the route doesn't exist.
  // The service desk rides the same route (its own switch, no reply secret).
  const replies = config.EMAIL_NEST_REPLIES && Buffer.byteLength(config.EMAIL_REPLY_SECRET, "utf8") >= REPLY_SECRET_MIN_BYTES;
  if (!replies && !serviceDeskConfigured()) return c.json({ error: "Not found" }, 404);
  if (!tryConsume(`sns-in:ip:${clientIp(c)}`, INBOUND_IP_LIMIT)) return c.json({ error: "Too many requests" }, 429);
  // SF-1. SNS always declares its length: a streamed (chunked) body is refused unread.
  const declaredHeader = c.req.header("content-length");
  if (declaredHeader === undefined && c.req.header("transfer-encoding") !== undefined) return c.json({ error: "Length required" }, 411);
  if (Number(declaredHeader ?? 0) > INBOUND_MAX_BYTES) return c.json({ error: "Too large" }, 413);
  const raw = await readCapped(c.req.raw, INBOUND_MAX_BYTES);
  if (!raw) return c.json({ error: "Too large" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    return c.json({ error: "Forbidden" }, 403);
  }
  // a. A genuine SNS message for our topic, signed and fresh; otherwise nothing is stored.
  const msg = await verifySns(body);
  if (!msg) return c.json({ error: "Forbidden" }, 403);
  // b. Our subscription: confirm it once.
  if (msg.Type === "SubscriptionConfirmation") {
    await confirmSubscription(msg);
    return c.json({ ok: true });
  }
  // c. Ack, then steps d–q in the background.
  track(handleInbound(msg.Message), "inbound email");
  return c.json({ ok: true });
});

const BUTTON = "width:100%;padding:11px 18px;font-size:14px;font-weight:500;border-radius:6px;cursor:pointer;";
const ACCOUNT_DONE = "Done. You'll only see these in the app. Change it any time on Your Account.";

emailPublicRoutes.get("/unsubscribe/:token", async (c) => {
  const target = await resolveToken(c.req.param("token"));
  if (!target) return c.html(page("Link not valid", `<p style="font-size:15px;line-height:1.6;">${escapeHtml(BAD_LINK)}</p>`), 404);
  const nest = escapeHtml(target.nestName);
  if (target.account) {
    // A digest's link (prd-s4 §3.8, §7.4): all ContextNest emails, or only this nest's.
    return c.html(
      page(
        "Stop emails from ContextNest?",
        `<h1 style="font-size:20px;line-height:1.35;margin:0 0 12px;">Stop emails from ContextNest?</h1>
<p style="font-size:14px;line-height:1.6;margin:0;">You'll still see everything in the app, and answers to questions you email still arrive.</p>
<form method="post" style="margin:20px 0 0;"><input type="hidden" name="scope" value="all"><button type="submit" style="${BUTTON}color:#fff;background:#1e3a8a;border:0;">Stop all ContextNest emails</button></form>
<form method="post" style="margin:10px 0 0;"><input type="hidden" name="scope" value="nest"><button type="submit" style="${BUTTON}color:#111827;background:#fff;border:1px solid #d4d4d8;">Only stop emails about ${nest}</button></form>
<p style="margin:16px 0 0;font-size:13px;color:#6b7280;">Nothing changes until you press a button.</p>`,
      ),
    );
  }
  return c.html(
    page(
      "Stop emails",
      `<h1 style="font-size:20px;line-height:1.35;margin:0 0 12px;">Stop emails about ${nest}?</h1>
<p style="font-size:14px;line-height:1.6;margin:0;">You won't get emails when you're added to ${nest} or when something there is for you. You can turn them back on from the Connect panel in the nest.</p>
<form method="post" style="margin:20px 0 0;"><button type="submit" style="width:100%;padding:11px 18px;font-size:14px;font-weight:500;color:#fff;background:#1e3a8a;border:0;border-radius:6px;cursor:pointer;">Stop emails</button></form>
<p style="margin:16px 0 0;font-size:13px;color:#6b7280;">Nothing changes until you press the button.</p>
${nextLinks(target.nestId, false)}`,
    ),
  );
});

emailPublicRoutes.post("/unsubscribe/:token", async (c) => {
  const target = await resolveToken(c.req.param("token"));
  if (!target) return c.html(page("Link not valid", `<p style="font-size:15px;line-height:1.6;">${escapeHtml(BAD_LINK)}</p>`), 404);
  if (target.account) {
    // One click (List-Unsubscribe=One-Click) or "Stop all": the account mode goes off.
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    if (form.scope === "nest") await setNestMode(target.userId, target.nestId, "off");
    else await setAccountMode(target.userId, "off");
    return c.html(
      page(
        "Emails stopped",
        // The §7.4 sentence already starts "Done.", so no "✓ Done" eyebrow above it.
        `<h1 style="font-size:20px;line-height:1.35;margin:0 0 12px;"><span style="color:#15803d;">&#10003;</span> ${escapeHtml(ACCOUNT_DONE)}</h1>
${nextLinks(target.nestId, true)}`,
      ),
    );
  }
  await setNestMode(target.userId, target.nestId, "off");
  return c.html(
    page(
      "Emails stopped",
      `<p style="margin:0 0 8px;font-size:13px;color:#15803d;">&#10003; Done</p>
<h1 style="font-size:20px;line-height:1.35;margin:0 0 12px;">You won't get emails about ${escapeHtml(target.nestName)} any more.</h1>
<p style="font-size:13px;line-height:1.6;color:#6b7280;margin:0;">Changed your mind? Turn &ldquo;Emails about this nest&rdquo; back on in the nest's Connect panel.</p>
${nextLinks(target.nestId, true)}`,
    ),
  );
});

export const emailMeRoutes = new Hono<AuthEnv>();

/** `{ mode, subscribed }`: the nest's override (or inherit), and rollup 1's shorthand (not off). */
emailMeRoutes.get("/email/me", async (c) => {
  await requireNestEmailMember(c.req.param("nestId")!, c.get("userId"));
  const mode = await nestMode(c.get("userId"), c.req.param("nestId")!);
  return c.json({ mode, subscribed: mode !== "off" });
});

/** `{ mode }` (digest, digest_twice, now, off or inherit), or rollup 1's `{ subscribed }` (false → off, true → inherit). */
emailMeRoutes.put("/email/me", async (c) => {
  await requireNestEmailMember(c.req.param("nestId")!, c.get("userId"));
  const body = await c.req.json<{ subscribed?: unknown; mode?: unknown }>().catch(() => ({}) as { subscribed?: unknown; mode?: unknown });
  const nestId = c.req.param("nestId")!;
  let mode: string;
  if (body.mode !== undefined) {
    if (!isNestEmailMode(body.mode)) throw new ValidationError(NEST_MODE_REFUSAL);
    mode = body.mode;
  } else if (typeof body.subscribed === "boolean") {
    mode = body.subscribed ? "inherit" : "off";
  } else throw new ValidationError("Send mode (or subscribed: true or false).");
  await setNestMode(c.get("userId"), nestId, mode as never);
  return c.json({ mode, subscribed: mode !== "off" });
});

/**
 * A person's email settings (prd-s4 §3.7, §6): `GET/PATCH /me/email-settings`
 * `{ mode, time_zone, source }`, and `POST /me/seen`, the app's "I'm here"
 * beacon (§5). Mounted at /me.
 */
export const emailAccountRoutes = new Hono<AuthEnv>();

emailAccountRoutes.get("/email-settings", async (c) => {
  return c.json(await emailSettingsView(c.get("userId"), c.get("nestScope") ?? null));
});

emailAccountRoutes.patch("/email-settings", async (c) => {
  // SF-2 / prd-s4 §11: a read-only key changes nothing; a nest-scoped key
  // changes only its own nest's mode (nest + nest_mode), never the account's.
  if (c.get("keyCapability") === "read") return c.json({ error: READ_ONLY_KEY_REFUSAL }, 403);
  const body = await c.req.json<{ mode?: unknown; time_zone?: unknown; source?: unknown; nest?: unknown; nest_mode?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  const scope = c.get("nestScope") ?? null;
  if (scope && (body.mode !== undefined || body.time_zone !== undefined)) return c.json({ error: SCOPED_KEY_ACCOUNT_REFUSAL }, 403);
  let nest: string | null = null;
  if (body.nest_mode !== undefined) {
    const found = typeof body.nest === "string" ? await findMemberNest(c.get("userId"), body.nest, scope) : null;
    if (!found) return c.json({ error: "Nest not found or not accessible." }, 404);
    nest = found.id;
  }
  const r = await updateEmailSettings(c.get("userId"), {
    mode: body.mode,
    time_zone: body.time_zone,
    source: body.source === "browser" ? "browser" : "manual",
    nest,
    nest_mode: body.nest_mode,
  });
  if ("error" in r) throw new ValidationError(r.error);
  return c.json(await emailSettingsView(c.get("userId"), c.get("nestScope") ?? null));
});

/**
 * The app is open and focused (§5): sets this browser session's
 * last_active_at, so a "needs you" window closing now is held for the
 * digest. Browser sessions only: a key or token is an agent, never "here".
 */
emailAccountRoutes.post("/seen", async (c) => {
  const sessionId = getSessionIdFromRequest(c);
  if (!sessionId || c.get("apiKeyId")) return c.json({ error: "Only the app, signed in in a browser, can say you're here." }, 403);
  // A burst of pings (focus, visibility, timer, more tabs) costs one write:
  // a row stamped in the last 30 s is left alone (the gate reads minutes).
  const now = Date.now();
  await getDb().run(
    "UPDATE sessions SET last_active_at = ? WHERE id = ? AND user_id = ? AND (last_active_at IS NULL OR last_active_at < ?)",
    [new Date(now).toISOString(), sessionId, c.get("userId"), new Date(now - SEEN_WRITE_MS).toISOString()],
  );
  return c.json({ ok: true });
});
