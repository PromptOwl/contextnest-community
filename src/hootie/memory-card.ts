/**
 * Memory on Hootie's Confirm card (PRD Story 2b): a Forget rule, a review_by
 * change and a capture's review_by, as lines of the one card.
 *
 * Nothing here runs a write or decides a permission. The rule lines come from
 * the Memory service (ruleCard, gated like create: owners and admins), the
 * date from core.resolveReviewBy, and Confirm runs the same MCP ops an agent
 * calls (context_memory_rules, context_update, context_create) as the person,
 * through callAs. One shared precheck runs every action of a batch before any
 * of them, so a rule and its review_by change apply together or not at all.
 */
import * as core from "../memory/core.js";
import { MemoryError, assertWritable, hasReviewByField, noteVersion, ruleCard } from "../memory/service.js";
import { listRules } from "../memory/store.js";
import { mcpEntryTool, mcpRegistry, admitted, callAs, type RegistryContext } from "./mcp-provider.js";
import type { Proposal } from "./confirm.js";
import { registerExecutor } from "./confirm.js";
import { HOOTIE_CLIENT } from "./context.js";
import type { ReadableNest } from "./principal.js";
import type { Provider } from "./providers/index.js";
import type { HootieTool } from "./agent.js";

export const MEMORY_TOOL = "context_memory_rules";
const RULE_WRITES = new Set(["create", "update"]);
const OWNER_ACTIONS = new Set([...RULE_WRITES, "preview", "remove", "pause", "resume", "set_budget", "set_autopilot"]);
const ROLE_WORDS: Record<string, string> = { write: "an editor", read: "a reader", none: "not a member" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** EX-2b.8: the confused-deputy refusal, in the person's words. */
export const cantSetUp = (nest: Pick<ReadableNest, "name" | "permission">) =>
  `I can't set this up for you: only owners and admins add or change rules in ${nest.name}, and you're ${ROLE_WORDS[nest.permission] ?? "not an owner or admin"}.`;

const managesNest = (nest: Pick<ReadableNest, "permission">) => nest.permission === "owner" || nest.permission === "admin";
const isRuleWrite = (args: Record<string, unknown>) => typeof args.action === "string" && RULE_WRITES.has(args.action.toLowerCase());
/** Refused before a card for anyone but an owner or admin. A distill (dsch_…) stays its creator's to pause; the service decides. */
const ownerOnly = (args: Record<string, unknown>) =>
  typeof args.action === "string" && OWNER_ACTIONS.has(args.action.toLowerCase()) && !(/^(pause|resume)$/i.test(args.action) && String(args.rule_id ?? "").startsWith("dsch_"));
const callerOf = (ctx: Pick<RegistryContext, "principal">) => ({ userId: ctx.principal.userId, nestScope: null, readOnly: false, session: true });

/** A review_by-only edit: `fields: { review_by }` and nothing else that changes the note. */
function reviewByOnly(args: Record<string, unknown>): string | null {
  const fields = args.fields as Record<string, unknown> | undefined;
  if (!fields || typeof fields !== "object" || Object.keys(fields).length !== 1 || typeof fields.review_by !== "string") return null;
  const other = Object.keys(args).filter((k) => !["nest", "id", "node_id", "fields", "changeNote"].includes(k));
  return other.length ? null : fields.review_by;
}

type Overrides = { refused: string } | (Pick<Proposal, "title" | "fields" | "run" | "ref"> & Partial<Pick<Proposal, "effect" | "args" | "samples">>) | null;

/**
 * The card lines for a memory change, or null for any other call (the generic
 * card applies). `shown` is the generic presentation, kept for a capture.
 */
export async function memoryProposal(
  tool: string,
  args: Record<string, unknown>,
  nest: ReadableNest,
  ctx: Pick<RegistryContext, "principal" | "seen">,
  shown: { title: string; fields: Proposal["fields"] },
  titleOf: (id: string) => string | null,
): Promise<Overrides> {
  if (tool === MEMORY_TOOL && ownerOnly(args) && !managesNest(nest)) return { refused: cantSetUp(nest) };
  if (tool === MEMORY_TOOL && isRuleWrite(args)) {
    try {
      const { lines, name, config } = await ruleCard(nest.id, callerOf(ctx), args);
      const update = String(args.action).toLowerCase() === "update";
      return {
        title: `${update ? "Change Forget rule" : "Forget rule"} · ${name}`,
        effect: update ? "change" : "add",
        run: "memory_rule",
        ref: {},
        samples: { config },
        fields: [
          { key: "looks_at", label: "Looks at", value: lines.looks_at, editable: false },
          { key: "due_when", label: "Due when", value: lines.due_when, editable: false },
          { key: "prompt", label: "Prompt", value: lines.prompt, editable: false, long: true },
          { key: "cadence", label: "Cadence", value: lines.cadence, editable: false },
          { key: "matches", label: "Notes due now", value: lines.matches, editable: false },
          { key: "reviewer", label: "Reviewer", value: lines.reviewer, editable: false },
          { key: "budget", label: "Budget", value: lines.budget, editable: false },
        ],
      };
    } catch (err) {
      if (err instanceof MemoryError) return { refused: err.code === "forbidden_role" ? cantSetUp(nest) : `Not proposed: ${err.message}` };
      throw err;
    }
  }
  if (tool === "context_update") {
    const date = reviewByOnly(args);
    if (date === null) return null;
    if (!DATE.test(date)) return { refused: "Not proposed: review_by is a date, YYYY-MM-DD." };
    const id = String(args.id ?? args.node_id ?? "");
    const title = titleOf(id) ?? (await noteVersion(nest.id, id))?.title ?? id;
    return {
      title: `review_by on "${title}": ${core.longDate(date)}`,
      effect: "change",
      run: "memory_review_by",
      ref: { node_id: id },
      fields: [{ key: "review_by", label: `review_by on "${title}"`, value: date, editable: true }],
    };
  }
  if (tool === "context_create") {
    if (!(await hasReviewByField(nest.id, typeof args.type === "string" ? args.type : undefined))) {
      // No review_by field here: the note saves without a date instead of being refused.
      return { title: shown.title, args: { ...args, review_by: "" }, run: "memory_capture", ref: {}, fields: shown.fields };
    }
    const given = (args.fields as Record<string, unknown> | undefined)?.review_by;
    const text = `${String(args.title ?? "")}\n${String(args.content ?? "")}`;
    const date = typeof given === "string" && DATE.test(given) ? given : core.resolveReviewBy(text, core.isoDay(Date.now()), "UTC");
    return {
      title: shown.title,
      // The date as the card shows it; an edit on the card replaces it (confirm.ts).
      args: { ...args, review_by: date ?? "" },
      run: "memory_capture",
      ref: {},
      fields: [
        ...shown.fields,
        { key: "review_by", label: date ? `review_by: ${core.longDate(date)}` : "No end date found. Add one?", value: date ?? "", editable: true },
      ],
    };
  }
  return null;
}

/** The tool of its own: context_memory_rules, the MCP op, on the same path as
 *  every registry tool. An editor's rule change says why on the status line. */
function memoryTool(ctx: RegistryContext): HootieTool[] {
  const entry = mcpRegistry().find((e) => e.name === MEMORY_TOOL);
  if (!entry || !admitted(entry, ctx)) return [];
  const tool = mcpEntryTool(entry, ctx);
  return [
    {
      ...tool,
      status: (input) => {
        const nest = ctx.principal.nestId ? ctx.principal.nests.get(ctx.principal.nestId) : undefined;
        const args = (input ?? {}) as Record<string, unknown>;
        return nest && ownerOnly(args) && !managesNest(nest) ? cantSetUp(nest) : tool.status(input);
      },
    },
  ];
}

export const provider: Provider = {
  id: "memory",
  enabled: (ctx) => !!ctx.proposals,
  load: (ctx) => ({ tools: memoryTool(ctx) }),
};

// ─── Confirm ────────────────────────────────────────────────────────────

const who = (at: { who: { userId: string; email: string; baseUrl: string }; batch: string }) => ({ principal: at.who, turn: { turnId: at.batch }, client: HOOTIE_CLIENT });
const text = (out: Awaited<ReturnType<typeof callAs>>) => (typeof out === "string" ? out : out.text);
const failed = (out: Awaited<ReturnType<typeof callAs>>) => typeof out !== "string" && !!out.isError;

registerExecutor(
  "memory_rule",
  async (args, at) => {
    const nest = { id: at.nestId! } as ReadableNest;
    const out = await callAs(MEMORY_TOOL, args, nest, who(at), "write");
    if (failed(out)) return { text: text(out), isError: true };
    let saved: { rule_id?: string; state?: string } = {};
    try {
      saved = (typeof out !== "string" && (out.data as typeof saved | undefined)) || JSON.parse(text(out)) || {};
    } catch {
      saved = {};
    }
    const ruleId = saved.rule_id ?? null;
    const link = ruleId ? `${at.who.baseUrl}/nest/${at.nestId}/setup/memory/${ruleId}` : `${at.who.baseUrl}/nest/${at.nestId}/setup/memory`;
    // A nest without review publishes the rule at once: say so, not "goes to review".
    if (saved.state === "active") return `Saved. The rule is on and runs on its schedule: ${link}`;
    return `Saved. The rule goes to review before it runs: ${link}`;
  },
  async (args, at) => {
    try {
      const { name } = await ruleCard(at.nestId!, { userId: at.who.userId, nestScope: null, readOnly: false, session: true }, args);
      if (String(args.action).toLowerCase() === "create" && (await listRules(at.nestId!)).some((r) => r.name === name)) return `A rule named "${name}" already exists.`;
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Not valid.";
    }
  },
);

const reviewByArgs = (args: Record<string, unknown>, nodeId: string) => {
  const date = typeof args.review_by === "string" ? args.review_by : String((args.fields as Record<string, unknown> | undefined)?.review_by ?? "");
  return { nest: args.nest, id: nodeId, fields: { review_by: date } };
};

registerExecutor(
  "memory_review_by",
  async (args, at) => {
    const out = await callAs("context_update", reviewByArgs(args, String(at.ref.node_id)), { id: at.nestId! } as ReadableNest, who(at), "write");
    return failed(out) ? { text: text(out), isError: true } : text(out);
  },
  async (args, at) => {
    const ro = await readOnlyReason(at.who.userId);
    if (ro) return ro;
    const note = await noteVersion(at.nestId!, String(at.ref.node_id));
    if (!note || note.archived) return "That note is no longer there to change.";
    return DATE.test(reviewByArgs(args, String(at.ref.node_id)).fields.review_by) ? null : "review_by is a date, YYYY-MM-DD.";
  },
);

/** A read-only server refuses the change before anything runs (service.assertWritable). */
async function readOnlyReason(userId: string): Promise<string | null> {
  try {
    await assertWritable(userId);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "This server is read-only.";
  }
}

registerExecutor("memory_capture", async (args, at) => {
  const { review_by, ...rest } = args as Record<string, unknown> & { review_by?: unknown };
  const fields = { ...((rest.fields as Record<string, unknown> | undefined) ?? {}) };
  delete fields.review_by;
  if (typeof review_by === "string" && DATE.test(review_by)) fields.review_by = review_by;
  const send: Record<string, unknown> = { ...rest };
  if (Object.keys(fields).length) send.fields = fields;
  else delete send.fields;
  const out = await callAs("context_create", send, { id: at.nestId! } as ReadableNest, who(at), "write");
  return failed(out) ? { text: text(out), isError: true } : text(out);
}, (_args, at) => readOnlyReason(at.who.userId));
