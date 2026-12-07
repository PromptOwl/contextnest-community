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
  items: Array<{
    type: string;
    nest_id: string;
    nest_name: string;
    node_id: string;
    title: string;
    requested_by: string;
    requested_by_name?: string | null;
    requested_at: string;
    request_id?: string | null;
  }>;
  external: Array<{
    type: "external";
    nest_id: string;
    nest_name: string;
    node_id: string;
    title: string;
    suggestion_id: string;
    source: string;
    detected_by: string;
    detected_at: string;
  }>;
}

export type HootieCard = PlateCard;
