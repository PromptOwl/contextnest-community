/**
 * PO-1623: owners are told about readers a mention added without asking.
 *
 * From 2026-09-11 (4e4fafc2) until PO-1597, an @mention of someone off a nest
 * inserted a `read` collaborator row straight into nest_collaborators, with no
 * share and no `nest_invite` inbox row. The one-off review command finds those
 * rows and, with --apply, sends each affected owner ONE inbox notification.
 * It never removes anyone. Dry run is the default.
 *
 * Example ids are the ones on the ticket (EX-1 … EX-9; EX-8 is the UI target,
 * in ui/src/lib/notifications-preview.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import {
  MENTION_READER_REVIEW_KIND,
  MENTION_INVITE_SHIPPED,
  parseReviewArgs,
  runMentionReaderReview,
} from "../src/admin/mention-reader-review.js";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, alex: User, dana: User, vic: User, sal: User, kim: User, old: User;
let fernhill: string, alexNest: string;
const agentId = randomUUID();

const post = (u: User, path: string, body: unknown) => jsonRequest(app, "POST", path, body, u.apiKey);

/** The row the old inviteMentioned wrote: raw insert, read, no inbox row. */
async function mentionRow(nestId: string, userId: string, grantedBy: string, at: string): Promise<string> {
  const id = randomUUID();
  await getDb().run(
    "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by, granted_at) VALUES (?, ?, ?, 'read', ?, ?)",
    [id, nestId, userId, grantedBy, at],
  );
  return id;
}

async function share(owner: User, nestId: string, email: string, permission: string) {
  const r = await post(owner, `/nests/${nestId}/collaborators`, { email, permission });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
}

async function reviewNotes(email?: string) {
  return (await getDb().all(
    `SELECT user_email, nest_id, subject_id, message FROM notifications WHERE kind = ?${email ? " AND LOWER(user_email) = LOWER(?)" : ""}`,
    email ? [MENTION_READER_REVIEW_KIND, email] : [MENTION_READER_REVIEW_KIND],
  )) as Array<{ user_email: string; nest_id: string; subject_id: string; message: string }>;
}

async function collabCount(): Promise<number> {
  const r = (await getDb().get("SELECT COUNT(*) AS n FROM nest_collaborators")) as { n: number | string };
  return Number(r.n);
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Owner");
  alex = await registerUser(app, "alex@fernhill.test", "Alex Editor");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Editor");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic Viewer");
  sal = await registerUser(app, "sal@fernhill.test", "Sal Outsider");
  kim = await registerUser(app, "kim@fernhill.test", "Kim Outsider");
  await resetAuthRateLimit();
  old = await registerUser(app, "old@fernhill.test", "Olly Early");
  await resetAuthRateLimit();

  fernhill = (await post(priya, "/nests", { name: "Fernhill" })).data.nest.id;
  alexNest = (await post(alex, "/nests", { name: "Alex Notes" })).data.nest.id;
  await share(priya, fernhill, alex.email, "write");
  await share(priya, fernhill, dana.email, "write");
  await share(priya, fernhill, vic.email, "read");
  // The share writes its nest_invite row without awaiting it.
  for (let i = 0; i < 50; i++) {
    const n = (await getDb().get("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'nest_invite' AND nest_id = ?", [fernhill])) as { n: number | string };
    if (Number(n.n) >= 3) break;
    await new Promise((r) => setTimeout(r, 20));
  }

  // Rows the old mention invite created.
  await mentionRow(fernhill, sal.userId, alex.userId, "2026-10-01 10:00:00");
  await mentionRow(fernhill, kim.userId, alex.userId, "2026-10-02 09:30:00");
  await mentionRow(alexNest, sal.userId, alex.userId, "2026-11-20 16:00:00");
  // A read row older than the mention invite (EX-6).
  await mentionRow(fernhill, old.userId, priya.userId, "2026-08-01 12:00:00");
  // A service account (agent or system) with a bare read row (EX-5).
  await getDb().run("INSERT INTO users (id, email, name, password_hash, is_service) VALUES (?, ?, ?, ?, 1)", [
    agentId,
    `scout-${agentId.slice(0, 8)}@agent.fernhill.test`,
    "Scout",
    "!",
  ]);
  await mentionRow(fernhill, agentId, priya.userId, "2026-10-05 08:00:00");
});

afterAll(async () => {
  await env.cleanup();
});

describe("PO-1623 mention reader review", () => {
  it("EX-1: a dry run lists Sal and the counts and writes nothing", async () => {
    const before = await collabCount();
    const r = await runMentionReaderReview({});
    expect(r.apply).toBe(false);
    const fern = r.nests.find((n) => n.nestId === fernhill)!;
    expect(fern.ownerEmail).toBe(priya.email);
    expect(fern.people.map((p) => p.email).sort()).toEqual([kim.email, sal.email]);
    expect(r.counts).toMatchObject({ rows: 3, nests: 2, ownersNotified: 0, skippedAlreadyNotified: 0 });
    expect(await reviewNotes()).toHaveLength(0);
    expect(await collabCount()).toBe(before);
  });

  it("EX-4: shared viewers and editors are not listed", async () => {
    const r = await runMentionReaderReview({});
    const listed = r.nests.flatMap((n) => n.people.map((p) => p.email));
    for (const u of [vic, dana, alex]) expect(listed).not.toContain(u.email);
  });

  it("EX-5: an agent or system read row is not listed", async () => {
    const r = await runMentionReaderReview({});
    expect(r.nests.flatMap((n) => n.people.map((p) => p.userId))).not.toContain(agentId);
  });

  it("EX-6: a row from before the mention invite shipped is not listed unless --since moves the date", async () => {
    expect(MENTION_INVITE_SHIPPED).toBe("2026-09-11");
    const r = await runMentionReaderReview({});
    expect(r.nests.flatMap((n) => n.people.map((p) => p.email))).not.toContain(old.email);
    const wide = await runMentionReaderReview({ since: "2026-01-01" });
    expect(wide.nests.flatMap((n) => n.people.map((p) => p.email))).toContain(old.email);
  });

  it("EX-2 + EX-7 + EX-9: --apply sends each owner one notification naming their people, and removes nobody", async () => {
    const before = await collabCount();
    const r = await runMentionReaderReview({ apply: true });
    expect(r.counts).toMatchObject({ rows: 3, nests: 2, ownersNotified: 2, skippedAlreadyNotified: 0 });

    const forPriya = await reviewNotes(priya.email);
    expect(forPriya).toHaveLength(1);
    expect(forPriya[0].nest_id).toBe(fernhill);
    expect(forPriya[0].subject_id).toBe(fernhill);
    expect(forPriya[0].message).toContain(sal.email);
    expect(forPriya[0].message).toContain(kim.email);
    expect(forPriya[0].message).toContain("Fernhill");

    const forAlex = await reviewNotes(alex.email);
    expect(forAlex).toHaveLength(1);
    expect(forAlex[0].nest_id).toBe(alexNest);
    expect(forAlex[0].message).toContain(sal.email);
    expect(forAlex[0].message).not.toContain(kim.email);

    // Nobody else hears about it.
    for (const u of [sal, kim, dana, vic]) expect(await reviewNotes(u.email)).toHaveLength(0);
    // EX-9: nothing removed or changed.
    expect(await collabCount()).toBe(before);
    const salRow = (await getDb().get("SELECT permission FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [fernhill, sal.userId])) as { permission: string };
    expect(salRow.permission).toBe("read");
  });

  it("EX-2: Priya sees the notification in her inbox, about Fernhill with no document", async () => {
    const r = await jsonRequest(app, "GET", "/me/notifications", undefined, priya.apiKey);
    expect(r.status).toBe(200);
    const row = (r.data.notifications as Array<{ kind: string; nest_id: string; node_id: string | null }>).find((n) => n.kind === MENTION_READER_REVIEW_KIND);
    expect(row).toBeDefined();
    expect(row!.nest_id).toBe(fernhill);
    expect(row!.node_id).toBeNull();
  });

  it("EX-3: a second --apply sends nothing and counts the rows as already notified", async () => {
    const r = await runMentionReaderReview({ apply: true });
    expect(r.counts).toMatchObject({ rows: 3, nests: 2, ownersNotified: 0, skippedAlreadyNotified: 3 });
    expect(await reviewNotes()).toHaveLength(2);
  });

  it("EX-3: a row that appears later is sent on its own, the earlier ones are not repeated", async () => {
    const lee = await registerUser(app, "lee@fernhill.test", "Lee Late");
    await resetAuthRateLimit();
    await mentionRow(fernhill, lee.userId, alex.userId, "2026-12-01 10:00:00");
    const r = await runMentionReaderReview({ apply: true });
    expect(r.counts).toMatchObject({ rows: 4, ownersNotified: 1, skippedAlreadyNotified: 3 });
    const forPriya = await reviewNotes(priya.email);
    expect(forPriya).toHaveLength(2);
    const latest = forPriya.find((n) => n.message.includes(lee.email))!;
    expect(latest.message).not.toContain(sal.email);
  });

  it("the command is a dry run unless --apply is given, and rejects a bad --since", () => {
    expect(parseReviewArgs([])).toEqual({ apply: false, since: MENTION_INVITE_SHIPPED });
    expect(parseReviewArgs(["--dry-run"])).toEqual({ apply: false, since: MENTION_INVITE_SHIPPED });
    expect(parseReviewArgs(["--apply"])).toEqual({ apply: true, since: MENTION_INVITE_SHIPPED });
    expect(parseReviewArgs(["--since", "2026-01-01"])).toEqual({ apply: false, since: "2026-01-01" });
    expect(() => parseReviewArgs(["--apply", "--dry-run"])).toThrow();
    expect(() => parseReviewArgs(["--since", "yesterday"])).toThrow();
    expect(() => parseReviewArgs(["--remove"])).toThrow();
  });
});
