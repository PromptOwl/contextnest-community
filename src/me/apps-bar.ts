/**
 * The person's app bar: the hosted apps they pinned, in their order, the same
 * on every device (ticket "Per-person app bar", build 1).
 *
 * Only an ordered list of app ids is kept. The server does not know the apps
 * (they are a registry in the hosted apps), so an id it has never heard of is
 * kept as given; the apps skip what they don't run.
 *
 * Kept on the person's `user_onboarding` row, the per-person settings row that
 * already holds Home's Hootie state (migration 119) and the recipe pick
 * (126): column `apps_bar` (migration 132), JSON text. NULL means the person
 * never set a bar, so the apps show their defaults; `[]` is an empty bar.
 *
 * REST (GET/PUT /me/apps-bar) and MCP (context_my_apps, context_my_apps_set)
 * both read and write here, so they accept and refuse the same lists.
 */
import { z } from "zod";
import { getDb } from "../db/client.js";
import { ValidationError } from "../shared/errors.js";

export const APPS_BAR_MAX = 50;
export const APP_ID_MAX = 64;
const APP_ID = /^[a-z0-9][a-z0-9_-]*$/;

export const AppIdSchema = z
  .string()
  .min(1)
  .max(APP_ID_MAX)
  .regex(APP_ID)
  .describe(`An app id: lowercase letters, digits, - and _, at most ${APP_ID_MAX} characters, e.g. "tracker".`);

export const AppsBarSetInput = z.object({
  apps: z
    .array(AppIdSchema)
    .max(APPS_BAR_MAX)
    .nullable()
    .describe(
      `Your whole bar, in order, left to right (at most ${APPS_BAR_MAX} ids, no repeats). An empty list empties the bar; null resets it to the apps' defaults.`,
    ),
});

export const AppsBarReadInput = z.object({});

export interface AppsBar {
  /** The ids in order; null when the person never set a bar (show the defaults). */
  apps: string[] | null;
}

/** Check a body's `apps`; throws ValidationError naming what is wrong. */
export function parseAppsBar(body: unknown): string[] | null {
  if (!body || typeof body !== "object" || !("apps" in body))
    throw new ValidationError('Send { "apps": [...] }: the app ids in order, or null for the defaults.');
  const raw = (body as { apps: unknown }).apps;
  if (raw === null) return null;
  if (!Array.isArray(raw)) throw new ValidationError("apps must be a list of app ids, or null.");
  if (raw.length > APPS_BAR_MAX) throw new ValidationError(`A bar holds at most ${APPS_BAR_MAX} apps.`);
  const seen = new Set<string>();
  for (const id of raw) {
    // Checked before the id is ever turned into text: an object can carry a
    // toString that throws ({"toString": 1}), which would be a 500.
    if (typeof id !== "string") throw new ValidationError("Each app id must be a string, e.g. \"tracker\".");
    if (!AppIdSchema.safeParse(id).success)
      throw new ValidationError(
        `"${id.slice(0, 80)}" is not an app id: use lowercase letters, digits, - and _, at most ${APP_ID_MAX} characters.`,
      );
    if (seen.has(id)) throw new ValidationError(`"${id}" is in the list twice.`);
    seen.add(id);
  }
  return raw as string[];
}

export async function getAppsBar(userId: string): Promise<AppsBar> {
  const row = (await getDb().get("SELECT apps_bar FROM user_onboarding WHERE user_id = ?", [userId])) as
    | { apps_bar: string | null }
    | undefined;
  if (!row?.apps_bar) return { apps: null };
  try {
    const apps = JSON.parse(row.apps_bar);
    return { apps: Array.isArray(apps) ? apps.filter((a): a is string => typeof a === "string") : null };
  } catch {
    return { apps: null };
  }
}

/** Replace the person's bar (null: back to the defaults). Validate with parseAppsBar first. */
export async function setAppsBar(userId: string, apps: string[] | null): Promise<AppsBar> {
  const now = new Date().toISOString();
  // One transaction: the same insert-if-absent as onboarding and Home (the row
  // may not exist yet), then the bar and the row's updated_at.
  await getDb().transaction(async (tx) => {
    await tx.run(
      "INSERT INTO user_onboarding (user_id, nest_id, dismissed_at, reopened, created_at, updated_at) VALUES (?, NULL, NULL, 0, ?, ?) ON CONFLICT (user_id) DO NOTHING",
      [userId, now, now],
    );
    await tx.run("UPDATE user_onboarding SET apps_bar = ?, updated_at = ? WHERE user_id = ?", [apps === null ? null : JSON.stringify(apps), now, userId]);
  });
  return { apps };
}
