/**
 * Suggested next steps (PO-1654): after a Home answer, up to three chips the
 * person can press instead of typing, built from the turn without a model.
 *
 * A chip is the person's next message, not an action: pressing it asks Hootie,
 * which uses the tools it already has, and anything that writes lands on the
 * one confirm card like every other change. A chip is offered only when its
 * tool was in this turn and the nest is one the person may change (a reader
 * gets no "Assign" chip in a nest they only read). Everything it names came
 * out of this turn's reads as the person: cited documents, colleagues they can
 * @mention.
 */
import type { NextStep } from "./briefing-types.js";
import type { Principal } from "./principal.js";
import type { Colleague } from "./people.js";

export interface NextStepInput {
  /** What the answer cited, with its nest and kind. */
  cited: Array<{ id: string; title: string; type?: string; nest_id?: string }>;
  /** Colleagues the person's message named (people.ts namedIn). */
  named: Colleague[];
  /** The person's nests, with their permission (principal.ts). */
  scope: Pick<Principal, "nests">;
  /** The tools this turn had. */
  tools: ReadonlySet<string>;
  /** The turn already proposed a change: the card is the next step. */
  proposed: boolean;
}

export const MAX_NEXT_STEPS = 3;
const first = (name: string | null, email: string) => (name?.trim() || email).split(/\s+/)[0];

export function nextSteps(p: NextStepInput): NextStep[] {
  if (p.proposed) return [];
  const out: NextStep[] = [];
  const add = (s: NextStep) => {
    if (out.length < MAX_NEXT_STEPS && !out.some((o) => o.label === s.label)) out.push(s);
  };
  const writable = (nestId?: string) => !!nestId && (p.scope.nests.get(nestId)?.permission ?? "read") !== "read";
  const inNest = (c: Colleague, nestId?: string) => !!nestId && c.nests.some((n) => n.id === nestId);

  const task = p.cited.find((n) => n.type === "task" && writable(n.nest_id));
  const view = p.cited.find((n) => n.type === "view" && writable(n.nest_id));
  const doc = p.cited.find((n) => n.type !== "task" && n.type !== "view" && writable(n.nest_id));

  if (task && p.tools.has("context_update")) {
    const who = p.named.find((c) => inNest(c, task.nest_id));
    if (who) add({ label: `Assign to ${first(who.name, who.email)}`, ask: `Assign “${task.title}” to ${who.name ?? who.email}.`, tool: "context_update" });
  }
  const someone = p.named[0];
  if (someone && p.tools.has("send_message")) {
    add({ label: "Draft the reply", ask: `Draft a message to ${someone.name ?? someone.email} about this.`, tool: "send_message" });
  }
  if (view && p.tools.has("call_tool")) {
    add({ label: "Pin for the team", ask: `Pin “${view.title}” for the whole team.`, tool: "context_app_pin" });
  }
  if (doc && p.tools.has("context_create")) {
    add({ label: "Make it a task", ask: `Make a task from “${doc.title}”${someone ? ` for ${someone.name ?? someone.email}` : ""}.`, tool: "context_create" });
  }
  return out;
}
