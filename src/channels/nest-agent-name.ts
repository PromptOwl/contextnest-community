/**
 * Naming the nest agent (epic cold-start-in-channels, story 2, PO-1550,
 * EX-13 to EX-23; Misha 2026-11-25: "you name it").
 *
 * One name per nest. An owner or admin sets it, never an agent (EX-15,
 * EX-23). Until then it is "<nest name> agent" (EX-13). The name is the
 * persona's display name, so every header, card and old message shows the
 * new one at once (EX-14); each change is kept on the agent's config so
 * history says who it was, and an old @handle still points to it (EX-20).
 *
 * Refused (400, with the reason): empty, over 40 characters, no letter or
 * digit (EX-18); a reserved word or another agent's name (EX-17); a person's
 * name in this nest (EX-16). Anything else is stored as plain text: a name
 * with HTML or "@everyone" in it renders as text and notifies nobody (EX-19).
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { assertCanManageMetacognition } from "../metacognition/manage.js";
import { listAgents, upsertAgent } from "../metacognition/store.js";
import { agentPrincipalOf, hiredAgentHandles } from "../agents/principals.js";
import { isReservedHandle } from "../agents/reserved.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { listNestPeople } from "../nests/people-service.js";
import { insertNotification } from "../notify/inbox.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import {
  MAX_AGENT_NAME,
  NEST_AGENT_NODE,
  defaultAgentName,
  ensureNestAgent,
  getNestAgent,
  namingOf,
  nestAgentHandle,
  nestAgentView,
  nestNameOf,
  withAgentConfigLock,
  type NestAgentView,
} from "./nest-agent.js";

type Caller = { nestId: string; userId: string; userEmail: string };

const ALLOWED = `A name is 1 to ${MAX_AGENT_NAME} characters with at least one letter or digit.`;
const norm = (s: string) => s.trim().replace(/^@+/, "").replace(/\s+/g, " ").toLowerCase();

/** The name as it will be stored, or a 400 that says what is allowed (EX-18). */
export function cleanAgentName(raw: unknown): string {
  if (typeof raw !== "string") throw new ValidationError(ALLOWED);
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (!name || name.length > MAX_AGENT_NAME || !/[\p{L}\p{N}]/u.test(name)) throw new ValidationError(ALLOWED);
  return name;
}

async function canRename(caller: Caller): Promise<boolean> {
  if (await agentPrincipalOf(caller.userId)) return false;
  return assertCanManageMetacognition(caller.nestId, caller.userId).then(
    () => true,
    () => false,
  );
}

async function assertMember(caller: Caller): Promise<void> {
  if (config.AUTH_MODE === "open") return;
  if (!isChatMember(await resolveNestAccess(caller.nestId, caller.userId))) throw new NotFoundError("Not found");
}

/** The nest agent's name and naming history, for any person added to the nest. Makes nothing. */
export async function getNestAgentName(caller: Caller): Promise<{ nest_agent: NestAgentView }> {
  if (!config.EXPERIMENTAL_AGENT_STREAM) throw new NotFoundError("Not found");
  await assertMember(caller);
  const nestName = await nestNameOf(caller.nestId);
  const agent = await getNestAgent(caller.nestId);
  const may = await canRename(caller);
  if (agent) return { nest_agent: nestAgentView(agent, nestName, may) };
  const name = defaultAgentName(nestName);
  return {
    nest_agent: { name, default_name: name, named: false, handle: nestAgentHandle(name), previous_handles: [], history: [], can_rename: may },
  };
}

/** Why this name is taken here, or null (EX-16, EX-17). */
async function clash(nestId: string, name: string): Promise<string | null> {
  const n = norm(name);
  const handle = nestAgentHandle(name);
  if (isReservedHandle(n) || isReservedHandle(handle) || ["agent", "agents", "nest agent", "everyone"].includes(n)) {
    return `"${name}" is a word this server keeps for itself (hootie, nest, channel, here, everyone). Pick another name.`;
  }
  if (n === norm(effectiveHootieBrand().name)) return `"${name}" is the name of this server's assistant. Pick another name.`;
  // Another agent: a hired agent's handle or display name, a webhook handle, another metacognition agent.
  const db = getDb();
  const hired = (await hiredAgentHandles(nestId)).map((h) => h.toLowerCase());
  const hooks = ((await db.all("SELECT handle FROM agent_webhooks WHERE nest_id = ?", [nestId])) as Array<{ handle: string }>).map((h) => h.handle.toLowerCase());
  const principals = (
    (await db.all("SELECT name FROM users WHERE is_service = 1 AND LOWER(email) LIKE ?", [`%.${nestId.toLowerCase()}@%`])) as Array<{ name: string | null }>
  ).map((r) => norm(r.name ?? ""));
  const personas = (await listAgents(nestId)).filter((a) => a.node_id !== NEST_AGENT_NODE).map((a) => norm(a.persona.name));
  if ([...hired, ...hooks].some((h) => h === n || h === handle) || [...principals, ...personas].some((p) => p === n || nestAgentHandle(p) === handle)) {
    return `Another agent in this nest is already called "${name}". Pick another name.`;
  }
  // A person here (EX-16): their display name, or the part of their login before the @.
  // Handles too: "Dana!" is @dana, the same as Dana's.
  for (const p of await listNestPeople(nestId)) {
    if (p.source === "directory") continue;
    const local = p.email.split("@")[0];
    if ((p.name && (norm(p.name) === n || nestAgentHandle(p.name) === handle)) || norm(p.email) === n || norm(local) === n || nestAgentHandle(local) === handle) {
      return `"${name}" is a person's name in this nest. An agent never wears a person's name. Pick another name.`;
    }
  }
  return null;
}

/** Name the nest agent. Owner or admin only; an agent is refused (EX-15, EX-23). */
export async function renameNestAgent(caller: Caller, raw: unknown): Promise<{ nest_agent: NestAgentView }> {
  if (!config.EXPERIMENTAL_AGENT_STREAM) throw new NotFoundError("Not found");
  await assertMember(caller);
  if (await agentPrincipalOf(caller.userId)) throw new ForbiddenError("An agent cannot rename the nest agent. Ask the nest's owner or an admin.");
  try {
    await assertCanManageMetacognition(caller.nestId, caller.userId);
  } catch {
    throw new ForbiddenError("Only the nest's owner or an admin can rename the nest agent.");
  }
  const name = cleanAgentName(raw);
  return withAgentConfigLock(caller.nestId, () => saveName(caller, name));
}

async function saveName(caller: Caller, name: string): Promise<{ nest_agent: NestAgentView }> {
  const agent = await ensureNestAgent(caller.nestId);
  if (agent.persona.name === name) return { nest_agent: nestAgentView(agent, await nestNameOf(caller.nestId), true) };
  if (norm(agent.persona.name) !== norm(name)) {
    const why = await clash(caller.nestId, name);
    if (why) throw new ValidationError(why);
  }
  const naming = namingOf(agent);
  const saved = await upsertAgent({
    nestId: caller.nestId,
    nodeId: NEST_AGENT_NODE,
    config: {
      ...agent.config,
      persona: { ...agent.config.persona, name },
      naming: {
        named: true,
        history: [...naming.history, { name, previous: agent.persona.name, by: caller.userEmail, at: new Date().toISOString() }].slice(-50),
      },
    } as typeof agent.config,
    enabled: agent.enabled,
    savedBy: caller.userEmail,
  });
  return { nest_agent: nestAgentView(saved, await nestNameOf(caller.nestId), true) };
}

/**
 * A person joins a nest under the nest agent's name (EX-21). Neither is
 * renamed: both show, the agent is always marked as an agent, and the nest's
 * owner is told so they can rename it. Best effort, never blocks the join.
 */
export async function noteNestAgentNameClash(nestId: string, userId: string): Promise<void> {
  try {
    const agent = await getNestAgent(nestId);
    if (!agent) return;
    const db = getDb();
    const person = (await db.get("SELECT name, email FROM users WHERE id = ? AND COALESCE(is_service, 0) = 0", [userId])) as
      | { name: string | null; email: string }
      | undefined;
    if (!person?.name || norm(person.name) !== norm(agent.persona.name)) return;
    const owner = (await db.get("SELECT u.email FROM nests n JOIN users u ON u.id = n.user_id WHERE n.id = ?", [nestId])) as { email: string } | undefined;
    if (!owner) return;
    await insertNotification({
      nestId,
      userEmail: owner.email,
      kind: "nest_agent_name_clash",
      subjectId: NEST_AGENT_NODE,
      message: `${person.name} (${person.email}) joined ${await nestNameOf(nestId)} with the same name as the nest agent. Both show; the agent is always marked as an agent. You can rename the agent from any channel's agent panel.`,
    });
  } catch (err) {
    console.warn("[nest-agent] name clash note failed", nestId, (err as Error)?.message ?? err);
  }
}

export function nestAgentNameText(v: NestAgentView): string {
  const was = v.history.length ? ` Earlier: ${v.history.map((h) => `"${h.previous}" → "${h.name}" by ${h.by} at ${h.at}`).join("; ")}.` : "";
  return `The nest agent is called "${v.name}" (@${v.handle})${v.named ? "" : ", its default name"}.${was}${v.can_rename ? " You can rename it." : " Only the nest's owner or an admin can rename it."}`;
}
