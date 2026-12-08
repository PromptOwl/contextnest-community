/**
 * Register an outside agent (PO-1557): who is offered it, and what the chat
 * @-picker shows when nothing matches. The server rule is owner or admin of
 * the nest, on the workflow plane (POST /nests/:id/agents); the screens only
 * offer what that route would accept.
 */
import { nestOwned, nestRole } from "./dashboard-scope";

export interface RegistrableRow {
  id: string;
  name: string;
  is_owner?: boolean;
  permission?: string | null;
  roles?: string[] | null;
  archived_at?: string | null;
}

/** The nests this person may register an agent in, by name. */
export function registrableNests(rows: readonly RegistrableRow[], workflowPlane: boolean): Array<{ id: string; name: string }> {
  if (!workflowPlane) return [];
  return rows
    // Permission first: the server checks the resolved permission, not the role list.
    .filter((n) => !n.archived_at && (nestOwned(n) || n.permission === "admin" || nestRole(n) === "admin"))
    .map((n) => ({ id: n.id, name: n.name }));
}

export type PickerState = "list" | "register" | "none";

/** The @-picker: matches when there are any; when there are none and a name
 *  was typed, the way to register one for whoever may; else nothing. */
export function pickerState(query: string | null, results: number, canRegister: boolean): PickerState {
  if (query === null) return "none";
  if (results > 0) return "list";
  return canRegister && query.trim() ? "register" : "none";
}

/** The line shown after Register (EX-1), or when the name is taken (EX-4). */
export function registeredLine(done: { node_id: string; created: boolean; owner?: string | null }, nestName: string): string {
  const next = `Next, create a key for ${nestName} with write access and use it in the agent's setup.`;
  if (done.created) return `Registered as ${done.node_id}. ${next}`;
  const by = done.owner ? ` by ${done.owner}` : "";
  return `That name is already registered as ${done.node_id}${by}. No second agent was made. ${next}`;
}
