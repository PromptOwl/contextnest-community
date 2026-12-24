/**
 * Planning in a document (PO-1854), the editor's half:
 *  - LinkedTaskItem: a checklist line that is only a link to a task shows the
 *    task's done state, and ticking it marks the task done (or open) — not
 *    the line. Any other line ticks as before; the page is told, so it can
 *    save that tick.
 *  - ConvertLock: while "Make N tasks" is on its way to the server, the
 *    document can't change except by the server's answer.
 *  - selectionOffer: what the selection can become (checklist lines → tasks,
 *    a section from its heading → a document).
 */
import { Extension } from "@tiptap/core";
import { LINK_ONLY } from "../../../../../src/shared/linked-lines";
import TaskItem from "@tiptap/extension-task-item";
import type { EditorState } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/** The page's view of the tasks its lines link. */
export interface LinkedTasks {
  /** The task a link target names, and whether it is done; null for anything else. */
  state: (target: string) => { id: string; done: boolean } | null;
  /** May this person tick the linked tasks? */
  canTick: () => boolean;
  tick: (id: string, done: boolean) => void;
  /** A line that isn't a task link was ticked (the document changed). */
  onPlainTick?: () => void;
  /** Redraw every linked checkbox (the tasks' states changed). */
  subscribe: (redraw: () => void) => () => void;
}


/** A checklist item whose text is only a `[[link]]`: its target. */
export function linkOnlyTarget(item: ProseMirrorNode): string | null {
  const first = item.firstChild;
  const m = first ? LINK_ONLY.exec(first.textContent) : null;
  return m ? m[1].trim() : null;
}

export const LinkedTaskItem = TaskItem.extend<{ linkedTasks?: LinkedTasks } & Record<string, any>>({
  addOptions() {
    return { ...(this.parent?.() as any), linkedTasks: undefined };
  },
  addNodeView() {
    const base = this.parent?.();
    const linked: LinkedTasks | undefined = this.options.linkedTasks;
    if (!base) return null as any;
    return (props: any) => {
      const view: any = base(props);
      if (!linked) return view;
      const li = view.dom as HTMLElement;
      const box = li.querySelector("input[type=checkbox]") as HTMLInputElement | null;
      let node: ProseMirrorNode = props.node;
      const paint = () => {
        if (!box) return;
        const target = linkOnlyTarget(node);
        const task = target ? linked.state(target) : null;
        if (task) {
          box.dataset.linkedTask = task.id;
          box.checked = task.done;
          box.disabled = !linked.canTick();
        } else {
          delete box.dataset.linkedTask;
          box.checked = !!node.attrs.checked;
          box.disabled = false;
        }
      };
      // Before TipTap's own listener on the box: a linked line ticks its task.
      const onChange = (e: Event) => {
        if (e.target !== box || !box) return;
        const id = box.dataset.linkedTask;
        if (!id) {
          linked.onPlainTick?.();
          return;
        }
        e.stopPropagation();
        linked.tick(id, box.checked);
      };
      li.addEventListener("change", onChange, true);
      const off = linked.subscribe(paint);
      paint();
      return {
        ...view,
        update: (next: ProseMirrorNode, ...rest: unknown[]) => {
          const ok = view.update ? view.update(next, ...rest) : false;
          if (ok) {
            node = next;
            paint();
          }
          return ok;
        },
        destroy: () => {
          li.removeEventListener("change", onChange, true);
          off();
          view.destroy?.();
        },
      };
    };
  },
});

/** The meta a server-made change carries to pass the lock. */
export const CONVERT_APPLY = "planInDocApply";

export const ConvertLock = Extension.create<{ isLocked: () => boolean }>({
  name: "convertLock",
  addOptions() {
    return { isLocked: () => false };
  },
  addProseMirrorPlugins() {
    const { isLocked } = this.options;
    return [
      new Plugin({
        key: new PluginKey("convertLock"),
        filterTransaction: (tr) => !tr.docChanged || !isLocked() || tr.getMeta(CONVERT_APPLY) === true,
      }),
    ];
  },
});

/**
 * Ctrl+End / Ctrl+Home stay in this editor. The browser's own move goes to
 * the end of the outermost editable area, which for an editor open in place
 * inside a page is the page, not the embed.
 */
export const StayInEditor = Extension.create({
  name: "stayInEditor",
  addKeyboardShortcuts() {
    return {
      "Mod-End": () => this.editor.commands.focus("end"),
      "Mod-Home": () => this.editor.commands.focus("start"),
    };
  },
});

export interface SelectionOffer {
  /** The checklist lines that can become tasks, as `- [ ] text`. */
  lines: string[];
  /** The heading the selection starts at, when it can become a document. */
  heading: string | null;
  /** Which occurrence of its text each line (or the heading) is, from 1: the
   *  same words can stand twice in a document. */
  nth: number[];
}

/** What the current selection can become. */
export function selectionOffer(state: EditorState): SelectionOffer {
  const { from, to, empty, $from } = state.selection;
  if (empty) return { lines: [], heading: null, nth: [] };
  const lines: string[] = [];
  const nth: number[] = [];
  const seen = new Map<string, number>();
  const heading = $from.parent.type.name === "heading" && $from.parent.textContent.trim() ? $from.parent.textContent.trim() : null;
  let headingNth = 0;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "heading" && pos < $from.pos && node.textContent.trim() === heading) headingNth++;
    if (node.type.name !== "taskItem") return true;
    const text = (node.firstChild?.textContent ?? "").trim();
    if (!text || LINK_ONLY.test(text)) return true;
    const n = (seen.get(text) ?? 0) + 1;
    seen.set(text, n);
    if (pos < to && pos + node.nodeSize > from) {
      lines.push(`- [${node.attrs.checked ? "x" : " "}] ${text}`);
      nth.push(n);
    }
    return true;
  });
  return { lines, heading, nth: lines.length ? nth : heading ? [headingNth] : [] };
}
