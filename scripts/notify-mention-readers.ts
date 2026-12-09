/**
 * PO-1623 — one-off: tell nest owners about readers an @mention added without
 * asking (the PEOPLE_SUGGEST_ALL_USERS mention invite, 2026-09-11 to PO-1597).
 *
 *   npm run admin:mention-readers                 # dry run (default): list, write nothing
 *   npm run admin:mention-readers -- --apply      # one inbox notification per affected owner
 *   npm run admin:mention-readers -- --since 2026-09-01
 *
 * Runs against this server's own database, with the server's env (DATA_ROOT /
 * DATABASE_PATH for SQLite, DATABASE_URL for Postgres), like site:export. Run
 * it from a checkout of the deployed commit, so opening the database applies
 * no migration the server does not have. It never removes anyone, and a
 * second --apply sends nothing. See src/admin/mention-reader-review.ts.
 */
import { initDb } from "../src/db/client.js";
import { parseReviewArgs, runMentionReaderReview } from "../src/admin/mention-reader-review.js";

let args;
try {
  args = parseReviewArgs(process.argv.slice(2));
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}

await initDb();
const r = await runMentionReaderReview(args);

console.log(`${r.apply ? "APPLY" : "DRY RUN (nothing written; pass --apply to notify)"} — read rows granted on or after ${r.since} with no share invite`);
for (const n of r.nests) {
  console.log(`\n${n.nestName} (${n.nestId}) — owner ${n.ownerEmail}${n.notified ? " — NOTIFIED" : ""}`);
  for (const p of n.people) {
    const state = p.alreadyNotified ? "already notified" : r.apply ? "sent" : "would send";
    console.log(`  ${p.email}  granted ${p.grantedAt} by ${p.grantedByEmail ?? "?"}  [${state}]`);
  }
}
const c = r.counts;
console.log(
  `\nrows found: ${c.rows}\nnests: ${c.nests}\nowners notified: ${c.ownersNotified}\nskipped as already notified: ${c.skippedAlreadyNotified}\nremoved: 0 (this command never removes anyone)`,
);
process.exit(0);
