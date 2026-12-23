/**
 * Signed card/dialog metadata: what a Slack modal's private_metadata or a
 * Teams Action.Execute's data carries back, HMAC-signed with the window-guard
 * key and bound to the proposal, items, nest, folder, the opener and the
 * workspace, and to the install that opened it (`s`). Anything that doesn't
 * verify, has expired, or was opened for another install reads as null.
 */
import { createHmac, timingSafeEqual } from "crypto";
import type { CommitVerb } from "../core/identity-rules.js";
import { modalKey } from "./window-guard-key.js";

export interface Meta {
  k: "edit" | "reject" | "boot" | "review";
  p?: string;
  /** review: the approval DM the dialog is for, and which note it takes. */
  d?: string;
  rk?: "changes" | "reject";
  /** review: the version the dialog was opened for (B2). */
  rv?: number;
  i?: string[];
  n?: string;
  f?: string;
  b?: string;
  u: string;
  t: string | null;
  v?: CommitVerb;
  /** Security L3: the identity link the dialog was authorised under. */
  l?: string;
  /** The install the dialog was opened for (PO-1050 review, LOW 6). */
  s?: string;
  x: number;
}

export function signMeta(m: Meta): string | null {
  const key = modalKey();
  if (!key) return null;
  const body = Buffer.from(JSON.stringify(m)).toString("base64url");
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

/**
 * `installId`: the install the submission came in on. Metadata signed for
 * another install never reads. Everything the server signs carries `s`; one
 * with none (signed before this field) is still read, bound as before.
 */
export function readMeta(raw: unknown, installId?: string): Meta | null {
  const key = modalKey();
  if (!key || typeof raw !== "string") return null;
  const [body, mac] = raw.split(".");
  if (!body || !mac) return null;
  const want = Buffer.from(createHmac("sha256", key).update(body).digest("base64url"));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const m = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Meta;
    if (typeof m.x !== "number" || m.x < Date.now()) return null;
    if (installId !== undefined && m.s !== undefined && m.s !== installId) return null;
    return m;
  } catch {
    return null;
  }
}
