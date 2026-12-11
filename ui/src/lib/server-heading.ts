/**
 * The All nests page's heading (PO-1642): the community's name from Settings,
 * else the licence organization, else the generic "Your Community Server".
 * A blank value counts as unset.
 */
export const DEFAULT_SERVER_HEADING = "Your Community Server";

export function serverHeading(
  communityName: string | null | undefined,
  licenseOrg: string | null | undefined,
): string {
  return communityName?.trim() || licenseOrg?.trim() || DEFAULT_SERVER_HEADING;
}
