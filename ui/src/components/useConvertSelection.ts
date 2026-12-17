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
import type { ConvertRequest } from "./MarkdownEditor/MarkdownEditor";

interface Options {
  nestId: string;
  nodeId: string;
  /** Save unsaved edits first, so the server converts what the page shows. False: it couldn't. */
  save: () => Promise<boolean>;
  /** Show the document as the server now holds it. */
  apply: (content: string, version: number) => void;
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

  const refresh = useCallback(() => {
    const { nestId, nodeId } = optsRef.current;
    void qc.invalidateQueries({ queryKey: keys.nodes(nestId) });
    void qc.invalidateQueries({ queryKey: keys.node(nestId, nodeId) });
  }, [qc]);

  const undo = useCallback(
    async (made: api.ConvertMade[]) => {
      disarm.current?.();
      const { nestId, nodeId, apply } = optsRef.current;
      try {
        const r = await api.undoConvert(nestId, nodeId, made);
        apply(r.content, r.version);
        refresh();
        if (r.kept.length) toast(keptText(r.kept));
      } catch (err: any) {
        toast.error(err?.message || "Couldn't undo");
      }
    },
    [refresh],
  );

  /** Ctrl+Z, as the next key pressed, undoes the conversion instead of an edit. */
  const arm = useCallback(
    (made: api.ConvertMade[]) => {
      disarm.current?.();
      const onKey = (e: KeyboardEvent) => {
        if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return;
        disarm.current?.();
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
          e.preventDefault();
          e.stopPropagation();
          void undo(made);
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
        apply(r.content, r.version);
        refresh();
        toast.success(req.to === "document" ? "Made 1 document" : `Made ${plural(r.made.length, "task")}`, {
          action: { label: "Undo", onClick: () => void undo(r.made) },
        });
        arm(r.made);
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
