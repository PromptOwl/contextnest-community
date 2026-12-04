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
    .filter((n) => !n.archived_at && (nestOwned(n) || nestRole(n) === "admin"))
    .map((n) => ({ id: n.id, name: n.name }));
}

export type PickerState = "list" | "register" | "none";

/** The @-picker: matches when there are any; when there are none, the way to
 *  register one for whoever may, and nothing (as before) for everyone else. */
export function pickerState(triggered: boolean, results: number, canRegister: boolean): PickerState {
  if (!triggered) return "none";
  if (results > 0) return "list";
  return canRegister ? "register" : "none";
}
