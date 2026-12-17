/**
 * Source connections over REST.
 *
 *   GET    /connections                    each provider and the state of the caller
 *   GET    /connections/:provider/start    browser redirect to the provider
 *   GET    /connections/:provider/callback browser return (no auth middleware)
 *   DELETE /connections/:provider          remove the connection
 *   GET    /connections/github/repos?q=    repositories from the snapshot
 *   GET    /connections/google/files?q=    Drive folders and readable files
 *
 * A connection belongs to one person. It gives no other person a read.
 */
import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { personalGate } from "../auth/personal-gate.js";
import { config } from "../config.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import { tryConsume } from "../shared/rate-limit.js";
import { originMismatch, publicUrlProblem } from "../surfaces/adapters/slack/manifest.js";
import type { GithubSnapshot } from "./github/app.js";
import { FOLDER_MIME, READABLE_MIMES, driveAccessToken, pickableDriveFiles } from "./google/drive.js";
import { fail } from "../distill/routes.js";

/**
 * GitHub only sends the browser back to the callback and never calls this
 * server, so a loopback base URL (http or https) works for a local server.
 * Other addresses keep the public https rule of publicUrlProblem.
 */
function isLoopback(url: string): boolean {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}
import { browserSession, consumeOpenStep, consumeState, mintState, safeReturnPath } from "./oauth-state.js";
import { PROVIDERS, providerById } from "./providers.js";
import { deleteConnection, getConnection, isStale, saveConnection } from "./store.js";

type C = Context<AuthEnv>;

const DEFAULT_RETURN = "/distill";
const AFTER_INSTALL = "after_install";
export const START_LIMIT = { max: 10, windowMs: 60 * 60_000 };
const MAX_REPO_ROWS = 50;

/** Back to a page of this app, with the result in the query. The page has the text for each code. */
function back(c: C, path: string | null, params: Record<string, string>) {
  const to = new URL(safeReturnPath(path) ?? DEFAULT_RETURN, "http://app.invalid");
  for (const [k, v] of Object.entries(params)) to.searchParams.set(k, v);
  return c.redirect(`${to.pathname}${to.search}`, 302);
}

// ─── the browser return ─────────────────────────────────────────────────────

/** Mounted BEFORE the auth middleware: a browser must get a redirect, not a JSON 401. */
export const connectionCallbackRoutes = new Hono<AuthEnv>();

connectionCallbackRoutes.get("/:provider/callback", async (c) => {
  const provider = providerById(c.req.param("provider"));
  if (!provider) return c.json({ error: "Not found" }, 404);
  const session = await browserSession(c);
  if (!session) return back(c, null, { connect_error: "session" });

  const state = c.req.query("state") ?? "";
  const row = state ? await consumeState(session, provider.id, state) : null;
  if (!row) {
    // GitHub does not document a state on the return from an install. Never
    // exchange this code: start one more round, which is fast, and only when
    // this session has an install in progress.
    const open = await consumeOpenStep(session, provider.id, AFTER_INSTALL);
    if (!open) return back(c, null, { connect_error: "state" });
    const q = new URLSearchParams({ return_to: open.return_to ?? DEFAULT_RETURN, step: AFTER_INSTALL });
    return c.redirect(`/connections/${provider.id}/start?${q}`, 302);
  }
  if (c.req.query("error")) return back(c, row.return_to, { connect_error: "denied" });
  const code = c.req.query("code") ?? "";
  if (!code) return back(c, row.return_to, { connect_error: "oauth" });
  try {
    const out = await provider.complete(code);
    if ("next" in out) {
      if (row.step === AFTER_INSTALL) return back(c, row.return_to, { connect_error: "no_installation" });
      const next = new URL(out.next);
      next.searchParams.set("state", await mintState(session, provider.id, row.return_to ?? DEFAULT_RETURN, AFTER_INSTALL));
      return c.redirect(next.toString(), 302);
    }
    await saveConnection(session.userId, provider.id, out);
    return back(c, row.return_to, { connected: provider.id });
  } catch (err) {
    // The message has no code and no token (see exchangeOAuthCode).
    console.warn(`[connections] ${provider.id} connect failed: ${err instanceof Error ? err.message : "error"}`);
    return back(c, row.return_to, { connect_error: "oauth" });
  }
});

// ─── signed-in ──────────────────────────────────────────────────────────────

export const connectionRoutes = new Hono<AuthEnv>();

connectionRoutes.use(
  "*",
  personalGate({
    what: "connections",
    // /start begins a connect, so it counts as a write although it is a GET.
    writes: (c) => c.req.method !== "GET" || c.req.path.endsWith("/start"),
    createsContent: () => false,
  }),
);

connectionRoutes.get("/", async (c) => {
  // `enabled` is what this caller can use: the anonymous caller of an open
  // server has no session to connect with.
  const may = credentialMayContribute(c);
  const providers = await Promise.all(
    PROVIDERS.map(async (p) => {
      const conn = await getConnection(c.get("userId"), p.id);
      const enabled = may && p.enabled();
      return {
        id: p.id,
        enabled,
        connected: !!conn,
        account_label: conn?.account_label ?? null,
        verified_at: conn?.verified_at ?? null,
        // A kept token lets the server renew the check itself, so it never needs the browser.
        stale: conn && !p.liveCheck && !conn.renewable ? isStale(conn) : false,
        error: conn?.status === "error" ? (conn.error ?? "Connect again.") : null,
        manage_url: enabled ? p.manageUrl() : null,
      };
    }),
  );
  return c.json({ providers });
});

connectionRoutes.get("/:provider/start", async (c) => {
  const provider = providerById(c.req.param("provider"));
  if (!provider) return c.json({ error: "Not found" }, 404);
  const session = await browserSession(c);
  if (!session || session.userId !== c.get("userId") || !credentialMayContribute(c)) {
    return c.json({ error: "Connect from a signed-in browser session. An API key cannot do this step." }, 403);
  }
  const returnTo = safeReturnPath(c.req.query("return_to")) ?? DEFAULT_RETURN;
  // Configuration first: a server with a bad setting must not use up the starts of a person.
  if (!provider.enabled()) return back(c, returnTo, { connect_error: "not_configured" });
  const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host") || null;
  const base = config.PUBLIC_BASE_URL;
  if ((isLoopback(base) ? null : publicUrlProblem(base)) ?? originMismatch(base, host)) return back(c, returnTo, { connect_error: "base_url" });
  if (!tryConsume(`connect:${provider.id}:${session.userId}`, START_LIMIT)) return back(c, returnTo, { connect_error: "rate_limited" });
  const step = c.req.query("step") === AFTER_INSTALL ? AFTER_INSTALL : null;
  return c.redirect(provider.authorizeUrl(await mintState(session, provider.id, returnTo, step)), 302);
});

connectionRoutes.delete("/:provider", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Disconnecting needs your own full credential (a browser session or a read-write key)." }, 403);
  const provider = providerById(c.req.param("provider"));
  if (!provider || !(await deleteConnection(c.get("userId"), provider.id))) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

connectionRoutes.get("/github/repos", async (c) => {
  // Names of private repositories: the person's own full credential only.
  if (!credentialMayContribute(c)) return c.json({ error: "This list needs your own full credential (a browser session or a read-write key)." }, 403);
  const conn = await getConnection<GithubSnapshot>(c.get("userId"), "github");
  if (!conn) return c.json({ error: "Not found" }, 404);
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const all = (conn.data.installations ?? []).flatMap((i) => i.repos).map((r) => ({ full_name: `${r.owner}/${r.name}`, private: r.private, default_branch: r.default_branch }));
  const found = all.filter((r) => r.full_name.toLowerCase().includes(q)).sort((a, b) => a.full_name.localeCompare(b.full_name));
  return c.json({ repos: found.slice(0, MAX_REPO_ROWS), total: found.length, truncated: !!conn.data.truncated });
});

/** Rows from each of the three Drive searches (own, shared with me, shared drives). */
const DRIVE_ROWS_EACH = 50;

connectionRoutes.get("/google/files", async (c) => {
  // Names of private files: the person's own full credential only.
  if (!credentialMayContribute(c)) return c.json({ error: "This list needs your own full credential (a browser session or a read-write key)." }, 403);
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  try {
    const token = await driveAccessToken(c.get("userId"));
    const files = await pickableDriveFiles(token, { nameContains: q || undefined, mimes: [FOLDER_MIME, ...READABLE_MIMES], each: DRIVE_ROWS_EACH });
    return c.json({
      files: files.map((f) => ({ id: f.id, name: f.name, kind: f.mimeType === FOLDER_MIME ? "folder" : "file", modified_at: f.modifiedTime, shared: f.ownedByMe === false })),
    });
  } catch (err) {
    return fail(c, err);
  }
});
