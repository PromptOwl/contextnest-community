/**
 * hand_off (Agents room, PO-1655): the lead agent of a crew task passes part
 * of the work to another agent the PERSON tagged in the same message.
 *
 * A provider, not a branch in the loop: one tool, offered only to the lead of
 * a crew (crew.ts), only naming the crew's other members. Nothing runs when
 * it is called: the call records the handoff, and after the lead has answered
 * the crew posts it in the thread ("Handing off to @x: …") and runs that
 * agent next. So an agent never reaches an agent the person didn't name, and
 * a handed-off agent gets no hand_off (depth 1).
 */
import type { HootieTool, ToolOutput } from "../hootie/agent.js";
import { systemDoc } from "../hootie/system-nest.js";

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

/**
 * The tool and its prompt line, from the system documents
 * (seeds/_hootie-system/tools/hand_off.md, prompts/hand_off.md; the
 * system nest's approved version once there is one). The code
 * supplies only the executor and the crew's handles; no document, no tool.
 */
export async function handoffProvider(p: { targets: CrewTarget[]; out: RecordedHandoff[] }): Promise<{ tools: HootieTool[]; lines: string[] }> {
  if (p.targets.length === 0) return { tools: [], lines: [] };
  const [tool, prompt] = await Promise.all([systemDoc(`tools/${HAND_OFF_TOOL}`), systemDoc(`prompts/${HAND_OFF_TOOL}`)]);
  if (!tool || tool.meta.binds_to !== `primitive:${HAND_OFF_TOOL}`) return { tools: [], lines: [] };
  const schema = structuredClone((tool.meta.input_schema ?? { type: "object", properties: {} }) as { properties?: Record<string, Record<string, unknown>> });
  if (schema.properties?.to) schema.properties.to.enum = p.targets.map((t) => t.handle);
  const agents = p.targets.map((t) => `${t.name} (@${t.handle})`).join(", ");
  return {
    tools: [{ name: HAND_OFF_TOOL, description: tool.body, input_schema: schema as HootieTool["input_schema"], ...handOff(p) }],
    lines: prompt ? [prompt.body.split("{agents}").join(agents)] : [],
  };
}

/** The executor (the primitive the document binds to). */
function handOff(p: { targets: CrewTarget[]; out: RecordedHandoff[] }): Pick<HootieTool, "kind" | "validate" | "status" | "run"> {
  const by = new Map(p.targets.map((t) => [t.handle, t]));
  const handleOf = (input: unknown) => String((input as { to?: unknown } | null)?.to ?? "").trim().replace(/^@/, "").toLowerCase();
  return {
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
