/**
 * Home's briefing (PO-1654, One nest shape EX-21/EX-22): types, and the
 * fixed words a step sends. Import-free — the panel imports this module
 * as-is, like cards.ts.
 *
 * A briefing is facts, never prose: every line came out of a read made as the
 * person (My Work, the inbox, the document Stream), says where it is, why it
 * is theirs and what they can do about it. The model only writes the one
 * paragraph above the lines (briefing.ts), from these lines and nothing else.
 */

export type BriefKind = "decision" | "external" | "task" | "mention" | "reply" | "changed";
export type BriefAction = "open" | "decide" | "reassign" | "snooze";

export interface BriefLine {
  /** Stable across reads: what a snooze and the summary cache key on. */
  id: string;
  kind: BriefKind;
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  /** Why it is this person's, in their words: "Dana Ortiz asked for your
   *  review", "Assigned to you · due today", "You wrote it". */
  why: string;
  /** When it happened (or when it is due, for a task). */
  at: string | null;
  /** Arrived since the person's last visit. */
  new: boolean;
  actions: BriefAction[];
  /** A task's due date, YYYY-MM-DD. */
  due?: string | null;
  /** What the openers need, by kind: the decision's type and request, the
   *  thread a mention or reply is in. */
  ref?: {
    decision?: "review" | "deletion" | "access" | "external";
    request_id?: string | null;
    suggestion_id?: string | null;
    thread_id?: string | null;
    channel?: string | null;
  };
}

export interface Briefing {
  /** Hootie speaks first on Home: the person's choice, else the server default. */
  proactive: boolean;
  /** The visit before this one (ISO), or null on a first visit. */
  since: string | null;
  /** What waits on the person: decisions, due and new tasks, mentions, replies. */
  waiting: BriefLine[];
  /** Documents others changed since `since`, newest first. */
  changed: BriefLine[];
  /** How many documents changed in all; `changed` shows the first few. */
  changed_total: number;
  /** Hash of the facts: the summary paragraph is cached against it. */
  key: string;
  /** Nothing arrived since the last visit (EX-22): one line, no model call. */
  quiet: boolean;
  /** The paragraph: a fixed line when quiet, the cached one when the facts
   *  have not changed, else one model round's (null without a model). */
  summary: string | null;
}

/** What a step (a chip, the briefing's Reassign) asks Hootie to do with a document. */
/** `app`: not a chip — the person has a view's app open with Hootie beside it (ViewNodePage). */
export const STEP_ACTIONS = ["assign", "reassign", "pin", "make_task", "app"] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];

/**
 * The document a step is about, by id (PO-1706). A step is sent as the
 * person's own message, and a title is someone else's words, so the title
 * never travels in the text: the reference does, and the server reads the
 * document as the person and hands it to the model as data (routes.ts).
 */
export interface NodeRef {
  action: StepAction;
  nest_id: string;
  node_id: string;
}

/** The words a step sends: fixed copy, the document as "this", a person by
 *  their email. The one place they are written (chips and Reassign). */
export function stepAsk(action: StepAction, to?: string): string {
  switch (action) {
    case "assign":
      return `Assign this task to ${to}.`;
    case "reassign":
      return `Reassign this task to ${to}.`;
    case "pin":
      return "Pin this view for the whole team.";
    case "make_task":
      return `Make a task from this document${to ? ` for ${to}` : ""}.`;
    case "app":
      return "What does this app do?";
  }
}

/** A follow-up Hootie offers after a Home answer (chips). `ask` is sent to
 *  Hootie as the person's next message, with `ref` when it is about a
 *  document; a change it leads to is proposed on the confirm card like any
 *  other. */
export interface NextStep {
  label: string;
  ask: string;
  /** The document `ask` calls "this". */
  ref?: NodeRef;
  /** The tool the step leads to (shown nowhere; tests and telemetry). */
  tool: string;
}
