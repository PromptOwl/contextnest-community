/**
 * Register an outside agent (PO-1557): who is offered it, and what the chat
 * @-picker shows when nothing matches. Chat adds an agent by hiring it
 * (POST /nests/:id/hire, writers); Control room registers a ledger agent
 * (POST /nests/:id/agents, owner or admin). Screens offer only what the route accepts.
 */
import { claudeCodeCommand, KEY_PLACEHOLDER, mcpHttpConfig } from "./connect";
import { parseServerDate } from "./dates";
import { nestOwned, nestRole } from "./dashboard-scope";

export interface RegistrableRow {
  id: string;
  name: string;
  is_owner?: boolean;
  permission?: string | null;
  roles?: string[] | null;
  archived_at?: string | null;
}

/** The nests this person may add an agent to: hiring a key agent is open to
 *  writers (hire service). Permission first, as the server checks it. */
export function addableNests(rows: readonly RegistrableRow[], agentStream: boolean): Array<{ id: string; name: string }> {
  if (!agentStream) return [];
  const writes = (n: RegistrableRow) =>
    nestOwned(n) || n.permission === "admin" || n.permission === "write" || ["admin", "editor"].includes(nestRole(n) ?? "");
  return rows.filter((n) => !n.archived_at && writes(n)).map((n) => ({ id: n.id, name: n.name }));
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

/** An agent's @handle from the name typed: the server's rule, 1-63 of a-z 0-9 . _ - */
export function agentHandle(name: string): string {
  return name.trim().replace(/^@/, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "").slice(0, 63);
}

export const NO_CONTACT_MS = 10 * 60_000;

export type ContactState = { kind: "waiting" } | { kind: "stuck" } | { kind: "connected"; at: Date };

/** First contact (EX-2, EX-10): connected once the key has been used, never
 *  before; after 10 minutes with no call, say what to check instead of spinning. */
export function contactState(lastUsedAt: string | null | undefined, hiredAt: string, now: number): ContactState {
  const at = parseServerDate(lastUsedAt);
  if (at) return { kind: "connected", at };
  const since = parseServerDate(hiredAt)?.getTime() ?? now;
  return now - since >= NO_CONTACT_MS ? { kind: "stuck" } : { kind: "waiting" };
}

export type AgentTool = "claude-code" | "other";

/** The setup for the agent's own tool (EX-1), with its key filled in. */
export function agentSetup(tool: AgentTool, handle: string, mcpUrl: string, key: string): string {
  const raw = tool === "claude-code" ? claudeCodeCommand(handle, mcpUrl) : mcpHttpConfig(handle, mcpUrl);
  return raw.replace(KEY_PLACEHOLDER, key);
}
