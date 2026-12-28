/**
 * What is written in the chat and not sent (PO-1540), kept in this browser
 * until it is sent, emptied, or the person signs out. A draft belongs to one
 * person, nest, conversation and thread, and never goes to the server. An
 * expired session keeps it, so it is there after signing in again; the next
 * person to sign in on this browser removes it (`keepOnlyChatDraftsOf`).
 */
import { useSyncExternalStore } from "react";

export interface ChatDraftPlace {
  /** The login of the person who writes. */
  me: string;
  nestId: string;
  /** A channel's name, or a conversation's key. */
  container: string;
  /** The post that is answered; none for the conversation's own box. */
  thread?: string | null;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "contextnest:chat-draft:";
const keyOf = (p: ChatDraftPlace) => PREFIX + JSON.stringify([p.me.toLowerCase(), p.nestId, p.container, p.thread ?? null]);

export function readChatDraft(place: ChatDraftPlace, store?: Store): string {
  try {
    return (store ?? localStorage).getItem(keyOf(place)) ?? "";
  } catch {
    return "";
  }
}

/** False when the browser would not keep it. Blank text removes the draft. */
export function writeChatDraft(place: ChatDraftPlace, text: string, store?: Store): boolean {
  try {
    const s = store ?? localStorage;
    if (text.trim()) s.setItem(keyOf(place), text);
    else s.removeItem(keyOf(place));
    return true;
  } catch {
    return false;
  }
}

function clearDrafts(store: Store | undefined, keep: string | null): void {
  try {
    const s = store ?? localStorage;
    const all = Array.from({ length: s.length }, (_, i) => s.key(i));
    for (const k of all) if (k?.startsWith(PREFIX) && !(keep && k.startsWith(keep))) s.removeItem(k);
  } catch {
    // No storage: nothing was kept there.
  }
}

/** Every person's: what signing out calls. */
export function clearChatDrafts(store?: Store): void {
  clearDrafts(store, null);
}

/** Somebody signed in: what anybody else left in this browser goes. */
export function keepOnlyChatDraftsOf(me: string, store?: Store): void {
  clearDrafts(store, `${PREFIX}${JSON.stringify([me.toLowerCase()]).slice(0, -1)},`);
}

// ── On the page ──────────────────────────────────────────────────────────
// The storage is the one copy, so the page, the slide-over and another tab
// show the same draft. What it would not take is held here.
const unkept = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener("storage", l);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", l);
  };
};

export function currentChatDraft(place: ChatDraftPlace): string {
  return unkept.get(keyOf(place)) ?? readChatDraft(place);
}

export function setChatDraft(place: ChatDraftPlace, text: string): void {
  if (writeChatDraft(place, text) && readChatDraft(place) === text) unkept.delete(keyOf(place));
  else unkept.set(keyOf(place), text);
  listeners.forEach((l) => l());
}

export function useChatDraft(place: ChatDraftPlace): [string, (text: string) => void] {
  const text = useSyncExternalStore(subscribe, () => currentChatDraft(place), () => "");
  return [text, (next) => setChatDraft(place, next)];
}
