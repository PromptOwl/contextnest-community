/**
 * The Hootie system nest (hootie/system-nest.ts) holds what Hootie is told on
 * this server, every person's own layer included: nobody deletes or archives
 * it, and nobody shares it (a collaborator, a team, a grant, or a wider
 * visibility would hand one person everyone's instructions; rollup 6 red
 * team, F7). One guard, called by each service that would do one of those.
 */
import { getDb } from "../db/client.js";
import { ValidationError } from "../shared/errors.js";

/** Where the Hootie system nest's id is kept. */
export const SYSTEM_NEST_SETTING = "HOOTIE_SYSTEM_NEST";

/** The stored system nest id, or null: the one read of the setting. */
export async function storedSystemNestId(): Promise<string | null> {
  const row = (await getDb().get("SELECT value FROM server_settings WHERE key = ?", [SYSTEM_NEST_SETTING])) as { value: string | null } | undefined;
  return row?.value || null;
}

export async function isSystemNest(nestId: string): Promise<boolean> {
  const id = await storedSystemNestId();
  return !!id && id === nestId;
}

export const SYSTEM_NEST_NOT_SHARED = "Hootie's system nest can't be shared: it holds every person's own instructions to Hootie.";

export async function assertNotSystemNest(nestId: string, what: "delete" | "share"): Promise<void> {
  if (!(await isSystemNest(nestId))) return;
  throw new ValidationError(
    what === "delete"
      ? "Hootie's system nest can't be deleted or archived: it holds what Hootie is told on this server."
      : SYSTEM_NEST_NOT_SHARED,
  );
}
