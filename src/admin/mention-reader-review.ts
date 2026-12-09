/**
 * PO-1623 — tell nest owners about readers an @mention added without asking.
 *
 * From 2026-09-11 (4e4fafc2, PEOPLE_SUGGEST_ALL_USERS) until PO-1597, a
 * write+ author's @mention of someone off the nest inserted a `read` row
 * straight into nest_collaborators. That raw insert left no marker of its own:
 * no audit row, no email, no inbox row. Every other way a person gets a
 * collaborator row does leave one — the Collaborators tab, MCP
 * context_share_nest, an approved access request and the Slack link all go
 * through addCollaborator, which writes a `nest_invite` inbox row (since
 * b21ebec3, 2026-07-28). Systems and hired agents insert their own rows, but
 * they are service accounts.
 *
 * So a row is matched when it is `read`, granted on or after the day the
 * mention invite shipped, held by a person (not a service account), and that
 * person has no `nest_invite` row for the nest. A false positive is possible
 * (an invite inbox write that failed, an email changed since): the owner sees
 * the name and keeps them. This module never removes anyone.
 *
 * Idempotency needs no table: the review notification itself is the marker.
 * A person already named — as "(email)" — in an earlier review notification
 * for that nest is skipped, so a second run sends nothing and a row that
 * appears later is sent on its own.
 *
 * Run by the server operator through scripts/notify-mention-readers.ts. Not a
 * route and not an MCP tool: a one-off with no reason to stay reachable.
 */
import { getDb } from "../db/client.js";
import { insertNotification } from "../notify/inbox.js";

/** Inbox kind of the owner's notice. The UI opens it on the nest's Collaborators tab. */
export const MENTION_READER_REVIEW_KIND = "mention_reader_review";

/** The day 4e4fafc2 (the mention invite) landed. No mention row is older. */
export const MENTION_INVITE_SHIPPED = "2026-09-11";

export interface ReviewArgs {
  apply: boolean;
  since: string;
}

const USAGE = "usage: notify-mention-readers [--dry-run | --apply] [--since YYYY-MM-DD]";

/** Command-line flags. Dry run unless --apply; anything unknown is an error. */
export function parseReviewArgs(argv: string[]): ReviewArgs {
  let apply: boolean | undefined;
  let since = MENTION_INVITE_SHIPPED;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply" || a === "--dry-run") {
      const want = a === "--apply";
      if (apply !== undefined && apply !== want) throw new Error(`--apply and --dry-run are exclusive. ${USAGE}`);
      apply = want;
    } else if (a === "--since") {
      const v = argv[++i];
      if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`--since needs a date, YYYY-MM-DD. ${USAGE}`);
      since = v;
    } else {
      throw new Error(`Unknown flag ${a}. ${USAGE}`);
    }
  }
  return { apply: apply ?? false, since };
}

export interface ReviewPerson {
  rowId: string;
  userId: string;
  email: string;
  name: string | null;
  grantedAt: string;
  grantedByEmail: string | null;
  /** Named in an earlier review notification for this nest. */
  alreadyNotified: boolean;
}

export interface ReviewNest {
  nestId: string;
  nestName: string;
  ownerEmail: string;
  people: ReviewPerson[];
  /** A notification was sent for this nest on this run. */
  notified: boolean;
}

export interface ReviewResult {
  apply: boolean;
  since: string;
  nests: ReviewNest[];
  counts: {
    /** Matched rows, including those already notified. */
    rows: number;
    /** Nests with at least one matched row. */
    nests: number;
    /** Owners sent a notification on this run (one per nest). */
    ownersNotified: number;
    /** Rows named in an earlier run, not sent again. */
    skippedAlreadyNotified: number;
  };
}

interface Row {
  row_id: string;
  nest_id: string;
  nest_name: string;
  owner_email: string;
  user_id: string;
  email: string;
  name: string | null;
  granted_at: string;
  granted_by_email: string | null;
}

/** Collaborator rows that look like the old mention invite's. Read-only. */
async function matchedRows(since: string): Promise<Row[]> {
  return (await getDb().all(
    `SELECT c.id AS row_id, c.nest_id, n.name AS nest_name, o.email AS owner_email,
            u.id AS user_id, u.email, u.name, c.granted_at, g.email AS granted_by_email
       FROM nest_collaborators c
       JOIN nests n ON n.id = c.nest_id
       JOIN users o ON o.id = n.user_id
       JOIN users u ON u.id = c.user_id
       LEFT JOIN users g ON g.id = c.granted_by
      WHERE c.permission = 'read'
        AND c.granted_at >= ?
        AND COALESCE(u.is_service, 0) = 0
        AND c.user_id <> n.user_id
        AND NOT EXISTS (
          SELECT 1 FROM notifications x
           WHERE x.nest_id = c.nest_id AND x.kind = 'nest_invite'
             AND LOWER(x.user_email) = LOWER(u.email))
      ORDER BY n.name, c.nest_id, c.granted_at`,
    [since],
  )) as Row[];
}

/** Earlier review notification text, lowercased and joined, by nest id. */
async function earlierReviews(): Promise<Map<string, string>> {
  const notes = (await getDb().all(
    "SELECT nest_id, message FROM notifications WHERE kind = ?",
    [MENTION_READER_REVIEW_KIND],
  )) as Array<{ nest_id: string; message: string }>;
  const byNest = new Map<string, string>();
  for (const n of notes) byNest.set(n.nest_id, `${byNest.get(n.nest_id) ?? ""}\n${n.message.toLowerCase()}`);
  return byNest;
}

/**
 * The owner's notice. Every person is named as "Name (email)" — the idempotency
 * marker. Do not change the "(email)" format: the re-run check matches it.
 */
export function reviewMessage(nestName: string, people: Array<{ email: string; name: string | null }>): string {
  const list = people.map((p) => `${p.name?.trim() || p.email} (${p.email.toLowerCase()})`).join(", ");
  const who = people.length === 1 ? "1 person" : `${people.length} people`;
  return (
    `An @mention added ${who} to "${nestName}" as ${people.length === 1 ? "a reader" : "readers"}, without a share: ${list}. ` +
    `Review access on Collaborators: remove them, or keep them.`
  );
}

/**
 * Find the rows and, with `apply`, notify each affected owner once. Never
 * deletes or changes a collaborator row.
 */
export async function runMentionReaderReview(opts: { apply?: boolean; since?: string }): Promise<ReviewResult> {
  const apply = opts.apply ?? false;
  const since = opts.since ?? MENTION_INVITE_SHIPPED;
  const rows = await matchedRows(since);

  const byNest = new Map<string, ReviewNest>();
  for (const r of rows) {
    let nest = byNest.get(r.nest_id);
    if (!nest) {
      nest = { nestId: r.nest_id, nestName: r.nest_name, ownerEmail: r.owner_email, people: [], notified: false };
      byNest.set(r.nest_id, nest);
    }
    nest.people.push({
      rowId: r.row_id,
      userId: r.user_id,
      email: r.email,
      name: r.name,
      grantedAt: String(r.granted_at),
      grantedByEmail: r.granted_by_email,
      alreadyNotified: false,
    });
  }

  const earlier = byNest.size ? await earlierReviews() : new Map<string, string>();
  let ownersNotified = 0;
  let skipped = 0;
  for (const nest of byNest.values()) {
    const text = earlier.get(nest.nestId) ?? "";
    for (const p of nest.people) p.alreadyNotified = text.includes(`(${p.email.toLowerCase()})`);
    const fresh = nest.people.filter((p) => !p.alreadyNotified);
    skipped += nest.people.length - fresh.length;
    if (!apply || fresh.length === 0) continue;
    await insertNotification(
      {
        nestId: nest.nestId,
        userEmail: nest.ownerEmail,
        kind: MENTION_READER_REVIEW_KIND,
        // The nest itself: there is no document. The inbox opens Collaborators.
        subjectId: nest.nestId,
        message: reviewMessage(nest.nestName, fresh),
      },
      { nestId: nest.nestId },
    );
    nest.notified = true;
    ownersNotified++;
  }

  return {
    apply,
    since,
    nests: [...byNest.values()],
    counts: { rows: rows.length, nests: byNest.size, ownersNotified, skippedAlreadyNotified: skipped },
  };
}
