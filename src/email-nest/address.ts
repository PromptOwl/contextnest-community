/**
 * The unsubscribe token in nest emails (PRD §5.3.3). Stateless and never
 * revoked: the token names the nest and the person by the first 8 bytes of
 * each id, signed with EMAIL_UNSUB_SECRET (or a key derived from the server's
 * master key when that is unset). A forwarded copy's link still opts out the
 * original recipient only, who can turn emails back on from the Connect panel.
 *
 *   utoken = base32(nest[0:8] ∥ user[0:8]) ∥ base32(HMAC(secret, "unsub|nest|user")[0:10])
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { derivedKey } from "../shared/secret-box.js";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export function base32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string): Buffer | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The first 8 bytes of a UUID id. */
const head = (id: string) => Buffer.from(id.replace(/-/g, "").slice(0, 16), "hex");
/** 8 bytes back to the UUID's string prefix ("xxxxxxxx-xxxx-xxxx"). */
const prefixOf = (b: Buffer) => {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}`;
};

const PREFIX_LEN = 26; // base32 of 16 bytes
const MAC_LEN = 16; // base32 of 10 bytes

async function secret(): Promise<Buffer | string> {
  return config.EMAIL_UNSUB_SECRET || (await derivedKey("email-unsubscribe"));
}

async function mac(nestId: string, userId: string): Promise<string> {
  const h = createHmac("sha256", await secret()).update(`unsub|${nestId}|${userId}`).digest();
  return base32(h.subarray(0, 10));
}

/** The token for (nest, person), or null when either id is not a UUID. */
export async function unsubscribeToken(nestId: string, userId: string): Promise<string | null> {
  if (!UUID.test(nestId) || !UUID.test(userId)) return null;
  return base32(Buffer.concat([head(nestId), head(userId)])) + (await mac(nestId, userId));
}

/** The token's id prefixes, before any lookup; null when it can't be one of ours. */
export function parseUnsubscribeToken(token: string): { nestPrefix: string; userPrefix: string; mac: string } | null {
  if (!/^[a-z2-7]+$/.test(token) || token.length !== PREFIX_LEN + MAC_LEN) return null;
  const ids = unbase32(token.slice(0, PREFIX_LEN));
  if (!ids || ids.length < 16) return null;
  return { nestPrefix: prefixOf(ids.subarray(0, 8)), userPrefix: prefixOf(ids.subarray(8, 16)), mac: token.slice(PREFIX_LEN) };
}

/** Whether `macPart` signs (nest, person), in constant time. */
export async function verifyUnsubscribeMac(nestId: string, userId: string, macPart: string): Promise<boolean> {
  const want = Buffer.from(await mac(nestId, userId));
  const got = Buffer.from(macPart);
  return want.length === got.length && timingSafeEqual(want, got);
}

// ─── Account-level unsubscribe (prd-s4 §3.8) ──────────────────────────────
//
// Digests and "needs you" emails carry an account token: one click turns all
// of a person's gated email off. It also names one nest (the email's main
// nest), so the page can offer "Only stop emails about <Nest>" as well.
//
//   atoken = "a" ∥ base32(nest[0:8] ∥ user[0:8]) ∥ base32(HMAC(secret, "unsub|acct|nest|user")[0:10])

const ACCOUNT_PREFIX = "a";

async function accountMac(nestId: string, userId: string): Promise<string> {
  const h = createHmac("sha256", await secret()).update(`unsub|acct|${nestId}|${userId}`).digest();
  return base32(h.subarray(0, 10));
}

/** The account token for a person, naming `nestId` as the email's main nest; null when either id is not a UUID. */
export async function accountUnsubscribeToken(nestId: string, userId: string): Promise<string | null> {
  if (!UUID.test(nestId) || !UUID.test(userId)) return null;
  return ACCOUNT_PREFIX + base32(Buffer.concat([head(nestId), head(userId)])) + (await accountMac(nestId, userId));
}

/** Either kind of unsubscribe token, parsed before any lookup. */
export function parseAnyUnsubscribeToken(token: string): { account: boolean; nestPrefix: string; userPrefix: string; mac: string } | null {
  const account = token.length === 1 + PREFIX_LEN + MAC_LEN && token.startsWith(ACCOUNT_PREFIX);
  const p = parseUnsubscribeToken(account ? token.slice(1) : token);
  return p ? { account, ...p } : null;
}

export async function verifyAnyUnsubscribeMac(account: boolean, nestId: string, userId: string, macPart: string): Promise<boolean> {
  if (!account) return verifyUnsubscribeMac(nestId, userId, macPart);
  const want = Buffer.from(await accountMac(nestId, userId));
  const got = Buffer.from(macPart);
  return want.length === got.length && timingSafeEqual(want, got);
}

// ─── Reply addresses (PRD §5.3.2) ─────────────────────────────────────────
//
//   n ∥ base32(row id: 8 random bytes) ∥ base32(HMAC-SHA256(EMAIL_REPLY_SECRET, "reply|rowId|nestId|userId")[0:10])
//
// 30 lowercase characters. The row id is stored as its base32 (13 chars).

const REPLY_ID_LEN = 13;

export function newReplyRowId(): string {
  return base32(randomBytes(8));
}

function replyMac(rowId: string, nestId: string, userId: string): string {
  return base32(createHmac("sha256", config.EMAIL_REPLY_SECRET).update(`reply|${rowId}|${nestId}|${userId}`).digest().subarray(0, 10));
}

/** The local part of a reply address for an address row. */
export function replyToken(rowId: string, nestId: string, userId: string): string {
  return `n${rowId}${replyMac(rowId, nestId, userId)}`;
}

/** The row id a local part names, before any lookup; null when it can't be one of ours. */
export function parseReplyToken(local: string): { rowId: string; mac: string } | null {
  const t = local.toLowerCase();
  if (!/^n[a-z2-7]{29}$/.test(t)) return null;
  return { rowId: t.slice(1, 1 + REPLY_ID_LEN), mac: t.slice(1 + REPLY_ID_LEN) };
}

/** Whether `macPart` signs (row, nest, person), in constant time. */
export function verifyReplyMac(rowId: string, nestId: string, userId: string, macPart: string): boolean {
  const want = Buffer.from(replyMac(rowId, nestId, userId));
  const got = Buffer.from(macPart);
  return want.length === got.length && timingSafeEqual(want, got);
}
