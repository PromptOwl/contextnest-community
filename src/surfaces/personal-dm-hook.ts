/**
 * Personal DMs (PO-2195): the inbox tells Surfaces about each row it writes.
 * Like review-dm-hook.ts: surface-neutral, small enough to import statically,
 * and in the background, so it never slows down or fails what raised it.
 */
import type { NotificationKind } from "../notify/inbox.js";
import { dmSwitchFor } from "./core/personal-model.js";
import { surfacesEnabled } from "./flags.js";
import { track } from "./services/work.js";

export interface InboxEvent {
  /** The inbox row's id: one row is one DM per linked account. */
  id: string;
  kind: NotificationKind;
  nestId: string | null;
  nodeId: string | null;
  userEmail: string;
  /** The row's own line. */
  text: string;
}

/** Fire and forget. Never throws. */
export function surfacesInboxEvent(evt: InboxEvent): void {
  try {
    if (!dmSwitchFor(evt.kind, evt.nodeId) || !surfacesEnabled()) return;
    track(
      import("./services/personal-dm-service.js").then((m) => m.sendPersonalDm(evt)),
      `personal dm ${evt.kind}`,
    );
  } catch (err) {
    console.error(`[surfaces] personal dm ${evt.kind} not started: ${err instanceof Error ? err.name : "error"}`);
  }
}
