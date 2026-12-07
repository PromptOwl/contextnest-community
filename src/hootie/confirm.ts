/**
 * The confirmation layer: one policy for every change Hootie can make.
 *
 * A tool that changes anything never runs on the model's say-so. It is
 * turned into a proposal — what will run, where, with which arguments — and
 * the turn's proposals reach the panel as ONE card (cards.ts ConfirmCard).
 * The person presses Confirm, edits a field, or cancels; Confirm runs the
 * same op an MCP client would run, as the person (POST /hootie/confirm).
 *
 * The policy comes from the MCP annotations table (TOOL_CLASSIFICATION), the
 * one place every tool's effect is classified, so a new tool needs nothing
 * here: read-only runs, everything else asks, and anything that removes
 * (a delete/remove/revoke/leave tool or action) or changes who can see
 * something (ACCESS) asks twice. What the card says is present.ts.
 *
 * Proposals live in this process's memory for BATCH_TTL_MS and are bound to
 * the person who was shown them. On a multi-instance deployment a Confirm
 * must reach the instance that proposed it (the same limit as Hootie's
 * rate-limit window); a lost batch answers "expired" and nothing runs.
 */
import { randomUUID } from "crypto";
import { TOOL_CLASSIFICATION } from "../mcp/annotations.js";
import type { ConfirmAction, ConfirmCard, ConfirmResult } from "./cards.js";

export type Policy = "run" | "confirm" | "confirm-strong";

const REMOVAL = /(^|_)(delete|remove|revoke|reject|leave|let_go|archive|unshare)(_|$)/;

/**
 * Changes to who can see something (FU-5): sharing, visibility, grants,
 * public links, teams, stewards, access requests, a channel's members. Each
 * entry says which calls of that tool change access.
 */
const ACCESS: Record<string, (args: Record<string, unknown>) => boolean> = {
  context_set_visibility: () => true,
  context_share_nest: () => true,
  context_grant: () => true,
  context_assign_steward: () => true,
  context_public_link_create: () => true,
  context_public_link_update: () => true,
  context_resolve_access_request: () => true,
  context_nest_teams: (a) => a.action === "share",
  context_channel_members: (a) => ["invite", "add", "private", "public"].includes(String(a.action)),
};

/** Does this call change who can see something? */
export function changesAccess(name: string, args: Record<string, unknown> = {}): boolean {
  return Object.hasOwn(ACCESS, name) && ACCESS[name](args);
}

/**
 * Did the person ask to change who can see something? Hootie proposes an
 * access change only then: "make Fernhill open on the launch board for
 * everyone" is about a board, not about who can read Fernhill (FU-5).
 */
const ASKED_FOR_ACCESS =
  /\b(shar(e|es|ed|ing)|unshare|access|visib(le|ility)|public|private|invit(e|es|ed|ing)|grant|permission|collaborator|steward|who can (see|read|open|edit|view)|(let|give)\s+\S+(\s+\S+)?\s+(see|read|open|edit|view|access)|add\s+\S+(\s+\S+)?\s+to\s+(the\s+)?(nest|channel|team|#))/i;
export const askedForAccess = (request: string): boolean => ASKED_FOR_ACCESS.test(request);

/** What the model hears when it reaches for an access change nobody asked for. */
export const ACCESS_NOT_ASKED =
  "Not proposed: that changes who can see something, and the person did not ask to change who can see anything. Do what they asked without changing access. If you think access has to change, say so in plain words and ask them.";

/** What happens when the model calls `name` with `args`. */
export function confirmPolicy(name: string, args: Record<string, unknown> = {}): Policy {
  const cls = TOOL_CLASSIFICATION[name];
  if (cls?.readOnlyHint) return "run";
  const action = typeof args.action === "string" ? args.action.toLowerCase() : "";
  if (REMOVAL.test(name) || REMOVAL.test(action) || changesAccess(name, args)) return "confirm-strong";
  return "confirm";
}

export function effectOf(name: string, args: Record<string, unknown> = {}): ConfirmAction["effect"] {
  if (changesAccess(name, args)) return "access";
  if (confirmPolicy(name, args) === "confirm-strong") return "remove";
  return TOOL_CLASSIFICATION[name]?.destructiveHint ? "change" : "add";
}

/** An action Confirm asks about twice: it removes something or changes who can see it. */
export const asksTwice = (a: Pick<ConfirmAction, "effect">): boolean => a.effect === "remove" || a.effect === "access";

/** What one confirmed action does when it runs. */
export type Execute = (
  args: Record<string, unknown>,
) => Promise<ConfirmResult["text"] | { text: string; isError: true } | { text: string; card: NonNullable<ConfirmResult["card"]> }>;

interface Pending {
  action: ConfirmAction;
  args: Record<string, unknown>;
  execute: Execute;
}

interface Batch {
  userId: string;
  expires: number;
  strong: boolean;
  items: Map<string, Pending>;
}

/** Fixed copy for a nest the person lost between proposal and Confirm. */
export const GONE = "Not done: that nest is no longer one you can use.";

export const BATCH_TTL_MS = 30 * 60_000;
export const MAX_ACTIONS = 20;
const MAX_BATCHES_PER_USER = 20;
const batches = new Map<string, Batch>();

function sweep(now = Date.now()): void {
  for (const [id, b] of batches) if (b.expires <= now) batches.delete(id);
}

/** One turn's proposals: added as the model calls write tools, stored and
 *  turned into a card when the turn ends. */
export class Proposals {
  private items: Pending[] = [];
  constructor(readonly userId: string) {}

  get size(): number {
    return this.items.length;
  }

  /** Returns the line the model sees, or null when the batch is full. */
  add(action: Omit<ConfirmAction, "id">, args: Record<string, unknown>, execute: Execute): string | null {
    if (this.items.length >= MAX_ACTIONS) return null;
    const id = `a${this.items.length + 1}`;
    this.items.push({ action: { ...action, id }, args, execute });
    const where = action.nest_name ? ` in ${action.nest_name}` : "";
    return `Proposed: ${action.title}${where}. Nothing has changed yet: it runs only when the person presses Confirm on the card. Say what you proposed; never say it is done.`;
  }

  /** Store the batch and return its card, or null when nothing was proposed. */
  commit(now = Date.now()): ConfirmCard | null {
    if (this.items.length === 0) return null;
    sweep(now);
    const mine = [...batches.entries()].filter(([, b]) => b.userId === this.userId);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - MAX_BATCHES_PER_USER + 1))) batches.delete(id);
    const batch = randomUUID();
    const strong = this.items.some((p) => asksTwice(p.action));
    const expires = now + BATCH_TTL_MS;
    batches.set(batch, { userId: this.userId, expires, strong, items: new Map(this.items.map((p) => [p.action.id, p])) });
    return { kind: "confirm", batch, actions: this.items.map((p) => p.action), strong, expires_at: new Date(expires).toISOString() };
  }
}

export type ConfirmOutcome =
  | { status: "expired" }
  | { status: "needs_strong" }
  | { status: "cancelled" }
  | { status: "done"; results: ConfirmResult[] };

/**
 * Run the approved actions of one batch, once. The batch is gone after this
 * call whatever the outcome (Confirm and Cancel are both final), except when
 * a removal was confirmed without the second step: nothing runs and the
 * batch stays for the real answer.
 */
export async function confirmBatch(params: {
  userId: string;
  batch: string;
  /** Approved action ids, each with any edited text fields. Empty: cancel. */
  approve: Array<{ id: string; edits?: Record<string, unknown> }>;
  strong: boolean;
  /** Asked per action just before it runs: is its nest still one this
   *  person may use? No: it doesn't run. */
  stillInScope: (nestId: string | null) => boolean;
  now?: number;
}): Promise<ConfirmOutcome> {
  sweep(params.now);
  const b = batches.get(params.batch);
  // Someone else's batch reads exactly like a lost one.
  if (!b || b.userId !== params.userId) return { status: "expired" };
  const chosen = params.approve.map((a) => ({ a, p: b.items.get(a.id) })).filter((x): x is { a: (typeof params.approve)[number]; p: Pending } => !!x.p);
  if (chosen.some(({ p }) => asksTwice(p.action)) && !params.strong) return { status: "needs_strong" };
  batches.delete(params.batch);
  if (chosen.length === 0) return { status: "cancelled" };
  const results: ConfirmResult[] = [];
  for (const { a, p } of chosen) {
    const args = { ...p.args };
    const editable = new Set(p.action.fields.filter((f) => f.editable).map((f) => f.key));
    for (const [k, v] of Object.entries(a.edits ?? {})) {
      if (editable.has(k) && typeof v === "string") args[k] = v;
    }
    if (!params.stillInScope(p.action.nest_id)) {
      results.push({ id: p.action.id, ok: false, text: GONE });
      continue;
    }
    try {
      const out = await p.execute(args);
      results.push(
        typeof out === "string"
          ? { id: p.action.id, ok: true, text: out }
          : "card" in out
            ? { id: p.action.id, ok: true, text: out.text, card: out.card }
            : { id: p.action.id, ok: false, text: out.text },
      );
    } catch (err) {
      console.error("[hootie] a confirmed action failed", err);
      results.push({ id: p.action.id, ok: false, text: "That didn't go through. Nothing else was changed by it." });
    }
  }
  return { status: "done", results };
}

/** Tests: forget every batch. */
export function resetProposalsForTests(): void {
  batches.clear();
}
