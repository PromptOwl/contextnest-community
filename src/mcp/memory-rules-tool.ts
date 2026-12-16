/**
 * `context_memory_rules` (Memory story 5): Setup › Memory for agents. Every
 * action calls the same service function as its REST route
 * (src/memory/rule-routes.ts), so results and refusals match: the access
 * table's codes ride in the result as `{error, message}`.
 *
 * `context_propose_retire` / `context_propose_merge`: an agent proposes one
 * note's retirement or merge outside a rule run — a 1-line Forget digest to
 * the note's reviewer, 1 line of the week's review budget. Never archives.
 *
 * `context_propose_new`: propose a new note as a draft for review, with an
 * optional review_by date (the date its content stops being true).
 *
 * Community-only (the engine does not model Memory). Mutating actions
 * self-gate a read-only key (the tool is on MCP_READ_TOOLS so `list` works).
 * No action deletes: retire is archive, and restore brings a note back.
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import type { McpToolContext, ToolResult } from "./tools.js";
import type { Caller } from "../memory/service.js";

export const MEMORY_RULES_TOOL = "context_memory_rules";
export const PROPOSE_RETIRE_TOOL = "context_propose_retire";
export const PROPOSE_MERGE_TOOL = "context_propose_merge";
export const PROPOSE_NEW_TOOL = "context_propose_new";
export const MEMORY_RULE_TOOL_NAMES = new Set([MEMORY_RULES_TOOL, PROPOSE_RETIRE_TOOL, PROPOSE_MERGE_TOOL, PROPOSE_NEW_TOOL]);

export const MEMORY_ACTIONS = [
  "list",
  "get",
  "preview",
  "create",
  "update",
  "remove",
  "pause",
  "resume",
  "run",
  "set_budget",
  "set_autopilot",
  "list_retired",
  "restore",
  "ask_restore",
  "decide_digest",
] as const;

const Config = z.record(z.string(), z.unknown()).describe("A Forget rule: {scope: {folders, tags}, due_when: {review_by_passed?, untouched_days?}, prompt, cadence: {unit, every, weekday?, at}}.");

export const MemoryRulesInput = z.object({
  action: z.enum(MEMORY_ACTIONS).meta({ "x-open-enum": true, description: "What to do. Retiring archives (restore brings a note back); nothing here removes a note for good." }),
  nest: z.string().optional().describe("The nest id (defaults to this endpoint's nest)."),
  rule_id: z.string().optional(),
  kind: z.string().optional().describe('create: "forget" (Learn rules are agents and distills).'),
  name: z.string().optional(),
  config: Config.optional(),
  draft: Config.optional().describe("preview: the rule to try, judged on up to 5 due notes; nothing is written."),
  sample_size: z.number().int().optional(),
  scope: z.record(z.string(), z.unknown()).optional(),
  due_when: z.record(z.string(), z.unknown()).optional(),
  prompt: z.string().optional(),
  cadence: z.record(z.string(), z.unknown()).optional(),
  weekly_review_budget: z.number().int().optional(),
  cost_cap_usd: z.number().optional(),
  on: z.boolean().optional().describe("set_autopilot: Approve always on or off."),
  node_id: z.string().optional(),
  note: z.string().optional(),
  request_id: z.string().optional(),
  approve_line_ids: z.array(z.string()).optional(),
});

export const MEMORY_RULES_TOOL_DEFINITION = {
  name: MEMORY_RULES_TOOL,
  description:
    "Setup › Memory: the nest's Learn rules (agents and distills that add knowledge) and Forget rules (they propose retiring, refreshing or merging notes; a person decides every line). " +
    "list, get, preview, create/update (reviewed like any agent change), remove, pause, resume, run (within the weekly review budget and monthly cost cap), set_budget, set_autopilot, " +
    "list_retired, restore, ask_restore and decide_digest (approve_line_ids). Owners and admins manage rules; editors may run and ask to restore. Mirrors /nests/:id/memory.",
  inputSchema: mcpInputSchema(MemoryRulesInput),
};

export const ProposeRetireInput = z.object({
  node_id: z.string(),
  reason: z.string().describe("Why, in at most 280 characters, for the reviewer."),
  newer_node_id: z.string().optional().describe("The note that replaces it, if any."),
});
export const PROPOSE_RETIRE_TOOL_DEFINITION = {
  name: PROPOSE_RETIRE_TOOL,
  description: "Propose retiring (archiving) one note: a 1-line digest goes to the note's reviewer, who decides. Uses 1 line of the nest's weekly review budget. It archives nothing by itself.",
  inputSchema: mcpInputSchema(ProposeRetireInput),
};

export const ProposeMergeInput = z.object({
  node_id: z.string().describe("The note that would be archived."),
  into_node_id: z.string().describe("The note that stays."),
  reason: z.string(),
});
export const PROPOSE_MERGE_TOOL_DEFINITION = {
  name: PROPOSE_MERGE_TOOL,
  description: "Propose merging one note into another: on approval the first is archived and the other stays. A 1-line digest to the reviewer; 1 line of the weekly review budget.",
  inputSchema: mcpInputSchema(ProposeMergeInput),
};

export const ProposeNewInput = z.object({
  title: z.string(),
  content: z.string(),
  folder: z.string().optional(),
  tags: z.array(z.string()).optional(),
  review_by: z.string().optional().describe("YYYY-MM-DD: when this note's content stops being true (a contract end, a price valid until)."),
  note: z.string().optional(),
});
export const PROPOSE_NEW_TOOL_DEFINITION = {
  name: PROPOSE_NEW_TOOL,
  description: "Propose a new note. It is created as a draft and sent for review. Give review_by when the content has an end date, so a Forget rule can look at it then.",
  inputSchema: mcpInputSchema(ProposeNewInput),
};

export const MEMORY_RULE_TOOL_DEFINITIONS = [MEMORY_RULES_TOOL_DEFINITION, PROPOSE_RETIRE_TOOL_DEFINITION, PROPOSE_MERGE_TOOL_DEFINITION, PROPOSE_NEW_TOOL_DEFINITION];

function refusal(code: string, message: string, extra: Record<string, unknown> = {}): ToolResult {
  const body = { error: code, message, ...extra };
  return { text: JSON.stringify(body), data: body, isError: true };
}

const ok = (data: unknown, text?: string): ToolResult => ({ text: text ?? JSON.stringify(data), data });

export async function runMemoryTool(toolName: string, args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  const svc = await import("../memory/service.js");
  const runner = await import("../memory/runner.js");
  const target = typeof args.nest === "string" && args.nest ? args.nest : ctx.nestId;
  const caller: Caller = {
    userId: ctx.userId || null,
    // A call on one nest's endpoint reaches that nest only, unless the credential is user-level.
    nestScope: ctx.crossNest ? null : ctx.nestId,
    readOnly: ctx.capability === "read",
    session: !ctx.apiKeyId,
  };
  try {
    if (toolName === PROPOSE_RETIRE_TOOL || toolName === PROPOSE_MERGE_TOOL) {
      const r = await svc.proposeLine(target, caller, {
        kind: toolName === PROPOSE_RETIRE_TOOL ? "retire" : "merge",
        nodeId: args.node_id,
        reason: args.reason,
        newerNodeId: args.newer_node_id,
        intoNodeId: args.into_node_id,
      });
      return ok(r, `Proposed: ${r.verdict} ${r.node_id}. A reviewer decides it (request ${r.request_id}); nothing is archived until then. ${JSON.stringify(r)}`);
    }
    if (toolName === PROPOSE_NEW_TOOL) {
      const r = await svc.proposeNewNote(target, caller, args);
      return ok(r, `Proposed new note ${r.node_id}${r.review_by ? ` with review_by ${r.review_by}` : ""}; it is waiting for a reviewer. ${JSON.stringify(r)}`);
    }
    const action = args.action;
    if (!(MEMORY_ACTIONS as readonly string[]).includes(action)) {
      return refusal("invalid_action", `Unknown action "${String(action)}". Actions: ${MEMORY_ACTIONS.join(", ")}.`, { actions: MEMORY_ACTIONS });
    }
    const rid = String(args.rule_id ?? "");
    switch (action as (typeof MEMORY_ACTIONS)[number]) {
      case "list": {
        const s = await svc.memoryScreen(target, caller);
        return ok({ ...s, rules: [...s.learn, ...s.forget] });
      }
      case "get":
        return ok(await svc.rulePage(target, rid, caller));
      case "preview":
        return ok(await runner.previewRule(target, caller, { draft: args.draft ?? args.config, sample_size: args.sample_size }));
      case "create":
        return ok(await svc.createRule(target, caller, { kind: args.kind ?? "forget", name: args.name, config: args.config }));
      case "update":
        return ok(await svc.updateRule(target, rid, caller, args));
      case "remove":
        return ok(await svc.removeRule(target, rid, caller));
      case "pause":
        return ok(rid.startsWith("dsch_") ? await svc.pauseLearn(target, rid, caller, true) : await svc.pauseRule(target, rid, caller, true));
      case "resume":
        return ok(rid.startsWith("dsch_") ? await svc.pauseLearn(target, rid, caller, false) : await svc.pauseRule(target, rid, caller, false));
      case "run":
        return ok(await runner.runRule(target, rid, caller));
      case "set_budget":
        return ok(await svc.setSettings(target, caller, { weekly_review_budget: args.weekly_review_budget, cost_cap_usd: args.cost_cap_usd }));
      case "set_autopilot":
        return ok(await svc.setAutopilot(target, rid, caller, args.on));
      case "list_retired":
        return ok(await svc.retiredList(target, rid || null, caller));
      case "restore":
        return ok(await svc.restoreNote(target, String(args.node_id ?? ""), caller));
      case "ask_restore":
        return ok(await svc.askRestore(target, String(args.node_id ?? ""), caller, args.note));
      case "decide_digest":
        return ok(await svc.decideDigest(target, String(args.request_id ?? ""), caller, args.approve_line_ids));
    }
  } catch (err) {
    if (err instanceof svc.MemoryError) return refusal(err.code, err.message, err.extra);
    throw err;
  }
  return refusal("invalid_action", `Actions: ${MEMORY_ACTIONS.join(", ")}.`);
}
