/** Chat across every nest (One chat 2): what is open, and the rows. Pure. */
import type { ChatUnread, ConversationView } from "./api";
import { keyOfConversationId } from "./chat-live";

export type ChatPlace =
  | { kind: "hootie" }
  | { kind: "updates" }
  | { kind: "mentions" }
  | { kind: "agents" }
  | { kind: "channel"; nestId: string; nestName: string; channel: string; thread: string | null; message?: string | null };

export interface ChatRow {
  key: string;
  nestId: string;
  nestName: string;
  /** A channel name, or a conversation's `~uuid` key. */
  channel: string;
  label: string;
  unread: number;
  kind: "channel" | "conversation";
  /** A private channel draws a lock, never "#" (PO-1639). Conversations: false. */
  private: boolean;
}

/** The rows of one scope ("all", or one nest), filtered by what was typed. */
export function chatRows(
  summary: ChatUnread | undefined,
  conversations: ReadonlyMap<string, readonly ConversationView[]>,
  scope: string,
  query: string,
): { direct: ChatRow[]; nests: Array<{ nestId: string; nestName: string; channels: ChatRow[] }>; elsewhere: number } {
  const q = query.trim().toLowerCase().replace(/^[#@]/, "");
  const match = (s: string) => !q || s.toLowerCase().includes(q);
  const direct: ChatRow[] = [];
  const nests: Array<{ nestId: string; nestName: string; channels: ChatRow[] }> = [];
  let elsewhere = 0;
  for (const n of summary?.nests ?? []) {
    if (scope !== "all" && n.nest_id !== scope) {
      elsewhere += n.unread;
      continue;
    }
    for (const c of conversations.get(n.nest_id) ?? []) {
      const key = keyOfConversationId(c.id);
      if (key && match(c.title)) direct.push({ key: `${n.nest_id}/${key}`, nestId: n.nest_id, nestName: n.nest_name, channel: key, label: c.title, unread: c.unread, kind: "conversation", private: false });
    }
    const channels = n.channels
      .filter((c) => match(c.name))
      .sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || a.name.localeCompare(b.name))
      .map((c): ChatRow => ({ key: `${n.nest_id}/${c.name}`, nestId: n.nest_id, nestName: n.nest_name, channel: c.name, label: c.name, unread: c.unread, kind: "channel", private: c.private === true }));
    // po-1588: across all nests, a nest with no channel is left out; picked on its own it shows the empty state.
    if (channels.length || (!q && scope !== "all")) nests.push({ nestId: n.nest_id, nestName: n.nest_name, channels });
  }
  direct.sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || a.label.localeCompare(b.label));
  return { direct, nests, elsewhere };
}


/** The Chat nest selector's nests whose name holds the query, any case (po-1590).
 *  The chosen nest stays listed: the selector shows its name from the list. */
export function nestsMatching<N extends { nest_id: string; nest_name: string }>(nests: N[], query: string, chosen?: string): N[] {
  const q = query.trim().toLowerCase();
  return q ? nests.filter((n) => n.nest_id === chosen || n.nest_name.toLowerCase().includes(q)) : nests;
}

// ─── A message to anyone, from any place (PO-2182) ───────────────────────

/** A person to message, with the nests we share. */
export interface Reachable {
  email: string;
  name: string | null;
  nests: Array<{ id: string; name: string }>;
}

/** The people of GET /hootie/people with only the nests that have a chat to
 *  message them in (the summary's). Nobody we share no such nest with. */
export function reachable(people: readonly Reachable[], summary: ChatUnread | undefined): Reachable[] {
  const chat = new Set((summary?.nests ?? []).map((n) => n.nest_id));
  return people.map((p) => ({ ...p, nests: p.nests.filter((n) => chat.has(n.id)) })).filter((p) => p.nests.length > 0);
}

/** "Marketing", or "Marketing and 9 more nests". */
export const sharedNests = (nests: ReadonlyArray<{ name: string }>): string =>
  nests.length < 2 ? (nests[0]?.name ?? "") : `${nests[0].name} and ${nests.length - 1} more nest${nests.length > 2 ? "s" : ""}`;

type Picked = { kind: "person"; email: string } | { kind: "agent"; handle: string };

/**
 * The nest a conversation with these members goes in: one that has them all.
 * The open nest when it does, else where that conversation already is, else
 * the first they share. null when no one nest has them all.
 * An agent is picked from the open nest, and is only there.
 */
export function nestForMessage(
  picked: readonly Picked[],
  people: readonly Reachable[],
  open: { id: string; name: string } | null,
  conversations: ReadonlyMap<string, readonly ConversationView[]>,
): { id: string; name: string } | null {
  if (picked.length === 0) return null;
  const of = (p: Picked) => (p.kind === "agent" ? (open ? [open] : []) : (people.find((x) => x.email.toLowerCase() === p.email.toLowerCase())?.nests ?? []));
  const [first, ...rest] = picked.map(of);
  const all = first.filter((n) => rest.every((nests) => nests.some((x) => x.id === n.id)));
  const here = all.find((n) => n.id === open?.id);
  if (here) return here;
  const has = (c: ConversationView) =>
    c.members.length === picked.length + 1 &&
    picked.every((p) => c.members.some((m) => (p.kind === "agent" ? m.kind === "agent" && m.handle === p.handle : m.kind === "person" && m.email.toLowerCase() === p.email.toLowerCase())));
  return all.find((n) => (conversations.get(n.id) ?? []).some(has)) ?? all[0] ?? null;
}

/** The summary with a conversation just started: the shared read behind it can
 *  be some seconds old, and the list would not show the row until the next. */
export function withConversation(summary: ChatUnread | undefined, nestId: string, id: string): ChatUnread | undefined {
  if (!summary) return summary;
  return {
    ...summary,
    nests: summary.nests.map((n) => (n.nest_id === nestId && !n.conversations.some((c) => c.id === id) ? { ...n, conversations: [...n.conversations, { id, unread: 0 }] } : n)),
  };
}
