/**
 * Cards: structured things a Hootie tool hands the panel next to its text
 * answer (types only, import-free — the panel imports this module as-is,
 * like citations.ts).
 *
 * A tool returns a card in its ToolOutput; the agent loop passes it on as a
 * `card` event without looking inside, the route streams it, and one panel
 * component (HootieCard.tsx) draws every kind. Everything in a card came out
 * of a server read made AS THE CALLER this turn, so a card never names
 * anything the person can't read.
 */

/**
 * "What's on my plate" (EX-32): the Home rail's own sections of My Work, as
 * `buildMyWork` returned them for this person — the same rows the rail
 * shows, which the panel lays out with the rail's own functions
 * (ui/src/lib/home-rail.ts), so the card and the rail cannot disagree.
 */
export interface PlateCard {
  kind: "plate";
  assigned: Array<{
    nest_id: string;
    nest_name: string;
    node_id: string;
    title: string;
    type: string;
    due: string | null;
    priority: string | null;
    assigned_at: string | null;
    done?: true;
  }>;
  /** What waits on the person's decision: the Home rail's `decisions` rows
   *  (decision-service.ts), the one list Home and every Stream count. */
  decisions: Array<{
    id: string;
    kind: "review" | "external_edit" | "deletion" | "access";
    nest_id: string;
    nest_name: string;
    document_id: string;
    title: string;
    at: string;
    by: string | null;
    by_name: string | null;
  }>;
}

/**
 * A change Hootie proposed and nothing has run yet (PO-1644). Every write
 * Hootie can make — any MCP write, a message — becomes one of these; the
 * person presses Confirm (or edits, or cancels) and only then does the same
 * MCP op run, as them. Proposed together, confirmed together: one card per
 * turn. Built from the tool's own arguments (`fields`) and, for a change to
 * a document's text, the text before and after (`diff`).
 */
export interface ConfirmAction {
  id: string;
  /** The MCP tool that runs on Confirm. */
  tool: string;
  /** What it does, as a verb phrase (present.ts: "Reassign task"). */
  title: string;
  nest_id: string | null;
  nest_name: string | null;
  /** add: only adds; change: can overwrite (history kept); remove: takes
   *  something away; access: changes who can see something. Remove and
   *  access ask twice. */
  effect: "add" | "change" | "remove" | "access";
  fields: Array<{ key: string; label: string; value: string; editable: boolean; long?: boolean }>;
  /** An access change: the line that says who it changes ("This changes
   *  who can see Fernhill: …"), shown on the card and at the second step. */
  caution?: string;
  /** A removal that can be undone: how, said at the second step in place of
   *  the warning that it can't be. */
  undo?: string;
  /** Who a message reaches, as the server resolved them. */
  recipients?: string[];
  diff?: { before: string; after: string };
  /** A page's HTML as it would open (the app tools, PO-1653): drawn in the
   *  same opaque-origin sandbox an artifact draft previews in, with the
   *  table's rows in its nest-data and no write token. */
  preview?: { html: string };
  /** A Forget rule draft: "Show 3 sample verdicts" asks the nest's preview
   *  (POST /nests/:id/memory/preview) for this config. Nothing is written (EX-2b.10). */
  samples?: { config: unknown };
}

export interface ConfirmCard {
  kind: "confirm";
  batch: string;
  actions: ConfirmAction[];
  /** Something here removes or changes access: Confirm asks twice. */
  strong: boolean;
  expires_at: string;
  /** The footer: "Confirm 2 changes" and "Cancel". */
  confirm_label?: string;
  cancel_label?: string;
}

/** What POST /hootie/confirm answers, per action. */
export interface ConfirmResult {
  id: string;
  ok: boolean;
  text: string;
  /** What to show now that it ran (an app just built, inline). */
  card?: ViewCard;
}

/**
 * A nest's view shown inline (PO-1647): the panel frames the server's hosted
 * view page — the renderer a view node already opens with — on the person's
 * own session.
 */
export interface ViewCard {
  kind: "view";
  nest_id: string;
  nest_name: string;
  node_id: string;
  title: string;
  /** Only the view's app. */
  app: boolean;
}

/**
 * "What shaped this answer" (PO-1657): the governed layer under one answer,
 * built from the turn record (turn.ts: layers, calls) and what the answer
 * cited. Everything in it came from a read made as the asker this turn —
 * never a name, title or count of anything they can't read.
 */
export interface ShapedCard {
  kind: "shaped";
  /** The instruction layers that framed the answer, org → nest → person. */
  layers: Array<{
    layer: "organization" | "nest" | "person";
    title: string;
    /** null: a draft under Try it. */
    version: number | null;
    nest_id: string;
    node_id: string;
    /** Where the layer opens: Settings or Account for the organization's
     *  and the person's own, the document itself for a nest's. */
    opens: "settings" | "account" | "node";
  }>;
  /** Skills Hootie read and followed. */
  skills: Array<{ nest_id: string; nest_name: string | null; node_id: string; title: string; version: number | null }>;
  /** The documents the answer cites, with the version read. */
  sources: Array<{
    nest_id: string;
    nest_name: string | null;
    node_id: string;
    title: string;
    version: number | null;
    status: "published" | "draft";
    /** Who approved the published version, by name. */
    approved_by: string | null;
  }>;
  /** What Hootie did, in plain words (present.ts presentToolUse). */
  tools: string[];
  /** The permission line, fixed copy. */
  note: string;
}

export type HootieCard = PlateCard | ConfirmCard | ViewCard | ShapedCard;
