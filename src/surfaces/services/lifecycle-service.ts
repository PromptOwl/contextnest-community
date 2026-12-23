/**
 * Lifecycle for S2a (PRD §4.4 purge triggers, §4.16 uninstall order):
 *  - the pause hook: when S1 pauses, boots or removes a binding, its buffer
 *    rows are hard-deleted, its unjudged windows discarded (no model call)
 *    and its pending items withdrawn (no 7-day hold) — carry-forward 1;
 *  - uninstall / tokens revoked: bindings removed (via S1), buffer purged,
 *    pending withdrawn, drafts purged, secrets, links and the user cache
 *    deleted; approved nodes stay;
 *  - the TTL sweeper (every 5 min), recorded in surface_purge_runs (counts only);
 *  - the in-process loops (window tick 1 min, purge 5 min, fetch queue 15 s).
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../../db/client.js";
import { surfacesEnabled } from "../flags.js";
import { onBindingPaused, onGuardSweep, onSurfaceOkLost } from "./pause-hooks.js";
import { discardBindingWindows, windowTick } from "./window-service.js";
import { withdrawForBinding, retryWithdrawals } from "./proposal-service.js";
import { removeListener } from "./listener-service.js";
import { deleteSecrets } from "./secret-store.js";
import { handleSurfaceSignal } from "./guard-runner.js";
import { markRemoved, recordBindingHistory, type BindingRow } from "./binding-service.js";
import { getInstall } from "./install-store.js";
import { getConnector } from "../registry.js";
import { escapeMrkdwn } from "../../notify/slack.js";
import { runFetchQueue } from "./fetch-queue.js";
import { track } from "./work.js";
import { recordPurge } from "./purge-audit.js";
import { getSettings } from "./settings-service.js";
import { effectiveTtlHours } from "../core/settings.js";
import { logCaught } from "../log.js";

let hooked = false;

/** Register the pause hook once (idempotent). */
export function registerSurfacesLifecycle(): void {
  if (hooked) return;
  hooked = true;
  onBindingPaused(async (b, reason) => {
    await discardBindingWindows(b.id);
    // S2b: cards are updated to "Withdrawn" in place (while a token exists)
    // before the drafts are purged; no 7-day hold.
    const { withdrawBindingCards } = await import("./expiry-service.js");
    await withdrawBindingCards(b.id);
    await withdrawForBinding(b.id);
    // A removed binding's listener has nothing left to do: remove it, so it
    // never lingers on the nest as an untied agent (which would block every
    // other binding's guard). Its persona stays for history. A paused binding
    // keeps its listener for a resume.
    if (reason === "removed") await removeListener(b.id);
  });
  // §4.17: surface_ok lost → re-render posted cards to the redacted variant;
  // failures stay `redaction_pending` and are retried by every guard sweep.
  onSurfaceOkLost(async (b) => {
    const { redactBindingCards } = await import("./card-service.js");
    await redactBindingCards(b.id);
  });
  onGuardSweep(async () => {
    const { retryRedactions, reconcileStuckClaims } = await import("./card-service.js");
    await reconcileStuckClaims(); // L6: stuck claims first, then card retries
    await retryRedactions();
    // Round 9: owner alerts waiting for a channel are retried here.
    const { drainAlertOutbox } = await import("../signin-alerts.js");
    await drainAlertOutbox();
  });
  // Profile cache fill (users.list) after install and every 12 h; runs in the background.
  onGuardSweep(async () => {
    const { warmDueProfiles } = await import("./identity-service.js");
    await warmDueProfiles();
  });
}

/** app_uninstalled / tokens_revoked / admin disconnect. */
export async function uninstall(installId: string, signal: "uninstalled" | "tokens_revoked"): Promise<void> {
  // S1: install → revoked, every binding → removed (the pause hook purges
  // and withdraws per binding).
  await handleSurfaceSignal(installId, { surface: "slack", workspace: "", kind: signal });
  const db = getDb();
  const purged = (await db.run("DELETE FROM surface_buffer WHERE install_id = ?", [installId])).changes;
  await recordPurge("uninstall", purged, { installId });
  await deleteSecrets(installId);
  await db.run("DELETE FROM surface_identity_links WHERE install_id = ?", [installId]);
  await db.run("DELETE FROM surface_users_cache WHERE install_id = ?", [installId]);
  await db.run("DELETE FROM surface_link_tokens WHERE install_id = ?", [installId]);
  await db.run("DELETE FROM surface_dm_notices WHERE install_id = ?", [installId]);
  await db.run("DELETE FROM surface_dm_optouts WHERE install_id = ?", [installId]);
  await db.run("UPDATE surface_fetch_queue SET status = 'failed' WHERE install_id = ? AND status IN ('queued', 'running')", [installId]);
  // Teams (PO-1050): the ids and service URLs it learned, and its cached access tokens.
  await db.run("DELETE FROM surface_teams_refs WHERE install_id = ?", [installId]);
  (await import("../adapters/teams/api.js")).forgetTokens(installId);
}

/**
 * The TTL sweeper: delete rows past expires_at; an open window whose rows
 * expired closes as `expired_unjudged`. One surface_purge_runs row per run.
 */
export async function purgeSweep(nowMs: number = Date.now()): Promise<{ rows_deleted: number; windows_expired: number }> {
  const db = getDb();
  const id = uuid();
  const started = new Date(nowMs).toISOString();
  await db.run("INSERT INTO surface_purge_runs (id, purge_trigger, started_at, created_at) VALUES (?, 'ttl', ?, ?)", [id, started, started]);
  const cutoff = new Date(nowMs - effectiveTtlHours(await getSettings()) * 3600_000).toISOString();
  const expiredWindows = (await db.all(
    `SELECT DISTINCT w.id FROM surface_windows w JOIN surface_buffer b ON b.window_id = w.id
      WHERE (b.expires_at <= ? OR b.created_at <= ?) AND w.status IN ('open', 'closing', 'awaiting_fetch')`,
    [started, cutoff],
  )) as Array<{ id: string }>;
  let windows = 0;
  let deleted = 0;
  for (const w of expiredWindows) {
    const r = await db.run(
      `UPDATE surface_windows SET status = 'judged', close_reason = 'expired_unjudged', verdict = 'expired_unjudged', closed_at = COALESCE(closed_at, ?), judged_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('open', 'closing', 'awaiting_fetch')`,
      [started, started, started, w.id],
    );
    if (r.changes) {
      windows++;
      deleted += (await db.run("DELETE FROM surface_buffer WHERE window_id = ?", [w.id])).changes;
    }
  }
  deleted += (await db.run("DELETE FROM surface_buffer WHERE expires_at <= ?", [started])).changes;
  // The TTL is the CURRENT setting (round 2, L7): lowering it purges rows
  // already stored under the old one.
  const ttlCutoff = new Date(nowMs - effectiveTtlHours(await getSettings()) * 3600_000).toISOString();
  deleted += (await db.run("DELETE FROM surface_buffer WHERE created_at <= ?", [ttlCutoff])).changes;
  const oldest = (await db.get("SELECT MIN(created_at) AS at FROM surface_buffer")) as { at: string | null } | undefined;
  await db.run("UPDATE surface_purge_runs SET finished_at = ?, rows_deleted = ?, windows_expired = ?, oldest_buffered_at = ? WHERE id = ?", [
    new Date().toISOString(),
    deleted,
    windows,
    oldest?.at ?? null,
    id,
  ]);
  // OAuth housekeeping (round 2, INFO): spent or expired states, and
  // installs abandoned in `pending` for a day (their secrets with them).
  await db.run("DELETE FROM surface_oauth_states WHERE expires_at <= ? OR used_at IS NOT NULL", [started]);
  const abandoned = (await db.all(
    "SELECT id FROM surface_installs WHERE status = 'pending' AND created_at <= ? AND NOT EXISTS (SELECT 1 FROM surface_bindings b WHERE b.install_id = surface_installs.id)",
    [new Date(nowMs - 24 * 3600_000).toISOString()],
  )) as Array<{ id: string }>;
  for (const a of abandoned) {
    const r = await db.run("UPDATE surface_installs SET status = 'disconnected', updated_at = ? WHERE id = ? AND status = 'pending'", [started, a.id]);
    if (r.changes) await deleteSecrets(a.id);
  }
  // Withdrawals that couldn't finish earlier are retried here (round 2, M2).
  await retryWithdrawals();
  // Expired event ids (24 h) and old purge runs (90 days) go too.
  await db.run("DELETE FROM surface_events_seen WHERE received_at <= ?", [new Date(nowMs - 24 * 3600_000).toISOString()]);
  await db.run("DELETE FROM surface_purge_runs WHERE started_at <= ?", [new Date(nowMs - 90 * 86400_000).toISOString()]);
  return { rows_deleted: deleted, windows_expired: windows };
}

let timers: Array<ReturnType<typeof setInterval>> = [];

/** Always runs; each tick is a no-op while Surfaces is off (it can be turned on at runtime). */
export function startSurfacesIngestLoops(): void {
  if (timers.length) return;
  const every = (ms: number, fn: () => Promise<unknown>, label: string) => {
    let busy = false;
    const t = setInterval(() => {
      if (busy || !surfacesEnabled()) return;
      busy = true;
      track(
        fn().finally(() => {
          busy = false;
        }),
        label,
      );
    }, ms);
    t.unref?.();
    timers.push(t);
  };
  every(60_000, () => windowTick(), "window tick");
  every(5 * 60_000, () => purgeSweep(), "purge");
  every(15_000, () => runFetchQueue(), "fetch queue");
  // S2b: expiry every 15 min; the queue release hourly (it posts what is due
  // at 09:00 org time); held proposals created before routing existed.
  every(15 * 60_000, async () => (await import("./expiry-service.js")).expireDue(), "expiry");
  every(60 * 60_000, async () => (await import("./routing-service.js")).releaseQueue(), "queue release");
  every(5 * 60_000, async () => (await import("./routing-service.js")).routeHeldBacklog(), "held backlog");
}

export function stopSurfacesIngestLoops(): void {
  for (const t of timers) clearInterval(t);
  timers = [];
}

/**
 * Admin disconnect (§4.16 order, AC-EXP-04): 1. every pending card →
 * "Withdrawn" (the token still works); 2. auth.revoke; 3. secrets, bindings,
 * buffer, drafts and identity links go (the uninstall path); 4. approved
 * nodes, surface_commits and the audit history stay.
 */
const NOTICE_CONCURRENCY = 5;
const NOTICE_TIMEOUT_MS = 5_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, reject) => (t = setTimeout(() => reject(new Error("timeout")), ms)))]).finally(() => clearTimeout(t));
}

export async function disconnectInstall(installId: string, actorUserId: string | null = null): Promise<{ withdrawn: number; told: number }> {
  const db = getDb();
  const { withdrawBindingCards } = await import("./expiry-service.js");
  const bindings = (await db.all("SELECT * FROM surface_bindings WHERE install_id = ?", [installId])) as BindingRow[];
  let withdrawn = 0;
  for (const b of bindings) withdrawn += await withdrawBindingCards(b.id);
  // po-1437: while the token still works, tell each channel who disconnected
  // Slack, and put "Slack disconnected by <email>" on its history as that person.
  let told = 0;
  if (actorUserId) {
    const who = (await db.get("SELECT name, email FROM users WHERE id = ?", [actorUserId])) as { name: string | null; email: string } | undefined;
    const label = who?.email ?? "an administrator";
    const install = await getInstall(installId);
    const connector = install ? getConnector(install.surface) : null;
    const { bindingRef } = await import("./card-service.js");
    // A person's name is not Slack markup: escaped, so "<!channel>" or "<url|Nest>" in it stays plain text.
    const byName = escapeMrkdwn(who?.name || label);
    const live = bindings.filter((x) => x.status !== "removed");
    const post = async (b: BindingRow) => {
      if (b.conversation_kind === "dm" || !connector?.postNotice) return;
      const text = `Nest was disconnected from this Slack workspace by ${byName}. It no longer reads or saves anything from this channel. Notes already approved stay in the nest.`;
      try {
        await withTimeout(connector.postNotice(bindingRef(b), text), NOTICE_TIMEOUT_MS);
        told++;
      } catch (err) {
        console.warn(`[surfaces] disconnect notice not posted for binding ${b.id}: ${err instanceof Error ? err.name : "error"}`);
      }
    };
    // Bounded: a few at a time, each capped, so a slow Slack can't stall the disconnect.
    for (let i = 0; i < live.length; i += NOTICE_CONCURRENCY) await Promise.all(live.slice(i, i + NOTICE_CONCURRENCY).map(post));
    for (const b of live) {
      await markRemoved(b, null);
      await recordBindingHistory(b, "removed", `Slack disconnected by ${label}`, actorUserId);
    }
  }
  // Round 9 (R5-L1): linked sealed-nest owners are told before the bot token
  // (their alert channel) is revoked — by DM while it still works, and email.
  {
    const { sealedOwnersLinkedTo, alertSealedOwnerSlackRemoval } = await import("../signin-alerts.js");
    for (const ownerId of await sealedOwnersLinkedTo(installId)) await alertSealedOwnerSlackRemoval(ownerId, installId, "install");
  }
  const { getSecret } = await import("./secret-store.js");
  const token = await getSecret(installId, "bot_token").catch((err) => {
    logCaught("lifecycle", err, { install: installId, call: "bot_token" }, "warn");
    return null;
  });
  if (token) {
    const { slackCall } = await import("../adapters/slack/api.js");
    await slackCall("auth.revoke", {}, { token }).catch((err) => logCaught("lifecycle", err, { install: installId, call: "auth.revoke" }, "warn"));
  }
  await uninstall(installId, "uninstalled");
  await db.run("UPDATE surface_installs SET status = 'disconnected', revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?", [
    new Date().toISOString(),
    new Date().toISOString(),
    installId,
  ]);
  // A full disconnect: this nest's half-finished connects go too, or Setup resumes one (old keys).
  // Other nests' are left alone: with self-serve, someone else may be mid-connect.
  const install = await getInstall(installId);
  const stale = (await db.all("SELECT id FROM surface_installs WHERE surface = ? AND status = 'pending' AND home_nest_id = ?", [
    install?.surface ?? "slack",
    install?.home_nest_id ?? "",
  ])) as Array<{ id: string }>;
  const { deleteSecrets } = await import("./secret-store.js");
  for (const s of stale) {
    await db.run("UPDATE surface_installs SET status = 'disconnected', updated_at = ? WHERE id = ? AND status = 'pending'", [new Date().toISOString(), s.id]);
    await deleteSecrets(s.id).catch((err) => logCaught("lifecycle", err, { install: s.id, call: "delete_secrets" }, "warn"));
  }
  return { withdrawn, told };
}
