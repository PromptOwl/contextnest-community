import { cleanTaskRules } from "../nodes/task-rules.js";
import { applyRecipe, assertRecipe, parseRecipeRef } from "./recipe-service.js";
import { DOCUMENTS_ONLY_SQL, NOT_ARCHIVED_SQL } from "../governance/stream-service.js";
import { nestSetup, setupAccessOf } from "./setup-service.js";
import { backfillTicketNumbers } from "../nodes/ticket-backfill.js";
import { syncTicketCounters } from "../nodes/ticket-numbers.js";
import { Hono } from "hono";
import { emailRepliesSettings, setNestEmailReplies } from "../email-nest/replies.js";
import type { AuthEnv } from "../auth/middleware.js";
import { isNestMember } from "../channels/channel-service.js";
import {
  resolveNestPermission,
  resolveNestAccess,
  capForArchive,
  isServerAdminUserId,
} from "../shared/access.js";
import {
  createNest,
  importNest,
  listNests,
  listSharedNests,
  listPublicNests,
  getNest,
  deleteNest,
  archiveNest,
  restoreNest,
  pinNest,
  unpinNest,
  pinnedNestIds,
  renameNest,
  isStewardshipEnabled,
  setStewardshipEnabled,
  nestAccessLogEnabled,
  nestOpensOn,
  setNestOpensOn,
  parseNestOpensOn,
  NEST_OPENS_ON,
  DEFAULT_NEST_OPENS_ON,
  setAccessLogEnabled,
  disableStewardshipAndWipeGovernance,
  nestAllowsSelfApprove,
  nestCreatorIsReviewer,
  setCreatorIsReviewer,
  nestOrgContributions,
  validateOrgContributionsPatch,
  setOrgContributions,
  nestReviewSlaHours,
  setReviewSlaHours,
  MAX_REVIEW_SLA_HOURS,
  setAllowSelfApprove,
  nestReviewsPrimeOnly,
  nestSlackLinkAccess,
  parseSlackLinkAccess,
  setSlackLinkAccess,
  setPrimeOnlyReview,
  nestPrimeTags,
  nestAlwaysIncludeTags,
  setAlwaysIncludeTags,
  setPrimeTags,
  nestDoneTags,
  nestTaskRules,
  setTaskRules,
  setDoneTags,
  nestRequiresPushConfirmation,
  setRequirePushConfirmation,
} from "./service.js";
import {
  registerImportedDocuments,
  stageImportedFiles,
  isDerivedAnnotationsNode,
  DERIVED_ANNOTATIONS_SUFFIX,
} from "../nodes/service.js";
import {
  listUnsyncedFolders,
  syncUnsyncedFolder,
  deleteUnsyncedFolder,
} from "./unsynced-service.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { grantCoversNode, listUserGrants } from "../governance/grants-service.js";
import { AppError, ValidationError, NotFoundError, ForbiddenError, isVaultLockTimeout } from "../shared/errors.js";
import { ContextNestError } from "@promptowl/contextnest-engine";
import {
  resolveUserRoles,
  getStewardsForUser,
  resolveGrantRoles,
} from "../governance/stewardship-service.js";
import { getDb } from "../db/client.js";
import { suffixOf } from "../db/sql.js";
import { config } from "../config.js";
import { isLicenseAdminUserId } from "../auth/license.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { attributeRequest } from "../shared/client-metadata.js";
import { parseStoredBranding } from "../shared/branding.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import { nestChatEnabled } from "../chat/settings.js";
import { channelOfNests, oneOnOneOf } from "../chat/chat-nests.js";

/**
 * Effective permission for a nest, honoring open-mode + anon-owned nests.
 *
 * In open mode, the access-control middleware grants everyone "owner" at
 * the route level, but per-handler checks run resolveNestPermission fresh
 * against the DB. If the caller has a stale Bearer token (non-anon user),
 * the DB check says "none" and the handler 404s even though the middleware
 * let the request through. Symptom: toggling stewardship on an anon-owned
 * nest silently fails when a real-user token is present in localStorage.
 *
 * Rule: in open mode, anon-owned nests are the ungoverned commons —
 * anyone is effectively the owner.
 */
/**
 * As effectivePermission, but hands back the underlying facts too, so a caller
 * that also needs "is this grant-only?" doesn't re-resolve the whole thing.
 * `access.permission` is the RAW merge — "none" for a grantee — while the
 * returned `permission` is the route-layer view.
 */
async function effectiveAccess(nestId: string, userId: string) {
  // One fetch answers the open-mode commons check, the permission merge, and
  // the grant check below — all three used to be separate round trips.
  const access = await resolveNestAccess(nestId, userId);
  if (config.AUTH_MODE === "open" && access.ownerId === ANON_USER_ID) {
    // The commons promotion is an access rule, not an exemption from archiving
    // — an archived nest is read-only here too. `rawPermission` still says
    // "owner", which is what archive/restore/delete gate on.
    return {
      permission: capForArchive("owner", access.archived),
      access: { ...access, rawPermission: "owner" as const },
    };
  }
  const permission = access.permission;
  // Someone shared a single document or folder holds no nest-wide permission,
  // so resolveNestPermission answers "none" — and it must keep doing so, since
  // app.ts routes exactly that answer into the per-node grant checks. At the
  // route layer, though, "none" means 404, which 404'd the very nest they were
  // just given a link into: the middleware admitted them, then the handlers
  // told them it did not exist.
  //
  // Treat a grantee as a reader HERE, in the one helper every nest route
  // shares, rather than per-handler. It widens nothing that matters: handlers
  // that do real work (rename, delete, import, settings write) demand
  // owner/admin and now answer 403 instead of 404, and every document read
  // still runs through the grants themselves (listNodesForCaller and the
  // middleware), so a grantee sees their slice and no more.
  if (permission === "none" && access.hasGrant) {
    return { permission: "read" as const, access };
  }
  return { permission, access };
}

async function effectivePermission(nestId: string, userId: string) {
  return (await effectiveAccess(nestId, userId)).permission;
}

/** True when the caller reaches this nest ONLY through a share grant. */
function isGrantOnly(access: { permission: string; hasGrant: boolean }) {
  return access.permission === "none" && access.hasGrant;
}

export const nestRoutes = new Hono<AuthEnv>();

/**
 * The nest row as clients see it: the stored branding JSON is swapped for a
 * parsed, re-validated `branding` object (null = unbranded). Applied to EVERY
 * nest payload this router returns (list, get, create, import, rename), so the
 * raw column never leaves the server. GET /nests/:id is the read a public
 * reader already makes, so reader-mode branding needs no extra route — and a
 * nest the caller can't read 404s before this runs.
 */
function withParsedBranding<T extends { id: string; branding_json?: string | null } | null>(nest: T) {
  if (!nest) return nest;
  const { branding_json, ...rest } = nest as NonNullable<T>;
  return { ...rest, branding: parseStoredBranding(branding_json, nest.id) };
}

// GET /nests[?archived=1]
nestRoutes.get("/", async (c) => {
  const userId = c.get("userId");
  // ?archived=1 is the dashboard's Archived tab: ONLY archived nests, and only
  // owned ones. Archive, restore and delete are the owner's, so a collaborator
  // has nothing to do with an archived nest — shared and public discovery skip
  // archived rows entirely rather than showing cards with no action on them.
  const archivedOnly = c.req.query("archived") === "1";
  const owned = await listNests(userId, { archived: archivedOnly });
  // Collaborator/steward grants are independent of stewardship — a shared
  // nest stays visible whether or not governed mode is on.
  const shared = archivedOnly ? [] : await listSharedNests(userId);
  // Public-but-not-mine; surfaces them in dashboard list.
  const publicExtras = archivedOnly ? [] : await listPublicNests(userId);

  // Annotate each row with the caller's effective permission so the UI
  // can render an accurate share line and gate destructive actions
  // (delete) on owner-only without an extra round-trip per card.
  // `effectivePermission` already handles the open-mode anon nest case
  // where everyone is the owner. For shared nests we also resolve the
  // owner's email so the card can show "shared by …" instead of a
  // bare badge.
  const db = getDb();
  // The name is what a card shows; the email stays for code that matches on it.
  const ownerSql = "SELECT email, name FROM users WHERE id = ?";
  const ownerOf = async (ownerId: string) =>
    ownerId === ANON_USER_ID
      ? undefined
      : ((await db.get(ownerSql, [ownerId])) as { email?: string; name?: string } | undefined);
  // Resolve the caller's email once so we can merge steward roles into the
  // per-card label. A steward (editor/reviewer) without a collaborator grant
  // resolves to permission='read' (see resolveNestPermission), so the card
  // would mislabel them "Viewer" unless we surface their steward roles too.
  const callerEmail = await resolveCallerEmail(userId);
  // The caller's pins, in one query for the whole grid rather than a boolean
  // lookup per card. Stamped onto every row below so the dashboard can float
  // them to the top without a second round-trip.
  const pinned = await pinnedNestIds(userId);
  const annotate = async (n: { id: string; user_id: string; stewardship_enabled?: number }) => {
    const { permission, access } = await effectiveAccess(n.id, userId);
    // Grant-only card: the caller reaches this nest ONLY through a share
    // grant, so the card describes their slice (counts scoped below, roster
    // withheld). The RAW merge on `access` is what distinguishes them —
    // someone who is both a collaborator and a grantee is a normal reader.
    if (
      permission !== "owner" && // open-mode commons promotion outranks a grant
      isGrantOnly(access)
    ) {
      const owner = await ownerOf(n.user_id);
      return {
        ...n,
        permission: "read" as const,
        is_owner: false,
        owner_email: owner?.email ?? null,
        owner_name: owner?.name ?? null,
        roles: ["viewer"],
        grant_only: true,
        stewardship_enabled: !!n.stewardship_enabled,
        pinned: pinned.has(n.id),
      };
    }
    // Ownership, not the effective permission: an archived nest caps everyone
    // at 'read', and the card still has to offer its owner Restore and Delete.
    const is_owner = access.rawPermission === "owner";
    // Role badge on shared cards. resolveGrantRoles merges the caller's RAW
    // grants (collaborator + steward + team) in parallel — NOT resolveUserRoles,
    // which folds a license/super admin to "admin" on every nest and would
    // mislabel a server admin who is only an editor here. Owner-email lookup is
    // independent, so fire both together.
    const [roles, owner] = await Promise.all([
      is_owner
        ? Promise.resolve<string[]>(["owner"])
        : resolveGrantRoles(n.id, callerEmail, userId),
      is_owner ? undefined : ownerOf(n.user_id),
    ]);
    // Surface governance state so the dashboard card's "Ungoverned" badge
    // reflects whether stewardship is actually on — not just anon-ownership.
    // The column already rode in on the SELECT * row, so no per-nest query.
    return {
      ...n,
      permission,
      is_owner,
      owner_email: owner?.email ?? null,
      owner_name: owner?.name ?? null,
      roles,
      grant_only: false,
      stewardship_enabled: !!n.stewardship_enabled,
      pinned: pinned.has(n.id),
    };
  };
  // Dedupe by id (owner/shared rows win over public discovery row), then
  // annotate every card concurrently — the per-nest grant lookups are the
  // dashboard's hot path, so a serial loop paid N× the latency for nothing.
  // A nest-scoped API key lists only its own nest.
  const nestScope = c.get("nestScope");
  const seen = new Set<string>();
  const deduped: Array<(typeof owned)[number]> = [];
  for (const n of [...owned, ...shared, ...publicExtras]) {
    if (nestScope && n.id !== nestScope) continue;
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    deduped.push(n);
  }
  // Rows the caller reaches through visibility ALONE — no ownership, no
  // collaborator/steward/team row. The dashboard's "My nests" scope leaves
  // these out and labels them on All, so it needs the fact stated rather
  // than inferred from an empty roles list (a public nest you're also an
  // editor of is yours).
  const memberIds = new Set([...owned, ...shared].map((n) => n.id));
  // A private channel's own nest (PO-1555) names its channel and parent nest,
  // so lists show it under that nest, not as one more nest. Every row here is
  // readable by the caller, and a reader of a channel nest is in its parent.
  const channelOf = await channelOfNests(deduped.map((n) => n.id));
  const out = (await Promise.all(deduped.map(annotate))).map((row) => ({
    ...row,
    discovered: !memberIds.has(row.id),
    channel_of: channelOf.get(row.id) ?? null,
  }));

  // Tile metadata: per-nest document count + people (collaborators + active
  // stewards). All three are single grouped queries rather than per-nest
  // work — the doc count uses node_versions (every live doc, API-created or
  // imported, is registered there; deletes remove its rows) so listing stays
  // one round-trip instead of a filesystem scan per card on every load.
  // NOTE: Postgres returns COUNT(...) as a string (bigint), SQLite as a number.
  // Coerce with Number(r.c) so document_count is a real number — otherwise the
  // dashboard banner's `sum + n.document_count` concatenates ("40"+"0"+"346"…)
  // instead of adding, producing a giant nonsense total.
  // The same grouped scan also yields the newest version timestamp per nest,
  // which is what "recent activity" means for a nest — the nests row itself
  // only carries created_at.
  //
  // The derived `— Annotations` projections are excluded from the COUNT but
  // NOT from the rows: they are machine-maintained nodes that every listing
  // hides (isDerivedAnnotationsNode), so counting them made a card read one
  // document high per commented artifact — permanently, which is what a stale
  // cache looks like. A conditional COUNT rather than a WHERE, because
  // MAX(created_at) comes from the same scan and a comment IS activity on the
  // nest: dropping those rows would make a just-discussed nest look untouched.
  // Channels and conversations are chat, not documents (the stream's
  // DOCUMENTS_ONLY_SQL): every nest has #general (PO-1853), and a new one must
  // still read "0 documents".
  const docRows = (await db.all(
    `SELECT v.nest_id AS nest_id,
            COUNT(DISTINCT CASE
              WHEN ${suffixOf(db, "v.node_id", DERIVED_ANNOTATIONS_SUFFIX.length)} <> ?
               AND ${DOCUMENTS_ONLY_SQL}
               AND ${NOT_ARCHIVED_SQL}
              THEN v.node_id END) AS c,
            MAX(v.created_at) AS last_activity
       FROM node_versions v GROUP BY v.nest_id`,
    [DERIVED_ANNOTATIONS_SUFFIX],
  )) as Array<{ nest_id: string; c: number; last_activity: string | null }>;
  const docByNest = new Map(docRows.map((r) => [r.nest_id, Number(r.c)]));
  const activityByNest = new Map(docRows.map((r) => [r.nest_id, r.last_activity]));
  const collabRows = (await db.all(
    "SELECT nest_id, COUNT(*) AS c FROM nest_collaborators GROUP BY nest_id",
  )) as Array<{ nest_id: string; c: number }>;
  const collabByNest = new Map(collabRows.map((r) => [r.nest_id, Number(r.c)]));
  const stewardRows = (await db.all(
    "SELECT nest_id, COUNT(DISTINCT user_email) AS c FROM stewards WHERE is_active = 1 GROUP BY nest_id",
  )) as Array<{ nest_id: string; c: number }>;
  const stewardByNest = new Map(stewardRows.map((r) => [r.nest_id, Number(r.c)]));
  // Who, not just how many — the card face shows the actual people. Two
  // grouped queries; capped client-side to a handful of chips.
  const stewardEmailRows = (await db.all(
    `SELECT nest_id, user_email FROM stewards WHERE is_active = 1
      GROUP BY nest_id, user_email ORDER BY MIN(assigned_at)`,
  )) as Array<{ nest_id: string; user_email: string }>;
  const stewardEmailsByNest = new Map<string, string[]>();
  for (const r of stewardEmailRows) {
    const arr = stewardEmailsByNest.get(r.nest_id) ?? [];
    if (arr.length < 8) arr.push(r.user_email);
    stewardEmailsByNest.set(r.nest_id, arr);
  }
  const collabEmailRows = (await db.all(
    `SELECT nc.nest_id, u.email FROM nest_collaborators nc
       JOIN users u ON u.id = nc.user_id ORDER BY nc.granted_at`,
  )) as Array<{ nest_id: string; email: string }>;
  const collabEmailsByNest = new Map<string, string[]>();
  for (const r of collabEmailRows) {
    const arr = collabEmailsByNest.get(r.nest_id) ?? [];
    if (arr.length < 8) arr.push(r.email);
    collabEmailsByNest.set(r.nest_id, arr);
  }
  // A grant-only card must describe the caller's slice, not the nest. The
  // grouped counts above are nest-wide totals, and the people rows are the
  // nest's roster — both would tell someone shared one document how many
  // documents and which colleagues they cannot see. Count the node ids their
  // grants actually cover (one query for all such nests) and blank the roster.
  const grantOnlyIds = out.filter((n) => n.grant_only).map((n) => n.id);
  const grantedDocsByNest = new Map<string, number>();
  if (grantOnlyIds.length) {
    // Share grants AND document/tag steward rows (po-1569) — the same slice
    // the node list shows them.
    const grantTargetsByNest = new Map(
      await Promise.all(
        grantOnlyIds.map(async (id) => [id, await listUserGrants(id, userId)] as const),
      ),
    );
    const rows = (await db.all(
      `SELECT DISTINCT v.nest_id, v.node_id FROM node_versions v
        WHERE v.nest_id IN (${grantOnlyIds.map(() => "?").join(",")}) AND ${NOT_ARCHIVED_SQL}`,
      grantOnlyIds,
    )) as Array<{ nest_id: string; node_id: string }>;
    for (const r of rows) {
      const targets = grantTargetsByNest.get(r.nest_id) ?? [];
      if (isDerivedAnnotationsNode(r.node_id)) continue;
      if (grantCoversNode(targets, r.node_id)) {
        grantedDocsByNest.set(r.nest_id, (grantedDocsByNest.get(r.nest_id) ?? 0) + 1);
      }
    }
  }
  // withParsedBranding: the raw branding_json column never leaves the server —
  // each card carries the parsed, re-validated `branding` like GET /nests/:id.
  const withMeta = out.map((raw) => withParsedBranding(raw)).map((n) =>
    n.grant_only
      ? {
          ...n,
          document_count: grantedDocsByNest.get(n.id) ?? 0,
          collaborator_count: 0,
          steward_count: 0,
          steward_emails: [] as string[],
          collaborator_emails: [] as string[],
        }
      : {
          ...n,
          last_activity: activityByNest.get(n.id) ?? null,
          document_count: docByNest.get(n.id) ?? 0,
          collaborator_count: collabByNest.get(n.id) ?? 0,
          steward_count: stewardByNest.get(n.id) ?? 0,
          steward_emails: stewardEmailsByNest.get(n.id) ?? [],
          collaborator_emails: collabEmailsByNest.get(n.id) ?? [],
        },
  );
  return c.json({ nests: withMeta });
});

// POST /nests
// POST /nests {name, description?, recipe?} — `recipe` is an id from GET
// /recipes (PO-1411). It is checked before the nest exists (an unknown one is
// 404 and nothing is created), then applied through the seed engine; the
// result says what it made. "blank" or no recipe: the nest as before.
nestRoutes.post("/", async (c) => {
  const body = await c.req.json<{ name?: string; description?: string; recipe?: unknown }>();
  if (!body.name) {
    throw new ValidationError("name is required");
  }
  const ref = parseRecipeRef(body.recipe);
  if (ref) await assertRecipe(ref, c.get("userId"));

  const nest = await createNest(c.get("userId"), body.name, body.description);
  if (!ref) return c.json({ nest: withParsedBranding(nest) }, 201);
  const recipe = await applyRecipe(nest.id, ref, c.get("userId"), { keyId: c.get("apiKeyId") ?? null, agentSurface: false });
  return c.json({ nest: withParsedBranding(nest), recipe }, 201);
});

/** Run one import step; anything unexpected surfaces naming the step, not as a
 *  bare "Something went wrong". Errors the app already maps pass through with
 *  their own status: AppErrors, a vault-lock timeout (retryable 503) and an
 *  engine validation refusal (400 naming the rule). */
async function importStep<T>(step: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const engineHandled =
      isVaultLockTimeout(err) || (err instanceof ContextNestError && err.code === "VALIDATION_FAILED");
    if (err instanceof AppError || engineHandled) throw err;
    console.error(`[import] ${step} failed`, err);
    throw new AppError(500, `Import stopped while ${step}: ${(err as Error)?.message ?? String(err)}`);
  }
}

// POST /nests/import — import a folder the user picked in their browser. The
// browser uploads each file's relative path + content; the server writes them
// into the nest's own storage under DATA_ROOT (it never browses its own disk),
// so import works whether or not the server is colocated with the user.
// Registered as /:nestId with a literal-"import" branch (see the router-compat
// note on the unsynced routes below): a static /import sibling would knock the
// app off RegExpRouter. There is no other POST /nests/:nestId endpoint.
//
// Three call shapes, all ordinary JSON (there is deliberately no streaming
// variant any more — NDJSON progress had already committed a 200 before the
// work ran, so every real failure reached the UI as a bare "Import failed",
// and a buffering proxy swallowed the progress lines it existed to deliver):
//   { name, files, partial: true } → create the nest, write the first chunk
//   { nestId, files }              → write another chunk into that nest
//   { nestId, finalize: true }     → register the documents, return the count
// `{ name, files }` with no flags stays the one-shot import (tests, CLI).
nestRoutes.post("/:nestId", async (c) => {
  if (c.req.param("nestId") !== "import") {
    throw new NotFoundError("Not found");
  }
  const body = await c.req.json<{
    name?: string;
    files?: { path: string; content: string }[];
    nestId?: string;
    partial?: boolean;
    finalize?: boolean;
    client?: unknown;
  }>();
  const files = Array.isArray(body.files) ? body.files : [];
  const userId = c.get("userId");

  // Continuation of a chunked upload. Owner-only: these calls write files
  // straight into a nest's storage, so anything less would let any caller
  // inject documents into someone else's nest.
  if (body.nestId) {
    const target = body.nestId;
    const nest = await getNest(target);
    if (
      !nest ||
      !nest.is_imported ||
      (await effectivePermission(target, userId)) !== "owner"
    ) {
      throw new NotFoundError("Nest not found");
    }
    const email = await resolveCallerEmail(userId);
    if (body.finalize) {
      return c.json({
        nest: withParsedBranding(nest),
        ...(await importStep("publishing documents", () =>
          registerImportedDocuments(target, email, attributeRequest(c, body.client)),
        )),
      });
    }
    // Staging writes files straight into vault storage, skipping the node
    // creation path and its title/id validation and write locks. That is the
    // point during an upload — the files carry their own paths and frontmatter
    // — but it should not stay open afterwards as a general raw-write door into
    // any nest the caller happens to own. Finalizing registers the documents,
    // so "nothing registered yet" is the upload still being in flight.
    const registered = (await getDb().get(
      "SELECT COUNT(*) AS c FROM node_versions WHERE nest_id = ?",
      [target],
    )) as { c: number } | undefined;
    if (Number(registered?.c ?? 0) > 0) {
      throw new ValidationError(
        "This nest has already been imported. Start a new import instead of adding files to a finished one.",
      );
    }
    console.log(`[import] chunk: nest=${target} files=${files.length}`);
    // `rejected` travels back so the browser can tell the user which files were
    // skipped, rather than reporting a clean import that quietly dropped some.
    return c.json(await importStep("uploading files", () => stageImportedFiles(target, files, email)));
  }

  if (!body.name) {
    throw new ValidationError("name is required");
  }
  console.log(
    `[import] request: name=${JSON.stringify(body.name)} files=${files.length}` +
      (body.partial ? " (first chunk)" : ""),
  );
  const email = await resolveCallerEmail(userId);
  const nest = await importNest(userId, body.name);
  try {
    const { rejected, problems, warnings } = await importStep("uploading files", () =>
      stageImportedFiles(nest.id, files, email),
    );
    // More chunks are coming — registering now would publish a partial folder.
    if (body.partial) {
      return c.json({ nest: withParsedBranding(nest), rejected, problems, warnings }, 201);
    }
    // Seed governance rows for the documents already in the folder so they
    // list as published and edit from their real version (not from scratch).
    const reg = await importStep("publishing documents", () =>
      registerImportedDocuments(nest.id, email, attributeRequest(c, body.client)),
    );
    return c.json(
      {
        nest: withParsedBranding(nest),
        ...reg,
        rejected,
        problems: [...problems, ...reg.problems],
        warnings: [...warnings, ...reg.warnings],
      },
      201,
    );
  } catch (err) {
    // The nest row exists before its content does, so a failed first chunk
    // would otherwise leave an empty nest on the dashboard.
    await deleteNest(nest.id).catch(() => {});
    throw err;
  }
});

// GET /nests/unsynced — list folders under DATA_ROOT that are candidates for
// sync (dropped in by the starter CLI or copied in manually). In key mode only
// a server admin (license admin or superadmin — same resolution as /admin/*)
// sees them; the listing reflects server-side filesystem state, so non-admins
// shouldn't be probing what's lying around on disk.
//
// Served from inside the `/:nestId` param route (literal "unsynced" branch),
// NOT as a static sibling route: RegExpRouter refuses a static path beside a
// param at the same position (UnsupportedPathError), which silently dropped
// the WHOLE app onto TrieRouter — and TrieRouter can't match greedy suffix
// routes like /:nodeId{.+}/versions for ids nested 3+ segments deep. The
// public URLs are unchanged.
async function handleUnsyncedList(c: any) {
  const userId = c.get("userId");
  if (config.AUTH_MODE !== "open" && !(await isServerAdminUserId(userId))) {
    throw new ForbiddenError("Only the server admin can list unsynced folders");
  }
  return c.json({ folders: listUnsyncedFolders() });
}

// POST /nests/unsynced/sync — convert a sibling folder into a real nest.
// Folder identifier travels in the body because leaf paths contain slashes
// ("nodes/architecture") that would split a path-param across route segments.
// Same admin-gate as the list endpoint (touches server disk). Registered as
// /:nestId/sync for the router-compat reason above; only the literal
// "unsynced" segment is served, anything else 404s.
nestRoutes.post("/:nestId/sync", async (c) => {
  if (c.req.param("nestId") !== "unsynced") {
    throw new NotFoundError("Not found");
  }
  const userId = c.get("userId");
  if (config.AUTH_MODE !== "open" && !(await isServerAdminUserId(userId))) {
    throw new ForbiddenError("Only the server admin can sync folders");
  }
  const body = await c.req.json<{ name?: string; client?: unknown }>();
  if (!body?.name) {
    throw new ValidationError("name is required");
  }
  const result = await syncUnsyncedFolder(
    userId,
    body.name,
    await resolveCallerEmail(userId),
    attributeRequest(c, body.client),
  );
  return c.json(result, 201);
});

// DELETE /nests/unsynced/sync — remove an unsynced folder the user doesn't want
// (leftover files taking up space, no intention to sync). Same admin-gate as
// sync (touches server disk). Name travels in the body because leaf paths
// contain slashes. Registered on the same literal "unsynced" branch.
nestRoutes.delete("/:nestId/sync", async (c) => {
  if (c.req.param("nestId") !== "unsynced") {
    throw new NotFoundError("Not found");
  }
  const userId = c.get("userId");
  if (config.AUTH_MODE !== "open" && !(await isServerAdminUserId(userId))) {
    throw new ForbiddenError("Only the server admin can delete folders");
  }
  const body = await c.req.json<{ name?: string }>().catch(() => ({}) as { name?: string });
  if (!body?.name) {
    throw new ValidationError("name is required");
  }
  await deleteUnsyncedFolder(body.name);
  return c.json({ ok: true });
});

// GET /nests/:nestId
nestRoutes.get("/:nestId", async (c) => {
  const nestId = c.req.param("nestId")!;
  if (nestId === "unsynced") return handleUnsyncedList(c);
  const userId = c.get("userId");
  const { permission, access } = await effectiveAccess(nestId, userId);
  if (permission === "none") {
    throw new NotFoundError("Nest not found");
  }

  // Caller's merged effective roles (collaborator + steward), nest-wide. The
  // client gates action buttons off this instead of re-deriving from two
  // lists. Force 'owner' when open-mode/anon promotion granted it but the
  // raw resolver (which is not open-mode-aware) didn't.
  const email = await resolveCallerEmail(userId);
  let roles = await resolveUserRoles(nestId, email);
  if (permission === "owner" && !roles.includes("owner")) {
    roles = ["owner", ...roles];
  }

  // Caller's OWN steward rows (scoped) — the full roster is admin-only, but a
  // reviewer/editor needs their own rows to gate per-node affordances.
  const myStewards = await getStewardsForUser(nestId, email);

  // A share grantee, or a document/tag steward (po-1569): no nest-wide
  // permission, only a slice. Label it so the client skips nest-wide reads.
  // Gate on the effective permission, not `roles` — those count every steward
  // row, scoped or not; open-mode promotion still reads as owner here.
  const grant_only = permission === "read" && isGrantOnly(access);

  const nest = await getNest(nestId);
  // A headless access key (CU-wdqcq0314u) sees the nest's public face only —
  // not its owner, team shares, settings or publishing state.
  if (access.isHeadlessReader && nest) {
    return c.json({
      nest: {
        id: nest.id,
        name: nest.name,
        slug: nest.slug,
        description: nest.description ?? null,
        created_at: nest.created_at,
      },
      permission,
      roles: [],
      myStewards: [],
      grant_only: false,
    });
  }
  // The org-contribution domain list is the nest's governance, not something
  // every org reader needs (on a shared server org readers span customers).
  const shown = withParsedBranding(nest) as Record<string, unknown> | null;
  if (shown && permission !== "owner" && permission !== "admin") delete shown.org_domains;
  // Which view the nest opens on, never the raw column (NULL is Documents; PO-1627).
  if (shown) shown.opens_on = parseNestOpensOn(shown.opens_on) ?? DEFAULT_NEST_OPENS_ON;
  const member = await isNestMember(nestId, userId);
  // Hootie's system nest (rollup 6 W-6/W-7/W-9): no sharing, no chat, and the
  // way back is Settings → Hootie; the app hides the controls that don't apply.
  const system = await (await import("./system-nest-guard.js")).isSystemNest(nestId);
  // A one-on-one's shared nest: its readers are the conversation's two people (po-1774).
  const oneOnOne = await oneOnOneOf(nestId);
  return c.json({
    nest: shown,
    ...(system ? { system: true } : {}),
    ...(oneOnOne ? { one_on_one: oneOnOne } : {}),
    permission,
    roles: grant_only ? ["viewer"] : roles,
    myStewards,
    grant_only,
    // Who gets Setup and which sections (GET /nests/:id/setup's own rule), or
    // null: the app shows the Setup entry by this and nothing else.
    setup: grant_only ? null : setupAccessOf(access.permission),
    // A person added to the nest (channelAccess's rule); a client shows channels when true.
    member,
    // Team chat (C2, PO-1197) is on for this caller here: the server switch,
    // the nest's own setting, and they are a member. Off → no chat UI at all.
    chat: member && (await nestChatEnabled(nestId)),
    // CU-wdqcq05rz6: this caller may suggest documents and edits here, as
    // drafts for review — their permission stays 'read'.
    org_contributor:
      permission === "read" && access.orgContributor && credentialMayContribute(c),
  });
});

// PATCH /nests/:nestId — rename nest (and/or update description). Owner or
// admin (nest-admin role) only; shared collaborators with edit access do not
// get rename rights because the slug is user-visible and changing it ripples
// to URLs/links.
nestRoutes.patch("/:nestId", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const permission = await effectivePermission(nestId, userId);
  if (permission === "none") {
    throw new NotFoundError("Nest not found");
  }
  if (permission !== "owner" && permission !== "admin") {
    throw new ForbiddenError(
      "Only the nest owner or an admin can rename a nest.",
    );
  }
  const body = await c.req.json<{
    name?: string;
    description?: string | null;
    visibility?: unknown;
  }>();
  // Visibility is set at PATCH /nests/:id/visibility; on Hootie's system nest
  // a widening asked for here is refused, never a silent 200 (rollup 6 W-7).
  if (body.visibility !== undefined && body.visibility !== "private") {
    await (await import("./system-nest-guard.js")).assertNotSystemNest(nestId, "share");
  }
  const nest = await renameNest(nestId, {
    name: body.name,
    description: body.description,
  });
  return c.json({ nest: withParsedBranding(nest) });
});


/**
 * POST/DELETE /nests/:nestId/pin — the caller's own bookmark on this nest.
 *
 * No permission tier beyond seeing the nest: a pin changes nothing about the
 * nest and is visible to nobody else, so a viewer may pin exactly as an owner
 * does. It is NOT ungated, though — the read check below is what stops the
 * endpoint being used to find out whether a nest id exists.
 */
nestRoutes.post("/:nestId/pin", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  if ((await effectivePermission(nestId, userId)) === "none") {
    throw new NotFoundError("Nest not found");
  }
  await pinNest(userId, nestId);
  return c.json({ pinned: true });
});

nestRoutes.delete("/:nestId/pin", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  if ((await effectivePermission(nestId, userId)) === "none") {
    throw new NotFoundError("Nest not found");
  }
  await unpinNest(userId, nestId);
  return c.json({ pinned: false });
});

/**
 * The gate for the three whole-nest actions: delete, archive, restore. Real-owner
 * nests are the owner's alone. The ungoverned commons (anon-owned nests) are the
 * exception:
 *   - open mode: effectiveAccess promotes anon nests to "owner" for every
 *     caller, so anyone in the workspace can act on them.
 *   - key mode (closed/single): the server license-admin acts as caretaker for
 *     the commons; without this branch their real user-id resolves to "none"
 *     and the call 404s.
 *
 * Gates on `rawPermission`, not the effective one: an archived nest caps
 * everybody at 'read', and restoring or deleting it has to stay possible.
 */
async function requireNestCaretaker(nestId: string, userId: string, verb: string) {
  const nest = await getNest(nestId);
  if (!nest) {
    throw new NotFoundError("Nest not found");
  }
  const { access } = await effectiveAccess(nestId, userId);
  const adminCaretaker =
    config.AUTH_MODE !== "open" &&
    nest.user_id === ANON_USER_ID &&
    (await isLicenseAdminUserId(userId));
  // A sealed personal nest (Surfaces): a server admin keeps DELETE — and only
  // delete — though they can't open it (Misha, 2026-11-01).
  const sealedDelete = verb === "delete" && access.sealedAdmin === true && (await isServerAdminUserId(userId));
  if (access.rawPermission !== "owner" && !adminCaretaker && !sealedDelete) {
    throw new ForbiddenError(
      `You don't have permission to ${verb} this nest. Only the nest owner can ${verb} it.`,
    );
  }
  return nest;
}

// DELETE /nests/:nestId
nestRoutes.delete("/:nestId", async (c) => {
  const nestId = c.req.param("nestId")!;
  await requireNestCaretaker(nestId, c.get("userId"), "delete");
  await deleteNest(nestId);
  return c.json({ deleted: true });
});

// POST /nests/:nestId/archive — put the nest away, reversibly. Nothing is
// deleted: it leaves every listing, goes read-only (see resolveNestAccess) and
// its published links stop resolving until it is restored.
nestRoutes.post("/:nestId/archive", async (c) => {
  const nestId = c.req.param("nestId")!;
  await requireNestCaretaker(nestId, c.get("userId"), "archive");
  await archiveNest(nestId);
  return c.json({ archived: true });
});

// POST /nests/:nestId/restore — bring it back exactly as it was.
nestRoutes.post("/:nestId/restore", async (c) => {
  const nestId = c.req.param("nestId")!;
  await requireNestCaretaker(nestId, c.get("userId"), "restore");
  await restoreNest(nestId);
  return c.json({ restored: true });
});

// GET /nests/:nestId/setup — what the nest's Setup page shows (PO-1635): the
// template, sources, agents, who can read it and where it opens, each part
// under the gate its own store has. Owner/admin: all five sections; editor:
// Sources, Agents, a read-only Who can read it; viewer 403; no access 404.
// MCP twin: context_nest_setup.
nestRoutes.get("/:nestId/setup", async (c) => {
  return c.json(await nestSetup(c.req.param("nestId")!, c.get("userId")));
});

// GET /nests/:nestId/settings — read nest settings (stewardship enabled, etc.)
nestRoutes.get("/:nestId/settings", async (c) => {
  const nestId = c.req.param("nestId")!;
  const permission = await effectivePermission(nestId, c.get("userId"));
  if (permission === "none") {
    throw new NotFoundError("Nest not found");
  }
  return c.json({
    stewardship_enabled: await isStewardshipEnabled(nestId),
    allow_self_approve: await nestAllowsSelfApprove(nestId),
    prime_only_review: await nestReviewsPrimeOnly(nestId),
    prime_tags: await nestPrimeTags(nestId),
    always_include_tags: await nestAlwaysIncludeTags(nestId),
    done_tags: await nestDoneTags(nestId),
    task_rules: await nestTaskRules(nestId),
    // Push Confirmation Gate — superadmin-only to SET (see PATCH), readable by
    // anyone who can read the nest so the CLI/UI knows the posture.
    require_push_confirmation: await nestRequiresPushConfirmation(nestId),
    creator_is_reviewer: await nestCreatorIsReviewer(nestId),
    review_sla_hours: await nestReviewSlaHours(nestId),
    access_log_enabled: await nestAccessLogEnabled(nestId),
    slack_link_access: await nestSlackLinkAccess(nestId),
    // Which view the nest opens on: chat, documents or stream (PO-1627).
    opens_on: await nestOpensOn(nestId),
    // Email to this nest (Email a nest): whether people may ask it by replying.
    ...(await emailRepliesSettings(nestId)),
    ...(await nestOrgContributions(nestId)),
  });
});

// PATCH /nests/:nestId/settings — update settings (admin-only)
nestRoutes.patch("/:nestId/settings", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");

  // Server admin, nest owner, or an admin collaborator — owners delegate
  // governance (stewards, settings, people) by granting admin; destructive
  // owner-only actions (delete, transfer) stay with the owner.
  const isServerAdmin = await isLicenseAdminUserId(userId);
  const permission = await effectivePermission(nestId, userId);

  if (!isServerAdmin && permission !== "owner" && permission !== "admin") {
    return c.json(
      {
        error:
          "Only a nest admin, the nest owner, or the server license-admin can update nest settings.",
      },
      403,
    );
  }

  const body = await c.req.json<{
    stewardship_enabled?: boolean;
    allow_self_approve?: boolean;
    prime_only_review?: boolean;
    prime_tags?: string[] | string;
    always_include_tags?: string[] | string;
    done_tags?: string[] | string;
    task_rules?: unknown;
    require_push_confirmation?: boolean;
    creator_is_reviewer?: boolean;
    review_sla_hours?: number | null;
    email_replies?: boolean;
    access_log_enabled?: boolean;
    org_contributions?: unknown;
    org_domains?: unknown;
    slack_link_access?: unknown;
    opens_on?: unknown;
  }>();

  // Email to the nest (prd.md §5, §12, EX-72): the owner, an admin, or the
  // license-admin; another superadmin's override doesn't count. Checked before
  // anything in the body is written.
  if (body.email_replies !== undefined) {
    const { mayChangeNestEmailReplies, NEST_SETTINGS_NOT_ADMIN } = await import("../email-nest/member.js");
    if (!(await mayChangeNestEmailReplies(nestId, userId))) return c.json({ error: NEST_SETTINGS_NOT_ADMIN }, 403);
  }

  // What a Slack account link does to nest access (PO-1624). Checked before
  // anything in the body is written, like the SLA below.
  const slackLinkAccess =
    body.slack_link_access === undefined ? undefined : parseSlackLinkAccess(body.slack_link_access);

  // Validated before anything is written, so a bad SLA can't leave the other
  // fields in the same body half-applied.
  if (
    body.review_sla_hours !== undefined &&
    body.review_sla_hours !== null &&
    (typeof body.review_sla_hours !== "number" ||
      !Number.isInteger(body.review_sla_hours) ||
      body.review_sla_hours < 0 ||
      body.review_sla_hours > MAX_REVIEW_SLA_HOURS)
  ) {
    throw new ValidationError(
      `review_sla_hours must be a whole number of hours between 1 and ${MAX_REVIEW_SLA_HOURS}, or null to turn it off`,
    );
  }

  // Where the nest opens (PO-1627): checked up front like the SLA.
  const opensOn = body.opens_on === undefined ? undefined : parseNestOpensOn(body.opens_on);
  if (opensOn === null) {
    throw new ValidationError(`opens_on must be one of ${NEST_OPENS_ON.join(", ")}`);
  }

  // Task rules (exclusive tag namespaces, default stage, ticket numbering) are
  // shape-checked up front for the same reason.
  const taskRulesPatch =
    body.task_rules === undefined ? undefined : cleanTaskRules(body.task_rules);
  // The settings card doesn't edit leave_stage_sections (PO-1464): a save
  // that leaves the field out keeps the stored one.
  if (
    taskRulesPatch &&
    typeof body.task_rules === "object" &&
    body.task_rules !== null &&
    !Object.hasOwn(body.task_rules, "leave_stage_sections")
  ) {
    taskRulesPatch.leave_stage_sections = (await nestTaskRules(nestId)).leave_stage_sections;
  }

  // Org contributions (CU-wdqcq05rz6), validated against the state they'd
  // leave behind — before anything in the body is written.
  const orgPatch = await validateOrgContributionsPatch(nestId, body);

  // Read logging (the record of what each person and agent read) is an audit
  // control. Any admin may turn it ON; turning it OFF stays with the owner or
  // the server license-admin, like disabling stewardship — an admin
  // collaborator must not be able to switch off the record of their own
  // reads. Refused before anything in the body is applied.
  if (
    body.access_log_enabled === false &&
    !isServerAdmin &&
    permission !== "owner"
  ) {
    return c.json(
      {
        error:
          "Only the nest owner or the server license-admin can turn off read logging.",
        field: "access_log_enabled",
      },
      403,
    );
  }

  // Push Confirmation Gate is a SERVER-admin (superadmin) control, not a
  // per-nest owner setting — the whole point is that a nest admin cannot turn
  // their own push gate off. Reject the field with a per-field 403 for anyone
  // who isn't a superadmin, WITHOUT touching the other settings in the body.
  if (typeof body.require_push_confirmation === "boolean") {
    if (!(await isServerAdminUserId(userId))) {
      return c.json(
        {
          error:
            "Only a server superadmin can change require_push_confirmation for a nest.",
          field: "require_push_confirmation",
        },
        403,
      );
    }
    await setRequirePushConfirmation(nestId, body.require_push_confirmation);
  }
  let wiped: {
    stewards: number;
    pendingReviews: number;
  } | null = null;
  if (typeof body.stewardship_enabled === "boolean") {
    if (body.stewardship_enabled) {
      await setStewardshipEnabled(nestId, true);
    } else {
      // Disabling hard-deletes every steward + pending review for the nest
      // (see disableStewardshipAndWipeGovernance) — irreversible. Keep this
      // destructive teardown with the owner/server-admin, alongside the other
      // owner-only actions (delete, transfer). An admin collaborator may
      // toggle the harmless settings below but not wipe governance state.
      if (!isServerAdmin && permission !== "owner") {
        return c.json(
          {
            error:
              "Only the nest owner or the server license-admin can disable stewardship (this permanently wipes stewards and pending reviews).",
          },
          403,
        );
      }
      // Collaborator shares are left intact — sharing is independent of
      // governance.
      wiped = await disableStewardshipAndWipeGovernance(nestId);
    }
  }
  // Self-approve bypass is independent of stewardship — turning it off does not
  // retroactively revoke approvals; it only gates future SoD checks.
  if (typeof body.allow_self_approve === "boolean") {
    await setAllowSelfApprove(nestId, body.allow_self_approve);
  }
  // Prime settings are non-destructive: flipping them changes which FUTURE
  // writes need review, never the approval state of anything already published.
  if (typeof body.prime_only_review === "boolean") {
    await setPrimeOnlyReview(nestId, body.prime_only_review);
  }
  if (body.prime_tags !== undefined) {
    await setPrimeTags(
      nestId,
      Array.isArray(body.prime_tags) ? body.prime_tags : [body.prime_tags],
    );
  }
  // Always-include tags change what agents are TOLD from the next connect
  // on; only approved versions are ever injected, so this can't publish a draft.
  if (body.always_include_tags !== undefined) {
    await setAlwaysIncludeTags(
      nestId,
      Array.isArray(body.always_include_tags)
        ? body.always_include_tags
        : [body.always_include_tags],
    );
  }
  // Done columns only change how FUTURE task moves are stamped.
  if (body.done_tags !== undefined) {
    await setDoneTags(
      nestId,
      Array.isArray(body.done_tags) ? body.done_tags : [body.done_tags],
    );
  }
  // Task rules only change how FUTURE task writes are shaped; tasks already on
  // the board are left exactly as they are (numbering existing ones is the
  // explicit backfill).
  if (taskRulesPatch) {
    await setTaskRules(nestId, taskRulesPatch);
    // Turning numbering on (or editing surfaces) must not let a counter sit
    // below a number the nest already holds or ticket_start_at.
    if (taskRulesPatch.ticket_numbering) await syncTicketCounters(nestId, taskRulesPatch);
  }
  // Creator-reviews is likewise future-only: it stewards nobody retroactively
  // and turning it off leaves every steward row it created in place.
  if (typeof body.creator_is_reviewer === "boolean") {
    await setCreatorIsReviewer(nestId, body.creator_is_reviewer);
  }
  // Review SLA: null/0 turns it off. Future-facing like the rest — changing it
  // never un-notifies a rung that already escalated.
  if (body.review_sla_hours !== undefined) {
    await setReviewSlaHours(nestId, body.review_sla_hours);
  }
  // Read logging: checked up front (see the guard after the body parse).
  if (typeof body.access_log_enabled === "boolean") {
    await setAccessLogEnabled(nestId, body.access_log_enabled);
  }
  if (orgPatch) await setOrgContributions(nestId, orgPatch);
  if (slackLinkAccess) await setSlackLinkAccess(nestId, slackLinkAccess);
  if (opensOn) await setNestOpensOn(nestId, opensOn);
  if (typeof body.email_replies === "boolean") await setNestEmailReplies(nestId, body.email_replies);

  return c.json({
    stewardship_enabled: await isStewardshipEnabled(nestId),
    allow_self_approve: await nestAllowsSelfApprove(nestId),
    prime_only_review: await nestReviewsPrimeOnly(nestId),
    prime_tags: await nestPrimeTags(nestId),
    always_include_tags: await nestAlwaysIncludeTags(nestId),
    done_tags: await nestDoneTags(nestId),
    task_rules: await nestTaskRules(nestId),
    require_push_confirmation: await nestRequiresPushConfirmation(nestId),
    creator_is_reviewer: await nestCreatorIsReviewer(nestId),
    review_sla_hours: await nestReviewSlaHours(nestId),
    access_log_enabled: await nestAccessLogEnabled(nestId),
    slack_link_access: await nestSlackLinkAccess(nestId),
    opens_on: await nestOpensOn(nestId),
    ...(await emailRepliesSettings(nestId)),
    ...(await nestOrgContributions(nestId)),
    wiped,
  });
});

// POST /nests/:nestId/tickets/backfill — number the tasks the nest already has
// (oldest first), up to `limit` per call; run again until `remaining` is 0.
// Owner/admin only: it writes a tag onto every task it numbers.
nestRoutes.post("/:nestId/tickets/backfill", async (c) => {
  const nestId = c.req.param("nestId")!;
  const permission = await effectivePermission(nestId, c.get("userId"));
  if (permission === "none") throw new NotFoundError("Nest not found");
  if (permission !== "admin" && permission !== "owner") {
    throw new ForbiddenError("Only a nest admin or the owner can number existing tasks.");
  }
  const body = await c.req
    .json<{ limit?: number; dry_run?: boolean }>()
    .catch(() => ({} as { limit?: number; dry_run?: boolean }));
  const limit = body.limit === undefined ? undefined : Number(body.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new ValidationError("limit must be a whole number of tasks, 1 or more");
  }
  return c.json(
    await backfillTicketNumbers(nestId, await resolveCallerEmail(c.get("userId")), {
      limit,
      dryRun: body.dry_run === true,
    }),
  );
});
