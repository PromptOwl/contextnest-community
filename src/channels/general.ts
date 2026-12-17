/**
 * #general (PO-1853 EX-1 to EX-5): every ordinary nest starts with one open
 * channel, and everyone added to the nest is in it.
 *
 * Misha, 2026-12-12: "nothing blank, channels should get a general, right? No
 * friction to use." Before this, a new nest had no channel, so Chat opened on
 * "No channels yet" (friction audit FR-1).
 *
 *   made     by createNest (nests/service.ts) for an ordinary nest; a chat,
 *            DM, personal or system nest passes `general: false` (EX-5).
 *            Existing nests get one through migration 122 (EX-4).
 *   joined   by everyone added to the nest: the owner when it is made, and
 *            each person who gains access later (settleGainedAccess,
 *            nests/lost-access.ts).
 *   left     a person who loses the nest loses the row with everything else
 *            (settleLostAccess, EX-3). Nothing here.
 *
 * Only with team chat on: with it off a channel node would show as a stray
 * document. `GENERAL_CHANNEL=false` turns it off (tests do, as for the
 * channel opener). Best effort: a nest never fails to be made over it.
 */
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { addedToNest, listNestPeople } from "../nests/people-service.js";
import { addPersonMember, isPrivateContainer } from "../chat/containers.js";
import { SYSTEM_NEST_SETTING } from "../nests/system-nest-guard.js";
import { insertOrIgnore, jsonTextValues } from "../db/sql.js";
import { readChannelDoc } from "./channel-node.js";
import { channelIdFor, createChannel } from "./channel-service.js";
import { nestChatEnabled } from "../chat/settings.js";
import { ConflictError } from "../shared/errors.js";

const GENERAL = "general";
const GENERAL_ID = channelIdFor(GENERAL);
const PURPOSE = "Everyone in this nest. Say hello, ask a question, share what you are working on.";

const on = () => config.TEAM_CHAT_ENABLED && config.GENERAL_CHANNEL;

/**
 * The nest's #general, made if it is missing, with every person added to the
 * nest in it. Safe to run again: an existing channel is kept, and nobody is
 * added twice. A private #general (made by hand) is left as it is. True when
 * this call made the channel. Best effort: an error is logged, not thrown.
 */
export async function ensureGeneral(nestId: string, opts: { fresh?: boolean } = {}): Promise<boolean> {
  if (!on()) return false;
  try {
    return await makeGeneral(nestId, opts);
  } catch (err) {
    logFailure(nestId, err);
    return false;
  }
}

const logFailure = (nestId: string, err: unknown) =>
  console.error("[general] could not make #general", nestId, err instanceof Error ? err.message : err);

/** ensureGeneral's work, throwing on error (migration 122 must know). */
async function makeGeneral(nestId: string, opts: { fresh?: boolean } = {}): Promise<boolean> {
  // A nest whose owner turned chat off gets it when chat is turned on (setNestChat).
  if (!(await nestChatEnabled(nestId))) return false;
  let made = false;
  if (!(await readChannelDoc(nestId, GENERAL_ID))) {
    const owner = (await getDb().get("SELECT u.id, u.email FROM nests n JOIN users u ON u.id = n.user_id WHERE n.id = ?", [nestId])) as
      | { id: string; email: string }
      | undefined;
    if (!owner) return false;
    // No opener: the nest agent's "nothing matches #general yet" is noise on day one (FR-11).
    try {
      await createChannel({ nestId, userId: owner.id, userEmail: owner.email, client: { agent: "general" } }, { name: GENERAL, purpose: PURPOSE }, { opener: false });
      made = true;
    } catch (err) {
      // Another boot or createNest made it between the check and here: it exists, carry on.
      if (!(err instanceof ConflictError)) throw err;
    }
    // A nest just made has one person, its owner, and createChannel put them in.
    if (made && opts.fresh) return true;
    if (!made && (await isPrivateContainer(nestId, GENERAL_ID))) return false;
  } else if (await isPrivateContainer(nestId, GENERAL_ID)) return false;
  const people = (await listNestPeople(nestId)).filter((p) => p.userId && addedToNest(p));
  await addMembers(nestId, people.map((p) => ({ userId: p.userId!, email: p.email })));
  return made;
}

/** These people, just added to the nest, join its public #general (if it has one). */
export async function joinGeneral(nestId: string, userIds: Iterable<string>): Promise<void> {
  if (!on()) return;
  const ids = [...new Set(userIds)].filter(Boolean);
  // Best effort: it runs after the access change committed, which must not fail over it.
  try {
    if (!ids.length || !(await readChannelDoc(nestId, GENERAL_ID)) || (await isPrivateContainer(nestId, GENERAL_ID))) return;
    // One bound JSON array, not one `?` per id: a big team share stays under the parameter cap.
    const db = getDb();
    const rows = (await db.all(`SELECT id AS "userId", email FROM users WHERE id IN (${jsonTextValues(db)})`, [JSON.stringify(ids)])) as Array<{ userId: string; email: string }>;
    await addMembers(nestId, rows);
  } catch (err) {
    logFailure(nestId, err);
  }
}

/** Put people in the public #general; addPersonMember adds nobody twice. */
async function addMembers(nestId: string, people: ReadonlyArray<{ userId: string; email: string }>): Promise<void> {
  // No "shared with you" email: being added to the nest already told them.
  for (const p of people) await addPersonMember(nestId, GENERAL_ID, p, p.email, { notify: false });
}

/** Migration 122 (EX-4): every ordinary nest made before #general existed. */
export const GENERAL_MIGRATION = "122_general_channels";

/**
 * Give every ordinary nest its #general, once per deployment (gated in
 * schema_migrations, like db/backfill.ts). Not a chat, DM, personal or system
 * nest (EX-5). Waits for team chat: with it off nothing is recorded, so the
 * first boot with it on does the work. Running it again adds nothing
 * (ensureGeneral is idempotent); a nest that fails leaves it unrecorded, to
 * run again on the next boot. Returns the number of nests that got one.
 */
export async function migrateGeneralChannels(): Promise<number> {
  if (!on()) return 0;
  const db = getDb();
  if (await db.get("SELECT id FROM schema_migrations WHERE id = ?", [GENERAL_MIGRATION])) return 0;
  const rows = (await db.all(
    `SELECT n.id FROM nests n
      WHERE NOT EXISTS (SELECT 1 FROM container_nests c WHERE c.nest_id = n.id)
        AND NOT EXISTS (SELECT 1 FROM surface_personal_nests p WHERE p.nest_id = n.id)
        AND NOT EXISTS (SELECT 1 FROM server_settings s WHERE s.key = ? AND s.value = n.id)`,
    [SYSTEM_NEST_SETTING],
  )) as Array<{ id: string }>;
  let made = 0;
  let allMade = true;
  for (const r of rows) {
    try {
      if (await makeGeneral(r.id)) made++;
    } catch (err) {
      allMade = false;
      logFailure(r.id, err);
    }
  }
  // Recorded only when every nest has its #general: otherwise the next boot
  // runs it again, which is safe (makeGeneral is idempotent).
  if (allMade) await db.run(insertOrIgnore(db, "INSERT INTO schema_migrations (id) VALUES (?)"), [GENERAL_MIGRATION]);
  return made;
}
