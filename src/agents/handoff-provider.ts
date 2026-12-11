/**
 * hand_off (Agents room, PO-1655): the lead agent of a crew task passes part
 * of the work to another agent the PERSON tagged in the same message.
 *
 * A primitive, bound by its tool document like any other
 * (seeds/_hootie-system/tools/hand_off.md, and prompts/hand_off.md for its
 * line; the system nest's approved versions once there are some). It exists
 * only on a crew lead's turn (crew.ts sets `crew`), and names only the
 * crew's other members. Nothing runs when it is called: the call records
 * the handoff, and after the lead has answered the crew posts it in the
 * thread ("Handing off to @x: …") and runs that agent next. So an agent
 * never reaches an agent the person didn't name, and a handed-off agent
 * gets no hand_off (depth 1).
 */
import type { ToolOutput } from "../hootie/agent.js";
import type { Primitive } from "../hootie/tool-docs.js";

export const HAND_OFF_TOOL = "hand_off";
export const MAX_BRIEF = 1000;

export interface CrewTarget {
  handle: string;
  name: string;
}

export interface RecordedHandoff {
  to: string;
  brief: string;
}

/** A crew lead's turn: who it may hand to, and where its handoffs are recorded. */
export interface Crew {
  targets: CrewTarget[];
  out: RecordedHandoff[];
}

/** The hand_off primitive for this turn: none unless it leads a crew with someone to hand to. */
export function handOffPrimitive(crew: Crew | undefined): Record<string, Primitive> {
  return crew?.targets.length ? { [HAND_OFF_TOOL]: handOff(crew) } : {};
}

/** The executor (the primitive the document binds to). */
function handOff(p: Crew): Primitive {
  const by = new Map(p.targets.map((t) => [t.handle, t]));
  const handleOf = (input: unknown) => String((input as { to?: unknown } | null)?.to ?? "").trim().replace(/^@/, "").toLowerCase();
  return {
    writes: false,
    // The model sees only the crew's handles.
    narrow: (schema) => {
      const to = (schema.properties as Record<string, Record<string, unknown>> | undefined)?.to;
      if (to) to.enum = p.targets.map((t) => t.handle);
      return schema;
    },
    // A handoff reads nothing; it spends from the reads budget so it is capped like any call.
    kind: "read",
    validate(input) {
      if (!by.has(handleOf(input))) return "You can hand off only to the agents the person tagged.";
      const brief = (input as { brief?: unknown }).brief;
      if (typeof brief !== "string" || !brief.trim() || brief.length > MAX_BRIEF) return `brief is required (at most ${MAX_BRIEF} characters).`;
      if (p.out.some((h) => h.to === handleOf(input))) return "You already handed off to that agent.";
      return null;
    },
    status(input) {
      return `Handing off to ${by.get(handleOf(input))?.name ?? "another agent"}`;
    },
    async run(input): Promise<ToolOutput> {
      const to = handleOf(input);
      p.out.push({ to, brief: String((input as { brief: string }).brief).trim() });
      return { content: `Handed off to ${by.get(to)!.name}. They take it from here after your answer. Say in one line what you handed off.` };
    },
  };
}
