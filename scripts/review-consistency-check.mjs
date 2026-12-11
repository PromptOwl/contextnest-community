#!/usr/bin/env node
/**
 * Review consistency check (review status drift, 2026-12-07).
 *
 * A local diagnostic, read-only. It never writes: the fix for the drift is in
 * the code path (submit and approve align the file), not a data repair.
 *
 * A document's review state lives in three places that must agree:
 *   1. review_requests: at most one row with status 'pending' per node;
 *   2. node_versions:   the latest row is 'pending_review' exactly while (1) has one;
 *   3. the file:        frontmatter `status:` on disk is never 'rejected' while (1)
 *                       has one, or approve fails with the engine's
 *                       `Document "…" is rejected — change status before publishing`.
 *
 *   node scripts/review-consistency-check.mjs            # report
 *   node scripts/review-consistency-check.mjs --json     # same, machine-readable
 *   node scripts/review-consistency-check.mjs --no-files # database only
 *   ... --nest <id>                                      # one nest only
 *
 * Connection, same variables as the server (CONFIGURATION.md): SQLite via
 * DATABASE_PATH or DATA_ROOT (→ $DATA_ROOT/community.db, opened read-only);
 * Postgres via DATABASE_URL or DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME.
 * Files under NEST_STORAGE_ROOT, or $DATA_ROOT/nests.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
const asJson = flag("--json");
const withFiles = !flag("--no-files");
const onlyNest = opt("--nest");


// ── Database ────────────────────────────────────────────────────────────────
const env = process.env;
const usePg =
  env.DB_DRIVER === "postgres" ||
  (env.DB_DRIVER !== "sqlite" && !!(env.DATABASE_URL || env.CLOUD_SQL_CONNECTION_NAME || env.DB_HOST));

async function openDb() {
  if (usePg) {
    const { default: pg } = await import("pg");
    const cfg = env.CLOUD_SQL_CONNECTION_NAME
      ? { host: `/cloudsql/${env.CLOUD_SQL_CONNECTION_NAME}`, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME }
      : env.DATABASE_URL
        ? { connectionString: env.DATABASE_URL }
        : { host: env.DB_HOST, port: Number(env.DB_PORT || 5432), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME };
    // Read-only at the session level, like the SQLite path's readonly open:
    // the server refuses any write this script might make by mistake.
    const pool = new pg.Pool({ ...cfg, max: 2, options: "-c default_transaction_read_only=on" });
    const toPg = (sql) => {
      let i = 0;
      return sql.replace(/\?/g, () => `$${++i}`);
    };
    return {
      kind: "postgres",
      all: async (sql, p = []) => (await pool.query(toPg(sql), p)).rows,
      close: () => pool.end(),
    };
  }
  const { default: Database } = await import("better-sqlite3");
  const path = env.DATABASE_PATH || join(env.DATA_ROOT || "./data", "community.db");
  if (!existsSync(path)) {
    console.error(`No SQLite database at ${path}. Set DATABASE_PATH or DATA_ROOT (or DATABASE_URL for Postgres).`);
    process.exit(2);
  }
  const db = new Database(path, { readonly: true, fileMustExist: true });
  return {
    kind: "sqlite",
    all: async (sql, p = []) => db.prepare(sql).all(...p),
    close: () => db.close(),
  };
}

// ── Files ───────────────────────────────────────────────────────────────────
const nestRoot = env.NEST_STORAGE_ROOT || join(env.DATA_ROOT || "./data", "nests");
const fileOf = (nestId, nodeId) => join(nestRoot, nestId, `${nodeId}.md`);

/** The frontmatter `status` and whether it carries `archived`, or null if no file. */
function readFileState(nestId, nodeId) {
  const path = fileOf(nestId, nodeId);
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, "utf8");
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { path, status: null, archived: false };
  const fm = m[1];
  const status = fm.match(/^status:\s*['"]?([\w-]+)['"]?\s*$/m)?.[1] ?? null;
  const archived = /^archived:/m.test(fm);
  return { path, status, archived };
}

// ── Queries (portable: no window functions, no row values) ──────────────────
const nestFilter = onlyNest ? " AND x.nest_id = ?" : "";
const nestParam = onlyNest ? [onlyNest] : [];

const LATEST = `
  SELECT nv.nest_id, nv.node_id, nv.version, nv.status
    FROM node_versions nv
    JOIN (SELECT nest_id, node_id, MAX(version) AS v FROM node_versions GROUP BY nest_id, node_id) m
      ON m.nest_id = nv.nest_id AND m.node_id = nv.node_id AND m.v = nv.version`;

async function findIssues(db) {
  const issues = [];
  const push = (kind, row, detail, fix) => issues.push({ kind, nest_id: row.nest_id, node_id: row.node_id, ...detail, fix });

  // 1. More than one pending review on a node.
  for (const r of await db.all(
    `SELECT x.nest_id, x.node_id, COUNT(*) AS n FROM review_requests x
      WHERE x.status = 'pending'${nestFilter} GROUP BY x.nest_id, x.node_id HAVING COUNT(*) > 1`,
    nestParam,
  )) {
    push("MULTIPLE_PENDING_REVIEWS", r, { pending: Number(r.n) }, "manual: cancel all but the newest (Withdraw from review), keep the newest");
  }

  // 2. Pending review row, but the latest version row is not pending_review
  //    (or the review points at an older version than the latest).
  for (const r of await db.all(
    `SELECT x.nest_id, x.node_id, x.id AS review_id, x.version AS review_version,
            l.version AS latest_version, l.status AS latest_status
       FROM review_requests x
       LEFT JOIN (${LATEST}) l ON l.nest_id = x.nest_id AND l.node_id = x.node_id
      WHERE x.status = 'pending'${nestFilter}`,
    nestParam,
  )) {
    if (r.latest_version == null) {
      push("PENDING_REVIEW_NO_DOCUMENT", r, { review_id: r.review_id }, "manual: the document has no version rows (deleted or moved outside the app); withdraw the review");
    } else if (r.latest_status !== "pending_review" || Number(r.review_version) !== Number(r.latest_version)) {
      push(
        "PENDING_REVIEW_VERSION_DISAGREES",
        r,
        { review_id: r.review_id, review_version: Number(r.review_version), latest_version: Number(r.latest_version), latest_status: r.latest_status },
        "manual: open the document; approve or withdraw the review (the reviewer sees the latest version)",
      );
    }
  }

  // 3. Latest version row says pending_review, but no pending review row.
  for (const r of await db.all(
    `SELECT l.nest_id, l.node_id, l.version, l.status FROM (${LATEST}) l
      WHERE l.status = 'pending_review'
        AND NOT EXISTS (SELECT 1 FROM review_requests x WHERE x.nest_id = l.nest_id AND x.node_id = l.node_id AND x.status = 'pending')
        ${onlyNest ? "AND l.nest_id = ?" : ""}`,
    nestParam,
  )) {
    push("VERSION_PENDING_NO_REVIEW", r, { version: Number(r.version) }, "no effect on display (status follows the review row); clears on the next save or submit");
  }

  // 4. Files: a pending review whose file says rejected (approve would fail),
  //    or whose file is missing.
  if (withFiles) {
    for (const r of await db.all(
      `SELECT x.nest_id, x.node_id, x.id AS review_id FROM review_requests x WHERE x.status = 'pending'${nestFilter}`,
      nestParam,
    )) {
      const f = readFileState(r.nest_id, r.node_id);
      if (!f) push("PENDING_REVIEW_FILE_MISSING", r, { review_id: r.review_id, file: fileOf(r.nest_id, r.node_id) }, "manual: restore the file or withdraw the review");
      else if (f.archived) push("PENDING_REVIEW_FILE_ARCHIVED", r, { review_id: r.review_id, file: f.path }, "manual: Restore the document, or withdraw the review");
      else if (f.status === "rejected") push("FILE_REJECTED_IN_REVIEW", r, { review_id: r.review_id, file: f.path }, "approve now aligns the file itself (this PR); or use Edit and approve");
    }
  }
  return issues;
}

async function main() {
  const db = await openDb();
  try {
    const issues = await findIssues(db);
    if (asJson) {
      console.log(JSON.stringify({ db: db.kind, files: withFiles ? nestRoot : null, issues }, null, 2));
      return;
    }
    console.log(`Review consistency (${db.kind}${withFiles ? `, files under ${nestRoot}` : ", database only"}${onlyNest ? `, nest ${onlyNest}` : ""})`);
    if (issues.length === 0) console.log("No disagreements found.");
    for (const i of issues) {
      const { kind, nest_id, node_id, fix, ...rest } = i;
      console.log(`- ${kind}  ${nest_id}  ${node_id}\n    ${JSON.stringify(rest)}\n    fix: ${fix}`);
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
