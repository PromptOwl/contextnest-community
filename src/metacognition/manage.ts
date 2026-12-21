/**
 * The metacognition operations REST (routes.ts) and MCP (mcp/metacognition-tools.ts)
 * both call, so the two surfaces share one set of gates and can't drift.
 *
 * Metacognition is an owner/admin feature for every action — listing, viewing,
 * stats, running, configuring and removing: an agent spends a key's budget on
 * its own and acts in the nest as a persona, so who may aim it and who may set
 * it off are the same people. A named system key never reaches it, whatever
 * its standing (REST: SYSTEM_DENIED_RESOURCES in app.ts).
 */
import { DocumentNotFoundError } from "@promptowl/contextnest-engine";
import { config } from "../config.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { permissionLevel, resolveNestPermission, type NestPermission } from "../shared/access.js";
import { getDb } from "../db/client.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { engineCache } from "../nodes/engine.js";
import { isSystemUser } from "../auth/systems.js";
import { parseConfig, CAPS, type MetacognitionConfig } from "./config.js";
import { suggestConfig } from "./suggest.js";
import { notifyMembers } from "./notify.js";
import { listNestFolders } from "../nodes/service.js";
import { resolveExportBody, agentInstructionsBody } from "../nodes/readable-body.js";
import { listAgents, getAgent, upsertAgent, deleteAgent, type MetacognitionAgent } from "./store.js";
import { agentStats } from "./stats.js";
import { assertNotManaged, listenerFoldersView, managedAgents, type ManagedBy } from "./managed.js";
import { isNestAgentNode, withAgentConfigLock } from "../channels/nest-agent.js";

export const NOT_ENABLED =
  "Metacognition agents are not enabled on this server. An admin can turn them on with FEATURE_METACOGNITION=true (and FEATURE_WORKFLOW_PLANE=true).";
export const ADMIN_ONLY = "Only the nest owner or an admin can set up or run a metacognition agent.";
/** The words app.ts answers a system key with on every SYSTEM_DENIED_RESOURCES route. */
export const SYSTEM_DENIED =
  "A system key can't manage this nest's people, settings, publishing, keys or automation.";

export function metacognitionEnabled(): boolean {
  return config.FEATURE_WORKFLOW_PLANE && config.FEATURE_METACOGNITION;
}

export function assertMetacognitionEnabled(): void {
  if (!metacognitionEnabled()) throw new NotFoundError(NOT_ENABLED);
}

/** Who runs a nest's metacognition agents: its owner and admins. */
export function managesMetacognition(perm: NestPermission | null | undefined): boolean {
  return perm === "owner" || perm === "admin";
}

/**
 * The keep-current agents whose schedules and inbound hooks this caller may
 * not see, change or remove (PO-1725): none for the owner or an admin, all of
 * the nest's for anyone else. To them those rows are not there: not listed,
 * and a change or delete answers like a missing row. One read per request.
 */
export async function agentsHiddenFrom(nestId: string, perm: NestPermission | null | undefined): Promise<Set<string>> {
  if (managesMetacognition(perm)) return new Set();
  return new Set((await listAgents(nestId)).map((a) => a.node_id));
}

/** Owner or admin on the nest, or refuse. */
export function requireMetacognitionAdmin(perm: NestPermission | null | undefined): void {
  if (!managesMetacognition(perm)) throw new ForbiddenError(ADMIN_ONLY);
}

/**
 * The gate for a caller REST's nest middleware hasn't already resolved (MCP,
 * the generic run trigger, schedules, hooks): no system key, then owner/admin.
 * Open mode is the owner, as everywhere else.
 */
export async function assertCanManageMetacognition(
  nestId: string,
  userId: string,
  perm?: NestPermission | null,
): Promise<void> {
  if (await isSystemUser(userId)) throw new ForbiddenError(SYSTEM_DENIED);
  const resolved =
    perm !== undefined ? perm : config.AUTH_MODE === "open" ? "owner" : await resolveNestPermission(nestId, userId);
  requireMetacognitionAdmin(resolved);
}

/** Is this node a configured metacognition agent? (Any state: a switched-off
 *  one can be switched back on, so who may aim it still matters.) */
export async function isMetacognitionAgent(nestId: string, nodeId: string): Promise<boolean> {
  return !!(await getAgent(nestId, nodeId));
}

export function agentView(a: MetacognitionAgent, managed?: ManagedBy) {
  return {
    // Set on a Slack listener: read-only here, with the folders it proposes into.
    managed_by: managed ? { ...managed, folders: listenerFoldersView(a) } : null,
    node_id: a.node_id,
    enabled: a.enabled,
    persona: { name: managed?.name ?? a.persona.name, avatar: a.persona.avatar, email: a.persona.email },
    scope: a.config.scope,
    caps: a.config.caps,
    feeds: a.config.feeds,
    // auth_env is a NAME of an env value, never the value — safe to return.
    mcp_servers: a.config.mcp_servers,
    model: a.config.model,
    // Configs saved before notify existed have no block: off.
    notify: a.config.notify ?? { recipients: [], channels: [], max_per_run: CAPS.max_notifications.default },
    cost_limit_usd: a.config.cost_limit_usd ?? null,
    // The owner: who set it up (or took it over when they could no longer
    // run it). Saving the settings does not change it.
    configured_by: a.created_by,
    updated_at: a.updated_at,
  };
}

/** Same rule the run gate applies: a real (non-service) account that still
 *  holds write on the nest. */
export async function ownerCanRun(nestId: string, email: string): Promise<boolean> {
  const row = (await getDb().get(
    "SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND COALESCE(is_service, 0) = 0",
    [email],
  )) as { id: string } | undefined;
  if (!row) return false;
  return permissionLevel(await resolveNestPermission(nestId, row.id)) >= permissionLevel("write");
}

export async function listAgentViews(nestId: string) {
  const managed = await managedAgents(nestId);
  return (await listAgents(nestId)).map((a) => agentView(a, managed.get(a.node_id)));
}

export async function getAgentView(nestId: string, rawNodeId: string) {
  const nodeId = assertSafeNodeId(rawNodeId);
  const agent = await getAgent(nestId, nodeId);
  if (!agent) throw new NotFoundError(`${nodeId} is not a metacognition agent`);
  return agentView(agent, (await managedAgents(nestId)).get(nodeId));
}

/**
 * Validate a PUT body against the node: it must be an agent document, and the
 * body must pass parseConfig. Returns the normalized config, saving nothing —
 * what a dry run shows and a save stores.
 */
export async function validateAgentConfig(
  nestId: string,
  rawNodeId: string,
  body: Record<string, unknown>,
): Promise<{ nodeId: string; config: MetacognitionConfig; enabled: boolean }> {
  const nodeId = assertSafeNodeId(rawNodeId);
  await assertNotManaged(nestId, nodeId);
  await readAgentDoc(nestId, nodeId);
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    throw new ValidationError("enabled must be true or false");
  }
  // Notify recipients must be on the nest now; the run checks them again.
  const parsed = parseConfig(body, { members: new Set((await notifyMembers(nestId)).keys()) });
  return { nodeId, config: parsed, enabled: body.enabled !== false };
}

/** The agent document behind a config; 400 when there is none, or it isn't an agent. */
async function readAgentDoc(nestId: string, nodeId: string) {
  const { storage } = await engineCache.get(nestId);
  let doc;
  try {
    doc = await storage.readDocument(nodeId);
  } catch (err) {
    if (err instanceof DocumentNotFoundError) throw new ValidationError(`No document ${nodeId}`);
    throw err;
  }
  if ((doc.frontmatter.type || "document") !== "agent") {
    throw new ValidationError(`${nodeId} is a "${doc.frontmatter.type || "document"}" — only an agent document can be a metacognition agent.`);
  }
  return doc;
}

/**
 * A starting config read off the agent document (CU-wdqcq05rkp); saves
 * nothing. It reads the approved instructions — the text a run reads — so an
 * unreviewed draft can't widen the suggested scope.
 */
export async function suggestAgentConfig(nestId: string, rawNodeId: string) {
  const nodeId = assertSafeNodeId(rawNodeId);
  const doc = await readAgentDoc(nestId, nodeId);
  const instructions = await agentInstructionsBody(nestId, nodeId, doc.body || "");
  const folders = (await listNestFolders(nestId)).map((f) => f.path);
  const suggestion = suggestConfig({
    title: String(doc.frontmatter.title || nodeId.replace(/^nodes\//, "")),
    frontmatter: { ...doc.frontmatter } as Record<string, unknown>,
    instructions,
    folders,
  });
  return { ...suggestion, instructions: instructions === null ? ("none" as const) : ("approved" as const) };
}

export async function configureAgent(opts: {
  nestId: string;
  nodeId: string;
  body: Record<string, unknown>;
  savedBy: string;
}) {
  return withAgentConfigLock(opts.nestId, () => saveAgentConfig(opts));
}

async function saveAgentConfig(opts: { nestId: string; nodeId: string; body: Record<string, unknown>; savedBy: string }) {
  // Pause or resume: a body of only `enabled` switches a saved agent on or
  // off and keeps every setting (nothing to re-send, nothing re-validated).
  const keys = Object.keys(opts.body);
  if (keys.length === 1 && typeof opts.body.enabled === "boolean") {
    const nodeId = assertSafeNodeId(opts.nodeId);
    const saved = await getAgent(opts.nestId, nodeId);
    if (saved) {
      await assertNotManaged(opts.nestId, nodeId);
      const agent = await upsertAgent({ nestId: opts.nestId, nodeId, config: saved.config, enabled: opts.body.enabled, savedBy: opts.savedBy, ownerUsable: (email) => ownerCanRun(opts.nestId, email) });
      return { ...agentView(agent), owner_changed: agent.ownerChanged };
    }
  }
  // The channels it watches (team chat C6) are set through the channel
  // watch route, so a settings save that doesn't mention them keeps them.
  // Same for the monthly cost limit (PO-1558): only an explicit null clears it.
  const nestAgent = isNestAgentNode(opts.nodeId);
  const prior = (await getAgent(opts.nestId, assertSafeNodeId(opts.nodeId)))?.config;
  const body = {
    ...opts.body,
    ...(opts.body.channels === undefined ? { channels: prior?.channels } : {}),
    ...(opts.body.cost_limit_usd === undefined ? { cost_limit_usd: prior?.cost_limit_usd ?? null } : {}),
  };
  const { nodeId, config: parsed, enabled } = await validateAgentConfig(opts.nestId, opts.nodeId, body);
  // The nest agent is renamed only through PUT /nest-agent (its name checks and history, PO-1550).
  if (nestAgent && prior) {
    if (parsed.persona.name !== prior.persona.name) throw new ValidationError("Rename the nest agent from the channel header (PUT /nest-agent).");
    parsed.naming = prior.naming;
    parsed.dismissed = prior.dismissed; // EX-12 (PO-1551): kept by its own route, like the name
  }
  // Who turned a watch off, and since when it is on (PO-1550), are set by the server, never by the body.
  const now = new Date().toISOString();
  parsed.channels = parsed.channels?.map(({ off_by: _b, off_at: _a, on_since: _s, ...c }) => {
    const was = prior?.channels?.find((p) => p.channel === c.channel);
    if (c.enabled) return { ...c, on_since: was?.enabled ? was.on_since : now };
    return { ...c, ...(was?.enabled ? { off_by: opts.savedBy, off_at: now } : { off_by: was?.off_by, off_at: was?.off_at }), on_since: was?.on_since };
  });
  const agent = await upsertAgent({
    nestId: opts.nestId,
    nodeId,
    config: parsed,
    enabled,
    savedBy: opts.savedBy,
    ownerUsable: (email) => ownerCanRun(opts.nestId, email),
  });
  return { ...agentView(agent), owner_changed: agent.ownerChanged };
}

/** Stop a node being a metacognition agent. The document stays. */
export async function removeAgent(nestId: string, rawNodeId: string): Promise<void> {
  const nodeId = assertSafeNodeId(rawNodeId);
  await assertNotManaged(nestId, nodeId);
  // The nest agent (cold start, PO-1549/PO-1550) wrote messages in channels and is named by the nest: turn it off per channel instead.
  if (isNestAgentNode(nodeId)) throw new ConflictError("The nest agent stays. Turn it off in a channel from the channel header instead.");
  if (!(await deleteAgent(nestId, nodeId))) throw new NotFoundError(`${nodeId} is not a metacognition agent`);
}

/** Start a run: the same one-at-a-time 409 and hourly start limit wherever it is triggered. */
export async function startAgentRun(opts: { nestId: string; nodeId: string; triggeredBy: string; inputs?: unknown; dryRun?: boolean }) {
  // Loaded on use, as run-routes, hooks and the scheduler do: the run loop
  // pulls in the model client, which nothing that only gates needs.
  const { startMetacognitionRun } = await import("./service.js");
  const runId = await startMetacognitionRun({
    nestId: opts.nestId,
    nodeId: assertSafeNodeId(opts.nodeId),
    triggeredBy: opts.triggeredBy,
    inputs: opts.inputs,
    dryRun: opts.dryRun,
  });
  return { run_id: runId, executes: "server" as const, ...(opts.dryRun ? { dry_run: true } : {}) };
}

export async function agentStatsFor(nestId: string, rawNodeId: string, opts: { days?: number; limit?: number }) {
  const nodeId = assertSafeNodeId(rawNodeId);
  if (!(await getAgent(nestId, nodeId))) throw new NotFoundError(`${nodeId} is not a metacognition agent`);
  return agentStats(nestId, nodeId, opts);
}
