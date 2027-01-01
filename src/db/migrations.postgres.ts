import { setTimeout as sleep } from "node:timers/promises";
import type { DatabaseAdapter } from "./adapter.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { surfacesS1Ddl, surfacesBindingHistoryDdl } from "../surfaces/schema-ddl.js";
import { surfacesS2aDdl } from "../surfaces/schema-ddl-s2a.js";
import { surfacesS2bDdl, surfacesS2bAlterPostgres } from "../surfaces/schema-ddl-s2b.js";
import { surfacesS3Ddl, surfacesS3AlterPostgres, seedItemKindsPostgres } from "../surfaces/schema-ddl-s3.js";
import { connectSlackPostgres } from "../surfaces/schema-ddl-connect.js";
import { approvalDmsPostgres } from "../surfaces/schema-ddl-approvals.js";
import { emailNestDdl, emailNestR2Ddl, emailNestR2Data, EMAIL_NEST_R2_COLUMNS, serviceDeskDdl } from "../email-nest/schema-ddl.js";
import { onboardingDdl } from "../onboarding/schema-ddl.js";
import { DISTILL_JOB_COLUMNS, DISTILL_JOB_SCHEDULE_COLUMNS, DISTILL_JOB_SCHEDULE_INDEX, DISTILL_SCHEDULE_COLUMNS, DISTILL_SCHEDULES_DDL } from "../distill/schema-ddl.js";
import { CONNECTIONS_DDL } from "../connections/schema-ddl.js";
import { controlRoomLedgerIndexesAndBackfill } from "./control-room-ddl.js";
import { runTotals } from "../workflow/run-totals.js";
import { HIRED_AGENT_OWNER_BACKFILL, RENUMBERED_MIGRATIONS, SLACK_LINK_ACCESS_BACKFILL, unifyCommentsBackfill } from "./migrations.js";
import { ORPHAN_CHAT_MEMBERSHIPS_BACKFILL } from "../chat/orphan-memberships.js";
import { MEMORY_COLUMNS, MEMORY_DDL } from "../memory/schema-ddl.js";

/**
 * PostgreSQL schema — the CONSOLIDATED END STATE of the SQLite migration
 * chain in `migrations.ts` (after migrations 002–011 have all been applied).
 *
 * Postgres deployments are greenfield (there is never pre-existing Postgres
 * data to migrate), so instead of replaying SQLite's incremental + table
 * rebuild migrations we declare each table directly in its final shape. This
 * is far less error-prone than translating the SQLite table-rebuild dances.
 *
 * Differences from the SQLite DDL, applied here once:
 *   - `INTEGER PRIMARY KEY AUTOINCREMENT`  → `bigint generated always as identity`
 *   - `datetime('now')` text defaults      → `to_char((now() AT TIME ZONE 'utc'),
 *                                              'YYYY-MM-DD HH24:MI:SS')` so values
 *                                              are byte-identical to SQLite
 *   - booleans stay `integer` (0/1)         so existing `? 1 : 0` writes round-trip
 *   - `users.email` case-insensitive uniq   → unique index on `lower(email)`
 *   - JSON columns stay `text`              (parsed/serialised in JS, as today)
 *
 * Everything is `IF NOT EXISTS` so re-running on an existing Postgres database
 * is a no-op.
 */

// SQLite `datetime('now')` → 'YYYY-MM-DD HH:MM:SS' (UTC). Match it exactly.
const NOW = "to_char((now() AT TIME ZONE 'utc'), 'YYYY-MM-DD HH24:MI:SS')";

// Historical SQLite migration ids — seeded as already-applied so any FUTURE
// incremental Postgres migration can reuse the same hasMigration/recordMigration
// gating without re-running schema that's already baked into the DDL below.
export const HISTORICAL_MIGRATIONS = [
  "002_steward_parity",
  "003_sessions_and_single_api_key",
  "004_license_cache_owner_email",
  "005_anon_nest_public_default",
  "006_node_versions_published_status",
  "007_drop_steward_capability_flags",
  "008_drop_steward_folder_scope",
  "009_lowercase_emails",
  "010_sso_used_jti",
  "011_comments",
  "012_merge_case_colliding_users",
  "013_node_deletion_tombstones",
  "014_api_events",
  "015_definitions",
  "016_workflow_edges",
  "017_workflow_runs",
  "018_subagent_runs",
  "019_grants",
  "020_schedules",
  "021_schedule_bounds",
  "022_tools_and_watchers",
  "023_connectors",
  "024_trigger_hooks",
  "025_run_claims",
  "020_server_settings",
  "026_api_events_nest_index",
  "027_teams",
  "028_user_department",
  "029_super_admins",
  "031_team_source",
  "032_deletion_requests",
  "033_deletion_request_targets",
  "034_versions_author_status_index",
  "035_multiple_api_keys_per_user",
  "036_node_index",
  "037_publish",
  "038_nest_archive",
  "039_nest_pins",
  "040_push_confirmation",
  "041_nest_visibility_org",
  "042_community_sites",
  "043_node_suggestion_details",
  "044_client_attribution",
  "045_headless_publish",
  "046_deletion_client_attribution",
  "047_node_access_events",
  "048_license_cache_features",
  "049_license_cache_gateway",
  "050_agent_read_log",
  "051_boards",
  "052_nest_done_tags",
  "053_license_cache_own_gateway",
  "054_metacognition_agents",
  "055_access_requests",
  "056_mcp_oauth",
  "057_review_sla_escalation",
  "060_run_links",
  "061_outbound_messages",
  "062_field_definitions",
  "064_task_activity",
  "065_api_key_capability",
  "066_api_key_origin",
  "067_system_accounts",
  "068_nest_sites",
  "069_site_public_url_host",
  "070_instructions_revisions",
  "071_node_pins",
  "073_nest_always_include_tags",
  "074_org_contributions",
  "075_node_index_manifest",
  "076_nest_write_jobs",
  "077_nest_seal_leases",
  "078_task_rules_ticket_counters",
  "079_surfaces_core",
  "080_surfaces_ingest",
  "081_surfaces_cards",
  "082_surfaces_seeds",
  "083_view_summaries",
  "084_onboarding",
  "085_comment_mentions",
  "086_control_room_ledger",
  "090_control_room_run_totals",
  "093_access_pull_trace",
  "094_annotation_comment_client",
  "095_agent_webhooks",
  "096_stream_marks",
  "097_channel_message_actions",
  "098_team_chat_c2",
  "099_agent_profiles",
  "100_hired_agents",
  "101_surface_binding_history",
  "102_node_changes",
  "103_seed_item_kinds",
  "104_surface_link_token_nest",
  "105_hired_agent_owner_id",
  "106_surface_max_auto_judges",
  "107_container_nests",
  "108_schedule_time_of_day",
  "109_container_nest_consents",
  "110_seed_item_carried_kinds",
  "111_access_request_invited_by",
  "115_nest_opens_on",
  "116_review_path_indexes",
  "117_surface_connect_slack",
  "117_nest_slack_link_access",
  "118_hootie_batches",
  "119_hootie_home",
  "120_orphan_chat_memberships",
  "110_distill_sources",
  "111_source_connections",
  "112_distill_schedules",
  "113_distill_schedule_deleted",
  "114_distill_job_schedule",
  "121_account_notices",
  "123_surface_approval_dms",
  "124_email_nest",
  "125_email_gate",
  "126_onboarding_recipe_pick",
  "127_memory_rules",
  "128_node_versions_read_index",
  "129_node_index_assignee",
  "130_node_versions_author_index",
  "131_service_desk",
  "132_message_reactions_doc_targets",
  "133_orphan_chat_memberships_again",
  "134_unify_comments",
  "135_node_version_marks",
  "136_license_cache_credits",
  "137_public_reader_comments",
];

/** Migration ids whose Postgres backfill must run once, not on every boot. */
const ONE_TIME_BACKFILLS = [
  "086_control_room_ledger",
  "090_control_room_run_totals",
  "105_hired_agent_owner_id",
  "117_nest_slack_link_access",
  "120_orphan_chat_memberships",
  "121_account_notices",
  "133_orphan_chat_memberships_again",
  "134_unify_comments",
];

/**
 * Indexes added to a table that can already hold millions of rows.
 *
 * A plain CREATE INDEX blocks every write to its table for the whole build,
 * and inside a multi-statement `db.exec` (one implicit transaction) the lock
 * is held until the last statement of that block. So an index for a table that
 * is already populated in the field goes here, not in the DDL blocks: it is
 * built with CREATE INDEX CONCURRENTLY, one statement per round trip, outside
 * any transaction, and writes carry on during the build.
 *
 * `replaces` names an older index the new one supersedes. It is dropped only
 * once the new one is valid, so a query always has one of the two.
 */
interface OnlineIndex {
  name: string;
  /** `table(columns)`, as it follows ON in CREATE INDEX. */
  on: string;
  replaces?: string;
}

const ONLINE_INDEXES: OnlineIndex[] = [
  // Migration 116 parity (PO-1685): the document stream pages newest-first;
  // every notifications query matches LOWER(user_email); approve clears a
  // review's rows by subject_id.
  { name: "idx_versions_created", on: "node_versions(created_at, id)" },
  {
    name: "idx_notifications_user_lower",
    on: "notifications(LOWER(user_email), read_at, created_at)",
    replaces: "idx_notifications_user",
  },
  { name: "idx_notifications_subject", on: "notifications(subject_id)" },
  // Migration 128 parity (PO-2058): covering index for the document list reads.
  {
    name: "idx_versions_read",
    on: "node_versions(nest_id, node_id, version, author, status)",
    replaces: "idx_versions_node",
  },
  // Migration 129 parity (PO-2058): My Work's assigned-task lookup.
  { name: "idx_node_index_assignee", on: "node_index(assignee, nest_id)" },
  // Migration 130 parity (PO-2107): My Work issues, the tasks a person wrote.
  { name: "idx_versions_author_lower", on: "node_versions(LOWER(author), nest_id, node_id)" },
];

type IndexState = "absent" | "invalid" | "valid";

/** Resolved through the search_path, like the unqualified DDL in this file. */
async function indexState(db: DatabaseAdapter, name: string): Promise<IndexState> {
  const row = (await db.get(
    "SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = to_regclass(?::text)",
    [name],
  )) as { valid?: boolean } | undefined;
  if (!row) return "absent";
  return row.valid ? "valid" : "invalid";
}

/**
 * Bring every online index to "valid", driven by the catalogue rather than a
 * migration id: the id is seeded before the build, and a build can be cut
 * short. An interrupted concurrent build leaves an INVALID index under the
 * same name, which IF NOT EXISTS would accept as done, so that is dropped and
 * built again. On an up-to-date database this is catalogue reads only.
 *
 * Must be called with `db` itself, never a transaction's querier.
 */
async function buildOnlineIndexes(db: DatabaseAdapter): Promise<void> {
  for (const index of ONLINE_INDEXES) {
    let state = await indexState(db, index.name);
    if (state === "invalid") {
      await db.exec(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`);
      state = "absent";
    }
    if (state === "absent") {
      await db.exec(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index.name} ON ${index.on}`);
    }
    if (
      index.replaces &&
      (await indexState(db, index.name)) === "valid" &&
      (await indexState(db, index.replaces)) !== "absent"
    ) {
      await db.exec(`DROP INDEX CONCURRENTLY IF EXISTS ${index.replaces}`);
    }
  }
}

/** Any constant will do; it only has to be the same on every instance. */
const MIGRATION_LOCK_KEY = 1130_1685;
const MIGRATION_LOCK_POLL_MS = 250;

/**
 * One instance migrates at a time. Instances that boot together (a rolling
 * deploy, replicaCount > 1) queue on a Postgres advisory lock; the ones that
 * waited then find the schema current and change nothing. Without it a second
 * instance would see the first one's half-built online index as an INVALID
 * leftover and drop it.
 *
 * The lock lives on one connection held open for the run; the migration's own
 * statements go through the pool, so DB_POOL_MAX must be at least 2.
 *
 * It is polled, not waited on. A session blocked inside pg_advisory_xact_lock
 * holds a snapshot while it waits, and a concurrent index build waits for
 * every older snapshot to go away: the builder and the waiter would then wait
 * on each other for ever. Between polls, and while it holds the lock, the
 * connection holds no snapshot.
 */
export async function runPostgresMigrations(db: DatabaseAdapter): Promise<void> {
  await db.transaction(async (lock) => {
    // No bound parameter: a parameterised query leaves its portal, and with it
    // a snapshot, open on this connection until the transaction ends.
    const tryLock = () =>
      lock.get<{ locked: boolean }>(`SELECT pg_try_advisory_xact_lock(${MIGRATION_LOCK_KEY}) AS locked`);
    // This transaction sits idle while the migration works on other
    // connections; a server-side idle-in-transaction timeout must not end it
    // mid-boot. SET takes no snapshot.
    await lock.exec("SET LOCAL idle_in_transaction_session_timeout = 0");
    for (let waited = 0; !(await tryLock())?.locked; waited += MIGRATION_LOCK_POLL_MS) {
      if (waited > 0 && waited % 10_000 === 0) console.log(`[migrate] waiting ${waited / 1000}s for another instance's migration (advisory lock ${MIGRATION_LOCK_KEY})`);
      await sleep(MIGRATION_LOCK_POLL_MS);
    }
    await migrate(db);
  });
}

async function migrate(db: DatabaseAdapter): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      is_admin INTEGER NOT NULL DEFAULT 0,
      is_invited INTEGER NOT NULL DEFAULT 0,
      department TEXT
    );
    -- Case-insensitive email uniqueness (replaces SQLite COLLATE NOCASE index).
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nocase ON users (lower(email));
    -- users.department is declared inline above (no-op for databases created
    -- before it shipped) — migration 028 parity for existing deployments.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS department TEXT;

    CREATE TABLE IF NOT EXISTS nests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      description TEXT,
      visibility TEXT NOT NULL DEFAULT 'private'
        CHECK(visibility IN ('private', 'org', 'public')),
      created_at TEXT NOT NULL DEFAULT ${NOW},
      stewardship_enabled INTEGER NOT NULL DEFAULT 0,
      is_imported INTEGER NOT NULL DEFAULT 0,
      allow_self_approve INTEGER NOT NULL DEFAULT 0,
      prime_only_review INTEGER NOT NULL DEFAULT 0,
      prime_tags TEXT NOT NULL DEFAULT 'prime-document',
      creator_is_reviewer INTEGER NOT NULL DEFAULT 0,
      review_sla_hours INTEGER,
      shared_teams TEXT NOT NULL DEFAULT '[]',
      index_synced_at TEXT,
      require_push_confirmation INTEGER NOT NULL DEFAULT 0,
      reader_mode INTEGER NOT NULL DEFAULT 0,
      reader_home_node TEXT,
      -- Per-nest reader branding JSON (CU-wdqcq02ptm); NULL = unbranded.
      branding_json TEXT,
      -- Set = archived (migration 038): off the dashboard, out of MCP, read
      -- only, nothing deleted. NULL is the whole "not archived" story.
      archived_at TEXT,
      UNIQUE(user_id, slug)
    );
    CREATE INDEX IF NOT EXISTS idx_nests_user ON nests(user_id);
    -- Push Confirmation Gate (migration 040): declared inline above; explicit
    -- ALTER for databases created before it shipped.
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS require_push_confirmation INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      key_hash TEXT UNIQUE NOT NULL,
      key_prefix TEXT NOT NULL,
      nest_id TEXT REFERENCES nests(id) ON DELETE CASCADE,
      label TEXT,
      capability TEXT NOT NULL DEFAULT 'write',
      origin TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL DEFAULT ${NOW},
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_keys_user ON api_keys(user_id);
    CREATE INDEX IF NOT EXISTS idx_keys_hash ON api_keys(key_hash);
    -- Migration 003 capped this at one row per user; 035 lifted it so a user
    -- can hold one key per place they connect from and rotate them singly.
    DROP INDEX IF EXISTS idx_api_keys_user_unique;
    -- 065: per-key capability ('write' = full/historic, 'read' = read-only).
    -- DEFAULT 'write' keeps every existing key behaving exactly as before.
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS capability TEXT NOT NULL DEFAULT 'write';
    -- 066: per-key origin ('manual' | 'exchange'), for the exchange's per-nest cap.
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';

    CREATE TABLE IF NOT EXISTS nest_collaborators (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL CHECK(permission IN ('read', 'write', 'admin')),
      granted_by TEXT NOT NULL REFERENCES users(id),
      granted_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_nest_collab_nest ON nest_collaborators(nest_id);
    CREATE INDEX IF NOT EXISTS idx_nest_collab_user ON nest_collaborators(user_id);

    CREATE TABLE IF NOT EXISTS annotation_threads (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      snapshot_version INTEGER,
      anchor_json TEXT,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK(status IN ('open', 'resolved')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      resolved_by TEXT,
      resolved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS annotation_comments (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES annotation_threads(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_annot_threads_node
      ON annotation_threads(nest_id, node_id);
    CREATE INDEX IF NOT EXISTS idx_annot_comments_thread
      ON annotation_comments(thread_id);

    CREATE TABLE IF NOT EXISTS license_cache (
      key TEXT PRIMARY KEY,
      tier TEXT NOT NULL,
      org TEXT,
      limits_json TEXT,
      owner_email TEXT,
      gateway_json TEXT,           -- license's LiteLLM key, encrypted (migration 049)
      validated_at TEXT NOT NULL DEFAULT ${NOW}
    );
    ALTER TABLE license_cache ADD COLUMN IF NOT EXISTS features_json TEXT;
    ALTER TABLE license_cache ADD COLUMN IF NOT EXISTS gateway_json TEXT;
    ALTER TABLE license_cache ADD COLUMN IF NOT EXISTS own_gateway_json TEXT; -- own-provider key (migration 053)
    ALTER TABLE license_cache ADD COLUMN IF NOT EXISTS credits_json TEXT; -- owner's credit state (migration 136)

    CREATE TABLE IF NOT EXISTS telemetry_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event TEXT NOT NULL,
      data_json TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      sent INTEGER NOT NULL DEFAULT 0
    );

    -- Stewards in final shape (after migrations 002/007/008):
    -- role IN (editor|reviewer|viewer); no can_approve/can_reject; no folder scope.
    CREATE TABLE IF NOT EXISTS stewards (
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
      assigned_at TEXT NOT NULL DEFAULT ${NOW},
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_stewards_nest ON stewards(nest_id);
    CREATE INDEX IF NOT EXISTS idx_stewards_email ON stewards(user_email);
    CREATE INDEX IF NOT EXISTS idx_stewards_scope ON stewards(nest_id, scope);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_stewards_uniq_nest
      ON stewards(nest_id, user_email)
      WHERE scope = 'nest' AND is_active = 1;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_stewards_uniq_document
      ON stewards(nest_id, node_pattern, user_email)
      WHERE scope = 'document' AND node_pattern IS NOT NULL AND is_active = 1;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_stewards_uniq_tag
      ON stewards(nest_id, tag_name, user_email)
      WHERE scope = 'tag' AND tag_name IS NOT NULL AND is_active = 1;
    CREATE INDEX IF NOT EXISTS idx_stewards_tag_lookup
      ON stewards(nest_id, tag_name)
      WHERE scope = 'tag' AND is_active = 1;
    CREATE INDEX IF NOT EXISTS idx_stewards_doc_lookup
      ON stewards(nest_id, node_pattern)
      WHERE scope = 'document' AND is_active = 1;

    CREATE TABLE IF NOT EXISTS review_requests (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      requested_by TEXT NOT NULL,
      requested_at TEXT NOT NULL DEFAULT ${NOW},
      request_note TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled')),
      resolved_by TEXT,
      resolved_at TEXT,
      resolution_note TEXT,
      is_override INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'normal'
        CHECK(priority IN ('low', 'normal', 'high', 'urgent')),
      escalation_level INTEGER NOT NULL DEFAULT 0,
      escalated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_nest ON review_requests(nest_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_node ON review_requests(nest_id, node_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_status ON review_requests(nest_id, status);

    -- node_versions in final shape (after migration 006: 'published' status).
    CREATE TABLE IF NOT EXISTS node_versions (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      author TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK(status IN ('draft', 'pending_review', 'approved', 'published', 'rejected')),
      change_note TEXT,
      tags_json TEXT,
      -- Caller attribution (spec §9.4, migration 044): which agent/session made
      -- the write that sealed this version. Annotation only — never hashed,
      -- never authorized from, NULL when the call carried none.
      client_json TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      UNIQUE(nest_id, node_id, version)
    );
    ALTER TABLE node_versions ADD COLUMN IF NOT EXISTS client_json TEXT;
    -- Migration 034 (SQLite): the /me/drafts lookup — author + status.
    CREATE INDEX IF NOT EXISTS idx_versions_author_status
      ON node_versions(author, status);

    CREATE TABLE IF NOT EXISTS approved_versions (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      approved_version INTEGER NOT NULL,
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL DEFAULT ${NOW},
      PRIMARY KEY (nest_id, node_id)
    );

    -- node_tag_index (migration 002).
    CREATE TABLE IF NOT EXISTS node_tag_index (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      tag_name TEXT NOT NULL,
      PRIMARY KEY (nest_id, node_id, tag_name)
    );
    CREATE INDEX IF NOT EXISTS idx_node_tag_by_tag
      ON node_tag_index(nest_id, tag_name);

    -- node_index (migration 036). Derived mirror of the on-disk document set,
    -- so listings answer from SQL instead of walking the vault.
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

    -- node_suggestions (migrations 036 + 043). One row per staged external
    -- edit with the suggestion itself — so the External Edits list and its
    -- badge are a SELECT, not a vault walk, and old vs new is detected_at.
    CREATE TABLE IF NOT EXISTS node_suggestions (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      suggestion_id TEXT NOT NULL,
      source TEXT NOT NULL,
      actor TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      target_hash TEXT NOT NULL,
      proposed_hash TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      PRIMARY KEY (nest_id, node_id, suggestion_id)
    );
    -- idx_node_suggestions_nest_detected is created after the 043 parity
    -- check below: a pre-043 database already has node_suggestions without
    -- detected_at, so CREATE TABLE IF NOT EXISTS is a no-op and indexing the
    -- column here aborts the whole bootstrap before the rebuild can run.

    -- sessions (migration 003).
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      last_seen_at TEXT NOT NULL DEFAULT ${NOW},
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

    -- sso_used_jti (migration 010).
    CREATE TABLE IF NOT EXISTS sso_used_jti (
      jti TEXT PRIMARY KEY,
      used_at TEXT NOT NULL DEFAULT ${NOW},
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sso_used_jti_expires
      ON sso_used_jti(expires_at);

    -- comments (migration 011).
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      version INTEGER,
      anchor_start INTEGER,
      anchor_end INTEGER,
      anchor_text TEXT,
      parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK(status IN ('open', 'resolved')),
      created_at TEXT NOT NULL DEFAULT ${NOW},
      resolved_by TEXT,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_comments_node
      ON comments(nest_id, node_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_comments_open
      ON comments(nest_id, node_id, status);
    CREATE INDEX IF NOT EXISTS idx_comments_thread
      ON comments(parent_id);

    CREATE TABLE IF NOT EXISTS grants (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL CHECK(target_type IN ('document', 'folder')),
      target TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('read', 'write')),
      granted_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_grants_unique
      ON grants(nest_id, target_type, target, user_id);
    CREATE INDEX IF NOT EXISTS idx_grants_user ON grants(nest_id, user_id);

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
      created_at TEXT NOT NULL,
      expires_at TEXT,
      revoked_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_publish_slug ON publish(slug);
    CREATE INDEX IF NOT EXISTS idx_publish_nest ON publish(nest_id, node_id);

    CREATE TABLE IF NOT EXISTS access_grant (
      id TEXT PRIMARY KEY,
      publish_id TEXT NOT NULL REFERENCES publish(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('invite','link','session','view')),
      email TEXT,
      token_hash TEXT,
      expires_at TEXT,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_access_grant_publish ON access_grant(publish_id, kind);
    CREATE INDEX IF NOT EXISTS idx_access_grant_token ON access_grant(token_hash);

    -- Viewer overlays, declared inline above; explicit ALTERs so a database
    -- created by an earlier build of 037 still gets them on upgrade.
    ALTER TABLE publish ADD COLUMN IF NOT EXISTS watermark INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE publish ADD COLUMN IF NOT EXISTS no_download INTEGER NOT NULL DEFAULT 0;
    -- PO-1365: the per-link switch for the "Make your own nest" strip (on by default).
    ALTER TABLE publish ADD COLUMN IF NOT EXISTS show_invite INTEGER NOT NULL DEFAULT 1;

    CREATE TABLE IF NOT EXISTS teams (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      members TEXT NOT NULL DEFAULT '[]',
      source TEXT,
      external_id TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      updated_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_teams_owner ON teams(owner_id);

    -- teams.source / teams.external_id are declared inline above, which is a
    -- no-op on any database created before imported teams shipped — hence the
    -- explicit ALTERs (migration 031 parity). The partial unique index is what
    -- makes a re-import update its own row rather than duplicate it; NULL
    -- external_id (every hand-made team) is excluded so those never collide.
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS source TEXT;
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS external_id TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_external
      ON teams(owner_id, source, external_id)
      WHERE external_id IS NOT NULL;

    -- nests.shared_teams is declared inline in the CREATE TABLE above, which is
    -- a no-op on any database created before teams shipped. Every nest
    -- permission check reads this column, so without the explicit ALTER an
    -- existing deployment breaks on upgrade, not just the Teams feature.
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS shared_teams TEXT NOT NULL DEFAULT '[]';

    -- Prime documents: same inline-plus-explicit-ALTER pattern, so a database
    -- created before prime shipped still gets the columns on upgrade.
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS prime_only_review INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS prime_tags TEXT NOT NULL DEFAULT 'prime-document';
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS creator_is_reviewer INTEGER NOT NULL DEFAULT 0;

    -- node_index freshness stamp: same inline-plus-explicit-ALTER pattern. The
    -- inline declaration only reaches a database created after it shipped, and
    -- EVERY listing reads this column to decide whether to rebuild — so on an
    -- existing deployment its absence is not a degraded index, it is a 500 on
    -- the document list. NULL is the correct starting value: it means "rebuild
    -- from disk before answering", which is exactly right for a nest whose
    -- index has never been built.
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS index_synced_at TEXT;

    -- Public Docs Reader Mode: same inline-plus-explicit-ALTER pattern so a
    -- database created before reader mode shipped still gets the columns on
    -- upgrade. reader_mode is off by default; reader_home_node is nullable.
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS reader_mode INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS reader_home_node TEXT;
    -- Per-nest reader branding (CU-wdqcq02ptm): same inline-plus-ALTER pattern.
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS branding_json TEXT;
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS archived_at TEXT;

    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      agent_node TEXT NOT NULL,
      every_minutes INTEGER NOT NULL CHECK(every_minutes >= 5),
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      max_runs INTEGER,
      runs_created INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_agent
      ON schedules(nest_id, agent_node);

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
      nest_id TEXT REFERENCES nests(id) ON DELETE CASCADE,
      user_email TEXT NOT NULL,
      kind TEXT NOT NULL,
      subject_id TEXT,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      read_at TEXT
    );
    -- The notifications indexes are in ONLINE_INDEXES (migration 116).

    CREATE TABLE IF NOT EXISTS connectors (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK(channel IN ('slack', 'teams', 'webhook')),
      url TEXT NOT NULL,
      events TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_connectors_nest ON connectors(nest_id);

    CREATE TABLE IF NOT EXISTS trigger_hooks (
      id TEXT PRIMARY KEY,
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

    CREATE TABLE IF NOT EXISTS edge_types (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'directed'
        CHECK(direction IN ('directed', 'undirected')),
      is_flow INTEGER NOT NULL DEFAULT 0,
      condition_schema TEXT,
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
      -- RESTRICT (not CASCADE): the app refuses to delete an edge type while
      -- edges reference it; the DB backs that invariant instead of silently
      -- cascade-deleting live edges if the app check is bypassed. Keep in
      -- lockstep with migrations.ts.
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

    CREATE TABLE IF NOT EXISTS definitions (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      term TEXT NOT NULL,
      definition TEXT NOT NULL,
      linked_tag TEXT,
      defined_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    -- Case-insensitive uniqueness the portable way (SQLite side uses
    -- COLLATE NOCASE; Postgres has no NOCASE collation).
    CREATE UNIQUE INDEX IF NOT EXISTS idx_definitions_term
      ON definitions(nest_id, LOWER(term));

    -- node_deletions tombstones (migration 013). DELETE /nodes purges all other
    -- governance rows for the node; this is the only record that a doc was
    -- removed, read by GET /nests/:id/changes. One row per (nest, node); a
    -- re-delete after recreate upserts in place. deleted_at written explicitly.
    CREATE TABLE IF NOT EXISTS node_deletions (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      deleted_by TEXT,
      deleted_at TEXT NOT NULL,
      client_json TEXT,            -- caller attribution (migration 046)
      PRIMARY KEY (nest_id, node_id)
    );
    ALTER TABLE node_deletions ADD COLUMN IF NOT EXISTS client_json TEXT;
    CREATE INDEX IF NOT EXISTS idx_node_deletions_time
      ON node_deletions(nest_id, deleted_at);

    -- activity trace (migration 014). One row per API request / MCP tool call
    -- so the server admin has a single place to audit everything. Pruned on a
    -- rolling window in trace-log.ts.
    CREATE TABLE IF NOT EXISTS api_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      ts TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('api', 'mcp')),
      method TEXT,                 -- HTTP method (api rows)
      path TEXT,                   -- request path (api rows)
      tool TEXT,                   -- tool name (mcp rows)
      nest_id TEXT,
      user_id TEXT,
      user_email TEXT,
      status INTEGER,              -- HTTP status (api + mcp rows)
      duration_ms INTEGER,
      client_json TEXT             -- caller attribution (§9.4, migration 044)
    );
    ALTER TABLE api_events ADD COLUMN IF NOT EXISTS client_json TEXT;
    CREATE INDEX IF NOT EXISTS idx_api_events_ts ON api_events(ts);
    -- (nest_id, id) composite (migration 026): the per-nest trace view
    -- (GET /nests/:id/trace) filters by nest_id and pages newest-first by id.
    CREATE INDEX IF NOT EXISTS idx_api_events_nest_ts ON api_events(nest_id, id);

    -- document access events (migration 047): reads, retrievals and exports,
    -- which seal no version. node_id NULL = whole-nest export. Throttled and
    -- pruned in governance/access-log.ts.
    CREATE TABLE IF NOT EXISTS node_access_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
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
    CREATE INDEX IF NOT EXISTS idx_node_access_node ON node_access_events(nest_id, node_id, id);
    CREATE INDEX IF NOT EXISTS idx_node_access_nest ON node_access_events(nest_id, id);
    CREATE INDEX IF NOT EXISTS idx_node_access_ts ON node_access_events(ts);
    -- migration 050: the version the read was served, and the agent that
    -- made it (client.agent split out so per-agent queries are indexed).
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS version INTEGER;
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS agent TEXT;
    CREATE INDEX IF NOT EXISTS idx_node_access_agent ON node_access_events(nest_id, agent, id);
    -- migration 093 (po-1252): the rows of one call read back as one pull —
    -- pull_id groups them, seq is payload order, hop/via the traversal, bytes
    -- the size handed over.
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS pull_id TEXT;
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS seq INTEGER;
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS hop INTEGER;
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS via TEXT;
    ALTER TABLE node_access_events ADD COLUMN IF NOT EXISTS bytes INTEGER;
    CREATE INDEX IF NOT EXISTS idx_node_access_pull ON node_access_events(nest_id, pull_id);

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
      finished_at TEXT,
      claimed_by TEXT,
      claimed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_runs_nest ON runs(nest_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_runs_agent ON runs(nest_id, agent_node);

    CREATE TABLE IF NOT EXISTS run_steps (
      id SERIAL PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      node_id TEXT,
      edge_id TEXT,
      action TEXT NOT NULL,
      detail TEXT,
      at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_run_steps ON run_steps(run_id, seq);
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS parent_run_id TEXT;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS depth INTEGER NOT NULL DEFAULT 0;
    -- migration 025 parity: runs tables created before the claim columns.
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS claimed_by TEXT;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS claimed_at TEXT;
    CREATE INDEX IF NOT EXISTS idx_runs_parent ON runs(parent_run_id);

    -- server_settings (migration 020): durable store for runtime-mutable server
    -- config (admin Settings + installed license key), loaded into process.env
    -- at boot. Replaces the ephemeral .env-file persistence. value NULL is a
    -- tombstone (explicitly cleared); env_at_write is the deploy-env baseline
    -- for reconcile precedence — see db/settings.ts.
    CREATE TABLE IF NOT EXISTS server_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      env_at_write TEXT,
      updated_at TEXT NOT NULL DEFAULT ${NOW}
    );

    -- super_admins (migration 028): DB-backed superadmin grants made from the
    -- UI/API. Effective superadmin = access.yaml super_admins ∪ these rows
    -- (case-insensitive; emails stored lowercased). File entries can never be
    -- revoked via the API — lockout safety.
    CREATE TABLE IF NOT EXISTS super_admins (
      email TEXT PRIMARY KEY,
      granted_by TEXT NOT NULL,
      granted_at TEXT NOT NULL DEFAULT ${NOW}
    );

    -- deletion requests (migration 032). A user below write tier flags a stale
    -- node with a reason; a writer either deletes it (which purges this row with
    -- the node's others) or declines with a note. Separate from review_requests
    -- on purpose — a flagged node is not under review.
    CREATE TABLE IF NOT EXISTS deletion_requests (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      -- target: a node id, a folder path ("api/limits"), or the nest id —
      -- which one is told by target_type (migration 033).
      node_id TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT 'document',
      requested_by TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'declined')),
      created_at TEXT NOT NULL DEFAULT ${NOW},
      resolved_by TEXT,
      resolved_at TEXT,
      resolution_note TEXT
    );
    ALTER TABLE deletion_requests
      ADD COLUMN IF NOT EXISTS target_type TEXT NOT NULL DEFAULT 'document';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_requests_pending
      ON deletion_requests(nest_id, target_type, node_id) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_deletion_requests_nest
      ON deletion_requests(nest_id, status);

    -- Pinned nests (migration 039). Per PERSON per nest, not a property of the
    -- nest: two people sharing one nest pin different things. The composite key
    -- is the whole uniqueness rule; the nest FK cascades.
    CREATE TABLE IF NOT EXISTS nest_pins (
      -- Both sides cascade, as grants and nest_collaborators do: without it on
      -- user_id, deleting an account holding a single pin fails on the FK.
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      PRIMARY KEY (user_id, nest_id)
    );
    CREATE INDEX IF NOT EXISTS idx_nest_pins_user ON nest_pins(user_id);

    -- Push Confirmation Gate (migration 040). pending_pushes holds a gated agent
    -- push in full (payload_blob) until a reviewer confirms; push_allowlist is
    -- PER-API-KEY (key_id '' = any of that user's keys), never keyed on nest
    -- alone. SQLite parity in migrations.ts 040_push_confirmation.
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

    -- community_sites (migration 042): official community site connections
    -- trusted for SSO auto-login — extends the single OFFICIAL_COMMUNITY_SSO_
    -- SECRET/PUBLIC_BASE_URL env-var pair to a DB-backed list, each row with
    -- its own name/url/secret and an active flag. See src/auth/community-sites.ts.
    CREATE TABLE IF NOT EXISTS community_sites (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      secret TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      updated_at TEXT NOT NULL DEFAULT ${NOW}
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT ${NOW}
    );
  `);

  // A migration that ran under an old id (RENUMBERED_MIGRATIONS) counts as
  // run under its new one: its one-time backfill is not run again.
  for (const [id, before] of Object.entries(RENUMBERED_MIGRATIONS)) {
    for (const old of before) {
      if (await db.get("SELECT id FROM schema_migrations WHERE id = ?", [old])) {
        await db.run("INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT DO NOTHING", [id]);
        break;
      }
    }
  }

  // One-time backfills run under their migration id. The ids are in
  // HISTORICAL_MIGRATIONS (seeded just below), so read what was pending first.
  const pendingOnce = new Set<string>();
  for (const id of ONE_TIME_BACKFILLS) {
    if (!(await db.get("SELECT id FROM schema_migrations WHERE id = ?", [id]))) pendingOnce.add(id);
  }

  // Migration 134 parity: REST comments move into the annotation store (po-2169).
  // Before the ids are seeded, so a copy that fails runs again on the next boot.
  if (pendingOnce.has("134_unify_comments")) await db.exec(unifyCommentsBackfill("postgres"));

  // Seed historical migration ids as already-applied (idempotent).
  for (const id of HISTORICAL_MIGRATIONS) {
    await db.run(
      "INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT DO NOTHING",
      [id],
    );
  }

  // Migration 041 parity: widen the visibility CHECK to accept 'org' on a
  // database created before it existed. Postgres has no ADD CONSTRAINT IF NOT
  // EXISTS, so this is a drop-then-add by the constraint's generated name.
  //
  // Read the current definition first rather than swapping unconditionally:
  // ADD CONSTRAINT re-validates every existing row and takes a lock to do it,
  // so an unguarded swap would pay that cost on every server start and grow
  // with the table. Every other statement in this file is a true no-op on an
  // up-to-date database (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS); this one
  // has to be as well.
  //
  // Unlike SQLite this is catalogue-only — no table rebuild, so none of the
  // ON DELETE CASCADE hazard that makes the SQLite side delicate.
  const visibilityCheck = (await db.get(
    `SELECT pg_get_constraintdef(oid) AS def
       FROM pg_constraint
      WHERE conrelid = 'nests'::regclass
        AND conname = 'nests_visibility_check'`,
  )) as { def?: string } | undefined;
  if (!visibilityCheck?.def?.includes("'org'")) {
    await db.run(
      "ALTER TABLE nests DROP CONSTRAINT IF EXISTS nests_visibility_check",
    );
    await db.run(
      "ALTER TABLE nests ADD CONSTRAINT nests_visibility_check CHECK (visibility IN ('private', 'org', 'public'))",
    );
  }

  // Migration 043 parity: a database from before 043 has the flag-only
  // node_suggestions (no suggestion_id). Rebuild it empty and mark every nest
  // stale so the next index rebuild re-fills it from disk. Guarded on the
  // column so an up-to-date database pays nothing.
  const suggestionIdCol = (await db.get(
    `SELECT 1 AS ok FROM information_schema.columns
      WHERE table_name = 'node_suggestions' AND column_name = 'suggestion_id'`,
  )) as { ok?: number } | undefined;
  if (!suggestionIdCol?.ok) {
    await db.exec(`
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
        created_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (nest_id, node_id, suggestion_id)
      );
      UPDATE nests SET index_synced_at = NULL;
    `);
  }
  // Both shapes (fresh bootstrap and the rebuild above) now carry detected_at.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_node_suggestions_nest_detected
      ON node_suggestions(nest_id, detected_at DESC);
  `);

  // Migration 045 parity: headless publishing (CU-wdqcq0314u).
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS headless INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_service INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS headless_readers (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      key_id TEXT NOT NULL,
      label TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_headless_readers_nest ON headless_readers(nest_id);
  `);

  // Migration 050 parity: read logging is on for every nest unless an owner
  // turns it off.
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS access_log_enabled INTEGER NOT NULL DEFAULT 1;
  `);

  // Migration 051 parity: saved Board views.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_by TEXT NOT NULL,
      private INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT ${NOW},
      updated_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_boards_nest ON boards(nest_id, position);
  `);

  // Migration 052 parity: which column tags mean "completed".
  await db.exec(
    "ALTER TABLE nests ADD COLUMN IF NOT EXISTS done_tags TEXT NOT NULL DEFAULT 'done'",
  );

  // Migration 055 parity: access requests (see migrations.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS access_requests (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      requested_by TEXT NOT NULL,
      target_type TEXT NOT NULL CHECK(target_type IN ('node', 'folder', 'nest')),
      target_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'write' CHECK(level IN ('read', 'write')),
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'approved', 'denied')),
      created_at TEXT NOT NULL DEFAULT ${NOW},
      resolved_by TEXT,
      resolved_at TEXT,
      resolution_note TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_access_requests_pending
      ON access_requests(nest_id, requester_id, target_type, target_id)
      WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_access_requests_nest
      ON access_requests(nest_id, status);
  `);

  // Migration 061 parity: superadmin message log (see migrations.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS outbound_messages (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      sender_kind TEXT NOT NULL DEFAULT 'system'
        CHECK(sender_kind IN ('human', 'persona', 'system')),
      sender_id TEXT,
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
      via_proxy INTEGER,
      created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_created ON outbound_messages(created_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_channel ON outbound_messages(channel, created_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_status ON outbound_messages(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_sender ON outbound_messages(sender_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_nest ON outbound_messages(nest_id, created_at);
    CREATE TABLE IF NOT EXISTS message_log_views (
      id TEXT PRIMARY KEY,
      viewer_id TEXT NOT NULL,
      action TEXT NOT NULL,
      filters_json TEXT,
      message_id TEXT,
      at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_message_log_views_at ON message_log_views(at);
  `);

  // Migration 054 parity: metacognition agents.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS metacognition_agents (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      persona_user_id TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      updated_at TEXT NOT NULL DEFAULT ${NOW},
      PRIMARY KEY (nest_id, node_id)
    );
    -- One running server-executed run per agent, enforced atomically.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_one_server_run
        ON runs(nest_id, agent_node) WHERE status = 'running' AND claimed_by = 'server:metacognition';
  `);

  // Migration 062 parity: nest-level custom field definitions (see
  // migrations.ts). Values live on the nodes, not here.
  await db.exec(`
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
      created_at TEXT NOT NULL DEFAULT ${NOW},
      updated_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_field_definitions_key
      ON field_definitions(nest_id, field_key);
    -- One time-in-status field per nest, enforced atomically.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_field_definitions_one_tis
      ON field_definitions(nest_id) WHERE type = 'time_in_status';
    -- Audit trail of definition changes (who, what, before → after).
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

  // Migration 056 parity: MCP OAuth (CU-wdqcq02p06). Kept in lockstep with
  // migrations.ts — same columns, same constraints. Created unconditionally
  // so turning MCP_OAUTH_ENABLED on needs no migration, inert while it is off.
  // Every credential is stored as a SHA-256 hash, never in the clear.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      redirect_uris TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
      created_at TEXT NOT NULL DEFAULT ${NOW},
      last_seen_at TEXT
    );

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
      created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires
      ON oauth_codes(expires_at);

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
      created_at TEXT NOT NULL DEFAULT ${NOW},
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user
      ON oauth_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_oauth_tokens_access
      ON oauth_tokens(access_token_hash);
    CREATE INDEX IF NOT EXISTS idx_oauth_tokens_refresh
      ON oauth_tokens(refresh_token_hash);
  `);

  // Migration 057 parity: review SLA escalation. Declared inline above for a
  // fresh database; the ALTERs reach one created before it shipped.
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS review_sla_hours INTEGER;
    ALTER TABLE review_requests ADD COLUMN IF NOT EXISTS escalation_level INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE review_requests ADD COLUMN IF NOT EXISTS escalated_at TEXT;
  `);

  // Migration 060 parity: run back-links (see migrations.ts).
  await db.exec(`
    ALTER TABLE review_requests ADD COLUMN IF NOT EXISTS run_id TEXT;
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS run_id TEXT;
    -- caller attribution on comment-thread messages (migration 094, PO-1179)
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS client_json TEXT;
    ALTER TABLE access_requests ADD COLUMN IF NOT EXISTS run_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_reviews_run ON review_requests(run_id) WHERE run_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_annot_comments_run ON annotation_comments(run_id) WHERE run_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_access_requests_run ON access_requests(run_id) WHERE run_id IS NOT NULL;
  `);

  // Migration 064 parity: task activity log (see migrations.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_activity (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      user_id TEXT,
      status TEXT CHECK(status IS NULL OR status IN ('working', 'done', 'blocked')),
      note TEXT NOT NULL,
      surface TEXT NOT NULL,
      api_key_id TEXT,
      api_key_label TEXT,
      api_key_prefix TEXT,
      key_scoped INTEGER NOT NULL DEFAULT 0,
      client_json TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS idx_task_activity_node
      ON task_activity(nest_id, node_id, created_at);
  `);

  // Migration 067 parity: named systems (see migrations.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS system_accounts (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      capability TEXT NOT NULL CHECK(capability IN ('read', 'write')),
      created_by TEXT,
      created_by_email TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW}
    );
  `);

  // Migration 068 parity: public docs sites (see migrations.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS nest_sites (
      nest_id TEXT PRIMARY KEY REFERENCES nests(id) ON DELETE CASCADE,
      domain TEXT,
      site_key TEXT UNIQUE,
      domain_token TEXT NOT NULL,
      domain_verified_at TEXT,
      settings TEXT NOT NULL DEFAULT '{}',
      indexnow_key TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE TABLE IF NOT EXISTS site_paths (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      node_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('custom', 'history')),
      created_at TEXT NOT NULL DEFAULT ${NOW},
      PRIMARY KEY (nest_id, path)
    );
    CREATE INDEX IF NOT EXISTS idx_site_paths_node ON site_paths(nest_id, node_id);
      CREATE INDEX IF NOT EXISTS idx_nest_sites_domain ON nest_sites(domain);
      -- One nest per live domain, enforced by the database, not a check-then-write.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_nest_sites_verified_domain ON nest_sites(domain) WHERE domain_verified_at IS NOT NULL;
  `);

  // Migration 069 parity: the proven host of a site's public_url.
  await db.exec("ALTER TABLE nest_sites ADD COLUMN IF NOT EXISTS public_url_host TEXT");

  // Migration 070 parity: CONTEXT.md revisions (see migrations.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS instructions_revisions (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      content TEXT NOT NULL,
      author_email TEXT,
      note TEXT,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      UNIQUE(nest_id, seq)
    );
  `);

  // Migration 071 parity: document pins (see migrations.ts). Editorial
  // (scope 'nest', user_id NULL, ordered) and personal (scope 'user') pins;
  // per-scope uniqueness as two partial unique indexes.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS node_pins (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      scope TEXT NOT NULL CHECK(scope IN ('nest', 'user')),
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      pinned_by TEXT,
      created_at TEXT NOT NULL DEFAULT ${NOW},
      CHECK ((scope = 'nest' AND user_id IS NULL) OR (scope = 'user' AND user_id IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_editorial
      ON node_pins(nest_id, node_id) WHERE scope = 'nest';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_node_pins_personal
      ON node_pins(nest_id, node_id, user_id) WHERE scope = 'user';
    CREATE INDEX IF NOT EXISTS idx_node_pins_user ON node_pins(user_id);
  `);

  // Migration 073 parity: which tags mark a document always-include.
  await db.exec(
    "ALTER TABLE nests ADD COLUMN IF NOT EXISTS always_include_tags TEXT NOT NULL DEFAULT 'always-include'",
  );

  // Migration 074 parity: org contributors (see migrations.ts).
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS org_contributions TEXT NOT NULL DEFAULT 'off';
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS org_domains TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TEXT;
  `);

  // Migration 075 parity: each document's engine manifest entry.
  await db.exec("ALTER TABLE node_index ADD COLUMN IF NOT EXISTS manifest_json TEXT");
  // Migration 129 parity (PO-2058): the assignee key; index in ONLINE_INDEXES.
  await db.exec("ALTER TABLE node_index ADD COLUMN IF NOT EXISTS assignee TEXT");

  // Migration 076 parity: the seal queue (src/nodes/seal-queue.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS nest_write_jobs (
      id BIGSERIAL PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      published INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_nest_write_jobs_nest ON nest_write_jobs(nest_id, id);
  `);

  // Migration 077 parity: which instance seals a nest (seal-queue.ts).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS nest_seal_leases (
      nest_id TEXT PRIMARY KEY REFERENCES nests(id) ON DELETE CASCADE,
      owner TEXT NOT NULL,
      expires_at BIGINT NOT NULL
    );
  `);

  // Migration 078 parity: task rules + ticket counters (see migrations.ts).
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS task_rules TEXT;
    CREATE TABLE IF NOT EXISTS nest_ticket_counters (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      prefix TEXT NOT NULL,
      last_value INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (nest_id, prefix)
    );
  `);

  // Migration 079 parity: Surfaces core tables (shared DDL, see migrations.ts).
  await db.exec(surfacesS1Ddl(NOW));
  // Migration 080 parity: Surfaces ingestion tables (S2a).
  await db.exec(surfacesS2aDdl(NOW, "BIGINT"));
  // Migration 081 parity: Surfaces cards, commit audit, usage, DM (S2b).
  await db.exec(surfacesS2bDdl(NOW));
  await db.exec(surfacesS2bAlterPostgres());
  // Re-review R3-L2: an earlier 081 created surface_personal_nests without `sealed`.
  await db.exec("ALTER TABLE surface_personal_nests ADD COLUMN IF NOT EXISTS sealed INTEGER NOT NULL DEFAULT 1");
  // Migration 082 parity: Surfaces seeds (S3).
  await db.exec(surfacesS3Ddl(NOW));
  await db.exec(surfacesS3AlterPostgres());
  // Migration 083 parity: cached `summary` block text.
  await db.exec(`
      CREATE TABLE IF NOT EXISTS view_summaries (
        nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
        cache_key TEXT NOT NULL,
        text TEXT NOT NULL,
        refs TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (nest_id, cache_key)
      )
  `);

  // review_requests.resolution_kind: "changes" or "reject" (NULL reads as changes).
  await db.exec("ALTER TABLE review_requests ADD COLUMN IF NOT EXISTS resolution_kind TEXT");

  // Migration 084 parity: first-run onboarding (PO-1185).
  await db.exec(onboardingDdl(NOW));
  await db.exec("ALTER TABLE surface_oauth_states ADD COLUMN IF NOT EXISTS return_to TEXT");

  // Migration 086 parity: agent control room ledger columns (see migrations.ts).
  await db.exec(`
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'runner';
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS external_ref TEXT;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS verdict TEXT;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS reason_code TEXT;
    ALTER TABLE run_steps ADD COLUMN IF NOT EXISTS client_key TEXT;
    ALTER TABLE surface_windows ADD COLUMN IF NOT EXISTS run_id TEXT;
  `);
  // Once, like SQLite: a re-run on a later boot would attach an old run-less
  // window to an unrelated, newer listener run.
  if (pendingOnce.has("086_control_room_ledger")) {
    await db.exec(controlRoomLedgerIndexesAndBackfill("postgres"));
  }

  // Migration 090 parity: a run's cost and tokens on the run (see migrations.ts).
  await db.exec(`
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS est_cost_micros BIGINT;
    ALTER TABLE runs ADD COLUMN IF NOT EXISTS tokens BIGINT;
  `);
  if (pendingOnce.has("090_control_room_run_totals")) {
    // Keyset pages, so a large runs table is never held in memory at once.
    let after = "";
    for (;;) {
      const page = (await db.all(
        "SELECT id, trace FROM runs WHERE trace IS NOT NULL AND est_cost_micros IS NULL AND id > ? ORDER BY id LIMIT 500",
        [after],
      )) as Array<{ id: string; trace: string }>;
      if (!page.length) break;
      for (const r of page) {
        const t = runTotals(r.trace);
        await db.run("UPDATE runs SET est_cost_micros = ?, tokens = ? WHERE id = ?", [t.costMicros, t.tokens, r.id]);
      }
      after = page[page.length - 1].id;
    }
  }
  // Migration 085 parity: the @mention index My Work reads (PO-1180). Placed
  // after 086/090 on purpose (085 was reserved); it depends on neither.
  await db.exec(`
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

  // Migration 095 parity: agent wake-up targets + delivery ledger (PO-1181).
  await db.exec(`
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

  // Migration 087 parity: per-person stream marks (channel read state, mention
  // marked done) and the final state of a wake-up delivery (PO-1190/PO-1189).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS stream_marks (
      user_id TEXT NOT NULL,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL,
      PRIMARY KEY (user_id, nest_id, kind, ref, subject)
    );
    ALTER TABLE agent_wake_deliveries ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE agent_wake_deliveries ADD COLUMN IF NOT EXISTS finished_at TEXT;
    ALTER TABLE agent_wake_deliveries ADD COLUMN IF NOT EXISTS event TEXT NOT NULL DEFAULT 'agent.mention';
  `);

  // Migration 097 parity: channel message actions (PO-1196) — message pins and
  // saved messages on node_pins, tombstone columns on a message, and the two
  // new tables (reactions, edit history). See migrations.ts.
  await db.exec(`
    ALTER TABLE node_pins ADD COLUMN IF NOT EXISTS message_id TEXT;
    ALTER TABLE node_pins ADD COLUMN IF NOT EXISTS thread_id TEXT;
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
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS edited_at TEXT;
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS deleted_at TEXT;
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS deleted_by TEXT;
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS deleted_reason TEXT;
  `);

  // Migration 098 parity: the team chat harness, slice C2 (PO-1197) — the
  // nest's own chat switch. Conversations, members, the private marker and
  // notification levels live in existing tables (see migrations.ts).
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS chat_enabled INTEGER NOT NULL DEFAULT 1;
  `);

  // Migration 099 parity: agent profiles — an admin-set description per
  // agent handle (team chat C7, PO-1198).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS agent_profiles (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      handle TEXT NOT NULL,
      description TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (nest_id, handle)
    );
  `);

  await db.run("DELETE FROM agent_webhooks WHERE LOWER(handle) IN ('hootie', 'nest', 'channel', 'here', 'everyone')", []);

  // Migration 100 parity: hired agents (PO-1201) — the row a hired Hootie
  // has, and a key agent's marker (ref = its api_keys id); every other hire
  // is derived from the existing tables.
  await db.exec(`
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

  // Migration 101 parity: Surfaces binding history (po-1437).
  await db.exec(surfacesBindingHistoryDdl(NOW));

  // Migration 102 parity: document moves and tag changes (see migrations.ts).
  await db.exec(`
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

  // Migration 103 and 110 parity: a seed also writes boards, channels and task
  // stages (PO-1411), and tables, views and artifacts (PO-1618). A fresh table
  // already has the widest CHECK; an older one swaps it once.
  await db.exec(seedItemKindsPostgres());

  // Migration 104 parity: the nest a link token came from.
  await db.exec("ALTER TABLE surface_link_tokens ADD COLUMN IF NOT EXISTS nest_id TEXT;");

  // Migration 105 parity: a hired key agent's owner by user id (PO-1580). The
  // backfill runs once: a later boot must not hand an orphan to a new account on the old address.
  await db.exec("ALTER TABLE hired_agents ADD COLUMN IF NOT EXISTS hired_by_user_id TEXT;");
  if (pendingOnce.has("105_hired_agent_owner_id")) await db.exec(HIRED_AGENT_OWNER_BACKFILL);

  // Migration 106 parity: the cross-server cap on automatic judge runs (PO-1600).
  await db.exec("ALTER TABLE surface_settings ADD COLUMN IF NOT EXISTS max_auto_judges INTEGER NOT NULL DEFAULT 3;");

  // Migration 107 parity: a private channel's own nest (PO-1555).
  await db.exec(`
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

  // Migration 108 parity: a schedule at a time of day (PO-1558).
  await db.exec(`
    ALTER TABLE schedules ADD COLUMN IF NOT EXISTS at_time TEXT;
    ALTER TABLE schedules ADD COLUMN IF NOT EXISTS weekday INTEGER;
    ALTER TABLE schedules ADD COLUMN IF NOT EXISTS time_zone TEXT;
  `);

  // Migration 109 parity: two-person consent for a one-on-one's nest (PO-1556).
  await db.exec(`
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

  // Migration 111 parity: who asked an owner to invite someone else (PO-1625).
  await db.exec(`
    ALTER TABLE access_requests ADD COLUMN IF NOT EXISTS invited_by TEXT;
    CREATE INDEX IF NOT EXISTS idx_access_requests_invited_by ON access_requests(nest_id, invited_by) WHERE invited_by IS NOT NULL;
  `);

  // Migration 115 parity: the view a nest opens on (PO-1627).
  await db.exec("ALTER TABLE nests ADD COLUMN IF NOT EXISTS opens_on TEXT;");

  // Migration 117 parity: Connect Slack (PO-1762). Link method `oauth` and the
  // per-person DM switch, the sign-in state's purpose, nonce hash and PKCE
  // verifier, and the workspace name. Idempotent.
  await db.exec(connectSlackPostgres());

  // Migration 117 parity: what a Slack account link does to nest access
  // (PO-1624). The backfill runs once: a nest an owner later sets to
  // ask_owner must not flip back to automatic on the next boot.
  await db.exec("ALTER TABLE nests ADD COLUMN IF NOT EXISTS slack_link_access TEXT NOT NULL DEFAULT 'ask_owner';");
  if (pendingOnce.has("117_nest_slack_link_access")) await db.exec(SLACK_LINK_ACCESS_BACKFILL);

  // Migration 118 parity: Hootie's confirm cards (F8).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS hootie_batches (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      items_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hootie_batches_user ON hootie_batches(user_id, expires_at);
  `);
  // Migration 120 parity: chat membership rows left behind by people removed
  // from a private nest (rollup 4 walk-through W-2). Once, and once more as
  // 133 for people removed while the nest was org or public (po-2060).
  if (pendingOnce.has("120_orphan_chat_memberships") || pendingOnce.has("133_orphan_chat_memberships_again")) await db.exec(ORPHAN_CHAT_MEMBERSHIPS_BACKFILL);
  // Migration 121 parity: account-level inbox notices have no nest (W-1). Once.
  if (pendingOnce.has("121_account_notices")) await db.exec("ALTER TABLE notifications ALTER COLUMN nest_id DROP NOT NULL");

  // Migration 110 parity: the distill page.
  for (const [name, type] of DISTILL_JOB_COLUMNS) {
    await db.exec(`ALTER TABLE distill_jobs ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  // Migration 111 parity: source connections.
  await db.exec(CONNECTIONS_DDL);

  // Migration 112 parity: saved distills with a schedule.
  await db.exec(DISTILL_SCHEDULES_DDL);

  // Migration 113 parity: a deleted distill schedule is kept until restored.
  for (const [name, type] of DISTILL_SCHEDULE_COLUMNS) {
    await db.exec(`ALTER TABLE distill_schedules ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  // Migration 114 parity: the schedule that started a distill job.
  for (const [name, type] of DISTILL_JOB_SCHEDULE_COLUMNS) {
    await db.exec(`ALTER TABLE distill_jobs ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }
  await db.exec(DISTILL_JOB_SCHEDULE_INDEX);

  // Migration 119 parity: Home's per-person Hootie state on user_onboarding (PO-1654).
  await db.exec(
    "ALTER TABLE user_onboarding ADD COLUMN IF NOT EXISTS home_seen_at TEXT; ALTER TABLE user_onboarding ADD COLUMN IF NOT EXISTS home_prev_seen_at TEXT; ALTER TABLE user_onboarding ADD COLUMN IF NOT EXISTS hootie_proactive TEXT; ALTER TABLE user_onboarding ADD COLUMN IF NOT EXISTS brief_key TEXT; ALTER TABLE user_onboarding ADD COLUMN IF NOT EXISTS brief_text TEXT;",
  );

  // Migration 126 parity: the first run's recipe pick (PO-1977).
  await db.exec("ALTER TABLE user_onboarding ADD COLUMN IF NOT EXISTS recipe_pick TEXT");

  // Migration 132 parity: po-1223 — extend message_reactions to document stream posts.
  await db.exec(`
    ALTER TABLE message_reactions DROP CONSTRAINT IF EXISTS message_reactions_pkey;
    ALTER TABLE message_reactions ALTER COLUMN thread_id DROP NOT NULL;
    ALTER TABLE message_reactions ALTER COLUMN comment_id DROP NOT NULL;
    ALTER TABLE message_reactions ADD COLUMN IF NOT EXISTS version INTEGER;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_message_reactions_comment_unique
      ON message_reactions(comment_id, emoji, user_id) WHERE comment_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_message_reactions_version_unique
      ON message_reactions(nest_id, node_id, version, emoji, user_id) WHERE comment_id IS NULL AND version IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_message_reactions_node_version
      ON message_reactions(nest_id, node_id, version) WHERE comment_id IS NULL AND version IS NOT NULL;
  `);

  // Migration 135 parity: version numbers thrown away by a discard (po-2157).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS node_version_marks (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      max_version INTEGER NOT NULL,
      PRIMARY KEY (nest_id, node_id)
    );
  `);

  // Migration 137 parity: public reader comment model (CU-wdqcq01xc2).
  await db.exec(`
    ALTER TABLE nests ADD COLUMN IF NOT EXISTS public_comments TEXT NOT NULL DEFAULT 'off';
    ALTER TABLE annotation_threads ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'approved';
    ALTER TABLE annotation_threads ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'member';
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'approved';
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS moderated_by TEXT;
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS moderated_at TEXT;
    ALTER TABLE annotation_comments ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'member';
    CREATE INDEX IF NOT EXISTS idx_annot_comments_moderation ON annotation_comments(moderation_status);
  `);

  // Migration 123 parity: Approvals in Slack (PO-1762). The DM rows and the
  // admin switch "Send approvals to people in Slack". Idempotent.
  await db.exec(approvalDmsPostgres(NOW));

  // Migration 124 parity: Email a nest, rollup 1 (PRD §8). Idempotent.
  await db.exec(emailNestDdl());

  // Migration 125 parity: Email a nest, rollup 2 (reply addresses, email
  // modes, the gate). Idempotent: columns IF NOT EXISTS, the gate's start
  // time ON CONFLICT DO NOTHING, rollup 1's opt-outs moved (not copied).
  for (const [table, column, type] of EMAIL_NEST_R2_COLUMNS) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`);
  }
  await db.exec(emailNestR2Ddl());
  // One transaction, so a crash between the copy and the delete loses no opt-out (N-9).
  await db.transaction(async (tx) => {
    for (const step of emailNestR2Data(new Date().toISOString())) await tx.run(step.sql, step.params as any[]);
  });

  // Migration 127 parity: Memory rules (src/memory/schema-ddl.ts). Idempotent.
  await db.exec(MEMORY_DDL);
  for (const [table, name, type] of MEMORY_COLUMNS) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  // Migration 131 parity: Service desk (src/email-nest/schema-ddl.ts). Idempotent.
  await db.exec(serviceDeskDdl());

  // Migration 005 parity: anon-owned nests default to public visibility —
  // never one whose service desk is on or ever took a request: those hold
  // customers' email and stay private (src/email-nest/service-desk.ts).
  await db.run(
    `UPDATE nests SET visibility = 'public' WHERE user_id = ? AND visibility = 'private'
       AND id NOT IN (SELECT nest_id FROM service_desks WHERE enabled = 1)
       AND id NOT IN (SELECT nest_id FROM service_requests)`,
    [ANON_USER_ID],
  );

  // Last: every table exists by now, and nothing above waits on these.
  await buildOnlineIndexes(db);
}
