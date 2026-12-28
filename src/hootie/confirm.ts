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
 * something (the table's `access`) asks twice. What the card says is present.ts.
 *
 * `propose()` is the ONE write gate: every provider files its writes
 * through it, and it owns every check (writing not offered here, a
 * read-only nest, an access change nobody asked for, a full card) and the
 * effect. A proposal is data — the executor that runs it on Confirm is
 * named, not captured — so a batch is stored in the database
 * (`hootie_batches`) for BATCH_TTL_MS, bound to the person: a restart or a
 * second instance confirms it the same.
 */
import { randomUUID } from "crypto";
import { getDb } from "../db/client.js";
import { MCP_ADMIN_TOOLS } from "../mcp/tools.js";
import type { ReadableNest } from "./principal.js";
import type { ToolOutput } from "./agent.js";
import { TOOL_CLASSIFICATION, changesAccess, isReadCall } from "../mcp/annotations.js";
import type { ConfirmAction, ConfirmCard, ConfirmResult } from "./cards.js";
import { callSeat } from "./turn.js";

export type Policy = "run" | "confirm" | "confirm-strong";

// rotate, disable and retire end something in place (a key, a headless switch, a template): asked twice too (#773 red team RT-F5).
const REMOVAL = /(^|_)(delete|remove|revoke|reject|leave|let_go|archive|archived|unshare|rotate|disable|retire)(_|$)/;

/**
 * Did the person ask to change who can see something? Hootie proposes an
 * access change only then: "make Fernhill open on the launch board for
 * everyone" is about a board, not about who can read Fernhill (FU-5).
 */
const ASKED_FOR_ACCESS =
  /\b(shar(e|es|ed|ing)|unshare|access|hir(e|es|ed|ing)|webhooks?|slack|headless|system identit(y|ies)|visib(le|ility)|public|private|invit(e|es|ed|ing)|grant|permission|collaborator|steward|who can (see|read|open|edit|view)|(let|give)\s+\S+(\s+\S+)?\s+(see|read|open|edit|view|access)|add\s+\S+(\s+\S+)?\s+to\s+(the\s+)?(nest|channel|team|conversation|group|#))/i;
export const askedForAccess = (request: string): boolean => ASKED_FOR_ACCESS.test(request);

/** What the model hears when it reaches for an access change nobody asked for. */
export const ACCESS_NOT_ASKED =
  "Not proposed: that changes who can see something, and the person did not ask to change who can see anything. Do what they asked without changing access. If you think access has to change, say so in plain words and ask them.";

/** What happens when the model calls `name` with `args`. */
export function confirmPolicy(name: string, args: Record<string, unknown> = {}): Policy {
  if (isReadCall(name, args)) return "run";
  // What a call does can sit in its action or in the status it sets
  // (`context_update { status: "archived" }` archives).
  // Trimmed as the handlers trim it: " archived" archives (#773 red team RT-F1).
  const says = (v: unknown) => typeof v === "string" && REMOVAL.test(v.trim().toLowerCase());
  // …or in the decision it makes (`context_external_edit_decide { decision: "reject" }` throws the edit away).
  if (REMOVAL.test(name) || says(args.action) || says(args.status) || says(args.decision) || changesAccess(name, args)) return "confirm-strong";
  return "confirm";
}

export function effectOf(name: string, args: Record<string, unknown> = {}): ConfirmAction["effect"] {
  if (changesAccess(name, args)) return "access";
  if (confirmPolicy(name, args) === "confirm-strong") return "remove";
  return TOOL_CLASSIFICATION[name]?.destructiveHint ? "change" : "add";
}

/** An action Confirm asks about twice: it removes something or changes who can see it. */
export const asksTwice = (a: Pick<ConfirmAction, "effect">): boolean => a.effect === "remove" || a.effect === "access";

// ─── Executors: what runs a confirmed action ────────────────────────────

/** Who a confirmed action runs as: the person, on their own session. */
export interface Who {
  userId: string;
  email: string;
  baseUrl: string;
}

/** Runs one confirmed action as the person. `ref` is what the proposer stored for it. */
export type Executor = (
  args: Record<string, unknown>,
  at: {
    who: Who;
    tool: string;
    nestId: string | null;
    ref: Record<string, unknown>;
    batch: string;
    /** What this Confirm's earlier actions changed (an executor's own keys). */
    touched: Set<string>;
  },
) => Promise<ConfirmResult["text"] | { text: string; isError: true } | { text: string; card: NonNullable<ConfirmResult["card"]> }>;

const executors = new Map<string, Executor>();

/** Asked of every approved action before any of them runs: null, or why it
 *  can't. One failing check means nothing runs (all or nothing). */
export type Precheck = (args: Record<string, unknown>, at: Parameters<Executor>[1]) => Promise<string | null>;
const prechecks = new Map<string, Precheck>();

/** A provider names how its proposals run; Confirm looks the name up. */
export function registerExecutor(run: string, execute: Executor, precheck?: Precheck): void {
  executors.set(run, execute);
  if (precheck) prechecks.set(run, precheck);
}

/** A batch whose precheck failed: nothing ran, and the card stays open. */
export const NOT_SAVED = "Couldn't save. Nothing was changed. Try again.";

// ─── The gate ───────────────────────────────────────────────────────────

/** What someone who only reads a nest may still ask for there (EX-35): to
 *  talk, to ask for access or a deletion, their own pins and preferences. */
const READER_WRITES = new Set([
  "context_comment",
  "context_request_access",
  "context_request_deletion",
  "context_conversations",
  "context_message",
  "context_chat_preferences",
  "context_presence",
  "nest_pin",
  "context_app_pin",
]);

/** EX-35, said before anything is proposed: fixed copy, naming only a nest
 *  the person can read. */
export const readOnlyHere = (nest: { name: string }) =>
  `${nest.name} is read-only for this person: only its owner, an admin or an editor can change it. Say so, and offer to ask one for access (context_request_access, which you can propose).`;

/** Owner/admin-only tools (MCP_ADMIN_TOOLS), said before anything is
 *  proposed to someone who doesn't run the nest: fixed copy. */
export const ownerOnlyHere = (nest: { name: string }) =>
  `In ${nest.name} only its owner or an admin can do that. Say so, and offer to ask one (a message, which you can propose).`;

export const manages = (nest: { permission: string }) => nest.permission === "owner" || nest.permission === "admin";

const CARD_FULL = "Too many changes for one card. Propose the rest after the person confirms these.";

export interface Proposal {
  /** The tool as the card and the policy know it (an MCP tool, send_message, an outside tool). */
  tool: string;
  args: Record<string, unknown>;
  nest: Pick<ReadableNest, "id" | "name" | "permission"> | null;
  title: string;
  fields: ConfirmAction["fields"];
  recipients?: string[];
  diff?: ConfirmAction["diff"];
  /** A page as it would open (the app tools). */
  preview?: ConfirmAction["preview"];
  /** A Forget rule draft's sample verdicts, on request (memory-card.ts). */
  samples?: ConfirmAction["samples"];
  caution?: string;
  /** How this removal can be undone, when it can. */
  undo?: string;
  /** Overrides the policy's effect (an outside tool's own annotations). */
  effect?: ConfirmAction["effect"];
  /** The executor (registerExecutor) and what it needs besides the args. Default "mcp". */
  run?: string;
  ref?: Record<string, unknown>;
  /** A reader may ask for this whatever the tool (a message they may send). */
  readerMay?: boolean;
}

/**
 * The one write gate. Every check a write needs before it reaches the card,
 * in one place, with fixed copy back to the model. Nothing runs now.
 */
export function propose(
  ctx: { proposals?: Proposals | null; request?: string; turn: { userText: string } },
  p: Proposal,
): ToolOutput {
  if (!ctx.proposals) return { content: `${p.tool} writes; writing is not available here. Tell the person what you would change.`, isError: true };
  // A reader, and a guest with only document grants ("none": the grant is
  // not a nest write), get no card for a nest write (rollup 7 red team, W3).
  if (p.nest && (p.nest.permission === "read" || p.nest.permission === "none") && !p.readerMay && !READER_WRITES.has(p.tool)) return { content: readOnlyHere(p.nest), isError: true };
  if (p.nest && MCP_ADMIN_TOOLS.has(p.tool) && !manages(p.nest)) return { content: ownerOnlyHere(p.nest), isError: true };
  if (changesAccess(p.tool, p.args) && !askedForAccess(ctx.request ?? ctx.turn.userText)) return { content: ACCESS_NOT_ASKED, isError: true };
  const line = ctx.proposals.add(
    {
      tool: p.tool,
      title: p.title,
      nest_id: p.nest?.id ?? null,
      nest_name: p.nest?.name ?? null,
      effect: p.effect ?? effectOf(p.tool, p.args),
      fields: p.fields,
      ...(p.caution ? { caution: p.caution } : {}),
      ...(p.undo ? { undo: p.undo } : {}),
      ...(p.recipients ? { recipients: p.recipients } : {}),
      ...(p.diff ? { diff: p.diff } : {}),
      ...(p.preview ? { preview: p.preview } : {}),
      ...(p.samples ? { samples: p.samples } : {}),
    },
    p.args,
    { run: p.run ?? "mcp", ref: p.ref ?? {} },
  );
  return line ? { content: line } : { content: CARD_FULL, isError: true };
}

// ─── Batches ────────────────────────────────────────────────────────────

interface Pending {
  action: ConfirmAction;
  args: Record<string, unknown>;
  run: string;
  ref: Record<string, unknown>;
}

/** Fixed copy for a nest the person lost between proposal and Confirm. */
export const GONE = "Not done: that nest is no longer one you can use.";

export const BATCH_TTL_MS = 30 * 60_000;
const MAX_ACTIONS = 20;
const MAX_BATCHES_PER_USER = 20;

/** One turn's proposals: added as the model calls write tools, stored and
 *  turned into a card when the turn ends. */
export class Proposals {
  private items: Array<Pending & { seat: number }> = [];
  constructor(readonly userId: string) {}

  get size(): number {
    return this.items.length;
  }

  /** What was proposed so far, as the card will list it. */
  get actions(): ConfirmAction[] {
    return this.items.map((p) => p.action);
  }

  /** Returns the line the model sees, or null when the batch is full. */
  add(action: Omit<ConfirmAction, "id">, args: Record<string, unknown>, exec: { run: string; ref?: Record<string, unknown> }): string | null {
    if (this.items.length >= MAX_ACTIONS) return null;
    // In the order the model asked (callSeat); outside a loop call, last.
    const seat = callSeat.getStore() ?? Number.MAX_SAFE_INTEGER;
    const at = this.items.findIndex((p) => p.seat > seat);
    const item = { action: { ...action, id: "" }, args, run: exec.run, ref: exec.ref ?? {}, seat };
    this.items.splice(at === -1 ? this.items.length : at, 0, item);
    this.items.forEach((p, i) => (p.action.id = `a${i + 1}`));
    const where = action.nest_name ? ` in ${action.nest_name}` : "";
    return `Proposed: ${action.title}${where}. Nothing has changed yet: it runs only when the person presses Confirm on the card. Say what you proposed; never say it is done.`;
  }

  /** Store the batch and return its card, or null when nothing was proposed. */
  async commit(now = Date.now()): Promise<ConfirmCard | null> {
    if (this.items.length === 0) return null;
    const db = getDb();
    await db.run("DELETE FROM hootie_batches WHERE expires_at <= ?", [now]);
    // The oldest beyond the per-person cap go, so one person can't pile them up.
    const mine = (await db.all("SELECT id FROM hootie_batches WHERE user_id = ? ORDER BY expires_at DESC", [this.userId])) as Array<{ id: string }>;
    for (const { id } of mine.slice(MAX_BATCHES_PER_USER - 1)) await db.run("DELETE FROM hootie_batches WHERE id = ?", [id]);
    const batch = randomUUID();
    const strong = this.items.some((p) => asksTwice(p.action));
    const expires = now + BATCH_TTL_MS;
    const items: Pending[] = this.items.map(({ seat: _seat, ...p }) => p);
    await db.run("INSERT INTO hootie_batches (id, user_id, expires_at, items_json) VALUES (?, ?, ?, ?)", [batch, this.userId, expires, JSON.stringify(items)]);
    const n = this.items.length;
    return { kind: "confirm", batch, actions: this.items.map((p) => p.action), strong, expires_at: new Date(expires).toISOString(), confirm_label: n === 1 ? "Confirm" : `Confirm ${n} changes`, cancel_label: "Cancel" };
  }
}

export type ConfirmOutcome =
  | { status: "expired" }
  | { status: "needs_strong" }
  | { status: "cancelled" }
  | { status: "not_saved"; reason: string }
  | { status: "done"; results: ConfirmResult[] };

/**
 * Run the approved actions of one batch, once. The batch is gone after this
 * call whatever the outcome (Confirm and Cancel are both final), except when
 * a removal was confirmed without the second step: nothing runs and the
 * batch stays for the real answer.
 */
export async function confirmBatch(params: {
  who: Who;
  batch: string;
  /** Approved action ids, each with any edited text fields. Empty: cancel. */
  approve: Array<{ id: string; edits?: Record<string, unknown> }>;
  strong: boolean;
  /** Asked per action just before it runs: is its nest still one this
   *  person may use? No: it doesn't run. */
  stillInScope: (nestId: string | null) => Promise<boolean>;
  now?: number;
}): Promise<ConfirmOutcome> {
  const db = getDb();
  const row = (await db.get("SELECT user_id, expires_at, items_json FROM hootie_batches WHERE id = ?", [params.batch])) as
    | { user_id: string; expires_at: number; items_json: string }
    | undefined;
  // Someone else's batch reads exactly like a lost one.
  if (!row || row.user_id !== params.who.userId || Number(row.expires_at) <= (params.now ?? Date.now())) return { status: "expired" };
  const items = new Map((JSON.parse(row.items_json) as Pending[]).map((p) => [p.action.id, p]));
  // Each action once, however often the request names it; the first entry wins.
  const seen = new Set<string>();
  const once = params.approve.filter((a) => !seen.has(a.id) && !!seen.add(a.id));
  const chosen = once
    .map((a) => ({ a, p: items.get(a.id) }))
    .filter((x): x is { a: (typeof params.approve)[number]; p: Pending } => !!x.p)
    .map(({ a, p }) => {
      const args = { ...p.args };
      const editable = new Set(p.action.fields.filter((f) => f.editable).map((f) => f.key));
      for (const [k, v] of Object.entries(a.edits ?? {})) {
        if (editable.has(k) && typeof v === "string") args[k] = v;
      }
      return { p, args };
    });
  // Asked twice by what runs, edits included: a draft edited to "archived" is a removal.
  const twice = ({ p, args }: (typeof chosen)[number]) => asksTwice(p.action) || asksTwice({ effect: effectOf(p.action.tool, args) });
  if (chosen.some(twice) && !params.strong) return { status: "needs_strong" };
  // All or nothing: every check before any action runs; a failed one leaves the batch open.
  const touchedNone = new Set<string>();
  for (const { p, args } of chosen) {
    const check = prechecks.get(p.run);
    const why = check ? await check(args, { who: params.who, tool: p.action.tool, nestId: p.action.nest_id, ref: p.ref, batch: params.batch, touched: touchedNone }).catch((err: Error) => err.message) : null;
    if (why) return { status: "not_saved", reason: why };
  }
  // Final: only the request that deletes the row runs it.
  const gone = await db.run("DELETE FROM hootie_batches WHERE id = ?", [params.batch]);
  if (!gone.changes) return { status: "expired" };
  if (chosen.length === 0) return { status: "cancelled" };
  const results: ConfirmResult[] = [];
  const touched = new Set<string>();
  for (const { p, args } of chosen) {
    if (!(await params.stillInScope(p.action.nest_id))) {
      results.push({ id: p.action.id, ok: false, text: GONE });
      continue;
    }
    const execute = executors.get(p.run);
    try {
      if (!execute) throw new Error(`no executor ${p.run}`);
      const out = await execute(args, { who: params.who, tool: p.action.tool, nestId: p.action.nest_id, ref: p.ref, batch: params.batch, touched });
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

/** The batches among `ids` still open (not confirmed, cancelled or
 *  expired): batch id → the person it is bound to. */
export async function openBatches(ids: string[], now = Date.now()): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 500);
  if (unique.length === 0) return new Map();
  const rows = (await getDb().all(`SELECT id, user_id FROM hootie_batches WHERE expires_at > ? AND id IN (${unique.map(() => "?").join(", ")})`, [now, ...unique])) as Array<{ id: string; user_id: string }>;
  return new Map(rows.map((r) => [r.id, r.user_id]));
}

/** Tests: forget every stored batch. */
export async function resetProposalsForTests(): Promise<void> {
  await getDb().run("DELETE FROM hootie_batches");
}
