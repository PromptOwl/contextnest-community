/**
 * PO-1625: "Sal isn't in this nest. Invite Sal?" — the client half.
 *
 * A write that @mentions someone who cannot open the nest (a channel post, a
 * document comment, a document save, a message edit) comes back with
 * `not_in_nest` and `invite_action` (src/mentions/invite-offer.ts). `request()`
 * in ./api turns that into one window event; MentionInviteHost listens and
 * asks, right after the post, whether to invite them. Nothing is granted by
 * the mention: Invite is the ordinary share (POST /collaborators, with its
 * billing confirm), and "Ask an owner" files an access request.
 */

export interface OffNestPerson {
  name: string;
  email: string;
  display_name: string;
}

export type InviteAction = "share" | "ask";

export interface MentionInviteOffer {
  nestId: string;
  people: OffNestPerson[];
  action: InviteAction;
}

export const MENTION_INVITE_EVENT = "mention:invite-offer";

/** The offer a successful write's response carries, or null. */
export function mentionInviteFrom(path: string, method: string, body: unknown): MentionInviteOffer | null {
  if (method.toUpperCase() === "GET" || !body || typeof body !== "object") return null;
  const b = body as { not_in_nest?: unknown; invite_action?: unknown };
  if (!Array.isArray(b.not_in_nest) || b.not_in_nest.length === 0) return null;
  if (b.invite_action !== "share" && b.invite_action !== "ask") return null;
  const m = /^\/nests\/([^/?#]+)/.exec(path);
  if (!m) return null;
  let nestId = m[1];
  try {
    nestId = decodeURIComponent(nestId);
  } catch {
    // keep the raw segment
  }
  const people = (b.not_in_nest as unknown[]).filter(
    (p): p is OffNestPerson =>
      !!p && typeof p === "object" && typeof (p as OffNestPerson).email === "string" && !!(p as OffNestPerson).email,
  );
  if (people.length === 0) return null;
  return { nestId, people, action: b.invite_action };
}

/** The short name the prompt uses: the display name's first word, else the email. */
export function shortName(p: OffNestPerson): string {
  const name = (p.display_name || "").trim();
  if (!name || name.includes("@")) return p.email;
  return name.split(/\s+/)[0];
}

export function promptLine(p: OffNestPerson): string {
  const n = shortName(p);
  return `${n} isn't in this nest. Invite ${n}?`;
}

export function actionLabel(p: OffNestPerson, action: InviteAction): string {
  const n = shortName(p);
  return action === "share" ? `Invite ${n}` : `Ask an owner to invite ${n}`;
}
