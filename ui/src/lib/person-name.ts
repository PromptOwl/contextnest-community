/** A person's display name from a roster, matched case-insensitively on
 *  email; the part before "@" when there's no match or no name set, so a
 *  full address is never shown (po-1882). */
export function displayNameFor(
  email: string,
  people: Array<{ email: string; name?: string | null }> = [],
): string {
  const lower = email.toLowerCase();
  // An agent's internal address means nothing to a reader: where the server sent no name, say what it is.
  return people.find((p) => p.email.toLowerCase() === lower)?.name || (lower.endsWith("@agents.invalid") ? "Agent" : email.split("@")[0] || email);
}

/** Who asked for a decision (PO-1640): the server's display name, else a
 *  roster match, else the part before "@". */
export function requesterName(
  w: { requested_by: string; requested_by_name?: string | null },
  people: Array<{ email: string; name?: string | null }> = [],
): string {
  return w.requested_by_name?.trim() || displayNameFor(w.requested_by, people);
}
