/**
 * Autosave for a link open in place (PO-1855): one save at a time, always the
 * latest text, and text that didn't save is never dropped quietly.
 */
export interface EmbedSaver {
  /** The body as the server has it. */
  loaded: (text: string) => void;
  /** The text changed. False when that is only the editor re-writing what was loaded. */
  typed: (text: string) => boolean;
  /** Is there text the server doesn't have? */
  pending: () => boolean;
  /** Save now instead of after the delay (the embed is closing). */
  flush: () => Promise<void>;
}

export function embedSaver(opts: {
  save: (text: string) => Promise<void>;
  onSaved: () => void;
  /** `text` is what the server doesn't have. */
  onError: (err: any, text: string) => void;
  delay?: number;
}): EmbedSaver {
  let onServer = "";
  let unsaved: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;

  const flush = async () => {
    clearTimeout(timer);
    if (saving || unsaved === null) return; // a running save picks up newer text itself
    saving = true;
    try {
      while (unsaved !== null) {
        const sent: string = unsaved;
        await opts.save(sent);
        onServer = sent;
        if (unsaved === sent) unsaved = null;
      }
      opts.onSaved();
    } catch (err) {
      opts.onError(err, unsaved ?? "");
    } finally {
      saving = false;
    }
  };

  return {
    loaded: (text) => {
      onServer = text;
    },
    typed: (text) => {
      clearTimeout(timer);
      // Back to what the server has: nothing to save, unless a save is on its way there.
      if (!saving && text.trim() === onServer.trim()) {
        const had = unsaved !== null;
        unsaved = null;
        return had;
      }
      unsaved = text;
      timer = setTimeout(() => void flush(), opts.delay ?? 800);
      return true;
    },
    pending: () => unsaved !== null,
    flush,
  };
}
