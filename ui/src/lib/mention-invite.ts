/**
 * PO-1625 + PO-1788: "Dana can't edit this document. Add Dana?" — the client half.
 *
 * A write that names someone who lacks the access it implies (an @mention in
 * a document, a comment or a channel post, or a task's new assignee) comes
 * back with `needs_access`, `node_id` and `nest_level`
 * (src/mentions/invite-offer.ts). `request()` in ./api turns that into one
 * window event; MentionInviteHost listens and asks, right after the save,
 * whether to add them to the document, to the nest, or not at all. Nothing is
 * granted by the naming: every choice is the ordinary share route.
 */

export type ShareChoice = "document" | "nest";

export interface NamedPerson {
  name: string;
  email: string;
  display_name: string;
  /** Already on the nest's roster (a reader, or no access to this document). */
  in_nest: boolean;
  /** Share paths open to the writer; empty means "Ask an owner". */
  can_add: ShareChoice[];
}

export interface MentionInviteOffer {
  nestId: string;
  /** The document (or channel) the write was on. */
  nodeId: string;
  /** The level "Add to the nest" shares at: write for a document, read for a channel. */
  nestLevel: "read" | "write";
  people: NamedPerson[];
}

export const MENTION_INVITE_EVENT = "mention:invite-offer";

/** After the popup shared a document with someone: the open document adds
 *  them to its people at once, not on the next reload (walk-through W-6). */
export const DOCUMENT_SHARED_EVENT = "mention:document-shared";
export interface DocumentShared {
  nestId: string;
  nodeId: string;
  email: string;
}

/** The offer a successful write's response carries, or null. */
export function mentionInviteFrom(path: string, method: string, body: unknown): MentionInviteOffer | null {
  if (method.toUpperCase() === "GET" || !body || typeof body !== "object") return null;
  const b = body as { needs_access?: unknown; node_id?: unknown; nest_level?: unknown };
  if (!Array.isArray(b.needs_access) || b.needs_access.length === 0) return null;
  if (typeof b.node_id !== "string" || !b.node_id) return null;
  const m = /^\/nests\/([^/?#]+)/.exec(path);
  if (!m) return null;
  let nestId = m[1];
  try {
    nestId = decodeURIComponent(nestId);
  } catch {
    // keep the raw segment
  }
  const people = (b.needs_access as unknown[])
    .filter((p): p is NamedPerson => !!p && typeof p === "object" && typeof (p as NamedPerson).email === "string" && !!(p as NamedPerson).email)
    .map((p) => ({
      ...p,
      in_nest: p.in_nest === true,
      can_add: (Array.isArray(p.can_add) ? p.can_add : []).filter((c): c is ShareChoice => c === "document" || c === "nest"),
    }));
  if (people.length === 0) return null;
  return { nestId, nodeId: b.node_id, nestLevel: b.nest_level === "read" ? "read" : "write", people };
}

/** The short name the prompt uses: the display name's first word, else the email. */
export function shortName(p: Pick<NamedPerson, "email" | "display_name">): string {
  const name = (p.display_name || "").trim();
  if (!name || name.includes("@")) return p.email;
  return name.split(/\s+/)[0];
}

/**
 * "Not now" for this person on this document, for the rest of the session:
 * the popup does not come back for them there. Kept in memory, so a reload
 * starts over.
 */
const notNow = new Set<string>();
const nodeKey = (nestId: string, nodeId: string) => `${nestId}\n${nodeId}`;
const notNowKey = (nestId: string, nodeId: string, email: string) => `${nodeKey(nestId, nodeId)}\n${email.toLowerCase()}`;
export function markNotNow(nestId: string, nodeId: string, email: string): void {
  notNow.add(notNowKey(nestId, nodeId, email));
}
export function isNotNow(nestId: string, nodeId: string, email: string): boolean {
  return notNow.has(notNowKey(nestId, nodeId, email));
}

/**
 * A surface that shows the offer in place claims its node while it is open
 * (the channel Members sheet, walk W-1): MentionInviteHost then leaves that
 * node's offers to it, so the card never opens behind a modal sheet.
 * Returns the release.
 */
// A count, not a set: two open surfaces on one node each hold their own claim.
const claimed = new Map<string, number>();
export function claimInviteOffers(nestId: string, nodeId: string): () => void {
  const k = nodeKey(nestId, nodeId);
  claimed.set(k, (claimed.get(k) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (claimed.get(k) ?? 1) - 1;
    if (n > 0) claimed.set(k, n);
    else claimed.delete(k);
  };
}
export function isClaimed(offer: Pick<MentionInviteOffer, "nestId" | "nodeId">): boolean {
  return claimed.has(nodeKey(offer.nestId, offer.nodeId));
}
