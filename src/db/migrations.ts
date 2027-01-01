import type Database from "better-sqlite3";
import { ANON_USER_ID } from "../shared/constants.js";
import { surfacesS1Ddl, surfacesBindingHistoryDdl } from "../surfaces/schema-ddl.js";
import { surfacesS2aDdl } from "../surfaces/schema-ddl-s2a.js";
import { surfacesS2bDdl, surfacesS2bAlterSqlite } from "../surfaces/schema-ddl-s2b.js";
import { surfacesS3Ddl, surfacesS3AlterSqlite, seedItemKindsRebuildSqlite, SEED_ITEM_NEWEST_KIND } from "../surfaces/schema-ddl-s3.js";
import { identityLinksRebuildSqlite, IDENTITY_LINK_NEWEST_METHOD, CONNECT_SLACK_SQLITE_COLUMNS, ensureActiveLinkPerUserIndexSqlite } from "../surfaces/schema-ddl-connect.js";
import { approvalDmsDdl, APPROVAL_DM_SETTINGS_COLUMN } from "../surfaces/schema-ddl-approvals.js";
import { emailNestDdl, emailNestR2Ddl, emailNestR2Data, EMAIL_NEST_R2_COLUMNS, serviceDeskDdl } from "../email-nest/schema-ddl.js";
import { onboardingDdl } from "../onboarding/schema-ddl.js";
import { DISTILL_JOB_COLUMNS, DISTILL_JOB_SCHEDULE_COLUMNS, DISTILL_JOB_SCHEDULE_INDEX, DISTILL_SCHEDULE_COLUMNS, DISTILL_SCHEDULES_DDL } from "../distill/schema-ddl.js";
import { CONNECTIONS_DDL } from "../connections/schema-ddl.js";
import { MEMORY_COLUMNS, MEMORY_DDL } from "../memory/schema-ddl.js";
import { controlRoomLedgerIndexesAndBackfill } from "./control-room-ddl.js";
import { runTotals } from "../workflow/run-totals.js";
import { ORPHAN_CHAT_MEMBERSHIPS_BACKFILL } from "../chat/orphan-memberships.js";

/**
 * po-2169: copy the REST `comments` rows into the annotation store. Ids are
 * kept; a reply to a reply joins its root's thread; a thread takes its root's
 * status. `WHERE true` lets SQLite parse ON CONFLICT after a SELECT.
 */
export const unifyCommentsBackfill = (dialect: "sqlite" | "postgres"): string => `
  INSERT INTO annotation_threads
    (id, nest_id, node_id, snapshot_version, anchor_json, status, created_by, created_at, resolved_by, resolved_at)
  SELECT id, nest_id, node_id, version,
         CASE WHEN COALESCE(anchor_text, '') <> '' OR (anchor_start IS NOT NULL AND anchor_end IS NOT NULL)
              THEN CAST(${dialect === "sqlite" ? "json_object" : "json_build_object"}(
                     'quote', COALESCE(anchor_text, ''), 'before', '', 'after', '',
                     'start', anchor_start, 'end', anchor_end) AS TEXT)
         END,
         status, author, created_at, resolved_by, resolved_at
    FROM comments
   WHERE parent_id IS NULL
  ON CONFLICT (id) DO NOTHING;

  WITH RECURSIVE tree(id, thread_id, author, body, created_at) AS (
    SELECT id, id, author, body, created_at FROM comments WHERE parent_id IS NULL
    UNION ALL
    SELECT c.id, p.thread_id, c.author, c.body, c.created_at
      FROM comments c JOIN tree p ON c.parent_id = p.id
  )
  INSERT INTO annotation_comments (id, thread_id, author, body, created_at)
  SELECT id, thread_id, author, body, created_at FROM tree WHERE true
  ON CONFLICT (id) DO NOTHING;`;

/** PO-1580: the hirer's user id for key agents hired before 105, when the address still names a person. Shared with Postgres. */
export const HIRED_AGENT_OWNER_BACKFILL = `
  UPDATE hired_agents SET hired_by_user_id = (
    SELECT MIN(u.id) FROM users u WHERE LOWER(u.email) = LOWER(hired_agents.hired_by) AND COALESCE(u.is_service, 0) = 0
  ) WHERE kind = 'key' AND hired_by_user_id IS NULL;`;

/**
 * PO-1624: nests already bound to a Slack channel keep the old behaviour (a
 * Slack account link makes the person a reader) as `automatic`; every other
 * nest keeps the column default, `ask_owner`. Runs once, under migration 117 (was 114).
 * Decision to flip: drop this UPDATE and every existing nest asks the owner.
 */
export const SLACK_LINK_ACCESS_BACKFILL = `
  UPDATE nests SET slack_link_access = 'automatic'
   WHERE id IN (SELECT nest_id FROM surface_bindings WHERE status <> 'removed');`;

/**
 * Migrations renumbered when the rollups were stacked on development whose
 * re-run would be unsafe: the new id → the ids it was applied under before.
 * Ids are matched by their full string, so without this a database that ran
 * one under its old id would run it again. Shared with Postgres. (A renumber
 * whose DDL is IF NOT EXISTS needs no entry: a re-run is harmless.)
 */
export const RENUMBERED_MIGRATIONS: Record<string, string[]> = {
  // ADD COLUMN, and a backfill that must run once.
  "117_nest_slack_link_access": ["109_nest_slack_link_access", "114_nest_slack_link_access"],
};

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS nests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      description TEXT,
      visibility TEXT NOT NULL DEFAULT 'private'
        CHECK(visibility IN ('private', 'org', 'public')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, slug)
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      key_hash TEXT UNIQUE NOT NULL,
      key_prefix TEXT NOT NULL,
      nest_id TEXT REFERENCES nests(id) ON DELETE CASCADE,
      label TEXT,
      capability TEXT NOT NULL DEFAULT 'write',
      origin TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_nests_user ON nests(user_id);
    CREATE INDEX IF NOT EXISTS idx_keys_user ON api_keys(user_id);
    CREATE INDEX IF NOT EXISTS idx_keys_hash ON api_keys(key_hash);

    CREATE TABLE IF NOT EXISTS nest_collaborators (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL CHECK(permission IN ('read', 'write', 'admin')),
      granted_by TEXT NOT NULL REFERENCES users(id),
      granted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_nest_collab_nest ON nest_collaborators(nest_id);
    CREATE INDEX IF NOT EXISTS idx_nest_collab_user ON nest_collaborators(user_id);

    -- Annotation threads on hosted artifacts. Deliberately kept OUT of the
    -- versioned/hash-chained node layer: annotations are high-churn human
    -- feedback, not canonical node content. They reference the node + the
    -- snapshot (node version) they were anchored against.
    CREATE TABLE IF NOT EXISTS annotation_threads (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      snapshot_version INTEGER,
      anchor_json TEXT,                 -- JSON {line?,quote,before,after}; NULL = whole-artifact
      status TEXT NOT NULL DEFAULT 'open'
        CHECK(status IN ('open', 'resolved')),
      created_by TEXT NOT NULL,         -- email
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_by TEXT,
      resolved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS annotation_comments (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES annotation_threads(id) ON DELETE CASCADE,
      author TEXT NOT NULL,             -- email
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_annot_threads_node
      ON annotation_threads(nest_id, node_id);
    CREATE INDEX IF NOT EXISTS idx_annot_comments_thread
      ON annotation_comments(thread_id);

    -- License validation cache
    CREATE TABLE IF NOT EXISTS license_cache (
      key TEXT PRIMARY KEY,
      tier TEXT NOT NULL,
      org TEXT,
      limits_json TEXT,
      validated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Telemetry event log (batched and sent to PromptOwl)
    CREATE TABLE IF NOT EXISTS telemetry_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event TEXT NOT NULL,
      data_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent INTEGER NOT NULL DEFAULT 0
    );
  `);

  // ─── Governance tables (ported from PromptOwl models) ───

  db.exec(`
    -- Steward assignments (mirrors PromptOwl ContextSteward model)
    -- scope+target combination determines what the steward governs
    -- Resolution priority: document(1) > tag(2) > nest(3)
    CREATE TABLE IF NOT EXISTS stewards (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK(scope IN ('document', 'tag', 'nest')),
      node_pattern TEXT,           -- exact node id for document scope
      tag_name TEXT,               -- for tag scope
      user_email TEXT NOT NULL,
      user_id TEXT REFERENCES users(id),
      role TEXT NOT NULL DEFAULT 'reviewer'
        CHECK(role IN ('editor', 'reviewer', 'admin')),
      assigned_by TEXT NOT NULL,
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_stewards_nest ON stewards(nest_id);
    CREATE INDEX IF NOT EXISTS idx_stewards_email ON stewards(user_email);
    CREATE INDEX IF NOT EXISTS idx_stewards_scope ON stewards(nest_id, scope);

    -- Review requests (mirrors PromptOwl ReviewRequest model)
    -- Only one pending review per node version (enforced in code)
    CREATE TABLE IF NOT EXISTS review_requests (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      requested_by TEXT NOT NULL,    -- email
      requested_at TEXT NOT NULL DEFAULT (datetime('now')),
      request_note TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled')),
      resolved_by TEXT,              -- email
      resolved_at TEXT,
      resolution_note TEXT,
      is_override INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'normal'
        CHECK(priority IN ('low', 'normal', 'high', 'urgent'))
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_nest ON review_requests(nest_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_node ON review_requests(nest_id, node_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_status ON review_requests(nest_id, status);

    -- Node versions (tracks every edit, approved version pinning)
    -- The actual content lives on disk via NestStorage; this tracks metadata.
    CREATE TABLE IF NOT EXISTS node_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      content_hash TEXT NOT NULL,    -- SHA-256 of content for conflict detection
      author TEXT NOT NULL,          -- email
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK(status IN ('draft', 'pending_review', 'approved', 'rejected')),
      change_note TEXT,
      tags_json TEXT,                -- JSON array of tags for steward resolution
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(nest_id, node_id, version)
    );

    -- Approved version pinning (which version AI tools serve)
    CREATE TABLE IF NOT EXISTS approved_versions (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      approved_version INTEGER NOT NULL,
      approved_by TEXT NOT NULL,     -- email
      approved_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (nest_id, node_id)
    );
  `);

  // ─── Idempotent column adds (schema evolution) ───

  // Per-nest stewardship toggle (default: off — new docs auto-approved)
  const nestCols = (db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!nestCols.includes("stewardship_enabled")) {
    db.exec("ALTER TABLE nests ADD COLUMN stewardship_enabled INTEGER NOT NULL DEFAULT 0");
  }
  // How a reviewer closed a review: "changes" (sent back, expected to return)
  // or "reject" (declined for good). NULL on older rows, which read as changes.
  const rrCols = (db.prepare("PRAGMA table_info(review_requests)").all() as Array<{ name: string }>).map((c) => c.name);
  if (rrCols.length && !rrCols.includes("resolution_kind")) {
    db.exec("ALTER TABLE review_requests ADD COLUMN resolution_kind TEXT");
  }
  // Imported flag — set when a nest was created by importing a folder (its
  // files are copied into <DATA_ROOT>/nests/<id>). Drives the "Imported" badge
  // and flat document discovery (markdown anywhere, not just nodes/).
  if (!nestCols.includes("is_imported")) {
    db.exec("ALTER TABLE nests ADD COLUMN is_imported INTEGER NOT NULL DEFAULT 0");
  }

  // Per-nest self-approve bypass (default: off — separation of duties enforced).
  // When on, the submitter may approve their own version. See CU-86ahn99dg.
  if (!nestCols.includes("allow_self_approve")) {
    db.exec("ALTER TABLE nests ADD COLUMN allow_self_approve INTEGER NOT NULL DEFAULT 0");
  }

  // Prime documents: a per-doc / per-tag escalation that forces the full
  // draft → pending → approved cycle even when the actor would otherwise
  // auto-publish. `prime_only_review` flips the governed nest's default from
  // "review everything" to "review only prime docs"; off by default so
  // existing governed nests keep their current posture on upgrade.
  if (!nestCols.includes("prime_only_review")) {
    db.exec("ALTER TABLE nests ADD COLUMN prime_only_review INTEGER NOT NULL DEFAULT 0");
  }
  if (!nestCols.includes("prime_tags")) {
    db.exec("ALTER TABLE nests ADD COLUMN prime_tags TEXT NOT NULL DEFAULT 'prime-document'");
  }

  // Creator reviews their documents: on create, the author becomes the
  // document's reviewer steward and v1 publishes. Off by default so a governed
  // nest keeps routing new documents to its assigned reviewers on upgrade.
  if (!nestCols.includes("creator_is_reviewer")) {
    db.exec("ALTER TABLE nests ADD COLUMN creator_is_reviewer INTEGER NOT NULL DEFAULT 0");
  }

  // Freshness stamp for node_index (migration 036). NULL means "rebuild before
  // answering" — the state every existing nest starts in on upgrade, and the
  // state any write we could not mirror puts it back into.
  if (!nestCols.includes("index_synced_at")) {
    db.exec("ALTER TABLE nests ADD COLUMN index_synced_at TEXT");
  }

  // Push Confirmation Gate (superadmin). When on, an agent write (POST
  // /nests/:id/publish) is HELD as a pending_pushes row instead of applying —
  // it lands only after a reviewer confirms in the web UI. Default 0 keeps
  // today's immediate-apply behaviour. Superadmin-set only (isServerAdminUserId
  // gates the settings field); mirrors allow_self_approve above.
  if (!nestCols.includes("require_push_confirmation")) {
    db.exec(
      "ALTER TABLE nests ADD COLUMN require_push_confirmation INTEGER NOT NULL DEFAULT 0",
    );
  }
  // Public Docs Reader Mode — a superadmin-enabled, read-only public docs view.
  // `reader_mode` off by default; `reader_home_node` names the designated
  // landing/hub node (nullable — resolved by convention when unset).
  if (!nestCols.includes("reader_mode")) {
    db.exec("ALTER TABLE nests ADD COLUMN reader_mode INTEGER NOT NULL DEFAULT 0");
  }
  if (!nestCols.includes("reader_home_node")) {
    db.exec("ALTER TABLE nests ADD COLUMN reader_home_node TEXT");
  }

  // Per-nest reader branding (CU-wdqcq02ptm): one validated JSON document —
  // logo, banner, colors, site title, footer, favicon. NULL = unbranded, which
  // renders exactly as before. See src/shared/branding.ts.
  if (!nestCols.includes("branding_json")) {
    db.exec("ALTER TABLE nests ADD COLUMN branding_json TEXT");
  }

  // Admin flag on users (first PromptOwl-authed user becomes the server admin)
  const userCols = (db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!userCols.includes("is_admin")) {
    db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
  }
  // Pending-claim flag — set to 1 when admin invites by email / shares
  // a nest / assigns a steward and the row was created server-side with
  // a random password. Register endpoint flips this to 0 when the real
  // user claims the email with their own password.
  if (!userCols.includes("is_invited")) {
    db.exec("ALTER TABLE users ADD COLUMN is_invited INTEGER NOT NULL DEFAULT 0");
  }

  // Defensive backfill for stewards columns. The CREATE TABLE above and
  // migration 002 below both declare can_approve / can_reject, but some
  // legacy DBs in the wild ended up with a stewards table missing these
  // columns (002 rebuild was skipped via schema_migrations while the
  // original table was an earlier shape). Guard with PRAGMA so this is
  // a no-op on clean DBs.
  const stewardCols = (
    db.prepare("PRAGMA table_info(stewards)").all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (stewardCols.length > 0) {
    if (!stewardCols.includes("can_approve")) {
      db.exec(
        "ALTER TABLE stewards ADD COLUMN can_approve INTEGER NOT NULL DEFAULT 1",
      );
    }
    if (!stewardCols.includes("can_reject")) {
      db.exec(
        "ALTER TABLE stewards ADD COLUMN can_reject INTEGER NOT NULL DEFAULT 1",
      );
    }
  }

  // ─── Versioned migrations ───
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const hasMigration = (id: string): boolean =>
    !!db
      .prepare("SELECT id FROM schema_migrations WHERE id = ?")
      .get(id);

  const recordMigration = (id: string) =>
    db
      .prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)")
      .run(id);

  // A migration that ran under an old id is recorded under its new one too,
  // before anything runs: it is not run again, and the status page's
  // migration head (ops/status.ts) is not left behind.
  for (const [id, before] of Object.entries(RENUMBERED_MIGRATIONS)) {
    if (!hasMigration(id) && before.some(hasMigration)) recordMigration(id);
  }

  // 002: PromptOwl parity — role set, tag/email normalization, node_tag_index
  if (!hasMigration("002_steward_parity")) {
    db.transaction(() => {
      // Rebuild stewards with new CHECK: role IN (editor|reviewer|viewer)
      // and add node_tag_index for SQL-joined tag resolution.
      db.exec(`
        CREATE TABLE stewards_new (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          scope TEXT NOT NULL CHECK(scope IN ('document', 'tag', 'nest')),
          node_pattern TEXT,
          tag_name TEXT,
          user_email TEXT NOT NULL,
          user_id TEXT REFERENCES users(id),
          role TEXT NOT NULL DEFAULT 'reviewer'
            CHECK(role IN ('editor', 'reviewer', 'viewer')),
          assigned_by TEXT NOT NULL,
          assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
          is_active INTEGER NOT NULL DEFAULT 1
        );

        -- Copy rows; map legacy 'admin' role to 'reviewer', normalize tag_name + email.
        -- Legacy can_approve/can_reject columns are dropped here (role is now the sole signal).
        INSERT INTO stewards_new
          (id, nest_id, scope, node_pattern, tag_name, user_email, user_id,
           role, assigned_by, assigned_at, is_active)
        SELECT
          id, nest_id, scope, node_pattern,
          CASE
            WHEN tag_name IS NULL THEN NULL
            ELSE lower(ltrim(tag_name, '#'))
          END,
          lower(user_email),
          user_id,
          CASE role WHEN 'admin' THEN 'reviewer' ELSE role END,
          assigned_by, assigned_at, is_active
        FROM stewards;

        DROP TABLE stewards;
        ALTER TABLE stewards_new RENAME TO stewards;

        CREATE INDEX idx_stewards_nest ON stewards(nest_id);
        CREATE INDEX idx_stewards_email ON stewards(user_email);
        CREATE INDEX idx_stewards_scope ON stewards(nest_id, scope);
      `);

      // Partial unique indexes — one record per (nest, scope, target, email).
      db.exec(`
        CREATE UNIQUE INDEX idx_stewards_uniq_nest
          ON stewards(nest_id, user_email)
          WHERE scope = 'nest' AND is_active = 1;

        CREATE UNIQUE INDEX idx_stewards_uniq_document
          ON stewards(nest_id, node_pattern, user_email)
          WHERE scope = 'document' AND node_pattern IS NOT NULL AND is_active = 1;

        CREATE UNIQUE INDEX idx_stewards_uniq_tag
          ON stewards(nest_id, tag_name, user_email)
          WHERE scope = 'tag' AND tag_name IS NOT NULL AND is_active = 1;

        -- Resolution support indexes
        CREATE INDEX idx_stewards_tag_lookup
          ON stewards(nest_id, tag_name)
          WHERE scope = 'tag' AND is_active = 1;
        CREATE INDEX idx_stewards_doc_lookup
          ON stewards(nest_id, node_pattern)
          WHERE scope = 'document' AND is_active = 1;
      `);

      // Tag index — node -> tag mapping for fast SQL-joined resolution.
      db.exec(`
        CREATE TABLE IF NOT EXISTS node_tag_index (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          tag_name TEXT NOT NULL,
          PRIMARY KEY (nest_id, node_id, tag_name)
        );
        CREATE INDEX IF NOT EXISTS idx_node_tag_by_tag
          ON node_tag_index(nest_id, tag_name);
      `);

      // Backfill node_tag_index from existing node_versions.tags_json.
      // For each (nest_id, node_id), take the most recent version's tags.
      type VersionRow = { nest_id: string; node_id: string; tags_json: string | null };
      const rows = db
        .prepare(
          `SELECT nv.nest_id, nv.node_id, nv.tags_json
           FROM node_versions nv
           JOIN (
             SELECT nest_id, node_id, MAX(version) AS v
             FROM node_versions
             GROUP BY nest_id, node_id
           ) latest
             ON latest.nest_id = nv.nest_id
            AND latest.node_id = nv.node_id
            AND latest.v = nv.version`,
        )
        .all() as VersionRow[];

      const insertTag = db.prepare(
        "INSERT OR IGNORE INTO node_tag_index (nest_id, node_id, tag_name) VALUES (?, ?, ?)",
      );
      for (const row of rows) {
        if (!row.tags_json) continue;
        let tags: unknown;
        try {
          tags = JSON.parse(row.tags_json);
        } catch {
          continue;
        }
        if (!Array.isArray(tags)) continue;
        for (const raw of tags) {
          if (typeof raw !== "string") continue;
          const norm = raw.trim().replace(/^#+/, "").toLowerCase();
          if (norm) insertTag.run(row.nest_id, row.node_id, norm);
        }
      }

      recordMigration("002_steward_parity");
    })();
  }

  // 003: Sessions + single-key-per-user.
  //
  // Switching auth model: web sessions move to httpOnly cookies (new
  // `sessions` table). api_keys collapses to AT MOST ONE row per user —
  // the user's external-client credential, shown only at generate/rotate
  // time. Browser auth never reads/writes the api_key plaintext.
  //
  // Migration steps:
  //   1. Create `sessions` table.
  //   2. Collapse historic api_keys to one row per user (keep most
  //      recently used or created). Drops dozens of accumulated rows.
  //   3. Add UNIQUE index on api_keys.user_id so future writes can't
  //      accidentally create a second row.
  if (!hasMigration("003_sessions_and_single_api_key")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
          user_agent TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      `);

      // Keep the row most likely to be "active" (last_used_at, falling
      // back to created_at) per user; drop the rest.
      db.exec(`
        DELETE FROM api_keys
        WHERE id IN (
          SELECT id FROM (
            SELECT
              id,
              ROW_NUMBER() OVER (
                PARTITION BY user_id
                ORDER BY
                  COALESCE(last_used_at, '') DESC,
                  created_at DESC,
                  id DESC
              ) AS rn
            FROM api_keys
          )
          WHERE rn > 1
        );
      `);

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_user_unique
          ON api_keys(user_id);
      `);

      recordMigration("003_sessions_and_single_api_key");
    })();
  }

  // 004: license_cache.owner_email — bind admin claim to the PromptOwl
  // account that minted the license key.
  if (!hasMigration("004_license_cache_owner_email")) {
    db.transaction(() => {
      const cols = (
        db.prepare("PRAGMA table_info(license_cache)").all() as Array<{
          name: string;
        }>
      ).map((c) => c.name);
      if (!cols.includes("owner_email")) {
        db.exec("ALTER TABLE license_cache ADD COLUMN owner_email TEXT");
      }
      recordMigration("004_license_cache_owner_email");
    })();
  }

  // 005: anon-owned (ungoverned) nests default to public visibility.
  // Old rows were created with the schema default 'private', which hid
  // them from regular users in key mode even though the listNests path
  // still returned them — inconsistent state. One-shot backfill aligns
  // existing data with the new createNest default. Admin can flip
  // individual nests back to private via PATCH /nests/:id/visibility.
  if (!hasMigration("005_anon_nest_public_default")) {
    db.transaction(() => {
      db.prepare(
        "UPDATE nests SET visibility = 'public' WHERE user_id = ? AND visibility = 'private'",
      ).run(ANON_USER_ID);
      recordMigration("005_anon_nest_public_default");
    })();
  }

  // 006: add 'published' to node_versions.status CHECK. The no-stewards
  // save flow used to write two rows per edit (one 'approved' user row +
  // a system-author row mirroring the engine's publish bump). New flow
  // writes a single 'published' row at the engine's bumped version, so
  // governance numbering stays in lockstep with the on-disk frontmatter.
  // SQLite can't ALTER a CHECK in place — rebuild the table.
  if (!hasMigration("006_node_versions_published_status")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE node_versions_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          author TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK(status IN ('draft', 'pending_review', 'approved', 'published', 'rejected')),
          change_note TEXT,
          tags_json TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(nest_id, node_id, version)
        );
        INSERT INTO node_versions_new
          (id, nest_id, node_id, version, content_hash, author, status, change_note, tags_json, created_at)
        SELECT
          id, nest_id, node_id, version, content_hash, author, status, change_note, tags_json, created_at
        FROM node_versions;
        DROP TABLE node_versions;
        ALTER TABLE node_versions_new RENAME TO node_versions;
        CREATE INDEX idx_versions_node ON node_versions(nest_id, node_id);
      `);
      recordMigration("006_node_versions_published_status");
    })();
  }

  // 007: drop legacy can_approve/can_reject columns from stewards.
  // Role is now the sole signal (reviewer = approve+reject).
  // Skip cleanly if columns are already gone (fresh installs, or repeat runs).
  if (!hasMigration("007_drop_steward_capability_flags")) {
    const stewardCols = (
      db.prepare("PRAGMA table_info(stewards)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    const hasLegacyCols =
      stewardCols.includes("can_approve") || stewardCols.includes("can_reject");
    if (hasLegacyCols) {
      db.transaction(() => {
        if (stewardCols.includes("can_approve")) {
          db.exec("ALTER TABLE stewards DROP COLUMN can_approve");
        }
        if (stewardCols.includes("can_reject")) {
          db.exec("ALTER TABLE stewards DROP COLUMN can_reject");
        }
        recordMigration("007_drop_steward_capability_flags");
      })();
    } else {
      recordMigration("007_drop_steward_capability_flags");
    }
  }

  // 008: drop folder scope from stewards.
  //   - hard-delete any existing folder rows (path-prefix matching removed
  //     from resolver, so keeping them would orphan data the UI can't see)
  //   - drop folder-specific partial indexes
  //   - rebuild stewards with tightened CHECK constraint ('document','tag','nest')
  if (!hasMigration("008_drop_steward_folder_scope")) {
    db.transaction(() => {
      db.exec("DELETE FROM stewards WHERE scope = 'folder'");
      db.exec("DROP INDEX IF EXISTS idx_stewards_uniq_folder");
      db.exec("DROP INDEX IF EXISTS idx_stewards_folder_lookup");

      // Rebuild only if current CHECK still allows folder. PRAGMA table_info
      // doesn't expose CHECK text; inspect sqlite_master.
      const tbl = db
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='stewards'")
        .get() as { sql?: string } | undefined;
      if (tbl?.sql && tbl.sql.includes("'folder'")) {
        db.exec(`
          CREATE TABLE stewards_new (
            id TEXT PRIMARY KEY,
            nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
            scope TEXT NOT NULL CHECK(scope IN ('document', 'tag', 'nest')),
            node_pattern TEXT,
            tag_name TEXT,
            user_email TEXT NOT NULL,
            user_id TEXT REFERENCES users(id),
            role TEXT NOT NULL DEFAULT 'reviewer'
              CHECK(role IN ('editor', 'reviewer', 'viewer')),
            assigned_by TEXT NOT NULL,
            assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
            is_active INTEGER NOT NULL DEFAULT 1
          );
          INSERT INTO stewards_new
            (id, nest_id, scope, node_pattern, tag_name, user_email, user_id,
             role, assigned_by, assigned_at, is_active)
          SELECT
            id, nest_id, scope, node_pattern, tag_name, user_email, user_id,
            role, assigned_by, assigned_at, is_active
          FROM stewards;
          DROP TABLE stewards;
          ALTER TABLE stewards_new RENAME TO stewards;

          CREATE INDEX idx_stewards_nest ON stewards(nest_id);
          CREATE INDEX idx_stewards_email ON stewards(user_email);
          CREATE INDEX idx_stewards_scope ON stewards(nest_id, scope);
          CREATE UNIQUE INDEX idx_stewards_uniq_nest
            ON stewards(nest_id, user_email)
            WHERE scope = 'nest' AND is_active = 1;
          CREATE UNIQUE INDEX idx_stewards_uniq_document
            ON stewards(nest_id, node_pattern, user_email)
            WHERE scope = 'document' AND node_pattern IS NOT NULL AND is_active = 1;
          CREATE UNIQUE INDEX idx_stewards_uniq_tag
            ON stewards(nest_id, tag_name, user_email)
            WHERE scope = 'tag' AND tag_name IS NOT NULL AND is_active = 1;
          CREATE INDEX idx_stewards_tag_lookup
            ON stewards(nest_id, tag_name)
            WHERE scope = 'tag' AND is_active = 1;
          CREATE INDEX idx_stewards_doc_lookup
            ON stewards(nest_id, node_pattern)
            WHERE scope = 'document' AND is_active = 1;
        `);
      }
      recordMigration("008_drop_steward_folder_scope");
    })();
  }

  // 009: email is case-insensitive. Lowercase existing emails and enforce
  //   case-insensitive uniqueness so the same person can't become multiple
  //   user rows in different cases (which broke collaborator access + caused
  //   login lockouts — CU-wdqcpztrhf). Case-collision rows (two rows whose
  //   emails differ only in case) are NOT auto-merged — that would mean
  //   re-pointing api_keys / collaborators / sessions across users, which is
  //   unsafe to automate — they're logged for manual reconciliation instead.
  if (!hasMigration("009_lowercase_emails")) {
    db.transaction(() => {
      const collisions = db
        .prepare(
          `SELECT GROUP_CONCAT(email, ', ') AS emails
             FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1`,
        )
        .all() as Array<{ emails: string }>;
      for (const c of collisions) {
        console.warn(
          `[migration 009] case-collision user rows NOT auto-merged: ${c.emails} — reconcile manually (pick the row the person logs into; reset its password; ensure collaborator/steward grants point at that user_id).`,
        );
      }
      // Lowercase only the rows that won't collide with an existing row.
      db.exec(
        `UPDATE users SET email = LOWER(email)
           WHERE email <> LOWER(email)
             AND LOWER(email) NOT IN (
               SELECT LOWER(email) FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1
             )`,
      );
      // Enforce case-insensitive uniqueness going forward — but only when the
      // table is clean (a NOCASE unique index can't be built over remaining
      // collisions). Otherwise leave it and let the warning drive cleanup.
      const remaining = (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM (
               SELECT 1 FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1
             )`,
          )
          .get() as { c: number }
      ).c;
      if (remaining === 0) {
        db.exec(
          "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nocase ON users(email COLLATE NOCASE)",
        );
      } else {
        console.warn(
          `[migration 009] ${remaining} case-collision group(s) remain — skipping the NOCASE unique index until reconciled.`,
        );
      }
    })();
    recordMigration("009_lowercase_emails");
  }

  // 010: one-time-use store for PromptOwl SSO ticket IDs (jti). A ticket is
  // single-use — once its jti lands here it can't be replayed. expires_at
  // mirrors the ticket's exp so old rows can be pruned.
  if (!hasMigration("010_sso_used_jti")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sso_used_jti (
          jti TEXT PRIMARY KEY,
          used_at TEXT NOT NULL DEFAULT (datetime('now')),
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sso_used_jti_expires
          ON sso_used_jti(expires_at);
      `);
    })();
    recordMigration("010_sso_used_jti");
  }

  // 011: Collaboration comments (CU-wdqcpzudt3). A standalone annotation
  //   primitive — deliberately NOT part of the engine hash chain or version
  //   history. Comments are *about* a node, not a version of it: plain rows
  //   that carry attribution, thread, anchor to a highlighted span, and
  //   resolve. They feed the per-node activity log alongside reviews + edits.
  if (!hasMigration("011_comments")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS comments (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          version INTEGER,                 -- optional: comment pinned to a version
          anchor_start INTEGER,            -- optional: highlight span start (char offset)
          anchor_end INTEGER,              -- optional: highlight span end
          anchor_text TEXT,                -- optional: quoted highlighted text
          parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,  -- threading
          author TEXT NOT NULL,            -- email
          body TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open'
            CHECK(status IN ('open', 'resolved')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          resolved_by TEXT,                -- email
          resolved_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_comments_node
          ON comments(nest_id, node_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_comments_open
          ON comments(nest_id, node_id, status);
        CREATE INDEX IF NOT EXISTS idx_comments_thread
          ON comments(parent_id);
      `);
    })();
    recordMigration("011_comments");
  }

  // 012: merge case-colliding user rows that 009 deliberately left for manual
  //   reconciliation. 009 only builds the NOCASE-unique email index when the
  //   table is already clean; pre-existing collisions (e.g. Bob@x.com AND
  //   bob@x.com) make login and admin reset resolve DIFFERENT rows — so
  //   "rotate the password and they still can't log in" and re-adding never
  //   helps. This merges each collision group into one user (repointing keys,
  //   sessions, ownership, collaborators, stewards and every email-keyed
  //   attribution column), then builds the NOCASE unique index 009 skipped.
  if (!hasMigration("012_merge_case_colliding_users")) {
    db.transaction(() => {
      const { groups, merged } = mergeCaseCollidingUsers(db);
      if (merged > 0) {
        console.warn(
          `[migration 012] merged ${merged} duplicate user row(s) across ${groups} case-collision group(s).`,
        );
      }
      // Canonicalize any remaining mixed-case emails 009 left behind. After the
      // merge each LOWER(email) group has exactly one row, so this can't collide.
      db.exec(
        "UPDATE users SET email = LOWER(email) WHERE email <> LOWER(email)",
      );
      // Enforce case-insensitive uniqueness going forward (009 skipped it while
      // collisions remained).
      db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nocase ON users(email COLLATE NOCASE)",
      );
    })();
    recordMigration("012_merge_case_colliding_users");
  }

  // 019: document + folder sharing grants (CU-wdqcpzv656). A dedicated ACCESS
  //   model, distinct from stewardship (which is REVIEW governance). One row =
  //   "user has role on this document, or on everything under this folder
  //   prefix". Lets an owner/admin share a single doc or a folder with a
  //   person who isn't a nest-wide collaborator.
  if (!hasMigration("019_grants")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS grants (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          target_type TEXT NOT NULL CHECK(target_type IN ('document', 'folder')),
          target TEXT NOT NULL,        -- node id (document) or path prefix (folder)
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK(role IN ('read', 'write')),
          granted_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_grants_unique
          ON grants(nest_id, target_type, target, user_id);
        CREATE INDEX IF NOT EXISTS idx_grants_user ON grants(nest_id, user_id);
      `);
    })();
    recordMigration("019_grants");
  }

  // 013: deletion tombstones (CU-wdqcpzv219). DELETE /nodes purges every
  //   governance row for the node (so slug reuse works), which left external
  //   sync consumers (GitHub/GitBook mirrors) no way to learn a doc was
  //   removed. One tombstone row per (nest, node); re-deletion after a
  //   recreate updates it in place. GET /nests/:id/changes reads these.
  //   (Numbered 013 — 012 is reserved by the case-colliding-users merge on
  //   its own branch; ids are strings, arrival order doesn't matter.)
  if (!hasMigration("013_node_deletion_tombstones")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS node_deletions (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          deleted_by TEXT,
          deleted_at TEXT NOT NULL,
          PRIMARY KEY (nest_id, node_id)
        );
        CREATE INDEX IF NOT EXISTS idx_node_deletions_time
          ON node_deletions(nest_id, deleted_at);
      `);
    })();
    recordMigration("013_node_deletion_tombstones");
  }

  // 014: activity trace (CU-wdqcpzv21h). One row per API request and per MCP
  //   tool invocation so the server admin has a single place to audit what
  //   every client and agent did. Simple form by design: who, what, where,
  //   outcome, duration. Pruned on a rolling window (see trace-log.ts).
  if (!hasMigration("014_api_events")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('api', 'mcp')),
          method TEXT,                 -- HTTP method (api rows)
          path TEXT,                   -- request path (api rows)
          tool TEXT,                   -- tool name (mcp rows)
          nest_id TEXT,
          user_id TEXT,
          user_email TEXT,
          status INTEGER,              -- HTTP status (api rows)
          duration_ms INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_api_events_ts ON api_events(ts);
      `);
    })();
    recordMigration("014_api_events");
  }

  // 015: glossary definitions (CU-wdqcpzv2eg). A literal table-based
  //   ontology per nest: stewards define and articulate terms — existing
  //   tags or brand-new ones — and external runtimes (quant analysis jobs,
  //   agents) pull them in real time via GET /definitions?term=. One row
  //   per (nest, term), case-insensitive.
  if (!hasMigration("015_definitions")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS definitions (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          term TEXT NOT NULL,
          definition TEXT NOT NULL,
          linked_tag TEXT,               -- optional #tag this term maps to
          defined_by TEXT NOT NULL,      -- email
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_definitions_term
          ON definitions(nest_id, term COLLATE NOCASE);
      `);
    })();
    recordMigration("015_definitions");
  }

  // 016: workflow plane foundations (CU-wdqcpzv34u, "turing" track). Typed
  //   edges between nodes, with a steward-defined registry articulating what
  //   each connection MEANS (the definitions-table move, applied to
  //   relations). Feature-flagged: routes 404 unless FEATURE_WORKFLOW_PLANE
  //   is on, but the schema ships so flipping the flag needs no migration.
  //   Case-insensitive uniqueness via LOWER() (portable — NOT COLLATE
  //   NOCASE; keep in lockstep with migrations.postgres.ts).
  if (!hasMigration("016_workflow_edges")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS edge_types (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          direction TEXT NOT NULL DEFAULT 'directed'
            CHECK(direction IN ('directed', 'undirected')),
          is_flow INTEGER NOT NULL DEFAULT 0,   -- flow types form the DAG
          condition_schema TEXT,                -- JSON template | NULL
          color TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_edge_types_name
          ON edge_types(nest_id, LOWER(name));

        CREATE TABLE IF NOT EXISTS edges (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          from_node TEXT NOT NULL,
          to_node TEXT NOT NULL,
          -- RESTRICT (not CASCADE): the app refuses to delete an edge type
          -- while edges reference it; the DB backs that invariant instead of
          -- silently cascade-deleting live edges if the app check is bypassed.
          type_id TEXT NOT NULL REFERENCES edge_types(id) ON DELETE RESTRICT,
          condition_mode TEXT
            CHECK(condition_mode IN ('structured', 'nl', 'open')),
          condition TEXT,
          metadata TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(nest_id, from_node);
        CREATE INDEX IF NOT EXISTS idx_edges_to   ON edges(nest_id, to_node);
        CREATE INDEX IF NOT EXISTS idx_edges_type ON edges(nest_id, type_id);
      `);
    })();
    recordMigration("016_workflow_edges");
  }

  // 017: run records (CU-wdqcpzv363, "turing" track). One row per agent
  //   execution + an append-only step log — the operational trace that
  //   makes workflows replayable (reads are recorded as selector+hops;
  //   deterministic retrieval reproduces the identical read-set).
  if (!hasMigration("017_workflow_runs")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          agent_node TEXT NOT NULL,
          triggered_by TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running'
            CHECK(status IN ('running', 'succeeded', 'failed', 'cancelled')),
          inputs TEXT,
          trace TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_runs_nest ON runs(nest_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_runs_agent ON runs(nest_id, agent_node);

        CREATE TABLE IF NOT EXISTS run_steps (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          node_id TEXT,
          edge_id TEXT,
          action TEXT NOT NULL,
          detail TEXT,
          at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_steps ON run_steps(run_id, seq);
      `);
    })();
    recordMigration("017_workflow_runs");
  }

  // 018: sub-agent runs (CU-wdqcpzv3kp). parent_run_id links a nested run to
  //   the run that spawned it (the call tree); depth bounds recursion so the
  //   tree stays finite/haltable. Columns ship regardless of the
  //   FEATURE_SUBAGENT_RUNS flag (schema-first, flag gates behaviour).
  if (!hasMigration("018_subagent_runs")) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
        ALTER TABLE runs ADD COLUMN depth INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS idx_runs_parent ON runs(parent_run_id);
      `);
    })();
    recordMigration("018_subagent_runs");
  }

  // 020: server_settings — durable store for runtime-mutable server config (the
  //   admin Settings page values + the installed license key). Replaces writing
  //   these to a .env file under DATA_ROOT, which was lost on every Cloud Run
  //   rebuild (the container filesystem is ephemeral) and never shared across
  //   horizontally scaled instances. Loaded into process.env at boot.
  //     value        — the effective setting; NULL = explicitly cleared (tombstone)
  //     env_at_write — the deploy-env value in effect when the row was written,
  //                    so a redeploy that CHANGES the env is detected and takes
  //                    precedence (operator intent) while an unchanged env lets
  //                    the stored UI edit win. See db/settings.ts.
  if (!hasMigration("020_server_settings")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS server_settings (
          key TEXT PRIMARY KEY,
          value TEXT,
          env_at_write TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      recordMigration("020_server_settings");
    })();
  }

  // 020: interval schedules for the workflow plane. One row = "create a run
  //   for this agent every N minutes". The server loop (workflow/scheduler.ts)
  //   only inserts run rows on the interval; an external runner in poll mode
  //   executes them — the server itself never calls an LLM.
  if (!hasMigration("020_schedules")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schedules (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          agent_node TEXT NOT NULL,
          every_minutes INTEGER NOT NULL CHECK(every_minutes >= 5),
          enabled INTEGER NOT NULL DEFAULT 1,
          last_run_at TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_agent
          ON schedules(nest_id, agent_node);
      `);
    })();
    recordMigration("020_schedules");
  }

  // 021: schedule bounds — "run every N minutes UNTIL you've run K times".
  //   max_runs NULL = forever; runs_created counts firings; the scheduler
  //   auto-pauses the row when the bound is hit. This is the deterministic
  //   v1 of a goal condition; condition-based stopping (approve/metric)
  //   layers on later.
  if (!hasMigration("021_schedule_bounds")) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE schedules ADD COLUMN max_runs INTEGER;
        ALTER TABLE schedules ADD COLUMN runs_created INTEGER NOT NULL DEFAULT 0;
      `);
    })();
    recordMigration("021_schedule_bounds");
  }

  // 022: tools + HITL notify.
  //   nest_env — per-nest key/value store for tool credentials. Values are
  //     write-only through the API (masked on read); they travel to the
  //     runner inside the run bundle. NOT encrypted at rest — same trust
  //     domain as the nest content itself; document that honestly.
  //   watchers — "tag a person to a node": watchers of an agent (or of a
  //     document) get a notification row when a review request lands for
  //     the document / for the agent's output.
  //   notifications — the inbox rows behind /me/work; a Slack/webhook
  //     connector can drain these later without schema change.
  if (!hasMigration("022_tools_and_watchers")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS nest_env (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          updated_by TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (nest_id, key)
        );
        CREATE TABLE IF NOT EXISTS watchers (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          user_email TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_watchers_unique
          ON watchers(nest_id, node_id, user_email);
        CREATE TABLE IF NOT EXISTS notifications (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          user_email TEXT NOT NULL,
          kind TEXT NOT NULL,
          subject_id TEXT,
          message TEXT NOT NULL,
          created_at TEXT NOT NULL,
          read_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_user
          ON notifications(user_email, read_at, created_at);
      `);
    })();
    recordMigration("022_tools_and_watchers");
  }

  // 023: connectors — outbound channels as data, not code. One dispatch
  //   engine; each row = "when <events> happen in this nest, POST to
  //   <channel-formatted> <url>". url may be a literal https URL or an
  //   "env:KEY" reference into the same env store tools use — connectors
  //   are part of the tools layer, lego-style.
  if (!hasMigration("023_connectors")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS connectors (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          channel TEXT NOT NULL CHECK(channel IN ('slack', 'teams', 'webhook')),
          url TEXT NOT NULL,               -- https://… or env:KEY
          events TEXT NOT NULL,            -- JSON array of kinds, or ["*"]
          enabled INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_connectors_nest ON connectors(nest_id);
      `);
    })();
    recordMigration("023_connectors");
  }

  // 024: inbound trigger hooks — the listener face of the tools layer. One
  //   row = a tokenized public URL that creates a run for an agent. The
  //   preset decides the adapter: how to parse the caller's payload into run
  //   inputs, how to verify it (signing secret from the env store), and how
  //   to shape the ack (Slack wants {response_type,text} inside 3s).
  if (!hasMigration("024_trigger_hooks")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS trigger_hooks (
          id TEXT PRIMARY KEY,               -- the token (hk_…), capability auth
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          agent_node TEXT NOT NULL,
          preset TEXT NOT NULL CHECK(preset IN ('slack', 'teams', 'webhook')),
          enabled INTEGER NOT NULL DEFAULT 1,
          fire_count INTEGER NOT NULL DEFAULT 0,
          last_fired_at TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_hooks_nest ON trigger_hooks(nest_id);
      `);
    })();
    recordMigration("024_trigger_hooks");
  }

  // 025: atomic run claiming. Two pollers seeing the same unclaimed run and
  //   both executing it means duplicate side effects — the claim column is
  //   the mutex: UPDATE … WHERE claimed_by IS NULL, check rows-affected.
  if (!hasMigration("025_run_claims")) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE runs ADD COLUMN claimed_by TEXT;
        ALTER TABLE runs ADD COLUMN claimed_at TEXT;
      `);
    })();
    recordMigration("025_run_claims");
  }

  // 026: composite index for the per-nest trace view (CU-wdqcpzw3u6).
  //   GET /nests/:id/trace filters WHERE nest_id = ? and pages ORDER BY id
  //   DESC — with only idx_api_events_ts (migration 014) that's a full table
  //   scan per request, and with TRACE_RETENTION_DAYS=0 the table can grow
  //   unbounded. (nest_id, id) serves both the filtered COUNT and the
  //   newest-first page window in one index walk.
  if (!hasMigration("026_api_events_nest_index")) {
    db.transaction(() => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_api_events_nest_ts ON api_events(nest_id, id);
      `);
    })();
    recordMigration("026_api_events_nest_index");
  }

  // 027: teams (CU-wdqcpzw451). A reusable group primitive — a named set of
  //   members, each with a role — owned/managed by its creator. Sharing a team
  //   onto a nest records the team on `nests.shared_teams`; every member then
  //   resolves to their own member role on that nest (see resolveNestPermission
  //   / resolveUserRoles). Members are stored INLINE as a JSON roster rather
  //   than a join table so a team is fetched/managed as one row. Role lives on
  //   the member (uniform across every nest the team is shared to), not on the
  //   share. `nests.shared_teams` holds [{teamId, teamName}] — teamId is
  //   canonical, teamName a cached display label refreshed on team rename.
  if (!hasMigration("027_teams")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS teams (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          members TEXT NOT NULL DEFAULT '[]',   -- JSON [{userId, email, role}]
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_teams_owner ON teams(owner_id);
      `);
      const nestColsNow = (db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>).map((c) => c.name);
      if (!nestColsNow.includes("shared_teams")) {
        db.exec("ALTER TABLE nests ADD COLUMN shared_teams TEXT NOT NULL DEFAULT '[]'");
      }
    })();
    recordMigration("027_teams");
  }

  // 028: directory department on users (CU-wdqcpzwf2p). Captured from the
  //   OIDC `department` claim on every SSO login — upserted to the claim's
  //   value, cleared (NULL) when the claim is absent, so directory moves
  //   propagate on the next sign-in. Read by the optional dept:<slug>
  //   auto-tag on node create (OIDC_DEPARTMENT_TAGGING). Nullable: password
  //   users and IdPs that don't emit the claim simply never set it.
  if (!hasMigration("028_user_department")) {
    db.transaction(() => {
      const userColsNow = (db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name);
      if (!userColsNow.includes("department")) {
        db.exec("ALTER TABLE users ADD COLUMN department TEXT");
      }
    })();
    recordMigration("028_user_department");
  }

  // 029: DB-backed superadmins (CU-wdqcpzwf2n). One row = "this email is a
  //   server admin", granted from the UI/API. The effective superadmin set is
  //   access.yaml `super_admins` ∪ these rows (case-insensitive; emails are
  //   stored lowercased). access.yaml stays the authoritative bootstrap:
  //   file entries can never be revoked via the API (lockout safety) — this
  //   table only holds the grants made at runtime.
  if (!hasMigration("029_super_admins")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS super_admins (
          email TEXT PRIMARY KEY,          -- stored lowercased
          granted_by TEXT NOT NULL,        -- email of the granting admin
          granted_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
    })();
    recordMigration("029_super_admins");
  }

  // 031: provenance for imported teams (CU-wdqcpzwc6b). A team imported from
  //   PromptOwl records where it came from (`source`) and its id in that system
  //   (`external_id`), which is what makes a re-import update the same row
  //   instead of minting a duplicate — name is not a key, since either side can
  //   rename. Both columns are NULL on every hand-made team, which keeps the
  //   existing create/manage paths untouched. The unique index is partial so
  //   those NULL rows don't collide with each other, and is keyed by owner too:
  //   the same upstream team imported by two different people is two unrelated
  //   local teams, each owned by its importer.
  if (!hasMigration("031_team_source")) {
    db.transaction(() => {
      const teamCols = (
        db.prepare("PRAGMA table_info(teams)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (!teamCols.includes("source")) {
        db.exec("ALTER TABLE teams ADD COLUMN source TEXT");
      }
      if (!teamCols.includes("external_id")) {
        db.exec("ALTER TABLE teams ADD COLUMN external_id TEXT");
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_external
          ON teams(owner_id, source, external_id)
          WHERE external_id IS NOT NULL;
      `);
    })();
    recordMigration("031_team_source");
  }

  // 032: deletion requests (CU-wdqcpzxqcm). Deleting a node is a write-tier
  //   action, so everyone below it needs a way to flag stale content instead of
  //   asking in Slack. Deliberately NOT a row in review_requests: a flagged node
  //   is not under review, and reusing that table would trip the pending-review
  //   edit lock and the content-review feed. One pending row per (nest, node);
  //   an honoured request is purged with the node's other rows (see
  //   NODE_KEYED_TABLES), a declined one keeps the reviewer's note.
  if (!hasMigration("032_deletion_requests")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS deletion_requests (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          requested_by TEXT NOT NULL,      -- email
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'declined')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          resolved_by TEXT,                -- email
          resolved_at TEXT,
          resolution_note TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_requests_pending
          ON deletion_requests(nest_id, node_id) WHERE status = 'pending';
        CREATE INDEX IF NOT EXISTS idx_deletion_requests_nest
          ON deletion_requests(nest_id, status);
      `);
    })();
    recordMigration("032_deletion_requests");
  }

  // 033: a deletion request can target a whole folder or the nest, not just one
  //   document (CU-wdqcpzxqcm follow-up). `node_id` carries the target for all
  //   three — a node id, a folder path ("api/limits"), or the nest id — so the
  //   queue, notifications and resolve path stay one code path. The pending
  //   index gains target_type: a folder and a document can share a string.
  if (!hasMigration("033_deletion_request_targets")) {
    db.transaction(() => {
      const cols = (
        db
          .prepare("PRAGMA table_info(deletion_requests)")
          .all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (!cols.includes("target_type")) {
        db.exec(
          "ALTER TABLE deletion_requests ADD COLUMN target_type TEXT NOT NULL DEFAULT 'document'",
        );
      }
      db.exec(`
        DROP INDEX IF EXISTS idx_deletion_requests_pending;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_requests_pending
          ON deletion_requests(nest_id, target_type, node_id) WHERE status = 'pending';
      `);
    })();
    recordMigration("033_deletion_request_targets");
  }

  // 034: index behind /me/drafts. That query scans node_versions by author +
  //   status ('draft'/'rejected'); without this it's a full table scan on every
  //   dashboard load. Not in the base DDL because migration 006 rebuilds the
  //   table and would drop it on a fresh database.
  if (!hasMigration("034_versions_author_status_index")) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_versions_author_status
        ON node_versions(author, status);
    `);
    recordMigration("034_versions_author_status_index");
  }

  // 035: Undo 003's one-key-per-user cap.
  //
  // A single key made rotation destructive at a distance: a user who had
  // wired four clients and lost the plaintext had to rotate to get a
  // readable key, which silently killed all four. Many keys means one per
  // place, and rotating one leaves the others alone. The non-unique
  // idx_keys_user index (created above) still covers lookups by user.
  if (!hasMigration("035_multiple_api_keys_per_user")) {
    db.exec(`DROP INDEX IF EXISTS idx_api_keys_user_unique;`);
    recordMigration("035_multiple_api_keys_per_user");
  }

  // 036: node_index — the document list, in the database (CU-wdqcq00ar3).
  //
  // Document existence/title/type/tags/folder live only on disk, so every
  // listing re-walked the vault and parsed every file. On a Cloud Storage
  // mount each of those reads is a network round trip, which is the whole of
  // the localhost-fast / cloud-slow gap: the in-process discovery cache dies
  // with the instance, so the cloud pays the crawl and localhost never does.
  //
  // Disk stays the source of truth; this is a derived mirror, written through
  // on every document write and rebuilt from disk whenever nests.index_synced_at
  // is NULL. frontmatter_json carries the whole frontmatter so a row rehydrates
  // into the ContextNode shape every consumer already speaks; the plain columns
  // beside it exist only so folder grouping and type/status filters run in SQL.
  if (!hasMigration("036_node_index")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS node_index (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          folder TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL DEFAULT 'document',
          status TEXT NOT NULL DEFAULT 'draft',
          updated_at TEXT,
          frontmatter_json TEXT NOT NULL,
          PRIMARY KEY (nest_id, node_id)
        );
        CREATE INDEX IF NOT EXISTS idx_node_index_folder
          ON node_index(nest_id, folder);

        -- Which documents have an external edit staged against them.
        --
        -- Its own table rather than a node_index column: node_index rows are
        -- upserted with INSERT OR REPLACE on every document write, which
        -- resets any column the write does not carry — and a suggestion's
        -- existence has nothing to do with the document write that would
        -- clobber it. Kept in step at the three points that stage, approve or
        -- reject a suggestion, and refreshed wholesale by a rebuild.
        CREATE TABLE IF NOT EXISTS node_suggestions (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          PRIMARY KEY (nest_id, node_id)
        );
      `);
    })();
    recordMigration("036_node_index");
  }

  // 037: Publish — gated public hosting of a single document (CU-wdqcpzzp7y).
  //   `publish` holds one shareable /p/<slug> link per document with an access
  //   mode; `access_grant` is the per-publish record store (invite allow-list,
  //   one-time magic-link tokens, cookie sessions, and the view log), keyed by
  //   `kind`. Not in the base DDL — additive feature tables.
  if (!hasMigration("037_publish")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS publish (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          access_mode TEXT NOT NULL DEFAULT 'public'
            CHECK(access_mode IN ('public','email','code','invite')),
          code_hash TEXT,
          comments_enabled INTEGER NOT NULL DEFAULT 0,
          watermark INTEGER NOT NULL DEFAULT 0,
          no_download INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          expires_at TEXT,
          revoked_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_publish_slug ON publish(slug);
        CREATE INDEX IF NOT EXISTS idx_publish_nest ON publish(nest_id, node_id);

        CREATE TABLE IF NOT EXISTS access_grant (
          id TEXT PRIMARY KEY,
          publish_id TEXT NOT NULL REFERENCES publish(id) ON DELETE CASCADE,
          kind TEXT NOT NULL
            CHECK(kind IN ('invite','link','session','view')),
          email TEXT,
          token_hash TEXT,
          expires_at TEXT,
          used_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_access_grant_publish ON access_grant(publish_id, kind);
        CREATE INDEX IF NOT EXISTS idx_access_grant_token ON access_grant(token_hash);
      `);
    })();
    recordMigration("037_publish");
  }

  // 037b: the viewer overlays (watermark / no-download). Declared inline in the
  // CREATE TABLE above, so this ALTER only fires for a database that ran an
  // earlier build of 037 — same inline-plus-explicit-ALTER pattern the teams
  // and prime columns use.
  {
    const publishCols = (
      db.prepare("PRAGMA table_info(publish)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (publishCols.length && !publishCols.includes("watermark")) {
      db.exec("ALTER TABLE publish ADD COLUMN watermark INTEGER NOT NULL DEFAULT 0");
    }
    if (publishCols.length && !publishCols.includes("no_download")) {
      db.exec("ALTER TABLE publish ADD COLUMN no_download INTEGER NOT NULL DEFAULT 0");
    }
    // PO-1365: the per-link switch for the "Make your own nest" strip. On by
    // default, so every link made before it existed keeps showing the strip.
    if (publishCols.length && !publishCols.includes("show_invite")) {
      db.exec("ALTER TABLE publish ADD COLUMN show_invite INTEGER NOT NULL DEFAULT 1");
    }
  }

  // 038: archive a nest instead of deleting it (CU-wdqcpzy80h). One nullable
  //   timestamp — archiving is a date, not a state machine, and NULL is the
  //   whole "not archived" story, so every existing row is correct as-is.
  if (!hasMigration("038_nest_archive")) {
    const cols = (
      db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("archived_at")) {
      db.exec("ALTER TABLE nests ADD COLUMN archived_at TEXT");
    }
    recordMigration("038_nest_archive");
  }

  // 039: pinned nests (CU-wdqcq00d63). A pin is per PERSON per nest, not a
  //   property of the nest — two people sharing one nest pin different things —
  //   so it is its own table rather than a column. The composite primary key is
  //   the whole uniqueness rule (pinning twice is a no-op), and the nest FK
  //   cascades so a deleted nest takes its pins with it.
  if (!hasMigration("039_nest_pins")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS nest_pins (
          -- BOTH sides cascade, as grants and nest_collaborators do. Without it
          -- on user_id, deleting an account with a single pin fails the whole
          -- transaction on a foreign-key violation (foreign_keys is ON).
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, nest_id)
        );
        CREATE INDEX IF NOT EXISTS idx_nest_pins_user ON nest_pins(user_id);
      `);
    })();
    recordMigration("039_nest_pins");
  }

  // 040: Push Confirmation Gate. Held pushes + the per-key allowlist.
  //
  // pending_pushes carries the FULL staged push (payload_blob) so a confirm
  // applies it byte-for-byte later — the submitter is long gone by then.
  // push_allowlist is PER-API-KEY (never keyed on nest alone): key_id ''
  // means "any of that user's keys". A confirm with always_allow whitelists
  // the exact (nest_id, submitter_user_id, submitter_key_id) that pushed.
  if (!hasMigration("040_push_confirmation")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pending_pushes (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          submitter_user_id TEXT NOT NULL,
          submitter_key_id TEXT,
          submitter_label TEXT,
          submitter_email TEXT,
          doc_count INTEGER NOT NULL DEFAULT 0,
          manifest_json TEXT NOT NULL DEFAULT '[]',
          payload_blob TEXT NOT NULL,
          context_md TEXT,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'applied', 'rejected', 'expired')),
          created_at TEXT NOT NULL,
          decided_at TEXT,
          decided_by_user_id TEXT,
          applied_node_count INTEGER,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pending_pushes_nest_status
          ON pending_pushes(nest_id, status, created_at);

        CREATE TABLE IF NOT EXISTS push_allowlist (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          key_id TEXT NOT NULL DEFAULT '',
          created_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (nest_id, user_id, key_id)
        );
      `);
    })();
    recordMigration("040_push_confirmation");
  }
  // 041: widen nests.visibility to accept 'org'. 040 is skipped on purpose —
  // 040_push_confirmation is in flight on another branch, and ids are matched
  // by string, so the gap costs nothing and reusing 040 would collide.
  //
  // See widenNestVisibilityCheck for why this is a table rebuild and why the
  // pragma is toggled out here —
  // PRAGMA foreign_keys is a no-op inside a transaction, so doing it any other
  // way silently leaves enforcement ON and cascades the database away.
  if (!hasMigration("041_nest_visibility_org")) {
    widenNestVisibilityWithGuard(db);
    recordMigration("041_nest_visibility_org");
  }

  // 042: official community site connections (CU-wdqcq0247t). Extends the
  // single OFFICIAL_COMMUNITY_SSO_SECRET / PUBLIC_BASE_URL env-var pair to a
  // DB-backed list so an operator can trust SSO tickets from multiple
  // official sites, each with its own name/url/secret and an active flag.
  // Managed from Server Settings via /admin/community-sites; see
  // src/auth/community-sites.ts.
  if (!hasMigration("042_community_sites")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS community_sites (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          url TEXT NOT NULL UNIQUE,
          secret TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      recordMigration("042_community_sites");
    })();
  }

  // 043: node_suggestions carries the suggestion itself, not just a flag —
  // one row per staged external edit (id, who, when, source, hashes, note),
  // so the External Edits list and its badge are a SELECT and the UI can
  // tell an old suggestion from a new one. The old flag rows carried no id,
  // so the table is rebuilt empty and every nest's index is marked stale:
  // the next rebuild re-fills it from disk (node-index rebuild).
  if (!hasMigration("043_node_suggestion_details")) {
    db.transaction(() => {
      db.exec(`
        DROP TABLE IF EXISTS node_suggestions;
        CREATE TABLE node_suggestions (
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          suggestion_id TEXT NOT NULL,
          source TEXT NOT NULL,
          actor TEXT NOT NULL,
          detected_at TEXT NOT NULL,
          target_hash TEXT NOT NULL,
          proposed_hash TEXT NOT NULL,
          note TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (nest_id, node_id, suggestion_id)
        );
        CREATE INDEX IF NOT EXISTS idx_node_suggestions_nest_detected
          ON node_suggestions(nest_id, detected_at DESC);
        UPDATE nests SET index_synced_at = NULL;
      `);
      recordMigration("043_node_suggestion_details");
    })();
  }

  // 044: caller attribution (spec §9.4). One nullable JSON column per audit
  //   surface — the version a write sealed, and the activity trace every call
  //   lands on. Nullable and unindexed on purpose: `client` is an annotation
  //   nobody queries by, and NULL is the whole "not attributed" story, so every
  //   existing row is already correct. Never part of any hash.
  //
  //   Numbered 044, not 040: 040 is reserved for 040_push_confirmation, in
  //   flight on another branch (see the note on 041), and ids match by string.
  if (!hasMigration("044_client_attribution")) {
    for (const [table, col] of [
      ["node_versions", "client_json"],
      ["api_events", "client_json"],
    ] as const) {
      const cols = (
        db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (cols.length && !cols.includes(col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`);
      }
    }
    recordMigration("044_client_attribution");
  }

  // 045: headless publishing (CU-wdqcq0314u). `nests.headless` is the owner's
  // "API-only" switch; `users.is_service` marks the identity behind an access
  // key (no password, never listed as a person); `headless_readers` ties each
  // such identity to the one nest its key reads.
  if (!hasMigration("045_headless_publish")) {
    db.transaction(() => {
      const nestCols = (
        db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (!nestCols.includes("headless")) {
        db.exec("ALTER TABLE nests ADD COLUMN headless INTEGER NOT NULL DEFAULT 0");
      }
      const userCols = (
        db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (!userCols.includes("is_service")) {
        db.exec("ALTER TABLE users ADD COLUMN is_service INTEGER NOT NULL DEFAULT 0");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS headless_readers (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          key_id TEXT NOT NULL,
          label TEXT NOT NULL,
          created_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_headless_readers_nest ON headless_readers(nest_id);
      `);
    })();
    recordMigration("045_headless_publish");
  }

  // 046: attribute deletions (CU-wdqcq0314v). A delete purges every row tied
  //   to the node, so its tombstone is the only record left — which makes it
  //   where "which agent deleted this" has to live for the agent-activity
  //   stream. Same nullable, never-hashed annotation as 044. (045 is taken by
  //   045_mcp_oauth on another branch; ids match by string.)
  if (!hasMigration("046_deletion_client_attribution")) {
    const cols = (
      db.prepare(`PRAGMA table_info(node_deletions)`).all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (cols.length && !cols.includes("client_json")) {
      db.exec(`ALTER TABLE node_deletions ADD COLUMN client_json TEXT`);
    }
    recordMigration("046_deletion_client_attribution");
  }

  // 047: document access events (CU-wdqcq03aw2). Reads, retrievals and exports
  //   leave no version behind, and the activity trace (api_events) records a
  //   call but not which documents it returned — so "who pulled this doc" had
  //   no answer. One row per (actor, document, action), throttled at write time
  //   and pruned on the trace's retention window (access-log.ts). node_id is
  //   NULL for a whole-nest export. (045 is taken on other branches.)
  if (!hasMigration("047_node_access_events")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS node_access_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          nest_id TEXT NOT NULL,
          node_id TEXT,
          action TEXT NOT NULL CHECK(action IN ('read', 'retrieve', 'export')),
          surface TEXT NOT NULL CHECK(surface IN ('api', 'mcp')),
          user_id TEXT,
          user_email TEXT,
          client_json TEXT,
          detail TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_node_access_node
          ON node_access_events(nest_id, node_id, id);
        CREATE INDEX IF NOT EXISTS idx_node_access_nest
          ON node_access_events(nest_id, id);
        CREATE INDEX IF NOT EXISTS idx_node_access_ts ON node_access_events(ts);
      `);
    })();
    recordMigration("047_node_access_events");
  }

  // 048: license_cache.features_json — the named licence features PromptOwl
  // returns (CU-wdqcq03f2z), cached with the rest of the licence so an
  // outage keeps the same entitlements. NULL = PromptOwl sent none (tier
  // defaults apply). Numbered 048: 045 (MCP OAuth), 046 (#342) and 047 (#345)
  // are taken on in-flight branches, and ids match by string.
  if (!hasMigration("048_license_cache_features")) {
    const cols = (
      db.prepare("PRAGMA table_info(license_cache)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (cols.length && !cols.includes("features_json")) {
      db.exec("ALTER TABLE license_cache ADD COLUMN features_json TEXT");
    }
    recordMigration("048_license_cache_features");
  }

  // 049: license_cache.gateway_json — the license's LiteLLM key, encrypted.
  //   Was 046; renumbered after other branches merged 045-048, so numbers
  //   stay unique and in order.
  if (!hasMigration("049_license_cache_gateway")) {
    const cols = (
      db.prepare("PRAGMA table_info(license_cache)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("gateway_json")) {
      db.exec("ALTER TABLE license_cache ADD COLUMN gateway_json TEXT");
    }
    recordMigration("049_license_cache_gateway");
  }

  // 050: agent read log — which version a read was served, and which agent
  //   made it. node_access_events.version is the version the caller actually
  //   got (NULL where the surface hands back no single version); .agent is the
  //   caller's self-reported agent (client.agent, §9.4), split out of
  //   client_json so "what did agent X read" is an indexed filter. Existing
  //   rows are backfilled from client_json. nests.access_log_enabled (default
  //   ON) lets an owner turn read logging off for a nest.
  if (!hasMigration("050_agent_read_log")) {
    const accessCols = (
      db.prepare("PRAGMA table_info(node_access_events)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    const nestCols050 = (
      db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    db.transaction(() => {
      if (accessCols.length && !accessCols.includes("version")) {
        db.exec("ALTER TABLE node_access_events ADD COLUMN version INTEGER");
      }
      if (accessCols.length && !accessCols.includes("agent")) {
        db.exec("ALTER TABLE node_access_events ADD COLUMN agent TEXT");
        db.exec(`
          UPDATE node_access_events
             SET agent = LOWER(json_extract(client_json, '$.agent'))
           WHERE client_json IS NOT NULL AND json_valid(client_json)
             AND json_type(client_json, '$.agent') = 'text'
        `);
      }
      if (accessCols.length) {
        db.exec(
          "CREATE INDEX IF NOT EXISTS idx_node_access_agent ON node_access_events(nest_id, agent, id)",
        );
      }
      if (!nestCols050.includes("access_log_enabled")) {
        db.exec("ALTER TABLE nests ADD COLUMN access_log_enabled INTEGER NOT NULL DEFAULT 1");
      }
    })();
    recordMigration("050_agent_read_log");
  }

  // 051: saved Board views (CU-wdqcq03xn2). One row per named board on a nest;
  //   the view itself (dimension, columns, filter, per-column card rank) is a
  //   JSON blob the UI owns — board-routes.ts validates its shape. private=1
  //   boards are visible only to created_by. 050 is taken on another branch.
  if (!hasMigration("051_boards")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        created_by TEXT NOT NULL,
        private INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_boards_nest ON boards(nest_id, position);
    `);
    recordMigration("051_boards");
  }

  // 052: nests.done_tags — which board column tags mean "completed" for a
  //   task (CU-wdqcq03xn2). Moving a task into one stamps completed_at; out of
  //   one clears it. Comma list like prime_tags; defaults to "done".
  if (!hasMigration("052_nest_done_tags")) {
    const cols = (
      db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("done_tags")) {
      db.exec("ALTER TABLE nests ADD COLUMN done_tags TEXT NOT NULL DEFAULT 'done'");
    }
    recordMigration("052_nest_done_tags");
  }

  // 055: access requests (CU-wdqcq041jn). Someone who can SEE a document,
  //   folder or nest but not change it asks for write access instead of hitting
  //   a dead-end 403; a nest owner/admin approves (which grants through the
  //   existing share/collaborator paths) or denies with a note. One pending row
  //   per (nest, requester, target); resolved rows stay as the record, and the
  //   latest one is what the next refusal shows ("pending" / "denied").
  if (!hasMigration("055_access_requests")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS access_requests (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          requested_by TEXT NOT NULL,      -- email, for display and inbox rows
          target_type TEXT NOT NULL CHECK(target_type IN ('node', 'folder', 'nest')),
          target_id TEXT NOT NULL,         -- node id, folder path, or the nest id
          level TEXT NOT NULL DEFAULT 'write' CHECK(level IN ('read', 'write')),
          note TEXT,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'approved', 'denied')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          resolved_by TEXT,                -- email
          resolved_at TEXT,
          resolution_note TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_access_requests_pending
          ON access_requests(nest_id, requester_id, target_type, target_id)
          WHERE status = 'pending';
        CREATE INDEX IF NOT EXISTS idx_access_requests_nest
          ON access_requests(nest_id, status);
      `);
    })();
    recordMigration("055_access_requests");
  }

  // 053: license_cache.own_gateway_json — the licence's own-provider LiteLLM
  //   key (byok) and its model list, encrypted like gateway_json.
  if (!hasMigration("053_license_cache_own_gateway")) {
    const cols = (
      db.prepare("PRAGMA table_info(license_cache)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("own_gateway_json")) {
      db.exec("ALTER TABLE license_cache ADD COLUMN own_gateway_json TEXT");
    }
    recordMigration("053_license_cache_own_gateway");
  }

  // 054: metacognition agents (CU-wdqcq041jm). One row per agent node the
  //   SERVER runs as a persona: the persona's service identity (users.is_service
  //   = 1, no key, no password), and the run config (scope, caps, feeds, MCP
  //   servers) as a JSON blob metacognition/config.ts validates. created_by is
  //   the owner/admin whose access bounds what the persona may read and propose.
  if (!hasMigration("054_metacognition_agents")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS metacognition_agents (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        persona_user_id TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (nest_id, node_id)
      );
      -- One running server-executed run per agent, enforced atomically.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_one_server_run
        ON runs(nest_id, agent_node) WHERE status = 'running' AND claimed_by = 'server:metacognition';
    `);
    recordMigration("054_metacognition_agents");
  }

  // 056: MCP OAuth (was 045, then 053 on its branch; both taken on development) (CU-wdqcq02p06). Three tables behind MCP_OAUTH_ENABLED —
  // created unconditionally so turning the flag on needs no migration, but
  // inert while it is off.
  //
  // Secrets are stored as SHA-256 hashes, never in the clear, the same
  // discipline api_keys uses (src/auth/keys.ts): the values are 256 bits of
  // randomBytes, so a plain fast hash is the right storage primitive and
  // comparison is constant-time.
  if (!hasMigration("056_mcp_oauth")) {
    db.transaction(() => {
      db.exec(`
        -- A client is whatever registered with us: a CIMD https client_id, or
        -- a row minted by dynamic registration. redirect_uris is a JSON array.
        CREATE TABLE IF NOT EXISTS oauth_clients (
          client_id TEXT PRIMARY KEY,
          client_name TEXT NOT NULL,
          redirect_uris TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_seen_at TEXT
        );

        -- Authorization codes. Single use: consumed by setting used_at, which
        -- is what makes replay detectable rather than merely unlikely.
        -- code_challenge is PKCE S256 and is never optional here.
        CREATE TABLE IF NOT EXISTS oauth_codes (
          code_hash TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          redirect_uri TEXT NOT NULL,
          scope TEXT NOT NULL,
          code_challenge TEXT NOT NULL,
          resource TEXT,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires
          ON oauth_codes(expires_at);

        -- One row per grant. The access token is short-lived; the refresh
        -- token rotates on every use (OAuth 2.1 requires rotation for public
        -- clients, which CIMD and DCR both make us).
        CREATE TABLE IF NOT EXISTS oauth_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          client_id TEXT NOT NULL,
          client_name TEXT NOT NULL,
          access_token_hash TEXT NOT NULL UNIQUE,
          refresh_token_hash TEXT UNIQUE,
          scope TEXT NOT NULL,
          resource TEXT,
          expires_at TEXT NOT NULL,
          refresh_expires_at TEXT,
          revoked_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_used_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user
          ON oauth_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_oauth_tokens_access
          ON oauth_tokens(access_token_hash);
        CREATE INDEX IF NOT EXISTS idx_oauth_tokens_refresh
          ON oauth_tokens(refresh_token_hash);
      `);
    })();
    recordMigration("056_mcp_oauth");
  }

  // 064: task activity log. One row per interaction an agent (or a person)
  //   registers on a task — "working on it", "done", "blocked: …" — through
  //   MCP `context_task_log`, REST POST …/task-log or `ctx task log`. Attributed
  //   to the authenticated user; a call on an API key also records which key
  //   (id, label, prefix, whether it was nest-scoped), and the caller's §9.4
  //   `client` block rides in client_json like it does on node_versions.
  //   Outside the engine's hash chain on purpose — like comments, it is
  //   collaboration metadata, not document content.
  //
  //   Numbered 064: 056–061 are taken or reserved by open branches.
  if (!hasMigration("064_task_activity")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS task_activity (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          actor TEXT NOT NULL,             -- email of the authenticated user
          user_id TEXT,
          status TEXT CHECK(status IS NULL OR status IN ('working', 'done', 'blocked')),
          note TEXT NOT NULL,
          surface TEXT NOT NULL,           -- mcp | api
          api_key_id TEXT,
          api_key_label TEXT,
          api_key_prefix TEXT,
          key_scoped INTEGER NOT NULL DEFAULT 0,
          client_json TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_task_activity_node
          ON task_activity(nest_id, node_id, created_at);
      `);
    })();
    recordMigration("064_task_activity");
  }

  // 057: review SLA escalation (056 is MCP OAuth).
  //   `nests.review_sla_hours` is the per-nest SLA
  //   (NULL = off, the default — the escalation tick never looks at the nest).
  //   `review_requests.escalation_level` is the last rung a pending review was
  //   escalated to (0 = none yet; 1 tag reviewers, 2 nest reviewers, 3 nest
  //   owner) and `escalated_at` when that happened. Persisted on the request
  //   row so a restart never re-notifies a rung, and a resubmission (a new
  //   row) starts the ladder over. Plain ADD COLUMNs — no CHECK changes, so no
  //   table rebuild.
  if (!hasMigration("057_review_sla_escalation")) {
    db.transaction(() => {
      const nestCols = (
        db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (!nestCols.includes("review_sla_hours")) {
        db.exec("ALTER TABLE nests ADD COLUMN review_sla_hours INTEGER");
      }
      const reviewCols = (
        db.prepare("PRAGMA table_info(review_requests)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      if (!reviewCols.includes("escalation_level")) {
        db.exec(
          "ALTER TABLE review_requests ADD COLUMN escalation_level INTEGER NOT NULL DEFAULT 0",
        );
      }
      if (!reviewCols.includes("escalated_at")) {
        db.exec("ALTER TABLE review_requests ADD COLUMN escalated_at TEXT");
      }
    })();
    recordMigration("057_review_sla_escalation");
  }

  // 060: run back-links. A proposal (review_requests), comment
  //   (annotation_comments) or access request an agent run produced carries
  //   that run's id, so the UI can say "agent run <id>" and open the trace.
  //   Nullable: people's rows have no run.
  if (!hasMigration("060_run_links")) {
    db.transaction(() => {
      const hasRunId = (table: string) =>
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === "run_id");
      if (!hasRunId("review_requests")) db.exec("ALTER TABLE review_requests ADD COLUMN run_id TEXT");
      if (!hasRunId("annotation_comments")) db.exec("ALTER TABLE annotation_comments ADD COLUMN run_id TEXT");
      if (!hasRunId("access_requests")) db.exec("ALTER TABLE access_requests ADD COLUMN run_id TEXT");
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_reviews_run ON review_requests(run_id) WHERE run_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_annot_comments_run ON annotation_comments(run_id) WHERE run_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_access_requests_run ON access_requests(run_id) WHERE run_id IS NOT NULL;
      `);
    })();
    recordMigration("060_run_links");
  }

  // 061: superadmin message log. Every message the server sends — email,
  //   Slack/Teams/connector webhooks, in-app notifications, persona comments —
  //   is recorded once at its choke point (notify/outbound-log.ts). Bodies are
  //   redacted and capped at write time; MESSAGE_LOG_STORE_BODIES=false keeps
  //   metadata only. message_log_views is the append-only audit of who read
  //   the log.
  if (!hasMigration("061_outbound_messages")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS outbound_messages (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,           -- email | slack | msteams | webhook | inbox | comment
        sender_kind TEXT NOT NULL DEFAULT 'system'
          CHECK(sender_kind IN ('human', 'persona', 'system')),
        sender_id TEXT,                  -- email / user id, or null for system
        recipients_json TEXT NOT NULL DEFAULT '[]',
        subject TEXT,
        body_redacted TEXT,
        status TEXT NOT NULL DEFAULT 'sent'
          CHECK(status IN ('sent', 'failed', 'skipped')),
        provider_id TEXT,
        error TEXT,
        nest_id TEXT,
        node_id TEXT,
        run_id TEXT,
        via_proxy INTEGER,               -- 1/0 when it left through HTTPS_PROXY; null = n/a
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_outbound_messages_created ON outbound_messages(created_at);
      CREATE INDEX IF NOT EXISTS idx_outbound_messages_channel ON outbound_messages(channel, created_at);
      CREATE INDEX IF NOT EXISTS idx_outbound_messages_status ON outbound_messages(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_outbound_messages_sender ON outbound_messages(sender_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_outbound_messages_nest ON outbound_messages(nest_id, created_at);
      CREATE TABLE IF NOT EXISTS message_log_views (
        id TEXT PRIMARY KEY,
        viewer_id TEXT NOT NULL,
        action TEXT NOT NULL,            -- list | detail | views
        filters_json TEXT,
        message_id TEXT,
        at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_message_log_views_at ON message_log_views(at);
    `);
    recordMigration("061_outbound_messages");
  }

  // 062: nest-level custom field definitions (056–061 are reserved by open
  //   branches). One row per field a nest admin or steward defines; the VALUES
  //   live on each node, in frontmatter `metadata.fields`, so they are
  //   versioned and hash-chained with the document (src/nodes/custom-fields.ts).
  //   options/default/applies_to are JSON. applies_to '["task"]' is the default;
  //   '["*"]' means every node type.
  if (!hasMigration("062_field_definitions")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS field_definitions (
        id TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        field_key TEXT NOT NULL,
        label TEXT NOT NULL,
        type TEXT NOT NULL,
        options_json TEXT NOT NULL DEFAULT '[]',
        required INTEGER NOT NULL DEFAULT 0,
        default_json TEXT,
        applies_to_json TEXT NOT NULL DEFAULT '["task"]',
        unit TEXT,
        preset TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_field_definitions_key
        ON field_definitions(nest_id, field_key);
      -- One time-in-status field per nest, enforced atomically.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_field_definitions_one_tis
        ON field_definitions(nest_id) WHERE type = 'time_in_status';
      -- Audit trail of definition changes (who, what, before → after).
      -- Definitions are plain config rows, so this is their history.
      CREATE TABLE IF NOT EXISTS field_definition_events (
        id TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        field_key TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
        actor_id TEXT,
        before_json TEXT,
        after_json TEXT,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_field_definition_events_nest
        ON field_definition_events(nest_id, at);
    `);
    recordMigration("062_field_definitions");
  }

  // 065: per-key capability — 'write' (full, historic behaviour) or 'read'
  // (read-only: blocked from every write/governance mutation, enforced
  // server-side at the REST guard and the MCP tool dispatch). DEFAULT 'write'
  // is deliberate backward-compat: every key that exists today keeps the exact
  // access it had, so no live integration breaks on upgrade. The column is
  // added to the base CREATE TABLE above for fresh DBs; this ALTER covers
  // databases created before capability existed. The PRAGMA guard keeps the
  // ALTER idempotent even for a fresh DB that already has the column inline.
  if (!hasMigration("065_api_key_capability")) {
    const cols = (db.prepare("PRAGMA table_info(api_keys)").all() as Array<{
      name: string;
    }>).map((c) => c.name);
    if (!cols.includes("capability")) {
      db.exec(
        "ALTER TABLE api_keys ADD COLUMN capability TEXT NOT NULL DEFAULT 'write'",
      );
    }
    recordMigration("065_api_key_capability");
  }

  // 066: per-key origin — 'manual' (the user minted it via /auth/keys) or
  // 'exchange' (PromptOwl minted it for them via /auth/keys/exchange). Lets the
  // exchange cap its own keys per nest without eating the user's own budget.
  // Same inline-column + PRAGMA-guarded ALTER pattern as 065.
  if (!hasMigration("066_api_key_origin")) {
    const cols = (db.prepare("PRAGMA table_info(api_keys)").all() as Array<{
      name: string;
    }>).map((c) => c.name);
    if (!cols.includes("origin")) {
      db.exec(
        "ALTER TABLE api_keys ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'",
      );
    }
    recordMigration("066_api_key_origin");
  }

  // 067: named systems (CU-wdqcq0538g). A system is a SERVICE identity
  // (users.is_service = 1, the same no-login identity headless access keys and
  // metacognition personas use, so every "people only" filter — seats,
  // teammates, people search, sessions, OIDC, PromptOwl tickets — already
  // excludes it). This table is what tells a system apart from those: its
  // display name, its capability on the nests it is granted (read → viewer,
  // write → editor collaborator rows) and who created it. created_by is
  // deliberately NOT a foreign key: the system belongs to its nest(s), so
  // removing the creator must neither cascade into it nor be blocked by it.
  if (!hasMigration("067_system_accounts")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS system_accounts (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        capability TEXT NOT NULL CHECK(capability IN ('read', 'write')),
        created_by TEXT,
        created_by_email TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    recordMigration("067_system_accounts");
  }

  // Public docs sites (CU-wdqcq05jhm). nest_sites holds a nest's site
  // settings — its custom domain (claimed with a DNS TXT token, served only
  // once verified) and its SEO settings as JSON. site_paths maps public paths
  // to documents: 'custom' is a URL the owner chose for a page; 'history' is
  // every path a page has been served at, so a renamed or moved page 301s
  // from its old URL instead of 404ing and losing its ranking.
  if (!hasMigration("068_nest_sites")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS nest_sites (
        nest_id TEXT PRIMARY KEY REFERENCES nests(id) ON DELETE CASCADE,
        domain TEXT,
        site_key TEXT UNIQUE,
        domain_token TEXT NOT NULL,
        domain_verified_at TEXT,
        settings TEXT NOT NULL DEFAULT '{}',
        indexnow_key TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS site_paths (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        node_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('custom', 'history')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (nest_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_site_paths_node ON site_paths(nest_id, node_id);
      CREATE INDEX IF NOT EXISTS idx_nest_sites_domain ON nest_sites(domain);
      -- One nest per live domain, enforced by the database, not a check-then-write.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_nest_sites_verified_domain ON nest_sites(domain) WHERE domain_verified_at IS NOT NULL;
    `);
    recordMigration("068_nest_sites");
  }

  // 069: a docs site's public_url is honoured only once its host is proven
  // with the same DNS TXT token as a custom domain (CU-wdqcq05jhm). Stores the
  // host that was proven, so changing public_url to another host un-verifies it.
  if (!hasMigration("069_site_public_url_host")) {
    const cols = (db.prepare("PRAGMA table_info(nest_sites)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes("public_url_host")) db.exec("ALTER TABLE nest_sites ADD COLUMN public_url_host TEXT");
    recordMigration("069_site_public_url_host");
  }

  // 070: CONTEXT.md revisions (CU-wdqcq05mty). The nest's operating
  // instructions are one file the engine overwrites in place, so this table is
  // their only history: every write — the Instructions page, `ctx push`, a
  // confirmed held push, MCP — records the full text it wrote. `seq` numbers a
  // nest's revisions 1, 2, 3… and is what a save names as its base, so two
  // editors can't silently overwrite each other.
  if (!hasMigration("070_instructions_revisions")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS instructions_revisions (
        id TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        content TEXT NOT NULL,
        author_email TEXT,
        note TEXT,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(nest_id, seq)
      );
    `);
    recordMigration("070_instructions_revisions");
  }

  // 071: document pins (CU-wdqcq02crw, experimental — EXPERIMENTAL_DOC_PINS).
  //   Two kinds in one table:
  //   - scope 'nest': an editorial pin, the nest's own — user_id NULL, ordered
  //     by position. pinned_by is attribution only (an email, NOT a foreign
  //     key): the pin belongs to the nest, so removing the steward who made it
  //     must neither cascade into it nor be blocked by it.
  //   - scope 'user': a personal bookmark, user_id set, cascades with the user
  //     (the nest_pins pattern, migration 039).
  //   The CHECK is the "user_id is NULL iff scope = 'nest'" rule. Uniqueness is
  //   per scope, so it is two partial unique indexes — a PRIMARY KEY can't hold
  //   the COALESCE(user_id, '') the rule needs on either dialect. node_id is not
  //   a foreign key (documents live on disk; node_index is a rebuildable mirror
  //   whose full rescan would cascade every pin away): NODE_KEYED_TABLES purges
  //   the rows on delete and repoints them on move.
  if (!hasMigration("071_node_pins")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS node_pins (
          id TEXT PRIMARY KEY,
          nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          scope TEXT NOT NULL CHECK(scope IN ('nest', 'user')),
          user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          position INTEGER NOT NULL DEFAULT 0,
          pinned_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK ((scope = 'nest' AND user_id IS NULL) OR (scope = 'user' AND user_id IS NOT NULL))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_editorial
          ON node_pins(nest_id, node_id) WHERE scope = 'nest';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_personal
          ON node_pins(nest_id, node_id, user_id) WHERE scope = 'user';
        CREATE INDEX IF NOT EXISTS idx_node_pins_user ON node_pins(user_id);
      `);
    })();
    recordMigration("071_node_pins");
  }

  // 073: nests.always_include_tags (CU-wdqcq05rn0). Tags whose documents'
  //   APPROVED text is pushed to every agent and model that enters the nest
  //   (MCP initialize, context_init, Hootie, metacognition, run bundles). Comma
  //   list like prime_tags; defaults to "always-include". (072 is claimed by an
  //   open branch.)
  if (!hasMigration("073_nest_always_include_tags")) {
    const cols = (
      db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("always_include_tags")) {
      db.exec("ALTER TABLE nests ADD COLUMN always_include_tags TEXT NOT NULL DEFAULT 'always-include'");
    }
    recordMigration("073_nest_always_include_tags");
  }

  // 074: org contributors (CU-wdqcq05rz6). Numbered past 072 (nest plugins)
  // and 073 (always-include tags), both claimed by open branches.
  //   - nests.org_contributions: 'off' | 'drafts'. 'drafts' lets anyone in the
  //     organization create documents and propose edits on an org-visibility
  //     nest, always as drafts for review (src/shared/access.ts). Any other
  //     value reads as off.
  //   - nests.org_domains: JSON array of bare email domains. On a shared
  //     deployment it IS the org boundary (required to turn the setting on).
  //   - users.email_verified_at: when an identity provider (OIDC, token
  //     exchange, PromptOwl) last vouched for the address. A password sign-up
  //     never sets it, so a domain match can't be claimed by signing up as
  //     someone@their-domain.
  if (!hasMigration("074_org_contributions")) {
    const nestColumns = (db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!nestColumns.includes("org_contributions")) {
      db.exec("ALTER TABLE nests ADD COLUMN org_contributions TEXT NOT NULL DEFAULT 'off'");
    }
    if (!nestColumns.includes("org_domains")) {
      db.exec("ALTER TABLE nests ADD COLUMN org_domains TEXT");
    }
    const userColumns = (db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!userColumns.includes("email_verified_at")) {
      db.exec("ALTER TABLE users ADD COLUMN email_verified_at TEXT");
    }
    recordMigration("074_org_contributions");
  }

  // 075: node_index.manifest_json — each document's engine manifest entry, so
  // the index update and the checkpoint read the nest from here (see
  // indexedManifest). NULL on existing rows; the first write that finds one
  // flags the nest stale, and the rebuild fills them all in.
  if (!hasMigration("075_node_index_manifest")) {
    const cols = (db.prepare("PRAGMA table_info(node_index)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes("manifest_json")) {
      db.exec("ALTER TABLE node_index ADD COLUMN manifest_json TEXT");
    }
    recordMigration("075_node_index_manifest");
  }

  // 076: nest_write_jobs — writes whose checkpoint and index update still
  // have to run (src/nodes/seal-queue.ts). A row lives from the write until
  // its batch is sealed; whatever a restart leaves is sealed at boot.
  if (!hasMigration("076_nest_write_jobs")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS nest_write_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        published INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_nest_write_jobs_nest ON nest_write_jobs(nest_id, id);
    `);
    recordMigration("076_nest_write_jobs");
  }

  // 077: nest_seal_leases — which instance seals a nest's queued writes. One
  // row per nest while a drain runs; expires_at (epoch ms) lets another
  // instance take over from one that died holding it.
  if (!hasMigration("077_nest_seal_leases")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS nest_seal_leases (
        nest_id TEXT PRIMARY KEY REFERENCES nests(id) ON DELETE CASCADE,
        owner TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
    recordMigration("077_nest_seal_leases");
  }

  // 078: task rules + ticket counters.
  //   - nests.task_rules: JSON (src/nodes/task-rules.ts) — exclusive tag
  //     namespaces, the default stage tag, and ticket numbering settings. NULL
  //     reads as "no rules", so existing nests behave exactly as before.
  //   - nest_ticket_counters: the last ticket number handed out per (nest,
  //     prefix). One row per prefix; the number is allocated by a single
  //     INSERT … ON CONFLICT DO UPDATE … RETURNING, so two writers can never be
  //     handed the same value (src/nodes/ticket-numbers.ts).
  if (!hasMigration("078_task_rules_ticket_counters")) {
    const cols = (
      db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("task_rules")) {
      db.exec("ALTER TABLE nests ADD COLUMN task_rules TEXT");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS nest_ticket_counters (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        prefix TEXT NOT NULL,
        last_value INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (nest_id, prefix)
      );
    `);
    recordMigration("078_task_rules_ticket_counters");
  }

  // 079: Surfaces core (conversation ↔ nest bindings with the two-flag guard,
  //   identity links, one-time link tokens and reviews, opt-outs, notices).
  //   The DDL is shared with Postgres (src/surfaces/schema-ddl.ts).
  if (!hasMigration("079_surfaces_core")) {
    db.transaction(() => {
      db.exec(surfacesS1Ddl("(datetime('now'))"));
    })();
    recordMigration("079_surfaces_core");
  }

  // 080: Surfaces ingestion (S2a): install secrets, OAuth state, event dedup,
  //   the encrypted buffer, windows/verdicts, fetch queue, proposals,
  //   fingerprints, counters, purge runs, spend budgets. Shared DDL with
  //   Postgres (src/surfaces/schema-ddl-s2a.ts).
  if (!hasMigration("080_surfaces_ingest")) {
    db.transaction(() => {
      db.exec(surfacesS2aDdl("(datetime('now'))"));
    })();
    recordMigration("080_surfaces_ingest");
  }

  // 081: Surfaces cards and commit (S2b): interaction idempotency, the commit
  //   audit, reviewer/conversation daily usage, personal (DM) nests, DM
  //   opt-outs, plus the card columns on proposals/items and the DM capture
  //   setting. Shared DDL with Postgres (src/surfaces/schema-ddl-s2b.ts).
  if (!hasMigration("081_surfaces_cards")) {
    db.transaction(() => {
      db.exec(surfacesS2bDdl("(datetime('now'))"));
      db.exec(surfacesS2bAlterSqlite());
    })();
    recordMigration("081_surfaces_cards");
  }
  // Guarded (re-review R3-L2): a database that ran an earlier 081 lacks
  // surface_personal_nests.sealed — add it (default sealed).
  {
    const pcols = db.prepare("PRAGMA table_info(surface_personal_nests)").all() as Array<{ name: string }>;
    if (pcols.length && !pcols.some((c) => c.name === "sealed")) {
      db.exec("ALTER TABLE surface_personal_nests ADD COLUMN sealed INTEGER NOT NULL DEFAULT 1");
    }
  }

  // 082: Surfaces seeds (S3, PRD §13): seed applications and apply claims,
  //   the seed_origin / seed_hash record of everything a seed wrote, org-mirror
  //   proposals made, and the default_seed / seed_library_nests settings.
  //   Shared DDL with Postgres (src/surfaces/schema-ddl-s3.ts).
  if (!hasMigration("082_surfaces_seeds")) {
    db.transaction(() => {
      db.exec(surfacesS3Ddl("(datetime('now'))"));
      db.exec(surfacesS3AlterSqlite());
    })();
    recordMigration("082_surfaces_seeds");
  }

  // 083: cached `summary` block text, keyed by its exact input set.
  if (!hasMigration("083_view_summaries")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS view_summaries (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        cache_key TEXT NOT NULL,
        text TEXT NOT NULL,
        refs TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (nest_id, cache_key)
      )
    `);
    recordMigration("083_view_summaries");
  }

  // 084: first-run onboarding (PO-1185): the welcome screen state per person,
  //   server-side distill jobs, and where a self-serve Slack install returns.
  //   Shared DDL with Postgres (src/onboarding/schema-ddl.ts).
  if (!hasMigration("084_onboarding")) {
    db.transaction(() => {
      db.exec(onboardingDdl("(datetime('now'))"));
      const cols = db.prepare("PRAGMA table_info(surface_oauth_states)").all() as Array<{ name: string }>;
      if (cols.length && !cols.some((c) => c.name === "return_to")) {
        db.exec("ALTER TABLE surface_oauth_states ADD COLUMN return_to TEXT");
      }
    })();
    recordMigration("084_onboarding");
  }
  // A database that ran 084 before its one-running-distill-per-person index
  // existed (this branch's own test servers) gets it here. Idempotent.
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_distill_jobs_one_running ON distill_jobs(user_id) WHERE status = 'running'");

  // 086: agent control room, CR1 (po-1186). The decision ledger is a view over
  //   runs, run steps and the Surfaces tables, so these are columns, not a new
  //   table. 084 and 085 are taken on open branches (onboarding, comment
  //   mentions); ids match by string.
  //   - runs.idempotency_key: one run per (nest, key) for an external agent's
  //     retried start; runs.external_ref: the caller's own id, shown, never
  //     trusted; runs.source: runner | external | server:metacognition |
  //     server:surfaces (backfilled from claimed_by / triggered_by).
  //   - runs.verdict / runs.reason_code: the strongest `decision` step's
  //     verdict, written with the step so the ledger can filter on it in SQL.
  //   - run_steps.client_key: one step per (run, key).
  //   - surface_windows.run_id: the listener's run for the window it judged,
  //     the run → window hop the ledger trace needs.
  if (!hasMigration("086_control_room_ledger")) {
    db.transaction(() => {
      const cols = (table: string) =>
        new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
      const runCols = cols("runs");
      if (!runCols.has("idempotency_key")) db.exec("ALTER TABLE runs ADD COLUMN idempotency_key TEXT");
      if (!runCols.has("source")) db.exec("ALTER TABLE runs ADD COLUMN source TEXT NOT NULL DEFAULT 'runner'");
      if (!runCols.has("external_ref")) db.exec("ALTER TABLE runs ADD COLUMN external_ref TEXT");
      if (!runCols.has("verdict")) db.exec("ALTER TABLE runs ADD COLUMN verdict TEXT");
      if (!runCols.has("reason_code")) db.exec("ALTER TABLE runs ADD COLUMN reason_code TEXT");
      if (!cols("run_steps").has("client_key")) db.exec("ALTER TABLE run_steps ADD COLUMN client_key TEXT");
      if (!cols("surface_windows").has("run_id")) db.exec("ALTER TABLE surface_windows ADD COLUMN run_id TEXT");
      db.exec(controlRoomLedgerIndexesAndBackfill());
    })();
    recordMigration("086_control_room_ledger");
  }

  // 090: a run's cost and tokens on the run (po-1186 CR1 review). Written
  //   with the trace at close (run-service closeRun), like `verdict`, so the
  //   ledger's totals and rollups aggregate in SQL instead of parsing every
  //   run's trace. Backfilled from the traces already stored.
  if (!hasMigration("090_control_room_run_totals")) {
    db.transaction(() => {
      const runCols = new Set((db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((c) => c.name));
      if (!runCols.has("est_cost_micros")) db.exec("ALTER TABLE runs ADD COLUMN est_cost_micros INTEGER");
      if (!runCols.has("tokens")) db.exec("ALTER TABLE runs ADD COLUMN tokens INTEGER");
      const set = db.prepare("UPDATE runs SET est_cost_micros = ?, tokens = ? WHERE id = ?");
      // Ids first, one trace at a time: better-sqlite3 refuses a write while an
      // iterate() cursor is open, and .all() of every trace could be large.
      const traceOf = db.prepare("SELECT trace FROM runs WHERE id = ?").pluck();
      const ids = db.prepare("SELECT id FROM runs WHERE trace IS NOT NULL AND est_cost_micros IS NULL").pluck().all() as string[];
      for (const id of ids) {
        const t = runTotals(traceOf.get(id) as string);
        set.run(t.costMicros, t.tokens, id);
      }
    })();
    recordMigration("090_control_room_run_totals");
  }

  // 093: context pull replay (po-1252). The access log already records one row
  //   per document a read handed over; these columns let the rows of one call
  //   be read back as one pull: pull_id groups them, seq is the document's
  //   place in the payload, hop/via say how far from a match it was and which
  //   document it was reached from (where the server ran the traversal), and
  //   bytes is the size of what was handed over. All NULL on older rows.
  if (!hasMigration("093_access_pull_trace")) {
    const accessCols093 = new Set(
      (db.prepare("PRAGMA table_info(node_access_events)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (accessCols093.size) {
      db.transaction(() => {
        if (!accessCols093.has("pull_id")) db.exec("ALTER TABLE node_access_events ADD COLUMN pull_id TEXT");
        if (!accessCols093.has("seq")) db.exec("ALTER TABLE node_access_events ADD COLUMN seq INTEGER");
        if (!accessCols093.has("hop")) db.exec("ALTER TABLE node_access_events ADD COLUMN hop INTEGER");
        if (!accessCols093.has("via")) db.exec("ALTER TABLE node_access_events ADD COLUMN via TEXT");
        if (!accessCols093.has("bytes")) db.exec("ALTER TABLE node_access_events ADD COLUMN bytes INTEGER");
        db.exec("CREATE INDEX IF NOT EXISTS idx_node_access_pull ON node_access_events(nest_id, pull_id)");
      })();
    }
    recordMigration("093_access_pull_trace");
  }

  // 094: caller attribution on comment-thread messages (PO-1179, agent team
  //   stream channels). Nullable `client_json`, like the version rows (044):
  //   the "<agent>, on behalf of <human>" label. A label, never an identity.
  //   085–093 are taken on open branches; ids match by string.
  if (!hasMigration("094_annotation_comment_client")) {
    const cols = (
      db.prepare("PRAGMA table_info(annotation_comments)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (cols.length && !cols.includes("client_json")) {
      db.exec("ALTER TABLE annotation_comments ADD COLUMN client_json TEXT");
    }
    recordMigration("094_annotation_comment_client");
  }

  // 085: the @mention index My Work reads (PO-1180, agent team stream S2).
  //   One row per person (or unresolved @handle) a comment-thread message
  //   names, written where the message is posted, so `/me/work` answers "which
  //   open threads tag me" from an index instead of scanning every thread's
  //   text. `mentioned_user_id` is set when the name resolved to an account
  //   (resolveMention, the same rule mention-notify uses); NULL means the
  //   handle named no person — an agent's handle, until agent principals exist
  //   (src/mentions/agent-mentions.ts). Rows go with their message, thread or
  //   nest (ON DELETE CASCADE). Nothing to backfill: My Work starts from the
  //   mentions made after the upgrade. Runs after 094 on purpose: 085 was
  //   reserved when development jumped to 086+; it depends on none of them.
  if (!hasMigration("085_comment_mentions")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS comment_mentions (
        id TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        thread_id TEXT NOT NULL REFERENCES annotation_threads(id) ON DELETE CASCADE,
        comment_id TEXT NOT NULL REFERENCES annotation_comments(id) ON DELETE CASCADE,
        mentioned_user_id TEXT,
        handle TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_comment_mentions_user ON comment_mentions(mentioned_user_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_comment_mentions_handle ON comment_mentions(handle) WHERE mentioned_user_id IS NULL;
      CREATE INDEX IF NOT EXISTS idx_comment_mentions_thread ON comment_mentions(thread_id);
    `);
    recordMigration("085_comment_mentions");
  }

  // 095: agent wake-up targets and their delivery ledger (PO-1181, agent team
  //   stream S3). `agent_webhooks` is the nest-level, admin-only map from an
  //   agent @handle to the runner URL an @mention of it is POSTed to, with the
  //   HMAC secret that signs each POST; both are stored encrypted
  //   (shared/secret-box). It is the stand-in until agent principals carry
  //   their own target (src/stream/agent-wake.ts setAgentWebhookResolver).
  //   `agent_wake_deliveries` holds one row per (message, handle) delivery,
  //   keyed by its idempotency key, so a retry never sends twice; it is also
  //   what the per-thread / per-handle rate fence counts.
  if (!hasMigration("095_agent_webhooks")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_webhooks (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        handle TEXT NOT NULL,
        url_enc TEXT NOT NULL,
        secret_enc TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (nest_id, handle)
      );
      CREATE TABLE IF NOT EXISTS agent_wake_deliveries (
        idempotency_key TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        handle TEXT NOT NULL,
        node_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        comment_id TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_wake_handle ON agent_wake_deliveries(nest_id, handle, created_at);
      CREATE INDEX IF NOT EXISTS idx_agent_wake_thread ON agent_wake_deliveries(thread_id, handle, created_at);
    `);
    recordMigration("095_agent_webhooks");
  }

  // 087: per-person marks for the agent team stream, and what a wake-up
  //   delivery ended as (PO-1190 / PO-1189, agent team stream S4).
  //   `stream_marks` is ONE small table for the two things a person marks:
  //     kind 'channel' — "I have read this channel up to `at`" (ref = the
  //       channel's node id). Unread counts are messages by other people
  //       after it; no row means nothing read yet.
  //     kind 'mention' — "I am done with my mention in this thread" (ref =
  //       the thread id). The mention leaves My Work until a later message in
  //       that thread names them again. `subject` is '' for the person, or
  //       the agent handle when they cleared it acting as that agent.
  //   Rows are the caller's own state: nothing here is shared or shown to
  //   anyone else. They go with the nest, and the nest is part of the key: a
  //   channel's node id (nodes/channels/general) repeats from nest to nest.
  //   `agent_wake_deliveries` gains `attempts` (a failed POST is retried),
  //   `finished_at` (when it reached its final status) and `event`
  //   ('agent.mention', or 'agent.test' for the panel's test button), so the
  //   webhooks panel can show each handle's last delivery.
  if (!hasMigration("096_stream_marks")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS stream_marks (
        user_id TEXT NOT NULL,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL,
        PRIMARY KEY (user_id, nest_id, kind, ref, subject)
      );
    `);
    const cols = (
      db.prepare("PRAGMA table_info(agent_wake_deliveries)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (cols.length) {
      if (!cols.includes("attempts")) db.exec("ALTER TABLE agent_wake_deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1");
      if (!cols.includes("finished_at")) db.exec("ALTER TABLE agent_wake_deliveries ADD COLUMN finished_at TEXT");
      if (!cols.includes("event")) db.exec("ALTER TABLE agent_wake_deliveries ADD COLUMN event TEXT NOT NULL DEFAULT 'agent.mention'");
    }
    recordMigration("096_stream_marks");
  }

  // 097: what a person or an agent can do to ONE channel message (PO-1196,
  //   team chat harness C1). Built on what exists:
  //     node_pins (071) gains `message_id` and `thread_id`: a channel's pinned
  //       messages are editorial pins (scope 'nest') on the channel node with
  //       the message set, and a person's saved messages are their personal
  //       pins (scope 'user') the same way — so the existing pin cascades
  //       (nest deleted, account removed, person leaves the nest) cover them.
  //       The two per-scope unique indexes now exclude message rows, which
  //       get their own.
  //     annotation_comments gains four nullable columns: `edited_at`, and the
  //       tombstone `deleted_at` / `deleted_by` (the login) / `deleted_reason`
  //       ('author' or 'moderation'). A deleted message keeps its row with a
  //       blank body, so the thread, its replies and the message's place in
  //       the timeline are kept.
  //   Two tables where nothing existed:
  //     message_reactions  one row per (message, emoji, person); `client_json`
  //                        keeps the agent that reacted, as a message row does.
  //     message_edits      the body each edit REPLACED (comments have no
  //                        version chain; node_versions is for nodes), so
  //                        earlier texts can be read back by members.
  //   Rows go with their message, thread or nest (ON DELETE CASCADE). Nothing
  //   to backfill.
  if (!hasMigration("097_channel_message_actions")) {
    const pinCols = (
      db.prepare("PRAGMA table_info(node_pins)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (pinCols.length) {
      if (!pinCols.includes("message_id")) db.exec("ALTER TABLE node_pins ADD COLUMN message_id TEXT");
      if (!pinCols.includes("thread_id")) db.exec("ALTER TABLE node_pins ADD COLUMN thread_id TEXT");
      db.exec(`
        DROP INDEX IF EXISTS idx_node_pins_editorial;
        DROP INDEX IF EXISTS idx_node_pins_personal;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_editorial
          ON node_pins(nest_id, node_id) WHERE scope = 'nest' AND message_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_personal
          ON node_pins(nest_id, node_id, user_id) WHERE scope = 'user' AND message_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_message_editorial
          ON node_pins(nest_id, message_id) WHERE scope = 'nest' AND message_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_message_personal
          ON node_pins(nest_id, message_id, user_id) WHERE scope = 'user' AND message_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_node_pins_message ON node_pins(message_id) WHERE message_id IS NOT NULL;
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS message_reactions (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        thread_id TEXT NOT NULL REFERENCES annotation_threads(id) ON DELETE CASCADE,
        comment_id TEXT NOT NULL REFERENCES annotation_comments(id) ON DELETE CASCADE,
        emoji TEXT NOT NULL,
        user_id TEXT NOT NULL,
        author TEXT NOT NULL,
        client_json TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (comment_id, emoji, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_message_reactions_user ON message_reactions(user_id, created_at);
      CREATE TABLE IF NOT EXISTS message_edits (
        id TEXT PRIMARY KEY,
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        comment_id TEXT NOT NULL REFERENCES annotation_comments(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        edited_by TEXT NOT NULL,
        client_json TEXT,
        replaced_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_message_edits_comment ON message_edits(comment_id, replaced_at);
    `);
    const cols = (
      db.prepare("PRAGMA table_info(annotation_comments)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (cols.length) {
      for (const col of ["edited_at", "deleted_at", "deleted_by", "deleted_reason"]) {
        if (!cols.includes(col)) db.exec(`ALTER TABLE annotation_comments ADD COLUMN ${col} TEXT`);
      }
    }
    recordMigration("097_channel_message_actions");
  }

  // 098: the team chat harness, slice C2 (PO-1197).
  //   One column: `nests.chat_enabled` — the nest's own chat switch (owner/
  //   admin; PATCH /nests/:id/chat/settings), kept like allow_self_approve.
  //   Everything else C2 adds lives in existing stores: conversations are
  //   nodes (nodes/conversations/<uuid>), their messages comment threads,
  //   their members the node's `grants` rows, the private marker a tag in
  //   `node_tag_index`, notification levels rows in `stream_marks`
  //   (kind 'notify'); presence and typing are in memory.
  if (!hasMigration("098_team_chat_c2")) {
    const nestCols098 = (db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!nestCols098.includes("chat_enabled")) db.exec("ALTER TABLE nests ADD COLUMN chat_enabled INTEGER NOT NULL DEFAULT 1");
    recordMigration("098_team_chat_c2");
  }

  // 099: agent profiles (team chat C7, PO-1198). The one stored thing about
  //   an agent: a description a nest owner or admin wrote. Everything else a
  //   profile shows is a query over what the server already keeps (webhooks,
  //   message attribution, review requests, node versions).
  if (!hasMigration("099_agent_profiles")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_profiles (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        handle TEXT NOT NULL,
        description TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (nest_id, handle)
      );
    `);
    // Reserved handles (hootie, nest, channel, here, everyone) can't have a
    // runner: a row saved before the rule would be woken by every @hootie.
    db.prepare("DELETE FROM agent_webhooks WHERE LOWER(handle) IN ('hootie', 'nest', 'channel', 'here', 'everyone')").run();
    recordMigration("099_agent_profiles");
  }

  // 100: hired agents (PO-1201, team chat C10). "Hire" creates the existing
  //   thing underneath — a metacognition agent, an agent webhook, a nest-scoped
  //   key — and the hired list is derived from those rows. Hootie is a server
  //   switch with no per-nest row, so a nest that hired it gets ONE row here;
  //   A key agent gets a row too, with `ref` = the api_keys id it minted: a
  //   key agent is one that was HIRED, never a personal key inferred from its
  //   label (security review). Nothing else is stored. Dismissed
  //   recommendations are the caller's own `stream_marks` rows (kind
  //   'recommendation'), no table of their own.
  if (!hasMigration("100_hired_agents")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS hired_agents (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        handle TEXT NOT NULL,
        hired_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        ref TEXT,
        PRIMARY KEY (nest_id, kind, handle)
      );
    `);
    recordMigration("100_hired_agents");
  }

  // 101: Surfaces binding history (po-1437): who started, paused, resumed,
  //   moved or removed a channel binding, when and why. Shared DDL with Postgres.
  if (!hasMigration("101_surface_binding_history")) {
    db.exec(surfacesBindingHistoryDdl("(datetime('now'))"));
    recordMigration("101_surface_binding_history");
  }

  // 102: who moved a document and who changed its tags (po-1400). Nothing to
  //   backfill: earlier moves were not recorded anywhere.
  if (!hasMigration("102_node_changes")) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS node_changes (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('moved', 'tags_changed')),
      actor TEXT NOT NULL,
      detail TEXT NOT NULL,
      client_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_node_changes_node
      ON node_changes(nest_id, node_id, created_at);
    `);
    recordMigration("102_node_changes");
  }

  // 103: recipes (PO-1411). A seed also writes a board, a channel and the
  //   nest's task stages, so surface_seed_items.kind takes three more values.
  //   SQLite can't alter a CHECK: rebuild the table when it has the old one.
  if (!hasMigration("103_seed_item_kinds")) {
    db.transaction(() => {
      const t = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='surface_seed_items'").get() as { sql?: string } | undefined;
      if (t?.sql && !t.sql.includes("'task_rules'")) db.exec(seedItemKindsRebuildSqlite("(datetime('now'))"));
    })();
    recordMigration("103_seed_item_kinds");
  }

  // 104: the nest a Slack "Link my account" click came from, so linking can share it.
  if (!hasMigration("104_surface_link_token_nest")) {
    db.exec("ALTER TABLE surface_link_tokens ADD COLUMN nest_id TEXT;");
    recordMigration("104_surface_link_token_nest");
  }

  // 105: a hired key agent's owner by user id (PO-1580), so an email change
  //   neither orphans it nor hands it to the next holder of the address.
  if (!hasMigration("105_hired_agent_owner_id")) {
    db.exec(`ALTER TABLE hired_agents ADD COLUMN hired_by_user_id TEXT; ${HIRED_AGENT_OWNER_BACKFILL}`);
    recordMigration("105_hired_agent_owner_id");
  }

  // 106: how many automatic judge runs may work at once across all servers (PO-1600).
  if (!hasMigration("106_surface_max_auto_judges")) {
    db.exec("ALTER TABLE surface_settings ADD COLUMN max_auto_judges INTEGER NOT NULL DEFAULT 3;");
    recordMigration("106_surface_max_auto_judges");
  }

  // 107: a private channel's own nest (PO-1555). One row links the nest to
  //   the channel node in its parent nest; who reads it is the channel's
  //   member list (grants) and the core resolver (shared/access.ts). The
  //   nest itself, its members and its documents live in the existing stores.
  if (!hasMigration("107_container_nests")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS container_nests (
        nest_id TEXT PRIMARY KEY REFERENCES nests(id) ON DELETE CASCADE,
        parent_nest_id TEXT NOT NULL,
        container_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        sync_pending INTEGER NOT NULL DEFAULT 0,
        sync_error TEXT,
        synced_at TEXT,
        UNIQUE (parent_nest_id, container_id)
      );
      CREATE INDEX IF NOT EXISTS idx_container_nests_parent ON container_nests(parent_nest_id);
    `);
    recordMigration("107_container_nests");
  }

  // 108: a schedule at a time of day (PO-1558): "Mondays 8:00" in the
  //   creator's zone. NULL at_time = the old every-N-minutes interval.
  if (!hasMigration("108_schedule_time_of_day")) {
    db.exec(`
      ALTER TABLE schedules ADD COLUMN at_time TEXT;
      ALTER TABLE schedules ADD COLUMN weekday INTEGER;
      ALTER TABLE schedules ADD COLUMN time_zone TEXT;
    `);
    recordMigration("108_schedule_time_of_day");
  }

  // 109 — a one-on-one's shared nest needs both people's yes (PO-1556). One
  //   row per dm: asked → on (both agreed) | declined (30-day cooldown) →
  //   stopped. The nest itself is a container_nests row of kind 'dm'.
  if (!hasMigration("109_container_nest_consents")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS container_nest_consents (
        parent_nest_id TEXT NOT NULL,
        container_id TEXT NOT NULL,
        status TEXT NOT NULL,
        asked_by TEXT NOT NULL,
        asked_at TEXT NOT NULL,
        answered_by TEXT,
        answered_at TEXT,
        agreed_at TEXT,
        stopped_by TEXT,
        stopped_at TEXT,
        declined_until TEXT,
        PRIMARY KEY (parent_nest_id, container_id)
      );
    `);
    recordMigration("109_container_nest_consents");
  }

  // 110: templates carry tables, views and artifacts (PO-1618), so
  //   surface_seed_items.kind takes three more values. Same rebuild as 103.
  if (!hasMigration("110_seed_item_carried_kinds")) {
    db.transaction(() => {
      const t = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='surface_seed_items'").get() as { sql?: string } | undefined;
      if (t?.sql && !t.sql.includes(`'${SEED_ITEM_NEWEST_KIND}'`)) db.exec(seedItemKindsRebuildSqlite("(datetime('now'))"));
    })();
    recordMigration("110_seed_item_carried_kinds");
  }

  // 111: an access request one member files
  //   for someone else, "ask an owner to invite Sal" after a mention (PO-1625).
  //   requester_id/requested_by stay the person who would get access;
  //   invited_by is the member who asked. Null on every request someone made
  //   for themselves.
  if (!hasMigration("111_access_request_invited_by")) {
    const cols = db.prepare("PRAGMA table_info(access_requests)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "invited_by")) db.exec("ALTER TABLE access_requests ADD COLUMN invited_by TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_access_requests_invited_by ON access_requests(nest_id, invited_by) WHERE invited_by IS NOT NULL;");
    recordMigration("111_access_request_invited_by");
  }

  // 115: which of a nest's three views, Chat, Documents or Stream, it opens on
  //   (PO-1627, One nest shape). One column, kept like chat_enabled; NULL is
  //   the default, Documents.
  if (!hasMigration("115_nest_opens_on")) {
    const nestCols115 = (db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!nestCols115.includes("opens_on")) db.exec("ALTER TABLE nests ADD COLUMN opens_on TEXT");
    recordMigration("115_nest_opens_on");
  }

  // 116: indexes for the review path (PO-1685). Every notifications query
  //   matches the person with LOWER(user_email), which idx_notifications_user
  //   (raw column) could not serve, so it is replaced; approve clears a
  //   review's inbox rows by subject_id inside the node write lock; and the
  //   document stream pages node_versions newest-first. Each was a full scan
  //   that grew with the server's history. Renumbered from 113 when it was
  //   stacked on development (115); ids are matched by their full string.
  if (!hasMigration("116_review_path_indexes")) {
    db.exec(`
      DROP INDEX IF EXISTS idx_notifications_user;
      CREATE INDEX IF NOT EXISTS idx_notifications_user_lower
        ON notifications(LOWER(user_email), read_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_notifications_subject ON notifications(subject_id);
      CREATE INDEX IF NOT EXISTS idx_versions_created ON node_versions(created_at, id);
    `);
    recordMigration("116_review_path_indexes");
  }

  // 117: Connect Slack (PO-1762). A person links their own Slack account with
  //   Sign in with Slack: link method `oauth`, the per-person DM switch, the
  //   sign-in state's purpose, nonce hash and PKCE verifier, the workspace
  //   name, and a unique index for one active link per person in a
  //   workspace. Same rebuild pattern as 103 for the CHECK.
  if (!hasMigration("117_surface_connect_slack")) {
    db.transaction(() => {
      const t = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='surface_identity_links'").get() as { sql?: string } | undefined;
      if (t?.sql && !t.sql.includes(`'${IDENTITY_LINK_NEWEST_METHOD}'`)) db.exec(identityLinksRebuildSqlite("(datetime('now'))"));
      for (const [table, column, type] of CONNECT_SLACK_SQLITE_COLUMNS) {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
      if (t?.sql) ensureActiveLinkPerUserIndexSqlite(db);
    })();
    recordMigration("117_surface_connect_slack");
  }

  // 117: what a Slack account link does to nest access (PO-1624): ask_owner
  //   (default), automatic (the PO-1576 behaviour) or off. Was 109 on its own
  //   PR, then 114; renumbered after rollup 3's 116 when the rollups were
  //   stacked (RENUMBERED_MIGRATIONS keeps a database that ran 114 from
  //   adding the column twice or re-running the backfill).
  if (!hasMigration("117_nest_slack_link_access")) {
    db.transaction(() => {
      db.exec(`ALTER TABLE nests ADD COLUMN slack_link_access TEXT NOT NULL DEFAULT 'ask_owner'; ${SLACK_LINK_ACCESS_BACKFILL}`);
    })();
    recordMigration("117_nest_slack_link_access");
  }

  // 118: Hootie's confirm cards (F8): a proposal is data, so a batch survives
  //   a restart and confirms on any instance until it expires.
  //   Was 108, 111, then 116_hootie_batches on preview builds; renumbered
  //   after rollups 3 and 4 (116, 117) when the rollups were stacked. The
  //   DDL is IF NOT EXISTS, so a database that ran it under an old id
  //   re-runs it harmlessly.
  if (!hasMigration("118_hootie_batches")) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS hootie_batches (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      items_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hootie_batches_user ON hootie_batches(user_id, expires_at);
    `);
    recordMigration("118_hootie_batches");
  }

  // 119: Home's per-person state for Hootie's briefing (PO-1654), on the
  //   person's existing Home row (user_onboarding): the last two Home visits
  //   (the "since your last visit" window), whether Hootie speaks first
  //   ('on' / 'off'; NULL = the server default HOOTIE_PROACTIVE), and the
  //   one cached summary paragraph with the key of the facts it was written
  //   from (served only while the facts hash to the same key).
  //   Was 107, then 119_hootie_home on preview builds; renumbered after
  //   118 when the rollups were stacked. A column a preview database already
  //   has (it ran an old id) is skipped, so it migrates again cleanly.
  if (!hasMigration("119_hootie_home")) {
    const have = new Set((db.prepare("PRAGMA table_info(user_onboarding)").all() as Array<{ name: string }>).map((c) => c.name));
    for (const col of ["home_seen_at", "home_prev_seen_at", "hootie_proactive", "brief_key", "brief_text"]) {
      if (!have.has(col)) db.exec(`ALTER TABLE user_onboarding ADD COLUMN ${col} TEXT`);
    }
    recordMigration("119_hootie_home");
  }
  // 120: chat membership rows left behind by people removed from a private
  //   nest (rollup 4 walk-through W-2). They kept the nest in the removed
  //   person's list as a share; every removal path now drops them as it
  //   happens (nests/lost-access.ts), and this clears the ones already there
  //   (walk-through 2 B-1: public-channel rows the person joined themselves too).
  //   Numbered after the stack's 118 (rollup 5) and 119 (rollup 7).
  if (!hasMigration("120_orphan_chat_memberships")) {
    db.exec(ORPHAN_CHAT_MEMBERSHIPS_BACKFILL);
    recordMigration("120_orphan_chat_memberships");
  }

  // 110: the distill page. `source_kind` and `error_code` on distill_jobs.
  if (!hasMigration("110_distill_sources")) {
    db.transaction(() => {
      const cols = new Set((db.prepare("PRAGMA table_info(distill_jobs)").all() as Array<{ name: string }>).map((c) => c.name));
      for (const [name, type] of DISTILL_JOB_COLUMNS) {
        if (!cols.has(name)) db.exec(`ALTER TABLE distill_jobs ADD COLUMN ${name} ${type}`);
      }
    })();
    recordMigration("110_distill_sources");
  }

  // 111: source connections (GitHub) and the state of a connect round.
  //   Shared DDL with Postgres (src/connections/schema-ddl.ts).
  if (!hasMigration("111_source_connections")) {
    db.exec(CONNECTIONS_DDL);
    recordMigration("111_source_connections");
  }

  // 112: saved distills with a schedule (src/distill/schedules.ts).
  //   Shared DDL with Postgres (src/distill/schema-ddl.ts).
  if (!hasMigration("112_distill_schedules")) {
    db.exec(DISTILL_SCHEDULES_DDL);
    recordMigration("112_distill_schedules");
  }

  // 113: a deleted distill schedule is kept until restored or deleted for good.
  if (!hasMigration("113_distill_schedule_deleted")) {
    db.transaction(() => {
      const cols = new Set((db.prepare("PRAGMA table_info(distill_schedules)").all() as Array<{ name: string }>).map((c) => c.name));
      for (const [name, type] of DISTILL_SCHEDULE_COLUMNS) {
        if (!cols.has(name)) db.exec(`ALTER TABLE distill_schedules ADD COLUMN ${name} ${type}`);
      }
    })();
    recordMigration("113_distill_schedule_deleted");
  }

  // 114: the schedule that started a distill job, for the run history of a schedule.
  if (!hasMigration("114_distill_job_schedule")) {
    db.transaction(() => {
      const cols = new Set((db.prepare("PRAGMA table_info(distill_jobs)").all() as Array<{ name: string }>).map((c) => c.name));
      for (const [name, type] of DISTILL_JOB_SCHEDULE_COLUMNS) {
        if (!cols.has(name)) db.exec(`ALTER TABLE distill_jobs ADD COLUMN ${name} ${type}`);
      }
      db.exec(DISTILL_JOB_SCHEDULE_INDEX);
    })();
    recordMigration("114_distill_job_schedule");
  }

  // 121: account-level inbox notices (PR #774 walk 1, W-1). A notice that is
  //   about the person, not about a nest they can still open ("You no longer
  //   have access to Juniper…"), is a notifications row with no nest. SQLite
  //   cannot drop NOT NULL in place, so the table is rebuilt; nothing
  //   references notifications, and its indexes are recreated as 116 left them.
  if (!hasMigration("121_account_notices")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE notifications_new (
          id TEXT PRIMARY KEY,
          nest_id TEXT REFERENCES nests(id) ON DELETE CASCADE,
          user_email TEXT NOT NULL,
          kind TEXT NOT NULL,
          subject_id TEXT,
          message TEXT NOT NULL,
          created_at TEXT NOT NULL,
          read_at TEXT
        );
        INSERT INTO notifications_new (id, nest_id, user_email, kind, subject_id, message, created_at, read_at)
          SELECT id, nest_id, user_email, kind, subject_id, message, created_at, read_at FROM notifications;
        DROP TABLE notifications;
        ALTER TABLE notifications_new RENAME TO notifications;
        CREATE INDEX IF NOT EXISTS idx_notifications_user_lower
          ON notifications(LOWER(user_email), read_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_notifications_subject ON notifications(subject_id);
      `);
    })();
    recordMigration("121_account_notices");
  }
  // 122: #general for every ordinary nest (PO-1853 EX-4). It writes channel
  //   nodes through the engine, so it runs at boot for both databases from
  //   channels/general.ts (migrateGeneralChannels), recorded under
  //   122 (GENERAL_MIGRATION in channels/general.ts).
  // 123: Approvals in Slack (PO-1762, PRD §A–C, E). One row per DM the Nest
  //   app sends about a review (the request with its buttons, a burst
  //   summary, the submitter's verdict), and the admin switch "Send approvals
  //   to people in Slack" (on by default). Shared DDL with Postgres
  //   (src/surfaces/schema-ddl-approvals.ts).
  //   Was 118_surface_approval_dms on this PR's preview builds; renumbered
  //   after the stack's 118 (rollup 5), 119 (rollup 7), 120 (rollup 4),
  //   121 (account notices) and 122 (#general channels).
  //   The DDL is IF NOT EXISTS and the column is checked before it is added,
  //   so a database that ran it under the old id re-runs it harmlessly.
  if (!hasMigration("123_surface_approval_dms")) {
    db.transaction(() => {
      db.exec(approvalDmsDdl("(datetime('now'))"));
      const [table, column, type] = APPROVAL_DM_SETTINGS_COLUMN;
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    })();
    recordMigration("123_surface_approval_dms");
  }
  // 124: Email a nest, rollup 1 (PRD §8). Opt-outs, cached welcome summaries,
  //   the durable ask counter (hootie_asks) and the nest email log. Shared
  //   DDL with Postgres (src/email-nest/schema-ddl.ts).
  if (!hasMigration("124_email_nest")) {
    db.exec(emailNestDdl());
    recordMigration("124_email_nest");
  }
  // 125: Email a nest, rollup 2 (PRD §8 rollup 2, prd-s4 §8). Reply
  //   addresses, the nest's email_replies switch, email modes (email_prefs,
  //   which takes over rollup 1's opt-outs), the gate's batches and daily
  //   counts, the inbox row's email columns, a person's time zone and when a
  //   session was last active in the app. Shared DDL with Postgres. The gate's
  //   start time is set once, from the JS clock.
  if (!hasMigration("125_email_gate")) {
    db.transaction(() => {
      addColumnsIfMissing(db, EMAIL_NEST_R2_COLUMNS);
      db.exec(emailNestR2Ddl());
      for (const step of emailNestR2Data(new Date().toISOString())) db.prepare(step.sql).run(...step.params);
    })();
    recordMigration("125_email_gate");
  }

  // 126: the first run's "Pick what this nest is for" (PO-1977): which recipe
  //   the person picked for the nest Create my nest made. Set by one
  //   conditional UPDATE before the apply, so two picks from two server
  //   processes cannot both pass and stack two recipes; cleared again when
  //   the apply fails, so the person can retry.
  if (!hasMigration("126_onboarding_recipe_pick")) {
    const have = new Set((db.prepare("PRAGMA table_info(user_onboarding)").all() as Array<{ name: string }>).map((c) => c.name));
    if (!have.has("recipe_pick")) db.exec("ALTER TABLE user_onboarding ADD COLUMN recipe_pick TEXT");
    recordMigration("126_onboarding_recipe_pick");
  }

  // 127: Memory rules (one Memory screen). Shared DDL with Postgres
  //   (src/memory/schema-ddl.ts): the rules, the nest budget and cap, the
  //   ledger; a digest's lines on its deletion request; a distill's source nest.
  if (!hasMigration("127_memory_rules")) {
    db.transaction(() => {
      db.exec(MEMORY_DDL);
      addColumnsIfMissing(db, MEMORY_COLUMNS);
    })();
    recordMigration("127_memory_rules");
  }

  // 128: covering index for the document list reads (PO-2058). The status,
  //   last-editor and authorship queries group node_versions per node and read
  //   version, author and status: served from the index, not the table.
  //   idx_versions_node is a prefix of UNIQUE(nest_id, node_id, version), so it goes.
  if (!hasMigration("128_node_versions_read_index")) {
    db.exec(`
      DROP INDEX IF EXISTS idx_versions_node;
      CREATE INDEX IF NOT EXISTS idx_versions_read
        ON node_versions(nest_id, node_id, version, author, status);
    `);
    recordMigration("128_node_versions_read_index");
  }

  // 129: node_index.assignee (PO-2058). My Work looks tasks up by this column
  //   instead of LIKE over every frontmatter. Existing rows are filled by the
  //   start-up backfill 009_backfill_node_index_assignee (JS lowercasing).
  if (!hasMigration("129_node_index_assignee")) {
    const cols = (db.prepare("PRAGMA table_info(node_index)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes("assignee")) db.exec("ALTER TABLE node_index ADD COLUMN assignee TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_node_index_assignee ON node_index(assignee, nest_id)");
    recordMigration("129_node_index_assignee");
  }

  // 130: node_versions(LOWER(author), nest_id, node_id) (PO-2107). My Work's
  //   `issues` finds the tasks a person wrote by their version author (any case),
  //   instead of reading every version of every visible nest.
  if (!hasMigration("130_node_versions_author_index")) {
    db.exec("CREATE INDEX IF NOT EXISTS idx_versions_author_lower ON node_versions(LOWER(author), nest_id, node_id)");
    recordMigration("130_node_versions_author_index");
  }

  // 131: Service desk (email to a nest's help address becomes a request).
  //   Shared DDL with Postgres (src/email-nest/schema-ddl.ts).
  if (!hasMigration("131_service_desk")) {
    db.exec(serviceDeskDdl());
    recordMigration("131_service_desk");
  }

  // 132: po-1223 — extend message_reactions to document stream posts
  //   (nest_id, node_id, version) without adding a parallel table.
  //   thread_id and comment_id become nullable; version is set for stream
  //   posts and NULL for comment/channel-message reactions. Partial unique
  //   indexes enforce one reaction per (target, emoji, user_id) for each kind.
  if (!hasMigration("132_message_reactions_doc_targets")) {
    // One transaction: a crash between the DROP and the RENAME must not leave no table.
    db.transaction(() => {
      const cols = (db.prepare("PRAGMA table_info(message_reactions)").all() as Array<{ name: string }>).map((c) => c.name);
      if (cols.length && !cols.includes("version")) {
        db.exec(`
          CREATE TABLE message_reactions_new (
            nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
            node_id TEXT NOT NULL,
            thread_id TEXT REFERENCES annotation_threads(id) ON DELETE CASCADE,
            comment_id TEXT REFERENCES annotation_comments(id) ON DELETE CASCADE,
            version INTEGER,
            emoji TEXT NOT NULL,
            user_id TEXT NOT NULL,
            author TEXT NOT NULL,
            client_json TEXT,
            created_at TEXT NOT NULL
          );
          INSERT INTO message_reactions_new (nest_id, node_id, thread_id, comment_id, version, emoji, user_id, author, client_json, created_at)
            SELECT nest_id, node_id, thread_id, comment_id, NULL, emoji, user_id, author, client_json, created_at
              FROM message_reactions;
          DROP TABLE message_reactions;
          ALTER TABLE message_reactions_new RENAME TO message_reactions;
        `);
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_message_reactions_comment_unique
          ON message_reactions(comment_id, emoji, user_id) WHERE comment_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_message_reactions_version_unique
          ON message_reactions(nest_id, node_id, version, emoji, user_id) WHERE comment_id IS NULL AND version IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_message_reactions_node_version
          ON message_reactions(nest_id, node_id, version) WHERE comment_id IS NULL AND version IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_message_reactions_user
          ON message_reactions(user_id, created_at);
      `);
      recordMigration("132_message_reactions_doc_targets");
    })();
  }

  // 133: po-2060 — 120 again. People removed while a nest was org or public
  //   kept their chat rows, and see the nest again once it is private.
  if (!hasMigration("133_orphan_chat_memberships_again")) {
    db.exec(ORPHAN_CHAT_MEMBERSHIPS_BACKFILL);
    recordMigration("133_orphan_chat_memberships_again");
  }

  // 134: po-2169 — one comment store. The `comments` table stays, unread, as
  //   the copy to fall back on.
  if (!hasMigration("134_unify_comments")) {
    db.transaction(() => {
      db.exec(unifyCommentsBackfill("sqlite"));
      recordMigration("134_unify_comments");
    })();
  }

  // 135: node_version_marks (po-2157). The highest version number a discard
  //   threw away, so it is never given out again. Its own table: node_index is
  //   a rebuildable mirror, and a rebuild would lose the number.
  if (!hasMigration("135_node_version_marks")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS node_version_marks (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        max_version INTEGER NOT NULL,
        PRIMARY KEY (nest_id, node_id)
      );
    `);
    recordMigration("135_node_version_marks");
  }

  // 136: license_cache.credits_json — the key owner's PromptOwl credit state
  //   (PO-1865), so an outage keeps the last known balance and links.
  if (!hasMigration("136_license_cache_credits")) {
    const cols = (
      db.prepare("PRAGMA table_info(license_cache)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!cols.includes("credits_json")) {
      db.exec("ALTER TABLE license_cache ADD COLUMN credits_json TEXT");
    }
    recordMigration("136_license_cache_credits");
  }

  // 137: Public reader comment model (CU-wdqcq01xc2). Adds per-nest
  //   public_comments posture ('off' | 'moderated', default 'off')
  //   and moderation/origin columns on annotation_threads & annotation_comments.
  if (!hasMigration("137_public_reader_comments")) {
    addColumnsIfMissing(db, [
      ["nests", "public_comments", "TEXT NOT NULL DEFAULT 'off'"],
      ["annotation_threads", "moderation_status", "TEXT NOT NULL DEFAULT 'approved'"],
      ["annotation_threads", "origin", "TEXT NOT NULL DEFAULT 'member'"],
      ["annotation_comments", "moderation_status", "TEXT NOT NULL DEFAULT 'approved'"],
      ["annotation_comments", "moderated_by", "TEXT"],
      ["annotation_comments", "moderated_at", "TEXT"],
      ["annotation_comments", "origin", "TEXT NOT NULL DEFAULT 'member'"],
    ]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_annot_comments_moderation
        ON annotation_comments(moderation_status);
    `);
    recordMigration("137_public_reader_comments");
  }
}

/**
 * Add each [table, column, type] that the table does not have yet. SQLite
 * has no ADD COLUMN IF NOT EXISTS, so a migration that may re-run checks
 * PRAGMA table_info first. New migrations use this instead of pasting the loop.
 */
export function addColumnsIfMissing(db: Database.Database, cols: ReadonlyArray<readonly [string, string, string]>): void {
  for (const [table, column, type] of cols) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!have.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

/**
 * `foreign_key_check` violations, counted per (child table, parent table,
 * constraint) — deliberately WITHOUT rowid, because the rebuild reassigns
 * rowids in `nests` and keying on them would report every pre-existing
 * violation there as newly introduced.
 */
function fkViolationCounts(db: Database.Database): Map<string, number> {
  const rows = db.pragma("foreign_key_check") as Array<{
    table: string;
    parent: string;
    fkid: number;
  }>;
  const counts = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.table}|${r.parent}|${r.fkid}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Run the `nests` rebuild with foreign keys disabled, and verify it introduced
 * no new dangling rows.
 *
 * The comparison is before-vs-after, not "are there any violations at all".
 * `PRAGMA foreign_key_check` with no argument scans the WHOLE database, and
 * runMigrations is called uncaught from openSqlite() at startup — so failing
 * on any violation would wedge boot permanently for a deployment carrying
 * unrelated pre-existing corruption (a hand-edited database, a restore taken
 * with foreign_keys off, a historic bug). That deployment's data is not this
 * migration's doing and re-running cannot fix it: the rebuild is idempotent,
 * so every subsequent boot would re-find the same violations and throw again.
 * Only violations this rebuild ADDED are its business.
 *
 * Still a detection net rather than a rollback: the rebuild's transaction has
 * necessarily committed by the time the check runs, because foreign_keys can
 * only be toggled outside a transaction. A throw leaves the new table in place
 * and the migration unrecorded; the retry is harmless because
 * widenNestVisibilityCheck returns early once 'org' is in the constraint.
 */
export function widenNestVisibilityWithGuard(db: Database.Database): void {
  const before = fkViolationCounts(db);
  const fkWasOn = db.pragma("foreign_keys", { simple: true }) === 1;
  if (fkWasOn) db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      widenNestVisibilityCheck(db);
    })();
    const after = fkViolationCounts(db);
    const introduced = [...after].filter(
      ([key, n]) => n > (before.get(key) ?? 0),
    );
    if (introduced.length > 0) {
      throw new Error(
        `041_nest_visibility_org introduced foreign-key violations: ${introduced
          .map(([key]) => key)
          .join(", ")}`,
      );
    }
  } finally {
    if (fkWasOn) db.pragma("foreign_keys = ON");
  }
}

/**
 * Widen the `nests.visibility` CHECK constraint to allow 'org'.
 *
 * SQLite cannot alter a CHECK in place, so the table has to be rebuilt — and
 * `nests` is the most-referenced table in the schema: 27 tables point at
 * `nests(id)`, every one of them ON DELETE CASCADE. The connection runs with
 * `foreign_keys = ON` (db/client.ts), so a plain `DROP TABLE nests` would take
 * every node-index row, version, steward, grant and run with it. The caller
 * MUST disable foreign keys around this, outside any transaction.
 *
 * The replacement table is derived from the LIVE schema rather than a literal
 * column list: `nests` grows columns from plain ALTERs on other branches
 * (marketplace adds is_pack/pack_meta/installed_from_pack), and a hardcoded
 * list would quietly drop whichever ones this file had not heard about.
 *
 * Idempotent — returns immediately once 'org' is already in the constraint.
 */
export function widenNestVisibilityCheck(db: Database.Database): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nests'")
    .get() as { sql?: string } | undefined;
  const ddl = row?.sql;
  if (!ddl) return; // fresh database — the CREATE TABLE above already has 'org'

  const checkRe = /CHECK\s*\(\s*visibility\s+IN\s*\([^)]*\)\s*\)/i;
  const current = ddl.match(checkRe);
  if (!current) return; // no visibility CHECK to widen — nothing to do
  if (/'org'/i.test(current[0])) return; // already widened

  const newDdl = ddl
    .replace(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`\[]?nests["'`\]]?/i,
      "CREATE TABLE nests_new",
    )
    .replace(checkRe, "CHECK(visibility IN ('private', 'org', 'public'))");
  if (!newDdl.startsWith("CREATE TABLE nests_new")) {
    throw new Error("041: could not rewrite the nests CREATE TABLE statement");
  }

  const cols = (db.prepare("PRAGMA table_info(nests)").all() as Array<{ name: string }>)
    .map((c) => `"${c.name}"`)
    .join(", ");

  // Indexes die with the DROP, so replay the live ones for the same reason the
  // columns are derived rather than hardcoded: other branches add them.
  const indexes = (
    db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'nests' AND sql IS NOT NULL",
      )
      .all() as Array<{ sql: string }>
  ).map((r) => `${r.sql};`);

  db.exec(`
    ${newDdl};
    INSERT INTO nests_new (${cols}) SELECT ${cols} FROM nests;
    DROP TABLE nests;
    ALTER TABLE nests_new RENAME TO nests;
    ${indexes.join("\n    ")}
  `);
}

/**
 * Merge user rows whose emails differ only in case into a single row per
 * person. Extracted from migration 012 so it can be unit-tested directly.
 *
 * For each LOWER(email) group with >1 row (excluding the anon sentinel) it
 * picks a winner — a real (claimed) account beats an invited placeholder, then
 * one with an active credential (API key / session), then the most recently
 * created — and repoints every reference from the losing rows to the winner:
 *
 *  - id-keyed FKs: sessions.user_id, nest_collaborators.user_id/granted_by,
 *    stewards.user_id, nests.user_id (UNIQUE(user_id, slug) — conflicting slugs
 *    are suffixed, never dropped), api_keys.user_id (UNIQUE(user_id) — keep the
 *    winner's key if present).
 *  - email-keyed attribution (no FK): annotation_threads.created_by/resolved_by,
 *    annotation_comments.author, review_requests.requested_by/resolved_by,
 *    node_versions.author, approved_versions.approved_by, comments.author/
 *    resolved_by, license_cache.owner_email, stewards.assigned_by/user_email.
 *
 * Idempotent: a no-op when there are no collisions. Run inside a transaction by
 * the caller. All repoints happen before each loser row is deleted so no FK
 * dangles (foreign_keys is ON).
 */
export function mergeCaseCollidingUsers(db: Database.Database): {
  groups: number;
  merged: number;
} {
  const groups = db
    .prepare(
      `SELECT LOWER(email) AS le
         FROM users
        WHERE id != ?
        GROUP BY LOWER(email)
       HAVING COUNT(*) > 1`,
    )
    .all(ANON_USER_ID) as Array<{ le: string }>;

  // Every table+column that stores a user's login email (no FK, so a miss
  // silently orphans attribution rather than erroring).
  const emailCols: Array<[string, string]> = [
    ["annotation_threads", "created_by"],
    ["annotation_threads", "resolved_by"],
    ["annotation_comments", "author"],
    ["review_requests", "requested_by"],
    ["review_requests", "resolved_by"],
    ["node_versions", "author"],
    ["approved_versions", "approved_by"],
    ["comments", "author"],
    ["comments", "resolved_by"],
    ["license_cache", "owner_email"],
    ["stewards", "assigned_by"],
  ];

  let merged = 0;
  for (const { le } of groups) {
    const rows = db
      .prepare(
        `SELECT u.id, u.email, u.is_invited, u.is_admin, u.name, u.created_at,
                (SELECT COUNT(*) FROM api_keys k WHERE k.user_id = u.id) AS keys,
                (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS sessions
           FROM users u
          WHERE LOWER(u.email) = ? AND u.id != ?`,
      )
      .all(le, ANON_USER_ID) as Array<{
        id: string;
        email: string;
        is_invited: number;
        is_admin: number;
        name: string | null;
        created_at: string;
        keys: number;
        sessions: number;
      }>;
    if (rows.length < 2) continue;

    // Winner: claimed account (is_invited=0) > placeholder; then has an active
    // credential; then most recently created.
    rows.sort((a, b) => {
      if (a.is_invited !== b.is_invited) return a.is_invited - b.is_invited;
      const aCred = a.keys + a.sessions > 0 ? 1 : 0;
      const bCred = b.keys + b.sessions > 0 ? 1 : 0;
      if (aCred !== bCred) return bCred - aCred;
      return b.created_at.localeCompare(a.created_at);
    });
    const winner = rows[0];
    const losers = rows.slice(1);
    const anyAdmin = rows.some((r) => r.is_admin) ? 1 : 0;
    const winnerName = winner.name ?? rows.find((r) => r.name)?.name ?? null;

    for (const loser of losers) {
      const w = winner.id;
      const l = loser.id;
      const loserLower = loser.email.toLowerCase();

      // id-keyed repoints with no per-user uniqueness — bulk safe.
      db.prepare("UPDATE sessions SET user_id = ? WHERE user_id = ?").run(w, l);
      db.prepare(
        "UPDATE nest_collaborators SET granted_by = ? WHERE granted_by = ?",
      ).run(w, l);
      db.prepare("UPDATE stewards SET user_id = ? WHERE user_id = ?").run(w, l);

      // nests: UNIQUE(user_id, slug). Repoint non-conflicting slugs, then suffix
      // the leftovers so nothing is dropped.
      db.prepare(
        `UPDATE nests SET user_id = ?
           WHERE user_id = ?
             AND slug NOT IN (SELECT slug FROM nests WHERE user_id = ?)`,
      ).run(w, l, w);
      db.prepare(
        `UPDATE nests
            SET slug = slug || '-merged-' || substr(id, 1, 8), user_id = ?
          WHERE user_id = ?`,
      ).run(w, l);

      // api_keys: UNIQUE(user_id). Keep the winner's key if any, else promote
      // the loser's.
      db.prepare(
        `DELETE FROM api_keys
           WHERE user_id = ?
             AND EXISTS (SELECT 1 FROM api_keys WHERE user_id = ?)`,
      ).run(l, w);
      db.prepare("UPDATE api_keys SET user_id = ? WHERE user_id = ?").run(w, l);

      // nest_collaborators: one row per (nest, user). Dedupe then repoint, and
      // drop rows that would make the winner a collaborator on a nest they own.
      db.prepare(
        `DELETE FROM nest_collaborators
           WHERE user_id = ?
             AND nest_id IN (SELECT nest_id FROM nest_collaborators WHERE user_id = ?)`,
      ).run(l, w);
      db.prepare(
        "UPDATE nest_collaborators SET user_id = ? WHERE user_id = ?",
      ).run(w, l);
      db.prepare(
        `DELETE FROM nest_collaborators
           WHERE user_id = ?
             AND nest_id IN (SELECT id FROM nests WHERE user_id = ?)`,
      ).run(w, w);

      // email-keyed attribution — match case-insensitively, write the canonical
      // lowercased winner email. loserLower === le here, so this overwrites the
      // whole email group (winner + loser rows) to `le`; that's intentional and
      // idempotent — a plain overwrite, never a delete.
      for (const [table, col] of emailCols) {
        db.prepare(
          `UPDATE ${table} SET ${col} = ? WHERE LOWER(${col}) = ?`,
        ).run(le, loserLower);
      }

      // stewards.user_email has partial unique indexes per (nest, scope,
      // target, email) while is_active=1. Once every row in this email group is
      // canonicalized to `le`, rows that previously differed only in email case
      // would collide on those indexes. De-dup the active set down to ONE row
      // per (nest, scope, target) — keeping the lexically-first id — then
      // repoint the survivors (and any inactive rows) to the winner + canonical
      // email.
      //
      // NOTE: winner- and loser-owned rows are indistinguishable at this point
      // (user_id was already repointed to the winner above, and both carry the
      // same lowercased email), so this deliberately operates on the WHOLE email
      // group keyed by `le` rather than on "the loser's rows". Keeping exactly
      // one active row per target — instead of the previous self-satisfying
      // EXISTS, which deleted every active grant for the email — preserves the
      // person's steward assignments across the merge. Idempotent across losers.
      db.prepare(
        `DELETE FROM stewards
           WHERE is_active = 1
             AND LOWER(user_email) = ?
             AND id NOT IN (
               SELECT MIN(id) FROM stewards
                WHERE is_active = 1 AND LOWER(user_email) = ?
                GROUP BY nest_id, scope,
                         IFNULL(node_pattern, ''), IFNULL(tag_name, '')
             )`,
      ).run(le, le);
      db.prepare(
        "UPDATE stewards SET user_email = ?, user_id = ? WHERE LOWER(user_email) = ?",
      ).run(le, w, le);

      db.prepare("DELETE FROM users WHERE id = ?").run(l);
      merged++;
    }

    // Canonicalize the surviving winner row.
    db.prepare(
      "UPDATE users SET email = ?, is_admin = ?, name = ? WHERE id = ?",
    ).run(le, anyAdmin, winnerName, winner.id);
  }

  return { groups: groups.length, merged };
}
