import { AppError } from "./errors.js";
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import type { ModelCredential } from "./model-credential.js";

export class TeamAccessUnavailable extends AppError {
  constructor() {
    super(503, "Team model access unavailable. Try again shortly.");
  }
}

// Resolve once per run. Never put a member's key in server settings or a
// shared licence cache. Background agents supply their verified creator.
export async function teamCredential(actor: { userId: string } | { email: string }): Promise<ModelCredential | null> {
  const secret = config.OFFICIAL_COMMUNITY_SSO_SECRET;
  if (!config.SHARED_DEPLOYMENT || !secret) return null;
  const email = "email" in actor ? actor.email : (await getDb().get<{ email: string }>(
    "SELECT email FROM users WHERE id = ? AND COALESCE(is_service, 0) = 0", [actor.userId],
  ))?.email;
  if (!email) return null;
  try {
    return await lookupTeamCredential(email, secret);
  } catch {
    // Only a confirmed null may use the existing billing route.
    throw new TeamAccessUnavailable();
  }
}

async function lookupTeamCredential(email: string, secret: string): Promise<ModelCredential | null> {
  const res = await fetch(config.PROMPTOWL_API_URL.replace(/\/$/, "") + "/api/community/hosted-gateway", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) throw new Error("Team model access unavailable");
  const { gateway } = await res.json() as { gateway: Pick<ModelCredential, "apiKey" | "baseUrl" | "defaultModel"> | null };
  if (gateway === null) return null;
  if (typeof gateway?.apiKey !== "string" || !gateway.apiKey || typeof gateway.baseUrl !== "string" || !gateway.baseUrl) throw new Error("Invalid Team model access");
  return { ...gateway, source: "promptowl", hostedTeam: true };
}
