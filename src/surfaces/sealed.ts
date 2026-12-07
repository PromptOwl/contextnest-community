/**
 * Sealed personal nests (Misha, 2026-11-01, "Build sealed nests now").
 *
 * Every personal (DM) nest Surfaces creates is sealed: its owner keeps full
 * access, and server admins (license admin, superadmins) lose the admin they
 * hold on every other nest — no content read and no writes of any kind. They
 * keep: knowing it exists (owner, size, created date — no titles), deleting
 * it, and quota. Non-sealed nests are untouched.
 *
 * Dependency-light (only the DB client) because the core access resolver and
 * the stewardship service import it.
 *
 * Fails CLOSED (re-review N1): only a database without the Surfaces tables
 * means "not sealed". Any other error reads as sealed with an unknown owner,
 * which only ever narrows a server admin's access for that call.
 */
import { getDb } from "../db/client.js";
import { logCaught } from "./log.js";

export interface SealedNest {
  ownerId: string;
  ownerEmail: string;
  /** A private channel's own nest (PO-1555): sealed against everyone who is
   *  not a channel member. It has no single owner here (`ownerId` is
   *  unknown), so the server-admin bypasses that ask "sealed against this
   *  user?" stay off for everyone; who may read is the core resolver's
   *  answer (shared/access.ts). */
  chat?: true;
}

const UNKNOWN: SealedNest = { ownerId: "\u0000unknown", ownerEmail: "\u0000unknown" };

/** Tests only. */
export const sealedTestHooks: { fail?: boolean; failBound?: boolean } = {};

/**
 * Is this nest bound to a Surfaces conversation? Its outbound notifications
 * then carry no content (po-1431). Fails CLOSED: an error says bound.
 */
export async function boundNest(nestId: string): Promise<boolean> {
  try {
    if (sealedTestHooks.failBound) throw new Error("injected bound lookup failure");
    return !!(await getDb().get("SELECT 1 AS x FROM surface_bindings WHERE nest_id = ? AND status <> 'removed' LIMIT 1", [nestId]));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table:\s*surface_bindings\b|relation "surface_bindings" does not exist/i.test(msg)) return false;
    logCaught("guard", err, { nest: nestId, call: "bound_nest" }); // failing closed
    return true;
  }
}

export async function sealedNest(nestId: string): Promise<SealedNest | null> {
  const chat = await chatSealed(nestId);
  if (chat) return chat;
  try {
    if (sealedTestHooks.fail) throw new Error("injected sealed lookup failure");
    const r = (await getDb().get(
      `SELECT p.community_user_id AS owner_id, u.email AS owner_email FROM surface_personal_nests p
         LEFT JOIN users u ON u.id = p.community_user_id
        WHERE p.nest_id = ? AND p.sealed = 1 LIMIT 1`,
      [nestId],
    )) as { owner_id: string; owner_email: string | null } | undefined;
    if (!r) return null;
    return { ownerId: r.owner_id, ownerEmail: r.owner_email ?? UNKNOWN.ownerEmail };
  } catch (err) {
    if (missingSealedTable(err instanceof Error ? err.message : String(err))) return null;
    logCaught("guard", err, { nest: nestId, call: "sealed_nest" }); // failing closed
    return UNKNOWN;
  }
}

/** A channel's own nest (PO-1555) is sealed. Fails CLOSED like the rest: only
 *  a database without the table means "not a channel nest". */
async function chatSealed(nestId: string): Promise<SealedNest | null> {
  try {
    const r = await getDb().get("SELECT 1 AS x FROM container_nests WHERE nest_id = ? LIMIT 1", [nestId]);
    return r ? { ...UNKNOWN, chat: true } : null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table:\s*container_nests\b|relation "container_nests" does not exist/i.test(msg)) return null;
    logCaught("guard", err, { nest: nestId, call: "chat_sealed" }); // failing closed
    return UNKNOWN;
  }
}

/**
 * Re-review R3-L2: only a missing TABLE (a database without Surfaces) means
 * "not sealed". A missing COLUMN (an earlier 081) or any other error fails
 * closed.
 */
export function missingSealedTable(message: string): boolean {
  return /no such table:\s*surface_personal_nests\b|relation "surface_personal_nests" does not exist/i.test(message);
}

/** The guarded add for a database that ran an earlier 081 without `sealed`. */
export async function ensureSealedColumn(): Promise<void> {
  const db = getDb();
  if (db.dialect === "postgres") {
    await db.exec("ALTER TABLE surface_personal_nests ADD COLUMN IF NOT EXISTS sealed INTEGER NOT NULL DEFAULT 1");
    return;
  }
  const cols = (await db.all("PRAGMA table_info(surface_personal_nests)", [])) as Array<{ name: string }>;
  if (cols.length && !cols.some((c) => c.name === "sealed")) {
    await db.exec("ALTER TABLE surface_personal_nests ADD COLUMN sealed INTEGER NOT NULL DEFAULT 1");
  }
}

/** Does this user own a sealed personal nest? (Fails closed: an error says yes.) */
export async function ownsSealedNest(userId: string): Promise<boolean> {
  try {
    return !!(await getDb().get("SELECT 1 AS x FROM surface_personal_nests WHERE community_user_id = ? AND sealed = 1 LIMIT 1", [userId]));
  } catch (err) {
    if (missingSealedTable(err instanceof Error ? err.message : String(err))) return false;
    logCaught("guard", err, { user: userId, call: "owns_sealed_nest" }); // failing closed
    return true;
  }
}

/** The nest id a notification link (`?nest=<id>`) points at, if any. */
export function nestIdFromLink(link: string | null | undefined): string | null {
  if (!link) return null;
  const m = /[?&]nest=([A-Za-z0-9-]+)/.exec(link);
  return m ? m[1] : null;
}

/** Is this nest sealed against this (non-owner) user? */
export async function sealedAgainstUser(nestId: string, userId: string): Promise<boolean> {
  const s = await sealedNest(nestId);
  return !!s && s.ownerId !== userId;
}

export async function sealedAgainstEmail(nestId: string, email: string): Promise<boolean> {
  const s = await sealedNest(nestId);
  return !!s && s.ownerEmail.toLowerCase() !== email.toLowerCase();
}

/** Counts-only audit of a refused content access by a server admin. Never throws. */
export async function auditSealedRefusal(nestId: string, userId: string): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    await getDb().run(
      `INSERT INTO surface_sealed_access_log (nest_id, user_id, day, refused, created_at) VALUES (?, ?, ?, 1, ?)
       ON CONFLICT (nest_id, user_id, day) DO UPDATE SET refused = surface_sealed_access_log.refused + 1`,
      [nestId, userId, day, new Date().toISOString()],
    );
  } catch (err) {
    logCaught("guard", err, { nest: nestId, call: "sealed_refusal_audit" }, "warn"); // the audit never breaks the refusal
  }
}

/** Does this server hold any sealed nest? (Fails closed: an error says yes.) */
export async function anySealedNest(): Promise<boolean> {
  try {
    return !!(await getDb().get("SELECT 1 AS x FROM surface_personal_nests WHERE sealed = 1 LIMIT 1", []));
  } catch (err) {
    if (missingSealedTable(err instanceof Error ? err.message : String(err))) return false;
    logCaught("guard", err, { call: "any_sealed_nest" }); // failing closed
    return true;
  }
}
