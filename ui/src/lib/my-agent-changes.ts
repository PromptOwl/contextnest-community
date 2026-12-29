/** "My agents" in My Work (PO-1699): who made each change, and the value the
 *  server's ?agent= filter takes for it. */
const AGENT_DOMAIN = "@agent.contextnest.invalid";

export interface AgentOfChange {
  /** What the row shows: the agent's name. */
  label: string;
  /** What GET /me/agent-changes?agent= takes: a client.agent name, or a hired agent's address. */
  param: string;
}

export function agentOfChange(item: { author: string | null; client?: { agent?: unknown } | null }): AgentOfChange | null {
  const author = item.author?.toLowerCase() ?? "";
  if (author.endsWith(AGENT_DOMAIN)) {
    // <handle>.<nest id>@agent.contextnest.invalid: the handle is before the last dot.
    const local = author.slice(0, -AGENT_DOMAIN.length);
    return { label: local.slice(0, local.lastIndexOf(".")) || local, param: author };
  }
  const name = item.client?.agent;
  return typeof name === "string" && name ? { label: name, param: name } : null;
}

/** The agents in a page of changes, each once, in first-seen order. */
export function agentChoices(items: Array<{ author: string | null; client?: { agent?: unknown } | null }>): AgentOfChange[] {
  const seen = new Map<string, AgentOfChange>();
  for (const i of items) {
    const a = agentOfChange(i);
    if (a && !seen.has(a.param)) seen.set(a.param, a);
  }
  return [...seen.values()];
}
