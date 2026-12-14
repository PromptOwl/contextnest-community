/**
 * Nest people — who can reach a nest, by any of the paths resolveNestAccess
 * honours. Its own module rather than part of sharing-service: the mention
 * notifier needs it, and sharing-service sits on the teams-service →
 * notify-service import chain.
 */
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { getDb } from "../db/client.js";
import type { SqlParam } from "../db/adapter.js";
import {
  parseSharedTeams,
  listSharedTeamMembers,
  listTeamsForUser,
} from "../governance/teams-service.js";
import { isServerAdminUserId, resolveNestAccess, permissionLevel } from "../shared/access.js";
import { isLicenseAdminUserId } from "../auth/license.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { config } from "../config.js";
import { resolveMention } from "../shared/mentions.js";

/** Someone who can reach a nest, and the path that lets them. */
export interface NestPerson {
  email: string;
  name: string | null;
  /** Highest-precedence path this person has in: owner beats grant.
   *  `directory` = not on the nest at all; found only by a typed name (findDirectoryPerson). */
  source: "owner" | "collaborator" | "team" | "steward" | "grant" | "directory";
  /** Their user id, or null for a steward invited by email who never signed up. */
  userId: string | null;
  /** A steward of some documents, folders or tags only, not of the whole nest:
   *  still a person added to the nest (channels, broadcasts and a channel
   *  answer's audience count them), but not shown the roster (canSeeRoster). */
  partial?: true;
}

// Precedence, lowest wins. Also the rank column of the union query below —
// ordering the query IS the precedence rule, so the dedupe just keeps firsts.
const PERSON_SOURCES: NestPerson["source"][] = [
  "owner", // 0
  "collaborator", // 1
  "team", // 2 — not in the union; team rosters are JSON on the team row
  "steward", // 3 — a nest-wide steward
  "steward", // 4 — a document, folder or tag steward (partial)
  "grant", // 5
];

/**
 * Everyone who can reach a nest — the union of the five access paths
 * `resolveNestAccess` honours. The collaborator roster alone answers only one
 * of them, so the @mention picker (and anything else asking "who is on this
 * nest") would silently miss the owner, a shared team, a steward and a grant
 * holder. Deduped by email, highest-precedence source kept.
 *
 * Four of the five paths are ordinary tables, so they resolve in ONE union
 * query rather than a query apiece. Shared teams can't join in — a team's
 * roster is a JSON array on the team row, and the JSON operators differ
 * between SQLite and Postgres — so they cost the nest read (which runs
 * alongside the union) plus one lookup, and only when teams are actually
 * shared onto the nest.
 */
export async function listNestPeople(nestId: string): Promise<NestPerson[]> {
  const db = getDb();
  const [nest, rows] = await Promise.all([
    db.get("SELECT shared_teams FROM nests WHERE id = ?", [nestId]) as Promise<
      { shared_teams: string | null } | undefined
    >,
    db.all(
      `SELECT 0 AS rank, u.id AS user_id, u.email AS email, u.name AS name, u.is_service AS is_service
         FROM nests n JOIN users u ON u.id = n.user_id
        WHERE n.id = ?
       UNION ALL
       SELECT 1, u.id, u.email, u.name, u.is_service
         FROM nest_collaborators nc JOIN users u ON u.id = nc.user_id
        WHERE nc.nest_id = ?
       UNION ALL
       -- A document or tag steward ranks below a nest-wide one and is marked
       -- partial: canSeeRoster keeps the roster from them as from a grant
       -- (rollup 4 red team R-2). They stay a steward, not a grant, so every
       -- "who is in this channel" answer still counts them (PO-1757).
       SELECT CASE WHEN s.scope = 'nest' THEN 3 ELSE 4 END, u.id, s.user_email, u.name, u.is_service
         FROM stewards s
         LEFT JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
        WHERE s.nest_id = ? AND s.is_active = 1
       UNION ALL
       SELECT 5, u.id, u.email, u.name, u.is_service
         FROM grants g JOIN users u ON u.id = g.user_id
        WHERE g.nest_id = ?
       ORDER BY rank`,
      [nestId, nestId, nestId, nestId],
    ) as Promise<Array<{ rank: number; user_id: string | null; email: string; name: string | null; is_service?: number | null }>>,
  ]);
  if (!nest) return [];

  const teamRefs = parseSharedTeams(nest.shared_teams);
  const teamRows = teamRefs.length
    ? (await listSharedTeamMembers(teamRefs)).map((m) => ({
        rank: 2,
        user_id: m.userId,
        email: m.email,
        name: m.name,
      }))
    : [];

  const people: NestPerson[] = [];
  const seen = new Set<string>();
  // Stable sort by rank so a person on several paths keeps their strongest.
  for (const row of [...rows, ...teamRows].sort((a, b) => a.rank - b.rank)) {
    const email = (row.email || "").trim();
    const key = email.toLowerCase();
    if (!email || seen.has(key)) continue;
    // A hired agent's identity is not a person: it is listed with the hired
    // agents and reached by its @handle (agents/principals.ts).
    // Only the service identity itself: a PERSON who registered such an
    // address stays listed (never an invisible collaborator).
    if ("is_service" in row && Number(row.is_service) && isAgentPrincipalEmail(email)) continue;
    seen.add(key);
    people.push({
      email,
      name: row.name ?? null,
      userId: row.user_id ?? null,
      source: PERSON_SOURCES[row.rank],
      ...(row.rank === 4 ? { partial: true as const } : {}),
    });
  }
  return people;
}

/**
 * Was the nest itself given to this person: its owner, a collaborator, a
 * shared team's member or a steward (of any scope)? THE membership rule: who
 * a public channel, a broadcast and a channel answer's audience count. Not
 * someone in only through a document share, and not a directory match.
 * canSeeRoster narrows it (no partial stewards); nothing else re-spells it
 * (PO-1757: a second spelling drifted and a steward fell out of an audience).
 */
export function addedToNest(p: NestPerson): boolean {
  return p.source !== "grant" && p.source !== "directory";
}

/**
 * May this caller see who is on the nest? The ONE rule every roster answer
 * uses: GET /mentionable, what a comment or a save says it reached
 * (channels/post-message.ts, REST and MCP alike), the invite offer
 * (mentions/invite-offer.ts), invite asks, hire and message edits.
 *
 * Yes for a write-tier caller (who reads the fuller roster at
 * GET /collaborators anyway), and for someone the nest itself was given to:
 * its owner, a collaborator, a shared team's member or a steward who holds
 * nest-wide read. No for anyone else, including someone on the people list
 * only through a share, or a stewardship, on one document, folder or tag
 * (rollup 4 walk-through W-1, red team R-2): /collaborators and /mentionable are closed to them, so "@vic reached
 * Vic Reyes" or a needs_access row would hand them the roster one address at
 * a time. A caller who reaches the nest only through its visibility ('public',
 * 'org') is not on the list either.
 */
export async function canSeeRoster(
  nestId: string,
  userId: string,
  callerEmail: string,
  people: NestPerson[],
): Promise<boolean> {
  const access = await resolveNestAccess(nestId, userId);
  const level = permissionLevel(access.permission);
  if (level >= permissionLevel("write")) return true;
  if (level < permissionLevel("read") || access.isPublicReader) return false;
  const me = callerEmail.toLowerCase();
  return people.some((p) => p.email.toLowerCase() === me && addedToNest(p) && !p.partial);
}

/**
 * The people this caller may @mention in a nest: its roster, when they may
 * see it (`canSeeRoster`), else null. The one gate behind GET
 * /nests/:id/mentionable and Hootie's people lookup on Home — nest people
 * only, never the server directory, so a shared deployment's other tenants
 * never show up.
 */
export async function mentionablePeople(nestId: string, userId: string, callerEmail: string): Promise<NestPerson[] | null> {
  const people = await listNestPeople(nestId);
  return (await canSeeRoster(nestId, userId, callerEmail, people)) ? people : null;
}

/**
 * The one account a written `@name` reaches outside the roster — exact email,
 * else a unique local part or display name, the same rule resolveMention
 * applies to the roster. A per-name lookup rather than a directory load, so
 * it runs on every mention and still finds an account the capped picker
 * didn't offer. Undefined when the toggle is off or the name is ambiguous.
 */
export async function findDirectoryPerson(name: string): Promise<NestPerson | undefined> {
  if (!config.PEOPLE_SUGGEST_ALL_USERS) return undefined;
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  const rows = (await getDb().all(
    `SELECT id, email, name FROM users
      WHERE id != ? AND COALESCE(is_service, 0) = 0
        AND (LOWER(email) = ? OR LOWER(email) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(name, '')) = ?)`,
    [ANON_USER_ID, n, `${escapeLike(n)}@%`, n],
  )) as Array<{ id: string; email: string; name: string | null }>;
  return resolveMention(
    rows.map((r) => ({ email: r.email, name: r.name ?? null, userId: r.id, source: "directory" as const })),
    name,
  );
}

/** Someone the caller could plausibly add, and why they're suggested. */
export interface PersonSuggestion {
  email: string;
  name: string | null;
  /** How the caller already knows them: a shared nest, a shared team, or —
   *  for a server admin, who can see everyone — the server directory. */
  source: "nest" | "team" | "directory";
}

const SUGGEST_LIMIT = 20;

/** Most rows the query fetches before the merge narrows them to `cap`. Bounds
 *  the server-admin case, where the candidate set is every account. */
const SUGGEST_FETCH = 200;

/** Does this person match what the user has typed so far? Applied to the team
 *  rosters, which are JSON and so can't be filtered in SQL. */
function matchesQuery(
  person: { email: string; name: string | null },
  q: string,
): boolean {
  if (!q) return true;
  return (
    person.email.toLowerCase().includes(q) ||
    (person.name || "").toLowerCase().includes(q)
  );
}

/**
 * `AND (email LIKE … OR name LIKE …)` for the typed query, plus its two
 * arguments — so a query narrows in the database rather than by loading every
 * candidate and filtering in memory. `%` and `_` in what the user typed are
 * literal characters, not wildcards, hence the escape.
 */
/** Literal text for a LIKE … ESCAPE '\' pattern. */
const escapeLike = (s: string) => s.replace(/([\\%_])/g, "\\$1");

function queryFilter(q: string): { sql: string; args: string[] } {
  if (!q) return { sql: "", args: [] };
  const pattern = `%${escapeLike(q)}%`;
  return {
    sql:
      " AND (LOWER(u.email) LIKE ? ESCAPE '\\'" +
      " OR LOWER(COALESCE(u.name, '')) LIKE ? ESCAPE '\\')",
    args: [pattern, pattern],
  };
}

/**
 * People the caller can be offered when adding someone — the directory the
 * add-a-person controls autocomplete against.
 *
 * Deliberately NOT every user on the server: that list is `/auth/teammates`,
 * which is server-admin only precisely because a full member roster is not
 * public. What a plain caller may see is who they ALREADY work with — anyone
 * on a nest they own or collaborate on (its owner, collaborators and active
 * stewards) and anyone on a team they own or belong to. A server admin manages
 * the deployment's accounts, so for them the directory is every user.
 *
 * Suggestions are a convenience, never an authority: the caller can still type
 * an address that appears nowhere here (that's how you invite someone who has
 * no account yet), and the add itself re-checks permission and the escalation
 * cap server-side.
 */
export async function suggestPeopleForUser(
  callerUserId: string,
  query = "",
  limit = SUGGEST_LIMIT,
): Promise<PersonSuggestion[]> {
  const db = getDb();
  const q = query.trim().toLowerCase();
  const cap = Math.min(Math.max(limit, 1), SUGGEST_LIMIT);

  const caller = (await db.get("SELECT email FROM users WHERE id = ?", [
    callerUserId,
  ])) as { email?: string } | undefined;
  const callerEmail = (caller?.email || "").toLowerCase();
  const filter = queryFilter(q);

  // The whole user table is offered to a server admin (they administer the
  // accounts), and to everyone when an operator has said this server's users
  // are one company — see config.PEOPLE_SUGGEST_ALL_USERS, which is off by
  // default precisely because a multi-tenant server's user table is several
  // companies.
  const wholeDirectory =
    config.PEOPLE_SUGGEST_ALL_USERS || (await isServerAdminUserId(callerUserId));
  const rows = (await (async () => {
    if (wholeDirectory) {
      return (await db.all(
        `SELECT u.id AS user_id, u.email AS email, u.name AS name, 'directory' AS source
           FROM users u
          WHERE u.id != ? AND u.id != ? AND COALESCE(u.is_service, 0) = 0${filter.sql}
          ORDER BY u.email
          LIMIT ?`,
        [callerUserId, ANON_USER_ID, ...filter.args, SUGGEST_FETCH],
      )) as SuggestionRow[];
    }
    // The nests the caller can reach as owner or collaborator. Reused three
    // times below, so it stays a subquery rather than three round trips —
    // `IN (SELECT … UNION SELECT …)` is portable across SQLite and Postgres.
    //
    // Each use appends its OWN two bindings as the fragment is emitted, rather
    // than the call site counting how many copies it interpolated: a
    // placeholder array assembled by hand goes wrong the moment someone adds
    // or drops a use, and the only thing that catches it is a binding-count
    // error at runtime.
    const args: SqlParam[] = [callerUserId, ANON_USER_ID];
    const myNests = () => {
      args.push(callerUserId, callerUserId);
      return `SELECT id FROM nests WHERE user_id = ?
              UNION SELECT nest_id FROM nest_collaborators WHERE user_id = ?`;
    };
    // Built before the template so the pushes land in the order the `?`s
    // appear — template literals evaluate their expressions left to right,
    // which is that order, but naming the fragments makes it independent of
    // that subtlety.
    const ownedNests = myNests();
    const collabNests = myNests();
    const stewardNests = myNests();
    const sql = `SELECT u.id AS user_id, u.email AS email, u.name AS name, 'nest' AS source
         FROM users u
        WHERE u.id != ? AND u.id != ?
          AND (u.id IN (SELECT user_id FROM nests WHERE id IN (${ownedNests}))
               OR u.id IN (SELECT user_id FROM nest_collaborators
                            WHERE nest_id IN (${collabNests}))
               OR LOWER(u.email) IN (SELECT LOWER(user_email) FROM stewards
                                      WHERE is_active = 1
                                        AND nest_id IN (${stewardNests})))${filter.sql}
        ORDER BY u.email
        LIMIT ?`;
    args.push(...filter.args, SUGGEST_FETCH);
    return (await db.all(sql, args)) as SuggestionRow[];
  })()) as SuggestionRow[];

  const byEmail = new Map<string, PersonSuggestion>();
  const add = (
    email: string | null | undefined,
    name: string | null,
    source: PersonSuggestion["source"],
  ) => {
    const addr = (email || "").trim();
    const key = addr.toLowerCase();
    if (!addr || !key || key === callerEmail || byEmail.has(key)) return;
    const person = { email: addr, name: name ?? null, source };
    if (!matchesQuery(person, q)) return;
    byEmail.set(key, person);
  };

  for (const r of rows) add(r.email, r.name, r.source);

  // Teams can't join in: a roster is a JSON array on the team row. One read of
  // the caller's own teams covers every team path (owned or joined). A stored
  // roster carries no display name, so the names come from one users lookup
  // rather than a query per member — the picker shows a person, not an address.
  // Skipped when the directory read above already returned every account —
  // the merge could only re-add what is there.
  const teamEmails = new Set<string>();
  for (const team of wholeDirectory ? [] : await listTeamsForUser(callerUserId)) {
    for (const member of team.members ?? []) {
      const key = (member.email || "").trim().toLowerCase();
      if (key && key !== callerEmail && !byEmail.has(key)) teamEmails.add(key);
    }
  }
  if (teamEmails.size > 0) {
    // Bounded like the nest query above (SUGGEST_FETCH): a caller on a very
    // large team would otherwise build an IN (...) list of its whole roster
    // just to look up display names. The merge is already narrowed by `q`
    // where one was typed, and the result is capped at `cap` regardless.
    const list = [...teamEmails].slice(0, SUGGEST_FETCH);
    const named = (await db.all(
      `SELECT email, name FROM users
        WHERE LOWER(email) IN (${list.map(() => "?").join(",")})`,
      list,
    )) as Array<{ email: string; name: string | null }>;
    const nameOf = new Map(
      named.map((u) => [u.email.toLowerCase(), u.name ?? null]),
    );
    for (const email of list) add(email, nameOf.get(email) ?? null, "team");
  }

  // Alphabetical by the label the picker shows — a stable order matters more
  // than relevance ranking at this size, and the caller is typing to narrow.
  return [...byEmail.values()]
    .sort((a, b) =>
      (a.name || a.email).localeCompare(b.name || b.email, undefined, {
        sensitivity: "base",
      }),
    )
    .slice(0, cap);
}

interface SuggestionRow {
  user_id: string | null;
  email: string;
  name: string | null;
  source: PersonSuggestion["source"];
}

/**
 * May this caller name a person by user id (POST /collaborators and
 * POST /teams/:id/members take `user_id` as well as `email`)?
 *
 * An id is easy to come by (GET /nests/:id carries the owner's), and the add
 * answers with the person's address, so an id the caller could use freely was
 * an email lookup across organizations (rollup 4 red team R-1). On a shared
 * deployment (several organizations on one server) an id is taken
 * for someone the caller already works with, the same people the add-a-person
 * directory offers them (suggestPeopleForUser), for a service identity (whose
 * reserved address belongs to no person), and from a server or license admin,
 * who administers the accounts (checked here, so both routes ask one thing). Anyone else is named by email. The routes
 * answer an id that fails this exactly as an id that belongs to nobody.
 */
export async function mayNameByUserId(callerUserId: string, targetUserId: string): Promise<boolean> {
  // One organization per server: the people on it are colleagues, and the
  // id contract is unchanged. Several organizations share the server: gate.
  if (!config.SHARED_DEPLOYMENT) return true;
  const target = (await getDb().get("SELECT email, is_service FROM users WHERE id = ?", [targetUserId])) as
    | { email?: string | null; is_service?: number | null }
    | undefined;
  if (!target) return false;
  if (targetUserId === callerUserId || Number(target.is_service ?? 0) === 1) return true;
  if ((await isServerAdminUserId(callerUserId)) || (await isLicenseAdminUserId(callerUserId))) return true;
  const email = (target.email || "").toLowerCase();
  if (!email) return false;
  const offered = await suggestPeopleForUser(callerUserId, email);
  return offered.some((p) => p.email.toLowerCase() === email);
}
