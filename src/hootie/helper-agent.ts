/**
 * A helper agent: the ONE definition (PO-1756). Every agent that works for a
 * person inside a Hootie turn is this shape, wherever its document lives:
 *
 *   - the system nest's agents/ (built in, any nest: system-nest.ts),
 *   - a nest's published skills tagged `subagent` (Home's task tool,
 *     task-provider.ts),
 *   - a nest's published `agent` documents people @mention in a channel
 *     (nest-agents.ts, run by crew.ts).
 *
 * Never more than the person: its tools are the turn's (narrowed by
 * `tools`), and its instructions are guidance, set apart as authored text.
 */
export const TASK_TOOL = "task";
export const DEFAULT_STEPS = 6;
export const MAX_STEPS = 12;

export interface HelperAgent {
  /** The nest its document is in; null: the system nest's (built in, any nest). */
  nestId: string | null;
  /** Its document's id; null: built in. */
  id: string | null;
  /** The @handle it answers to in a channel; null: not taggable. */
  handle: string | null;
  title: string;
  description: string | null;
  /** Its instructions; null until read (a nest's document is read when it runs). */
  instructions: string | null;
  /** The tools it may use; empty: every tool the turn has. Never `task` (depth 1). */
  tools: string[];
  /** Its step cap. */
  steps: number;
}

/** One helper, its settings normalised the same way wherever they were written. */
export function helperAgent(p: {
  nestId: string | null;
  id: string | null;
  handle?: string | null;
  title: string;
  description?: unknown;
  instructions?: string | null;
  tools?: string[];
  steps?: unknown;
}): HelperAgent {
  const n = Number(p.steps);
  return {
    nestId: p.nestId,
    id: p.id,
    handle: p.handle ?? null,
    title: p.title,
    description: typeof p.description === "string" && p.description.trim() ? p.description : null,
    instructions: p.instructions ?? null,
    tools: (p.tools ?? []).filter((t) => t && t !== TASK_TOOL),
    steps: Number.isInteger(n) && n > 0 ? Math.min(n, MAX_STEPS) : DEFAULT_STEPS,
  };
}

/** A nest document's settings, from its tags: `tool:<name>`, `steps:<n>`. */
export function tagSettings(tags: unknown): { tools: string[]; steps: unknown } {
  const list = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string").map((t) => t.replace(/^#/, "")) : [];
  return { tools: list.filter((t) => t.startsWith("tool:")).map((t) => t.slice(5)), steps: list.find((t) => t.startsWith("steps:"))?.slice(6) };
}
