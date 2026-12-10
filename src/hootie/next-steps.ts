/**
 * Suggested next steps (PO-1654): after a Home answer, up to three chips the
 * person can press instead of typing, built from the turn without a model.
 *
 * A chip is the person's next message, not an action: pressing it asks Hootie,
 * which uses the tools it already has, and anything that writes lands on the
 * one confirm card like every other change. A chip is offered only when its
 * tool was in this turn and the nest is one the person may change (a reader
 * gets no "Assign" chip in a nest they only read). Everything it is about
 * came out of this turn's reads as the person: cited documents, colleagues
 * they can @mention.
 *
 * A chip never carries a title or a display name in what it sends (PO-1706):
 * those are other people's words, and the chip is sent as the person's own
 * message. It says "this task" and carries the document's id (`ref`); a
 * colleague is their email.
 */
import { isNodeIdShaped } from "../shared/node-id.js";
import { STEP_ACTIONS, stepAsk, type NextStep, type NodeRef, type StepAction } from "./briefing-types.js";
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

  const ref = (action: StepAction, n: { id: string; nest_id?: string }): NodeRef => ({ action, nest_id: n.nest_id!, node_id: n.id });

  if (task && p.tools.has("context_update")) {
    const who = p.named.find((c) => inNest(c, task.nest_id));
    if (who) add({ label: `Assign to ${first(who.name, who.email)}`, ask: stepAsk("assign", who.email), ref: ref("assign", task), tool: "context_update" });
  }
  const someone = p.named[0];
  if (someone && p.tools.has("send_message")) {
    add({ label: "Draft the reply", ask: `Draft a message to ${someone.email} about this.`, tool: "send_message" });
  }
  if (view && p.tools.has("call_tool")) {
    add({ label: "Pin for the team", ask: stepAsk("pin"), ref: ref("pin", view), tool: "context_app_pin" });
  }
  if (doc && p.tools.has("context_create")) {
    add({ label: "Make it a task", ask: stepAsk("make_task", someone?.email), ref: ref("make_task", doc), tool: "context_create" });
  }
  return out;
}

/**
 * A step's reference as the chat request carries it: undefined when there is
 * none, null when it is not one (an unknown action, an id that isn't
 * id-shaped). The node id goes into a selector, so it must BE an id.
 */
export function parseRef(v: unknown): NodeRef | null | undefined {
  if (v === undefined) return undefined;
  const o = v as { action?: unknown; nest_id?: unknown; node_id?: unknown } | null;
  if (!o || typeof o !== "object" || typeof o.nest_id !== "string" || !o.nest_id || typeof o.node_id !== "string") return null;
  if (!STEP_ACTIONS.includes(o.action as StepAction) || !isNodeIdShaped(o.node_id)) return null;
  return { action: o.action as StepAction, nest_id: o.nest_id, node_id: o.node_id };
}

/** What the model is told about a step's document. Fixed copy: no title
 *  and no id (an id is made from the title). The document is first below. */
/** What the model is told when the person has a view's app open beside it
 *  (the app-with-Hootie link). Fixed copy, like REF_NOTE. */
export const APP_NOTE =
  'The person has this app open beside you: the view that is the first one in the documents below. "This app", "the app", "it" or "this" in their message means that app and no other. Read and change its files with the app tools, naming the app by its title; every change waits on the person\'s Confirm, and the app reloads once it is made.';

/** The note for a reference: the app beside Hootie, or a step's document. */
export const refNote = (ref: { action: string }): string => (ref.action === "app" ? APP_NOTE : REF_NOTE);

export const REF_NOTE =
  'The person pressed a button about one document: the first one in the documents below. "This task", "this view", "this document" or "this" in their message means that document and no other; name it to a tool by the id on its "Id:" line.';
