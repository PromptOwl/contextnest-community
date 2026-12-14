/**
 * Agents, personas and access keys act under RFC 2606 `.invalid` addresses:
 * never a person's inbox or chat. One test, shared by email delivery, the
 * message log and approval DMs, so they can't drift apart.
 */
export function isServiceAddress(email: string): boolean {
  return /\.invalid$/i.test(email.trim());
}
