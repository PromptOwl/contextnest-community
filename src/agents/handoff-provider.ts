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
import type { HootieTool, ToolOutput } from "../hootie/tools.js";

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

export function handoffLines(targets: CrewTarget[]): string[] {
  if (targets.length === 0) return [];
  return [
    `You lead this task. The person also asked ${targets.map((t) => `${t.name} (@${t.handle})`).join(", ")} to work on it. ` +
      `When part of the work is theirs, call ${HAND_OFF_TOOL} once per agent with a short brief of what they should do; they take it from here after your answer, and see this thread. ` +
      "Do your own part first, then hand off. Never hand off the whole task back to the person.",
  ];
}

export function handoffTools(p: { targets: CrewTarget[]; out: RecordedHandoff[] }): HootieTool[] {
  if (p.targets.length === 0) return [];
  const by = new Map(p.targets.map((t) => [t.handle, t]));
  const handleOf = (input: unknown) => String((input as { to?: unknown } | null)?.to ?? "").trim().replace(/^@/, "").toLowerCase();
  return [
    {
      name: HAND_OFF_TOOL,
      description: "Hand part of this task to another agent the person tagged. They act after your answer, in this thread.",
      input_schema: {
        type: "object",
        properties: {
          to: { type: "string", enum: p.targets.map((t) => t.handle), description: "The agent's handle." },
          brief: { type: "string", description: `What they should do (at most ${MAX_BRIEF} characters).` },
        },
        required: ["to", "brief"],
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
    },
  ];
}
