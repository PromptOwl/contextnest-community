/**
 * A signed-in person only (AC-H1-07): a cookie session is the one credential
 * that sets apiKeyId to null; a key sets its id, and an OAuth grant or MCP
 * ticket arrives on an Authorization header with neither. True: refuse.
 */
export function notASession(apiKeyId: string | null | undefined, authorization: string | undefined): boolean {
  return !!apiKeyId || (apiKeyId === undefined && !!authorization);
}
