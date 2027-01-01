/**
 * DMs from the Nest app to one person: what review DMs (PO-1762) and personal
 * DMs (PO-2195) share. Whose accounts to reach, the connector behind an
 * install, the message log and the burst rule. Surface-neutral: it never names
 * Slack or Teams, and a surface takes part by implementing the connector method.
 */
import { v4 as uuid } from "uuid";
import { config } from "../../config.js";
import { getDb } from "../../db/client.js";
import { recordOutbound, type OutboundChannel } from "../../notify/outbound-log.js";
import type { ApprovalMessageRef, Surface, SurfaceConnector, SurfaceInstallRef } from "../contract.js";
import { surfaceLabel } from "../core/approval-model.js";
import type { DmSwitch } from "../core/personal-model.js";
import { logCaught } from "../log.js";
import { getConnector } from "../registry.js";
import { getInstall, installRef } from "./install-store.js";

/** More than this many DMs of one sort to one person inside the window become one summary. */
export const BURST_MAX = 5;
export const BURST_WINDOW_MS = 2 * 60_000;

const iso = (ms = Date.now()) => new Date(ms).toISOString();

export type DmLink = {
  id: string;
  install_id: string;
  surface: Surface;
  surface_user_id: string;
  community_user_id: string;
} & Record<DmSwitch, number>;

/** The person's active links to live installs whose connector has every one of `methods`, by any link method. */
export async function dmLinks(userId: string, ...methods: Array<keyof SurfaceConnector>): Promise<DmLink[]> {
  const links = (await getDb().all(
    `SELECT l.id, l.install_id, i.surface, l.surface_user_id, l.community_user_id,
            l.approvals_dm, l.dm_all_reviews, l.dm_assigned, l.dm_comments, l.dm_mentions
       FROM surface_identity_links l JOIN surface_installs i ON i.id = l.install_id
      WHERE l.community_user_id = ? AND l.status = 'active' AND i.status = 'active'`,
    [userId],
  )) as DmLink[];
  return links.filter((l) => methods.every((m) => typeof getConnector(l.surface)?.[m] === "function"));
}

/** The install and its connector, which must implement the named call. */
export async function dmTransport<K extends keyof SurfaceConnector>(
  installId: string,
  method: K,
): Promise<{ install: SurfaceInstallRef; connector: SurfaceConnector & Required<Pick<SurfaceConnector, K>> }> {
  const row = await getInstall(installId);
  const connector = row ? getConnector(row.surface) : null;
  if (!row || typeof connector?.[method] !== "function") throw new Error("no_connector");
  return { install: installRef(row), connector: connector as SurfaceConnector & Required<Pick<SurfaceConnector, K>> };
}

export function dmErrorCode(surface: Surface, err: unknown): string {
  const own = getConnector(surface)?.errorCode?.(err);
  if (own) return own;
  return err instanceof Error && /^[a-z0-9_]{1,60}$/i.test(err.message) ? err.message : "error";
}

const OUTBOUND: Record<Surface, OutboundChannel> = { slack: "slack", teams: "msteams", email: "email" };

/** Every DM in the message log, failures included. Recipients are the person's ContextNest email. */
export async function logDm(p: {
  surface: Surface;
  email: string;
  nestId: string | null;
  nodeId: string | null;
  what: string;
  text: string;
  ok: boolean;
  error?: string | null;
}): Promise<void> {
  await recordOutbound({
    channel: OUTBOUND[p.surface] ?? "slack",
    senderKind: "system",
    senderId: null,
    recipients: [p.email],
    subject: `${p.what} (${surfaceLabel(p.surface)} DM)`,
    body: p.text,
    status: p.ok ? "sent" : "failed",
    error: p.ok ? null : (p.error ?? "error"),
    nestId: p.nestId,
    nodeId: p.nodeId,
  });
}

export function myWorkUrl(): string | null {
  const base = (config.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  return base ? `${base}/my-work` : null;
}

// ─── the burst rule ─────────────────────────────────────────────────────────

/** One sort of DM: its table, and how its summary is sent and edited. */
export interface BurstSort {
  /** A table with the columns of surface_personal_dms. Never user input. */
  table: "surface_approval_dms" | "surface_personal_dms";
  /** The `kind` of the rows a summary stands for. */
  item: "review" | "item";
  step: "approvals" | "dm";
  /** The message log's subject. */
  what: string;
  text(count: number): string;
  /** Post the summary, or edit the one at `replace`. */
  put(link: DmLink, count: number, replace: ApprovalMessageRef | null): Promise<ApprovalMessageRef>;
}

/** Too many since the window opened? Counted from the rows, so every server instance counts the same. */
export async function overBurst(sort: BurstSort, link: DmLink, now: number): Promise<boolean> {
  const recent = (await getDb().get(
    `SELECT COUNT(*) AS n FROM ${sort.table} WHERE community_user_id = ? AND install_id = ? AND kind = ? AND created_at > ? AND created_at <= ?`,
    [link.community_user_id, link.install_id, sort.item, iso(now - BURST_WINDOW_MS), iso(now)],
  )) as { n: number | string };
  return Number(recent.n) > BURST_MAX;
}

/**
 * One summary DM per burst, its count kept current. A burst's summary is
 * `open` while the burst lasts and is retired (`sent`) when the next one
 * starts. The unique index allows one `sending`/`open` summary per person and
 * workspace, so concurrent events, or several server instances, post one.
 */
export async function foldBurst(sort: BurstSort, link: DmLink, email: string, now: number): Promise<void> {
  const db = getDb();
  const who = [link.community_user_id, link.install_id];
  // An earlier burst's summary retires; a send that never finished frees its place.
  await db.run(
    `UPDATE ${sort.table} SET state = CASE WHEN state = 'open' THEN 'sent' ELSE 'failed' END, updated_at = ?
      WHERE community_user_id = ? AND install_id = ? AND kind = 'summary' AND state IN ('sending', 'open') AND created_at <= ?`,
    [iso(), ...who, iso(now - BURST_WINDOW_MS)],
  );
  // The batched rows a summary stands for: those since its burst began.
  const countSince = async (start: number) =>
    Math.max(
      1,
      Number(
        ((await db.get(`SELECT COUNT(*) AS n FROM ${sort.table} WHERE community_user_id = ? AND install_id = ? AND kind = ? AND state = 'batched' AND created_at > ?`, [
          ...who,
          sort.item,
          iso(start - BURST_WINDOW_MS),
        ])) as { n: number | string }).n,
      ),
    );
  const existing = (await db.get(
    `SELECT conversation_id, message_id, created_at FROM ${sort.table} WHERE community_user_id = ? AND install_id = ? AND kind = 'summary' AND state IN ('sending', 'open') ORDER BY created_at DESC LIMIT 1`,
    who,
  )) as { conversation_id: string | null; message_id: string | null; created_at: string } | undefined;
  let count = 1;
  const log = () => ({ surface: link.surface, email, nestId: null, nodeId: null, what: sort.what, text: sort.text(count) });
  let posting: string | null = null;
  try {
    if (existing) {
      // Still being posted (here or on another instance): that send recounts once it lands.
      if (existing.conversation_id && existing.message_id) {
        count = await countSince(Date.parse(existing.created_at));
        await sort.put(link, count, { conversation_id: existing.conversation_id, message_id: existing.message_id });
      }
      return;
    }
    const id = uuid();
    const claimed = await db.run(
      `INSERT INTO ${sort.table} (id, install_id, kind, community_user_id, surface_user_id, link_id, state, created_at, updated_at)
       VALUES (?, ?, 'summary', ?, ?, ?, 'sending', ?, ?) ON CONFLICT DO NOTHING`,
      [id, link.install_id, link.community_user_id, link.surface_user_id, link.id, iso(now), iso(now)],
    );
    if (!claimed.changes) return; // another event claimed this burst's summary
    posting = id;
    count = await countSince(now);
    const out = await sort.put(link, count, null);
    await db.run(`UPDATE ${sort.table} SET state = 'open', conversation_id = ?, message_id = ?, updated_at = ? WHERE id = ? AND state = 'sending'`, [
      out.conversation_id,
      out.message_id,
      iso(),
      id,
    ]);
    posting = null;
    await logDm({ ...log(), ok: true });
    // Rows batched while it was being posted: bring the count up to date.
    const latest = await countSince(now);
    if (latest !== count) await sort.put(link, (count = latest), out);
  } catch (err) {
    const code = dmErrorCode(link.surface, err);
    logCaught(sort.step, err, { install: link.install_id, call: "summary_dm" }, "warn");
    // A summary that never went out must not hold back the next one.
    if (posting) await db.run(`UPDATE ${sort.table} SET state = 'failed', error = ?, updated_at = ? WHERE id = ? AND state = 'sending'`, [code, iso(), posting]);
    await logDm({ ...log(), ok: false, error: code });
  }
}
