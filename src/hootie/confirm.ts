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
 * (a delete/remove/revoke/leave tool or action) asks twice.
 *
 * Proposals live in this process's memory for BATCH_TTL_MS and are bound to
 * the person who was shown them. On a multi-instance deployment a Confirm
 * must reach the instance that proposed it (the same limit as Hootie's
 * rate-limit window); a lost batch answers "expired" and nothing runs.
 */
import { randomUUID } from "crypto";
import { TOOL_CLASSIFICATION, toolTitle } from "../mcp/annotations.js";
import type { ConfirmAction, ConfirmCard, ConfirmResult } from "./cards.js";

export type Policy = "run" | "confirm" | "confirm-strong";

const REMOVAL = /(^|_)(delete|remove|revoke|reject|leave|let_go|archive|unshare)(_|$)/;

/** What happens when the model calls `name` with `args`. */
export function confirmPolicy(name: string, args: Record<string, unknown> = {}): Policy {
  const cls = TOOL_CLASSIFICATION[name];
  if (cls?.readOnlyHint) return "run";
  const action = typeof args.action === "string" ? args.action.toLowerCase() : "";
  if (REMOVAL.test(name) || REMOVAL.test(action)) return "confirm-strong";
  return "confirm";
}

export function effectOf(name: string, args: Record<string, unknown> = {}): ConfirmAction["effect"] {
  if (confirmPolicy(name, args) === "confirm-strong") return "remove";
  return TOOL_CLASSIFICATION[name]?.destructiveHint ? "change" : "add";
}

/** Arguments a person may edit on the card: free text, never what the
 *  change is aimed at (nest, node ids, thread, channel, action). */
const FIXED = new Set(["nest", "id", "node_id", "ids", "parent", "thread", "channel", "action", "members", "to", "conversation", "message"]);
const LONG = new Set(["content", "body", "description", "note", "text", "instructions"]);
const label = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

/** The card's rows, straight from the tool's arguments. `titleOf` turns a
 *  node id into the title the person was shown. Outside a create, `title`
 *  picks the document (MCP tools address a node by title or id), so it is
 *  fixed like an id; nothing on a removal is editable. */
export function fieldsOf(
  args: Record<string, unknown>,
  titleOf: (id: string) => string | null,
  tool?: { name: string; effect: ConfirmAction["effect"] },
): ConfirmAction["fields"] {
  const fixed = (key: string) => FIXED.has(key) || (!!tool && key === "title" && !/(^|_)create(_|$)/.test(tool.name)) || tool?.effect === "remove";
  const out: ConfirmAction["fields"] = [];
  for (const [key, v] of Object.entries(args)) {
    if (key === "nest" || key === "client" || v === undefined || v === null || v === "") continue;
    let value: string;
    if (typeof v === "string") value = v.startsWith("nodes/") ? (titleOf(v) ?? v) : v;
    else if (Array.isArray(v)) value = v.map((x) => (typeof x === "string" ? (x.startsWith("nodes/") ? (titleOf(x) ?? x) : x) : JSON.stringify(x))).join(", ");
    else if (typeof v === "object") value = JSON.stringify(v);
    else value = String(v);
    const editable = typeof v === "string" && !fixed(key) && !v.startsWith("nodes/");
    out.push({ key, label: label(key), value, editable, ...(LONG.has(key) || value.length > 80 ? { long: true } : {}) });
  }
  return out;
}

/** What one confirmed action does when it runs. */
export type Execute = (args: Record<string, unknown>) => Promise<ConfirmResult["text"] | { text: string; isError: true }>;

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
    const strong = this.items.some((p) => p.action.effect === "remove");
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
  if (chosen.some(({ p }) => p.action.effect === "remove") && !params.strong) return { status: "needs_strong" };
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
      results.push(typeof out === "string" ? { id: p.action.id, ok: true, text: out } : { id: p.action.id, ok: false, text: out.text });
    } catch (err) {
      console.error("[hootie] a confirmed action failed", err);
      results.push({ id: p.action.id, ok: false, text: "That didn't go through. Nothing else was changed by it." });
    }
  }
  return { status: "done", results };
}

/** The card title for a tool: the annotations' plain words. */
export const actionTitle = (name: string): string => toolTitle(name);

/** Tests: forget every batch. */
export function resetProposalsForTests(): void {
  batches.clear();
}
