/**
 * "Something Hootie proposed was just confirmed": one signal, heard by
 * whatever shows what may have changed. The Confirm cards (HootieCard,
 * ChannelConfirm) send it when at least one change went through; the app
 * open beside Hootie (ViewNodePage) reloads its frame on it.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

/** Say a confirmed change went through. */
export function hootieChanged(): void {
  for (const l of [...listeners]) l();
}

/** Hear every confirmed change; the return stops listening. */
export function onHootieChanged(l: Listener): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
