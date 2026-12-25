/**
 * Distill over MCP (PO-1955), at parity with the Distill page and its REST
 * routes (/distill/jobs, /distill/schedules):
 *
 *   context_distill            write  start a distill of a source into a nest, as drafts
 *   context_distill_jobs       read   the caller's jobs, one job, or the runs of a schedule
 *   context_distill_schedules  write  list (a read) | create | update | delete | restore | run
 *
 * One handler for a nest's MCP address, for /mcp and for Hootie. On a nest's
 * address the nest is that one, and a `nest` in the arguments is never read.
 *
 * Inline schemas: distill jobs and schedules are Community-only tables that the
 * engine does not model (scripts/check-mcp-schemas.mjs, docs/prds/api-convergence.md).
 */
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { writesAllowed } from "../auth/free-tier.js";
import { readOnlyMessage } from "../auth/license-copy.js";
import { assertScheduleInNest, createSchedule, deleteSchedule, findSchedule, listScheduleRuns, listSchedules, nestSchedules, restoreSchedule, runScheduleNow, timingText, updateSchedule, type ScheduleView, type Timing } from "../distill/schedules.js";
import { getDistillJob, listDistillJobs, startDistill, TooManyRequestsError, type DistillJob, type StartDistillResult } from "../distill/service.js";
import { sourceInputFromUrl } from "../distill/sources/index.js";
import { openNestName } from "../nests/service.js";
import { contentPermission, resolveNestAccess } from "../shared/access.js";
import { AppError, CodedError, NotFoundError, ValidationError } from "../shared/errors.js";
import { isReadCall } from "./annotations.js";
import { READ_ONLY_KEY_REFUSAL } from "./channel-tools.js";
import { peekJsonRpc } from "./connect-instructions.js";
import { toolError, type ToolResult } from "./tools.js";

const SOURCE = {
  type: "object",
  description:
    'What to read, instead of url: {kind:"site", url}, {kind:"github", url} or {kind:"github", repo:"owner/name", ref?}, {kind:"gdrive", id, name?}, or {kind:"mcp", what} for something that only your own agent can read.',
};
const URL_ARG = { type: "string", description: "https URL of a site, a github.com repo (a branch or tag as /tree/<ref>), or a Google Drive folder or file link." };
const ACTIONS = ["list", "create", "update", "delete", "restore", "run"];

export const DISTILL_TOOL_DEFINITIONS = [
  {
    name: "context_distill",
    description:
      "Distills a public https site, a GitHub repo, or a Google Drive folder or file into a nest with the nest's distill ontology (a versioned document in the nest). Give url or source. The server runs the same distill as its Distill page. Every document lands as a draft for the person to review before agents read it. With a model on the server it starts a job (poll context_distill_jobs with its job_id); without one it returns the prompt for you to run yourself. A private GitHub repo or a Google Drive link works after the caller connects GitHub or Google Drive in a browser, on the Distill page of this server; when that step is needed, the answer has the page URL.",
    inputSchema: { type: "object" as const, properties: { url: URL_ARG, source: SOURCE } },
  },
  {
    name: "context_distill_jobs",
    description:
      "Reads your own distill jobs: the last 10, one job (job_id: phase, steps done of total, the drafts written so far), or the last 20 runs of one of your schedules (schedule_id).",
    inputSchema: {
      type: "object" as const,
      properties: {
        job_id: { type: "string", description: "A job id that context_distill returned." },
        schedule_id: { type: "string", description: "A schedule id: read its runs instead." },
      },
    },
  },
  {
    name: "context_distill_schedules",
    description:
      "Lists, makes, changes, deletes, restores or runs your distill schedules. A schedule distills a source into a nest again and again; each run writes only what is new, as drafts. `list` shows yours and, for a nest you can edit, the ones other people have there. `create` needs name, url or source, and a time: every_minutes, or at_time with time_zone (and weekday). `update` changes name, time or enabled (false pauses it), not the source; a new at_time keeps the saved weekday and time_zone when you leave them out. `delete` keeps the schedule so that `restore` can bring it back, paused; a second delete removes it for good. `run` starts it now.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ACTIONS, description: "What to do." },
        id: { type: "string", description: "The schedule: for update, delete, restore and run." },
        name: { type: "string", description: "Names the schedule and the folder of its drafts." },
        url: URL_ARG,
        source: SOURCE,
        every_minutes: { type: "number", description: "Run every 60 to 10080 minutes." },
        at_time: { type: "string", description: 'Or run at a time of day, "HH:MM" (24-hour), with time_zone.' },
        time_zone: { type: "string", description: "IANA time zone for at_time, such as Europe/London. An update of a schedule that has one can leave it out." },
        weekday: { type: ["number", "null"], description: "With at_time: 0 (Sunday) to 6 (Saturday), or null for each day. Left out, a new schedule runs each day and an update keeps the saved day." },
        enabled: { type: "boolean", description: "false makes or leaves it paused." },
      },
      required: ["action"],
    },
  },
];

/** What a read-only key is offered of a tool that also writes. */
export const DISTILL_READ_KEY_TOOL_VIEWS = {
  context_distill_schedules: {
    description: "Lists your distill schedules, with status and next run. This key is read-only: it cannot make, change or run one.",
    schema: { type: "object" as const, properties: { action: { type: "string", enum: ["list"], description: 'Only "list" for this key.' } }, required: ["action"] },
    annotations: { title: "List distill schedules", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
};

const NAMES = new Set(DISTILL_TOOL_DEFINITIONS.map((t) => t.name));
export const isDistillTool = (name: string): boolean => NAMES.has(name);

/** A hired agent is not offered these tools. A call by name still reaches the handler, which says why. */
export async function withheldTools(req: Request, userEmail: string): Promise<ReadonlySet<string>> {
  const hidden = isAgentPrincipalEmail(userEmail) && (await peekJsonRpc(req))?.method !== "tools/call";
  return hidden ? NAMES : new Set();
}

export interface DistillToolContext {
  userId: string;
  userEmail: string;
  baseUrl?: string;
  /** What the credential may do; an OAuth grant without nests:write reads. */
  capability?: "read" | "write";
  /** The person's own full credential, a key for one nest included. */
  ownCredential?: boolean;
  /** Where the call came in: it changes only the words of the answer. */
  surface?: "nest_mcp" | "server_mcp" | "hootie";
  /** The nest, on a nest's own address. */
  nestId?: string;
  /** /mcp: the one nest of the key, and the lookup of the `nest` argument. */
  nestScope?: string | null;
  /** Only /mcp/nests/:nestId supplies a default for writes, not a scoped key on /mcp. */
  nestDefaults?: boolean;
  resolveNest?: (ref: string) => Promise<{ id: string } | null>;
}

const FULL_CREDENTIAL = "Distilling needs your own full credential (a session, an OAuth grant or a read-write personal key).";
/** The calls that make content: a read-only server refuses them, as REST does. */
const CREATES = new Set(["create", "restore", "run"]);

const actionOf = (args: Record<string, unknown>) => (typeof args.action === "string" ? args.action.toLowerCase() : "");

/** May this credential make this call at all? Null: yes. */
async function callerRefusal(name: string, args: Record<string, unknown>, ctx: DistillToolContext): Promise<ToolResult | null> {
  if (isAgentPrincipalEmail(ctx.userEmail)) return toolError(FULL_CREDENTIAL, "UNAUTHORIZED_ACTION");
  if (isReadCall(name, args)) return null;
  if (ctx.capability === "read") return toolError(READ_ONLY_KEY_REFUSAL, "UNAUTHORIZED_ACTION");
  if (!ctx.ownCredential) return toolError(FULL_CREDENTIAL, "UNAUTHORIZED_ACTION");
  if ((name === "context_distill" || CREATES.has(actionOf(args))) && !(await writesAllowed())) {
    return toolError(await readOnlyMessage(ctx.userId), "UNAUTHORIZED_ACTION", { reason: "read_only" });
  }
  return null;
}

/** The nest that the call works in, or null for all of the caller's (/mcp only). */
async function nestInScope(args: Record<string, unknown>, ctx: DistillToolContext): Promise<string | null> {
  if (ctx.nestId) return ctx.nestId;
  if (!args.nest) return ctx.nestScope ?? null;
  const nest = await ctx.resolveNest?.(String(args.nest));
  if (!nest || (ctx.nestScope && nest.id !== ctx.nestScope)) throw new NotFoundError(`Nest not found or not accessible: "${args.nest}".`);
  return nest.id;
}

/** The one source of a call: `source` as given, or `url` as one. */
function sourceOf(args: Record<string, unknown>): unknown {
  if (args.url != null && args.source != null) throw new ValidationError("Give url or source, not both.");
  if (args.url == null && args.source == null) throw new ValidationError("Give url or source.");
  return args.source == null ? sourceInputFromUrl(args.url) : args.source;
}

/** Refusals that a person clears on the Distill page, in a browser. */
const CONNECT_CODES = new Set(["github_repo_not_found", "connection_stale", "connection_error", "connection_missing"]);
const connectHint = (code: string | null | undefined, baseUrl = "") =>
  code && CONNECT_CODES.has(code) ? ` Open ${baseUrl.replace(/\/+$/, "")}/distill in a browser to connect or refresh GitHub or Google Drive.` : "";

/** A service refusal as a typed tool error. Anything else is a fault and is thrown on. */
export function distillToolError(err: unknown, baseUrl?: string): ToolResult {
  if (err instanceof TooManyRequestsError) return toolError(err.message, "VAULT_BUSY", { reason: err.code, retry_after: err.retryAfter });
  if (!(err instanceof AppError)) throw err;
  const reason = err instanceof CodedError ? err.code : undefined;
  const code =
    err.statusCode === 404
      ? "DOCUMENT_NOT_FOUND"
      : err.statusCode === 403
        ? "UNAUTHORIZED_ACTION"
        : reason === "schedule_limit" || reason === "schedule_rows_limit"
          ? "PLAN_LIMIT"
          : err.statusCode < 500
            ? "VALIDATION_FAILED"
            : "INTERNAL";
  return toolError(err.message + connectHint(reason, baseUrl), code, reason ? { reason } : undefined);
}

/** One job in words, for context_distill_jobs and context_onboarding. No steps at all: a run that found nothing to write. */
export const distillJobText = (job: DistillJob, baseUrl?: string): string =>
  job.status === "done" && job.total_steps === 0
    ? "Distill done. It found nothing to write, so there are no new drafts."
    : `Distill ${job.status}: ${job.phase}, ${job.done_steps}/${job.total_steps} steps, ${job.nodes.length} documents written as drafts for your review.${job.error ? ` ${job.error}` : ""}${connectHint(job.error_code, baseUrl)}`;

function startedText(out: StartDistillResult, ctx: DistillToolContext): string {
  if (out.mode === "agent") return `${out.reason}\n\n${out.prompt}`;
  const poll = ctx.surface === "server_mcp" && !ctx.nestScope ? `context_onboarding with job_id "${out.job.id}" (or context_distill_jobs)` : `context_distill_jobs with job_id "${out.job.id}"`;
  return `Distill started (job ${out.job.id}). Poll ${poll}. Documents land as drafts for review.`;
}

/** ", into <nest>" by nest id, for lines that can be of any nest; "" on a nest's own address. */
async function intoNests(rows: Array<{ nest_id: string }>, ctx: DistillToolContext): Promise<(nestId: string) => string> {
  if (ctx.nestId) return () => "";
  const names = new Map(await Promise.all([...new Set(rows.map((r) => r.nest_id))].map(async (id) => [id, await openNestName(id, ctx.userId)] as const)));
  return (id) => `, into ${names.get(id) ?? "a nest that you can't open"}`;
}

async function jobLines(jobs: DistillJob[], ctx: DistillToolContext): Promise<string> {
  const into = await intoNests(jobs, ctx);
  return jobs.map((j) => `- ${j.created_at} ${j.url}${into(j.nest_id)}: ${j.status}, ${j.nodes.length} drafts (job ${j.id})`).join("\n") || "No distill jobs.";
}

const scheduleLine = (s: Pick<ScheduleView, "id" | "name" | "status" | "next_due_at"> & Timing & { locator: string | null }, into: string, owner?: string | null): string =>
  `- ${s.name}${owner ? `, by ${owner}` : ""}${into}: ${s.status}, ${timingText(s)}${s.locator ? `, reads ${s.locator}` : ""}${s.next_due_at ? `, next run ${s.next_due_at}` : ""} (id ${s.id})`;

async function runSchedules(args: Record<string, unknown>, ctx: DistillToolContext): Promise<ToolResult> {
  const { userId } = ctx;
  const action = actionOf(args);
  if (!ACTIONS.includes(action)) throw new ValidationError(`action must be one of ${ACTIONS.map((a) => `"${a}"`).join(", ")}.`);
  const nestId = await nestInScope(args, ctx);
  if (args.enabled !== undefined && typeof args.enabled !== "boolean") throw new ValidationError("enabled must be true or false.");

  if (action === "list") {
    const schedules = (await listSchedules(userId)).filter((s) => !nestId || s.nest_id === nestId);
    const into = await intoNests(nestId ? [{ nest_id: nestId }] : schedules, ctx);
    const lines = schedules.map((s) => scheduleLine(s, into(s.nest_id)));
    if (!nestId) return { text: lines.join("\n") || "No distill schedules.", data: { schedules } };
    // Other people's schedules show to a person who can edit the nest, not to a key with no person behind it.
    const permission = contentPermission(await resolveNestAccess(nestId, userId), ctx.ownCredential ? ctx.capability : "read");
    const nest_schedules = await nestSchedules(nestId, userId, permission);
    lines.push(...nest_schedules.filter((s) => !s.mine).map((s) => scheduleLine(s, into(nestId), s.owner_name)));
    return { text: lines.join("\n") || "No distill schedules.", data: { schedules, nest_schedules } };
  }

  if (action === "update") {
    if (args.url != null || args.source != null) throw new ValidationError("The source cannot be changed. Create a new schedule instead.");
    if ([args.name, args.enabled, args.every_minutes, args.at_time].every((v) => v == null)) throw new ValidationError("Nothing to change. Give name, enabled, every_minutes or at_time.");
    // Without at_time they do nothing, except null beside every_minutes, which clears both anyway.
    const dropped = (v: unknown) => v !== undefined && !(v === null && args.every_minutes != null);
    if (args.at_time == null && (dropped(args.weekday) || dropped(args.time_zone))) throw new ValidationError("weekday and time_zone need at_time.");
  }
  const { name, every_minutes, at_time, time_zone, weekday, enabled } = args;
  const fields = { name, every_minutes, at_time, time_zone, weekday, enabled };
  if ((action === "create" || action === "update") && every_minutes != null && at_time != null) throw new ValidationError("Give every_minutes or at_time, not both.");
  const reply = async (done: string, schedule: ScheduleView) => ({ text: `Schedule ${done}.\n${scheduleLine(schedule, (await intoNests([schedule], ctx))(schedule.nest_id))}`, data: { schedule } });
  if (action === "create") {
    if (!nestId || !(ctx.nestId || ctx.nestDefaults || args.nest)) throw new ValidationError("nest is required to create a schedule on this endpoint.");
    const schedule = await createSchedule(userId, { ...fields, nest_id: nestId, source: sourceOf(args) });
    return reply("created", schedule);
  }

  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!id) throw new ValidationError(`id is required for ${action}.`);
  if (nestId) await assertScheduleInNest(id, userId, nestId);
  if (action === "delete") {
    const { permanent } = await deleteSchedule(id, userId);
    return { text: permanent ? "Schedule deleted for good." : "Schedule deleted. restore brings it back, paused; a second delete removes it for good.", data: { deleted: true, permanent } };
  }
  if (action === "run") {
    const out = await runScheduleNow(id, userId);
    return { text: startedText(out, ctx), data: out };
  }
  if (action === "restore") return reply("restored", await restoreSchedule(id, userId));
  if (at_time != null) {
    // Left out, the day and the time zone stay as saved. The REST route takes the whole timing.
    const saved = await findSchedule(id, userId);
    if (weekday === undefined) fields.weekday = saved?.weekday;
    if (time_zone === undefined) fields.time_zone = saved?.time_zone;
    if (fields.time_zone == null && saved && saved.at_time == null) throw new ValidationError("This schedule runs on an interval, so give time_zone with at_time.");
  }
  return reply("updated", await updateSchedule(id, userId, fields));
}

async function runJobs(args: Record<string, unknown>, ctx: DistillToolContext): Promise<ToolResult> {
  if (args.job_id != null && args.schedule_id != null) throw new ValidationError("Give job_id or schedule_id, not both.");
  const nestId = await nestInScope(args, ctx);
  if (args.job_id != null) {
    const job = await getDistillJob(String(args.job_id), ctx.userId);
    if (!job || (nestId && job.nest_id !== nestId)) throw new NotFoundError("No distill job with that id is yours.");
    return { text: distillJobText(job, ctx.baseUrl), data: { job } };
  }
  if (args.schedule_id != null) {
    const id = String(args.schedule_id);
    if (nestId) await assertScheduleInNest(id, ctx.userId, nestId);
    const jobs = await listScheduleRuns(id, ctx.userId);
    return { text: await jobLines(jobs, ctx), data: { jobs } };
  }
  const jobs = await listDistillJobs(ctx.userId, 10, undefined, nestId ?? undefined);
  return { text: await jobLines(jobs, ctx), data: { jobs } };
}

async function runStart(args: Record<string, unknown>, ctx: DistillToolContext): Promise<ToolResult> {
  const nestId = await nestInScope(args, ctx);
  if (!nestId || !(ctx.nestId || ctx.nestDefaults || args.nest)) throw new ValidationError("This tool requires a `nest` argument. Use nest_index to see available nests.");
  const out = await startDistill({ nestId, userId: ctx.userId, userEmail: ctx.userEmail, source: sourceOf(args), onNestMcp: ctx.surface === "nest_mcp" });
  return { text: startedText(out, ctx), data: out };
}

export async function handleDistillTool(name: string, args: Record<string, unknown>, ctx: DistillToolContext): Promise<ToolResult> {
  try {
    const refused = await callerRefusal(name, args, ctx);
    if (refused) return refused;
    if (name === "context_distill") return await runStart(args, ctx);
    return await (name === "context_distill_jobs" ? runJobs(args, ctx) : runSchedules(args, ctx));
  } catch (err) {
    return distillToolError(err, ctx.baseUrl);
  }
}
