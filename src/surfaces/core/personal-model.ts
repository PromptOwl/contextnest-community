/**
 * Personal DMs (PO-2195): which inbox rows become a DM, and the person's
 * switches for them. Pure and surface-neutral. A surface's renderer adds layout
 * and escaping (Slack: adapters/slack/personal-blocks.ts).
 */
import type { PersonalMessage } from "../contract.js";

/** The person's DM switches, one column each on their identity link. */
export const DM_SWITCHES = ["approvals_dm", "dm_all_reviews", "dm_assigned", "dm_comments", "dm_mentions"] as const;
export type DmSwitch = (typeof DM_SWITCHES)[number];

/** An inbox kind (notify/inbox.ts) listed here is also sent as a DM, under this switch. */
const SWITCH_OF: Partial<Record<string, DmSwitch>> = {
  assigned: "dm_assigned",
  comment: "dm_comments",
  comment_reply: "dm_comments",
  mention: "dm_mentions",
};

const CHAT_NODE = /^nodes\/(channels|conversations)\//;

/** The switch an inbox row answers to, or null when it is never a personal DM. */
export function dmSwitchFor(kind: string, nodeId: string | null | undefined): DmSwitch | null {
  const s = SWITCH_OF[kind] ?? null;
  // A post in a nest channel is chat: only a mention in it is worth a DM.
  if (s === "dm_comments" && nodeId && CHAT_NODE.test(nodeId)) return null;
  return s;
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function personalText(msg: PersonalMessage): string {
  if (msg.kind === "item") return clip(msg.model.text, 300);
  return `${msg.count} more notification${msg.count === 1 ? "" : "s"} came in at once. They're waiting in My Work.`;
}
