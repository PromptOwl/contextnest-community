/**
 * "Make N tasks" / "Make document" on the document page (PO-1854): send the
 * selection to the server's one convert operation, show what the document now
 * holds, and offer Undo — in the toast, or Ctrl+Z as the very next step.
 * Undo removes what nobody changed since and says who changed the rest.
 */
import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import * as api from "../lib/api";
import { keys } from "../lib/queries";
import { clearWikiExistsCache } from "./MarkdownEditor/extensions/WikiLink";
import type { ConvertRequest } from "./MarkdownEditor/MarkdownEditor";

interface Options {
  nestId: string;
  nodeId: string;
  /** Save unsaved edits first, so the server converts what the page shows. False: it couldn't. */
  save: () => Promise<boolean>;
  /** Show the document as the server now holds it. */
  apply: (content: string, version: number) => void;
  /** Hold the page's text still while Undo is on its way. */
  lock: (locked: boolean) => void;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "Kept 1 task that Dana Cole changed". */
export function keptText(kept: Array<{ by: string }>): string {
  const names = [...new Set(kept.map((k) => k.by).filter(Boolean))];
  return `Kept ${plural(kept.length, "task")} that ${names.join(" and ") || "someone"} changed`;
}

export function useConvertSelection(opts: Options) {
  const qc = useQueryClient();
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const disarm = useRef<(() => void) | null>(null);
  useEffect(() => () => disarm.current?.(), []);

  /** The nest's list as the server now has it, and the links' existence checks
   *  forgotten, before the new body is shown: a made link draws as a link with
   *  its +, a removed one as broken (the WikiLink plugin re-checks and redraws). */
  const refresh = useCallback(async () => {
    const { nestId, nodeId } = optsRef.current;
    clearWikiExistsCache(nestId);
    void qc.invalidateQueries({ queryKey: keys.node(nestId, nodeId) });
    await qc.invalidateQueries({ queryKey: keys.nodes(nestId) }).catch(() => {});
  }, [qc]);

  const undo = useCallback(
    async (made: api.ConvertMade[], shown?: Promise<void>) => {
      disarm.current?.();
      // Pressed before the page showed the conversion: let it land (and render) first.
      await shown;
      await new Promise((r) => setTimeout(r));
      const { nestId, nodeId, save, apply, lock } = optsRef.current;
      lock(true);
      try {
        // What was typed since goes to the server first: Undo shows its copy.
        if (!(await save())) throw new Error("Couldn't undo: this page has changes that can't be saved yet.");
        const r = await api.undoConvert(nestId, nodeId, made);
        await refresh();
        apply(r.content, r.version);
        if (r.kept.length) toast(keptText(r.kept));
      } catch (err: any) {
        toast.error(err?.message || "Couldn't undo");
      } finally {
        lock(false);
      }
    },
    [refresh],
  );

  /** Ctrl+Z, as the next key pressed, undoes the conversion instead of an edit. */
  const arm = useCallback(
    (made: api.ConvertMade[], shown: Promise<void>) => {
      disarm.current?.();
      const onKey = (e: KeyboardEvent) => {
        if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return;
        disarm.current?.();
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
          e.preventDefault();
          e.stopPropagation();
          void undo(made, shown);
        }
      };
      window.addEventListener("keydown", onKey, true);
      disarm.current = () => {
        window.removeEventListener("keydown", onKey, true);
        disarm.current = null;
      };
    },
    [undo],
  );

  const convert = useCallback(
    async (req: ConvertRequest): Promise<void> => {
      const { nestId, nodeId, save, apply } = optsRef.current;
      try {
        if (!(await save())) throw new Error("not saved");
        const r = await api.convertNode(nestId, nodeId, req);
        const shown = refresh().then(() => apply(r.content, r.version));
        // Armed before the lists reload: a quick Ctrl+Z must not be lost.
        arm(r.made, shown);
        await shown;
        toast.success(req.to === "document" ? "Made 1 document" : `Made ${plural(r.made.length, "task")}`, {
          // On a review-on nest the page's new lines are the person's draft.
          ...(r.status === "draft" || r.status === "pending_review"
            ? { description: "The change to this page is saved as your draft. Submit it for review when it is ready." }
            : {}),
          action: { label: "Undo", onClick: () => void undo(r.made) },
        });
      } catch (err: any) {
        // A refusal says why (a line gone, no right to edit); a failure says what didn't happen.
        const refused = err?.status >= 400 && err?.status < 500 && err?.message;
        toast.error(refused || (req.to === "document" ? "No document was made" : "No tasks were made"), {
          action: { label: "Try again", onClick: () => void convert(req) },
        });
      }
    },
    [arm, refresh, undo],
  );

  return convert;
}
