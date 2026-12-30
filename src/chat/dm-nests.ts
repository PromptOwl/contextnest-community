/**
 * A one-on-one keeps a shared nest only when both people say yes (PO-1556).
 *
 * The rules, in the order a person meets them:
 *
 * - Off by default. One of the two asks (EX-1): nothing is made and nothing
 *   is read until the other answers.
 * - Yes (EX-2): a new nest, owned by the one who asked, that only the two of
 *   them read. It starts empty: nothing said before the yes is copied, and a
 *   thread that started before it cannot be promoted into it (EX-8).
 * - No (EX-3): the asker is told, and cannot ask again for 30 days
 *   [PROPOSED]. The one who said no may ask at any time.
 * - Either stops it (EX-4): from then the nest is read-only for both. Both
 *   keep reading what was saved, as both are told before they agree. Asking
 *   again and a new yes make it writable again.
 * - Someone leaves the company (EX-7, PROPOSED): removed from the parent
 *   nest, they lose the nest at once. The other keeps read access, and
 *   nothing new is saved.
 * - Deleting a saved note tells the other person (EX-9).
 * - Only the two of them, signed in, ask, answer or stop. Never an API key,
 *   an agent or an MCP client (EX-6): the routes take a browser session only.
 * - The parent nest's owner, its admins, a server admin and every other key
 *   find nothing (EX-5): it is a container nest of kind 'dm', so the resolver
 *   in shared/access.ts gives `none` to anyone but the two, and the server
 *   admin's list (`GET /admin/chat-nests`) leaves dm nests out.
 *
 * Reused: the conversation's member grants, container_nests and its sync
 * (chat-nests.ts), createNest, the inbox. Added: one consent row per dm.
 */
import { getDb } from "../db/client.js";
import { assertCanGrant, billingConfirmed } from "../auth/seats.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../shared/errors.js";
import { insertNotification } from "../notify/inbox.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import { getReadableConversation } from "./conversations.js";
import { chatNestForContainer, syncChatNest, type ChatNestLink } from "./chat-nests.js";

export const DM_NEST_COOLDOWN_DAYS = 30;

/** Tests only: runs between reading the consent row and writing the answer (review R3). */
export const dmNestTestHooks: { beforeAnswerWrite?: () => Promise<void> } = {};

const ALREADY_ANSWERED = "This was already answered: open the conversation again to see where it stands.";

/** What both people are told before they agree (EX-4, EX-9). */
export const DM_NEST_RULE =
  "A shared nest keeps what the two of you save from this conversation. Only you two can read it. " +
  "Nothing said before you both agree is read or saved. Either of you can stop it at any time: then nothing new is saved, " +
  "and you both keep reading what was saved. If one of you deletes a saved note, the other is told.";

export interface DmNestState {
  conversation: string;
  /** none: never asked; asked: waiting for an answer; on: both agreed; declined; stopped. */
  status: "none" | "asked" | "on" | "declined" | "stopped";
  asked_by: string | null;
  asked_at: string | null;
  /** The two people, once both agreed (the header line). */
  agreed_by: string[];
  agreed_at: string | null;
  stopped_by: string | null;
  /** When the asker may ask again after a no. */
  can_ask_after: string | null;
  /** The caller is the one who must answer. */
  waiting_on_you: boolean;
  nest: { id: string; name: string } | null;
  rule: string;
}

interface ConsentRow {
  status: "asked" | "on" | "declined" | "stopped";
  asked_by: string;
  asked_at: string;
  answered_by: string | null;
  answered_at: string | null;
  agreed_at: string | null;
  stopped_by: string | null;
  stopped_at: string | null;
  declined_until: string | null;
}

interface Caller {
  nestId: string;
  userId: string;
  userEmail: string;
  /** True only for a signed-in browser session (no API key). */
  session?: boolean;
}

async function pair(caller: Caller, raw: unknown) {
  const { node, view } = await getReadableConversation(caller, raw);
  const people = view.members.filter((m) => m.kind === "person") as Array<{ kind: "person"; email: string; name: string }>;
  if (view.kind !== "dm" || people.length !== 2 || view.members.length !== 2) {
    throw new ConflictError("Only a direct message between two people can keep a shared nest.");
  }
  const me = caller.userEmail.toLowerCase();
  const other = people.find((p) => p.email.toLowerCase() !== me)!;
  const mine = people.find((p) => p.email.toLowerCase() === me)!;
  return { id: node.id, me: mine, other };
}

async function consentOf(nestId: string, containerId: string): Promise<ConsentRow | null> {
  return ((await getDb().get("SELECT * FROM container_nest_consents WHERE parent_nest_id = ? AND container_id = ?", [nestId, containerId])) as
    | ConsentRow
    | undefined) ?? null;
}

/** Under a public parent the shared nest takes seats itself; under a private or org one both people hold them already (PO-1868). */
async function nestTakesSeats(parentNestId: string): Promise<boolean> {
  return !!(await getDb().get("SELECT 1 AS x FROM nests WHERE id = ? AND visibility = 'public'", [parentNestId]));
}

async function userIdOf(email: string): Promise<string | null> {
  const u = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = ?", [email.toLowerCase()])) as { id: string } | undefined;
  return u?.id ?? null;
}

async function nestRef(link: ChatNestLink | null): Promise<{ id: string; name: string } | null> {
  if (!link) return null;
  const n = (await getDb().get("SELECT id, name FROM nests WHERE id = ?", [link.nest_id])) as { id: string; name: string } | undefined;
  return n ?? null;
}

function requireSession(caller: Caller): void {
  if (!caller.session) {
    throw new ForbiddenError("Only a signed-in person can ask for, answer or stop a shared nest, in the app. An API key or an agent cannot.");
  }
}

async function view(caller: Caller, id: string, me: string, members: string[]): Promise<DmNestState> {
  const row = await consentOf(caller.nestId, id);
  const link = await chatNestForContainer(caller.nestId, id);
  // agreed_at outlives a stop: a new ask is not an agreement yet.
  const agreed = row?.status === "on" || row?.status === "stopped";
  return {
    conversation: id,
    status: row?.status ?? "none",
    asked_by: row?.asked_by ?? null,
    asked_at: row?.asked_at ?? null,
    agreed_by: agreed ? members : [],
    agreed_at: agreed ? row!.agreed_at : null,
    stopped_by: row?.status === "stopped" ? row.stopped_by : null,
    can_ask_after: row?.status === "declined" && row.asked_by === me ? row.declined_until : null,
    waiting_on_you: row?.status === "asked" && row.asked_by !== me,
    nest: row?.agreed_at ? await nestRef(link) : null,
    rule: DM_NEST_RULE,
  };
}

export async function dmNestState(caller: Caller, raw: unknown): Promise<DmNestState> {
  const p = await pair(caller, raw);
  return view(caller, p.id, p.me.email.toLowerCase(), [p.me.email.toLowerCase(), p.other.email.toLowerCase()].sort());
}

export async function askDmNest(caller: Caller, raw: unknown): Promise<DmNestState> {
  requireSession(caller);
  const p = await pair(caller, raw);
  const me = p.me.email.toLowerCase();
  const row = await consentOf(caller.nestId, p.id);
  const now = new Date();
  if (row?.status === "on") throw new ConflictError("The shared nest is already on.");
  if (row?.status === "asked") {
    throw new ConflictError(row.asked_by === me ? "You already asked. Waiting for an answer." : "You were asked already: answer yes or no.");
  }
  if (row?.status === "declined" && row.asked_by === me && row.declined_until && new Date(row.declined_until) > now) {
    throw new ConflictError(`${p.other.name} said no. You can ask again after ${row.declined_until.slice(0, 10)}.`);
  }
  // The shared nest is made in the asker's name at the yes. Someone who
  // cannot make nests is told now, not the other person at the yes (review R4).
  if (!(await chatNestForContainer(caller.nestId, p.id))) {
    const { assertCanCreateNest } = await import("../nests/service.js");
    try {
      await assertCanCreateNest(caller.userId);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new ForbiddenError(`A shared nest is a new nest of yours, and you cannot make one: ${why} Nothing was asked.`);
    }
  }
  // The asker confirms the other person's new seat; the yes only checks the plan again.
  if (await nestTakesSeats(caller.nestId)) {
    await assertCanGrant([{ userId: await userIdOf(p.other.email), email: p.other.email, next: "user" }]);
  }
  const at = now.toISOString();
  // Two asks that race: only the first opens it; the second is told (review R7).
  const res = await getDb().run(
    `INSERT INTO container_nest_consents (parent_nest_id, container_id, status, asked_by, asked_at)
     VALUES (?, ?, 'asked', ?, ?)
     ON CONFLICT (parent_nest_id, container_id) DO UPDATE SET status = 'asked', asked_by = excluded.asked_by, asked_at = excluded.asked_at,
       answered_by = NULL, answered_at = NULL, declined_until = NULL
     WHERE container_nest_consents.status IN ('declined', 'stopped')`,
    [caller.nestId, p.id, me, at],
  );
  if (!res.changes) throw new ConflictError("This was just asked or answered: open the conversation again to see where it stands.");
  await insertNotification({
    nestId: caller.nestId,
    userEmail: p.other.email,
    kind: "dm_nest",
    subjectId: p.id,
    message: `${p.me.name} asked to keep a shared nest for your conversation. Nothing is saved unless you say yes. ${DM_NEST_RULE}`,
  }).catch(() => {});
  return dmNestState(caller, raw);
}

export async function answerDmNest(caller: Caller, raw: unknown, yes: unknown): Promise<DmNestState> {
  requireSession(caller);
  if (typeof yes !== "boolean") throw new ConflictError("Answer with yes: true or yes: false.");
  const p = await pair(caller, raw);
  const me = p.me.email.toLowerCase();
  const row = await consentOf(caller.nestId, p.id);
  if (row && row.status !== "asked" && row.answered_at) throw new ConflictError(ALREADY_ANSWERED);
  if (!row || row.status !== "asked") throw new ConflictError("Nobody has asked for a shared nest here.");
  if (row.asked_by === me) throw new ForbiddenError("The other person answers. You asked.");
  const at = new Date().toISOString();
  if (!yes) {
    const until = new Date(Date.now() + DM_NEST_COOLDOWN_DAYS * 86_400_000).toISOString();
    await dmNestTestHooks.beforeAnswerWrite?.();
    // Only the answer that finds the ask still open counts (review R3).
    const res = await getDb().run(
      `UPDATE container_nest_consents SET status = 'declined', answered_by = ?, answered_at = ?, declined_until = ?
        WHERE parent_nest_id = ? AND container_id = ? AND status = 'asked' AND asked_at = ?`,
      [me, at, until, caller.nestId, p.id, row.asked_at],
    );
    if (!res.changes) throw new ConflictError(ALREADY_ANSWERED);
    await insertNotification({
      nestId: caller.nestId,
      userEmail: row.asked_by,
      kind: "dm_nest",
      subjectId: p.id,
      message: `${p.me.name} said no to a shared nest. You can ask again after ${until.slice(0, 10)}.`,
    }).catch(() => {});
    return dmNestState(caller, raw);
  }
  // The plan may have filled since the ask: refuse before anything is made or answered.
  if (await nestTakesSeats(caller.nestId)) {
    const both = [caller.userId, await userIdOf(p.other.email)];
    await billingConfirmed.run(true, () => assertCanGrant(both.map((userId) => ({ userId, next: "user" }))));
  }
  let link = await chatNestForContainer(caller.nestId, p.id);
  let madeHere: string | null = null;
  if (!link) {
    const asker = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = ?", [row.asked_by])) as { id: string } | undefined;
    if (!asker) throw new NotFoundError("Conversation not found");
    const { createNest, uniqueNestName, deleteNest } = await import("../nests/service.js");
    const askerName = row.asked_by === me ? p.me.name : p.other.name;
    const answererName = row.asked_by === me ? p.other.name : p.me.name;
    const name = await uniqueNestName(asker.id, `${askerName} and ${answererName}`);
    const nest = await createNest(asker.id, name, `The shared nest of a one-on-one between ${askerName} and ${answererName}. Only they can read it.`, { general: false });
    try {
      await getDb().run(
        `INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at, sync_pending)
         VALUES (?, ?, ?, 'dm', ?, ?, 0)`,
        [nest.id, caller.nestId, p.id, asker.id, at],
      );
    } catch (err) {
      await deleteNest(nest.id).catch(() => {});
      throw err;
    }
    madeHere = nest.id;
    link = await chatNestForContainer(caller.nestId, p.id);
  }
  // Only the answer that finds the ask still open counts (review R3). A yes
  // that loses, or fails, leaves no nest behind.
  const dropMade = async () => {
    if (!madeHere) return;
    const { deleteNest } = await import("../nests/service.js");
    await deleteNest(madeHere).catch(() => {});
  };
  let res: { changes?: number };
  try {
    await dmNestTestHooks.beforeAnswerWrite?.();
    res = await getDb().run(
      `UPDATE container_nest_consents SET status = 'on', answered_by = ?, answered_at = ?, agreed_at = ?, stopped_by = NULL, stopped_at = NULL
        WHERE parent_nest_id = ? AND container_id = ? AND status = 'asked' AND asked_at = ?`,
      [me, at, at, caller.nestId, p.id, row.asked_at],
    );
  } catch (err) {
    await dropMade();
    throw err;
  }
  if (!res.changes) {
    await dropMade();
    throw new ConflictError(ALREADY_ANSWERED);
  }
  if (link) await syncChatNest(link);
  await insertNotification({
    nestId: caller.nestId,
    userEmail: row.asked_by,
    kind: "dm_nest",
    subjectId: p.id,
    message: `${p.me.name} said yes. Your conversation now keeps a shared nest that only the two of you can read.`,
  }).catch(() => {});
  return dmNestState(caller, raw);
}

export async function stopDmNest(caller: Caller, raw: unknown): Promise<DmNestState> {
  requireSession(caller);
  const p = await pair(caller, raw);
  const me = p.me.email.toLowerCase();
  const row = await consentOf(caller.nestId, p.id);
  const NOT_ON = "The shared nest is not on.";
  if (!row || row.status !== "on") throw new ConflictError(NOT_ON);
  // Two stops that race: one wins, the other is told and sends no second note.
  const res = await getDb().run(
    `UPDATE container_nest_consents SET status = 'stopped', stopped_by = ?, stopped_at = ?
      WHERE parent_nest_id = ? AND container_id = ? AND status = 'on'`,
    [me, new Date().toISOString(), caller.nestId, p.id],
  );
  if (!res.changes) throw new ConflictError(NOT_ON);
  await insertNotification({
    nestId: caller.nestId,
    userEmail: p.other.email,
    kind: "dm_nest",
    subjectId: p.id,
    message: `${p.me.name} stopped your shared nest. Nothing new is saved; you both still read what was saved.`,
  }).catch(() => {});
  return dmNestState(caller, raw);
}

/**
 * Saving a thread of a dm into its nest (promote, the agent's proposals):
 * only while both agree, and only a thread that started after the yes (EX-8).
 */
export async function assertDmThreadSavable(link: ChatNestLink, threadId: string): Promise<void> {
  if (link.kind !== "dm") return;
  const row = await consentOf(link.parent_nest_id, link.container_id);
  if (!row || row.status !== "on" || !row.agreed_at) {
    throw new ConflictError("The shared nest is not on, so nothing from this conversation is saved.");
  }
  const first = (await getDb().get("SELECT MIN(created_at) AS at FROM annotation_comments WHERE thread_id = ?", [threadId])) as
    | { at: string | null }
    | undefined;
  // annotation_comments.created_at is the database's UTC clock without a zone
  // ("2026-12-04 14:52:05.123"); agreed_at is ISO. Compare instants, not strings.
  const instant = (t: string) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(" ", "T")}Z`);
  const agreed = instant(row.agreed_at);
  const started = first?.at ? instant(first.at) : null;
  // A time that does not parse proves nothing: refuse (fail closed).
  if (Number.isNaN(agreed) || (started !== null && Number.isNaN(started))) {
    throw new ConflictError("We cannot tell when this thread started, so it is not saved. Only what is said after the yes can be.");
  }
  if (started !== null && started < agreed) {
    throw new ConflictError("This thread started before you both agreed, so it is not saved. Only what is said after the yes can be.");
  }
}

/** The dm link of a nest, or null for every other nest (one primary-key read). */
export async function dmNestLink(nestId: string): Promise<ChatNestLink | null> {
  const link = (await getDb().get("SELECT * FROM container_nests WHERE nest_id = ? AND kind = 'dm'", [nestId]).catch(() => undefined)) as
    | ChatNestLink
    | undefined;
  return link ?? null;
}

/** EX-9: a saved note was deleted from a dm's nest: tell the other person. */
export async function notifyDmNestDelete(link: ChatNestLink, nodeTitle: string, byEmail: string): Promise<void> {
  const nestId = link.nest_id;
  const others = (await getDb().all(
    `SELECT u.id, u.email, u.name FROM grants g JOIN users u ON u.id = g.user_id
      WHERE g.nest_id = ? AND g.target_type = 'document' AND g.target = ?`,
    [link.parent_nest_id, link.container_id],
  )) as Array<{ id: string; email: string; name: string | null }>;
  const by = others.find((o) => o.email.toLowerCase() === byEmail.toLowerCase());
  for (const o of others) {
    if (o.email.toLowerCase() === byEmail.toLowerCase()) continue;
    // The title goes only to someone who still reads the nest: not to one who left (EX-7).
    if (!isChatMember(await resolveNestAccess(nestId, o.id))) continue;
    await insertNotification({
      nestId,
      userEmail: o.email,
      kind: "dm_nest",
      subjectId: link.container_id,
      message: `${by?.name || byEmail} deleted "${nodeTitle}" from your shared nest.`,
    }).catch(() => {});
  }
}
