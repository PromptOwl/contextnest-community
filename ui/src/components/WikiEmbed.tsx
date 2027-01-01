/**
 * Open a [[link]] in place (PO-1855): the + beside a link, the embed it opens
 * under the line, and a task line's live checkbox (PO-1854). One component
 * for the read view (DocumentViewer) and the editor (MarkdownEditor's
 * WikiLink widgets), so both behave the same.
 *
 * The embed reads GET …/nodes/:id/embed (src/nodes/wiki-embeds.ts, the same
 * answer as context_get include_links): the version this reader gets, the
 * task's fields, and whether they may edit it. Edits save to that node
 * (PATCH with its version; a newer version refuses, and the embed says the
 * node changed), never to the page around it.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import * as api from "../lib/api";
import { keys, reads } from "../lib/queries";
import { resolveWikiTarget } from "../lib/wiki-preview";
import { setTaskDone } from "../lib/task-done";
import { copyTextWithToast } from "../lib/clipboard";
import { embedSaver } from "../lib/embed-save";
import { currentStage, stageLabel, stageNamespace, stageStyle } from "../lib/task-details";
import { formatDue, localToday } from "../lib/board-tasks";
import { nodeTypeSpec } from "./nest/NodeTypeIcon";
import { DocumentViewer } from "./DocumentViewer";
import { MarkdownEditor } from "./MarkdownEditor/MarkdownEditor";
import { Button } from "@/components/ui/button";

/** Embeds open two levels deep; a link inside the second has no +. */
export const EMBED_MAX_DEPTH = 2;
/** What a reader sees for a task line linking a node they can't open. */
export { CANT_OPEN_ONE as CANT_OPEN } from "../../../src/shared/linked-lines";

export interface EmbedScope {
  nestId: string;
  /** 0 on the page itself, 1 inside an embed, … */
  depth: number;
  /** The page and every embed above this point: a link back to one has no +. */
  ancestors: string[];
  /** Open a link's own page (the page's wiki-link click). */
  openLink: (target: string) => void;
  /** May this reader tick the tasks the page links (write access here)? */
  canEditTasks: boolean;
  /** Writes anywhere in the nest, so reads all of it: a link that names nothing
   *  is broken for them. For anyone else it may be an item they can't open. */
  readsAll: boolean;
}

export const EmbedScopeContext = createContext<EmbedScope | null>(null);
export const useEmbedScope = () => useContext(EmbedScopeContext);

/** Does a link to `id` get a +? Below the depth cap, and not a loop back up. */
export function canEmbed(scope: EmbedScope | null, id: string | null | undefined): id is string {
  return !!scope && !!id && scope.depth < EMBED_MAX_DEPTH && !scope.ancestors.includes(id);
}

/** The nest's documents as the page already lists them (cached), and one resolved. */
export function useNestNodes(nestId: string | undefined) {
  const { data } = useQuery({ ...reads.nodes(nestId ?? ""), enabled: !!nestId });
  return (data?.nodes ?? null) as Array<{ id: string; title: string; type?: string; content?: string; completed_at?: string | null }> | null;
}

const TOGGLE_CLASS =
  "wiki-embed-toggle ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded border border-border align-middle text-muted-foreground hover:bg-accent hover:text-foreground";

/** The + / − beside a link (read view). The editor draws the same button as a widget (toggleElement). */
export function EmbedToggle({ id, open, onToggle }: { id: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-testid="wiki-embed-toggle"
      data-wiki-target={id}
      aria-expanded={open}
      aria-label={open ? "Close in place" : "Open in place"}
      title={open ? "Close" : "Open here"}
      className={TOGGLE_CLASS}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
    >
      {open ? <Minus className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
    </button>
  );
}

const svg = (d: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${d}</svg>`;

/** The same + / − as a plain element, for an editor widget. */
export function toggleElement(id: string, open: boolean, onToggle: () => void): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.contentEditable = "false";
  b.className = TOGGLE_CLASS;
  b.dataset.testid = "wiki-embed-toggle";
  b.setAttribute("data-testid", "wiki-embed-toggle");
  b.dataset.wikiTarget = id;
  b.setAttribute("aria-expanded", String(open));
  b.setAttribute("aria-label", open ? "Close in place" : "Open in place");
  b.title = open ? "Close" : "Open here";
  b.innerHTML = svg(open ? '<path d="M5 12h14"/>' : '<path d="M5 12h14"/><path d="M12 5v14"/>');
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onToggle();
  });
  return b;
}

/** Tick a linked task done (or open again) through the task itself. */
async function tickTask(qc: ReturnType<typeof useQueryClient>, nestId: string, id: string, done: boolean) {
  await setTaskDone(qc, nestId, id, done);
  await qc.invalidateQueries({ queryKey: keys.nodes(nestId) });
}

/** A checklist line's box, live when the line links a task: ticked when the task is done. */
export function LinkedTaskCheckbox({ target, fallback }: { target: string; fallback: boolean }) {
  const scope = useEmbedScope();
  const qc = useQueryClient();
  const nodes = useNestNodes(scope?.nestId);
  const node = nodes ? resolveWikiTarget(nodes as any, target) as any : null;
  const [pending, setPending] = useState<boolean | null>(null);
  const isTask = node?.type === "task";
  const checked = pending ?? (isTask ? !!node.completed_at : fallback);
  return (
    <input
      type="checkbox"
      checked={checked}
      disabled={!isTask || !scope?.canEditTasks || pending !== null}
      onChange={(e) => {
        const next = e.target.checked;
        setPending(next);
        tickTask(qc, scope!.nestId, node.id, next)
          .catch((err) => toast.error(err?.message || "Couldn't change the task"))
          .finally(() => setPending(null));
      }}
    />
  );
}

/** The linked task's done state for an editor checkbox (MarkdownEditor's TaskItem view). */
export function linkedTaskState(
  nodes: ReturnType<typeof useNestNodes>,
  target: string,
): { id: string; done: boolean } | null {
  const n = nodes ? (resolveWikiTarget(nodes as any, target) as any) : null;
  return n?.type === "task" ? { id: n.id, done: !!n.completed_at } : null;
}
export { tickTask };

const stopReact = (e: { stopPropagation: () => void }) => e.stopPropagation();

/** Types whose body isn't rich text (or can't be edited at all): the editor
 *  would rewrite it, so they are changed on their own page. */
const OWN_PAGE_ONLY = new Set(["table", "tool", "artifact", "view", "pdf"]);

type Phase = "loading" | "ready" | "error" | "deleted";

/** The status line under the body. */
function statusText(n: api.LinkedNode, saved: string | null): string {
  const kind = n.type === "task" ? "task" : "document";
  if (!n.can_edit) return `Read only · you can view this ${kind}`;
  if (OWN_PAGE_ONLY.has(n.type)) return "Read only here · press Open to edit it";
  if (n.newer_draft) return `Published · version ${n.published_version ?? n.version} · a newer draft is waiting, press Open to see it`;
  if (saved) return saved;
  if (n.draft === "own") return n.status === "pending_review" ? "Your draft · In review" : "Your draft";
  return `Published · version ${n.published_version ?? n.version}`;
}

/** One linked node, open in place under its line. */
export function WikiEmbed({ id, onClose }: { id: string; onClose: () => void }) {
  const scope = useEmbedScope()!;
  const qc = useQueryClient();
  const { data: settings } = useQuery(reads.settings(scope.nestId)) as { data: any };
  const [node, setNode] = useState<api.LinkedNode | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState("");
  const version = useRef(0);
  const loaded = useRef(false);
  const mounted = useRef(true);
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const kind = () => (nodeRef.current?.type === "task" ? "task" : "document");
  const [saver] = useState(() =>
    embedSaver({
      save: async (content) => {
        const r: any = await api.updateNode(scope.nestId, id, { content }, version.current);
        version.current = Number(r?.version ?? r?.node?.version ?? version.current + 1);
      },
      onSaved: () => {
        setSaved(`Saved to the ${kind()}`);
        void qc.invalidateQueries({ queryKey: keys.nodes(scope.nestId) });
      },
      onError: (err, unsaved) => {
        if (!mounted.current) {
          // Closed with text the server refused: hand it back.
          toast.error(`Your text in "${nodeRef.current?.title ?? "the item"}" wasn't saved: ${err?.message || "the server didn't answer"}`, {
            duration: Infinity,
            action: { label: "Copy text", onClick: () => void copyTextWithToast(unsaved) },
          });
          return;
        }
        setSaved(
          err?.status === 409
            ? `This ${kind()} changed since you opened it. Your text isn't saved: copy it, then reopen this to see the latest.`
            : err?.message || "Couldn't save",
        );
      },
    }),
  );

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const load = useCallback(async () => {
    try {
      const { embed } = await api.getEmbed(scope.nestId, id);
      if (saver.pending()) return; // typed meanwhile: that text stays
      loaded.current = true;
      version.current = embed.version;
      saver.loaded(embed.body);
      setNode(embed);
      setText(embed.body);
      setPhase("ready");
    } catch (err: any) {
      // Only links to nodes that existed get an embed, so a 404 means deleted.
      if (err?.status === 404) {
        setPhase("deleted");
        setTimeout(() => onCloseRef.current(), 1500);
      } else setPhase("error");
    }
  }, [scope.nestId, id, saver]);

  useEffect(() => {
    void load();
  }, [load]);

  // Back to the window: show what changed meanwhile, unless typing here.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "hidden" || saver.pending() || !loaded.current) return;
      void load();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [load, saver]);

  // Closed (or gone) with unsaved text: it is saved now, not lost.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void saver.flush();
    };
  }, [saver]);

  const inner: EmbedScope = { ...scope, depth: scope.depth + 1, ancestors: [...scope.ancestors, id] };
  const spec = nodeTypeSpec(node?.type);
  const stage = node && node.type === "task" ? currentStage(node.tags, stageNamespace(settings?.task_rules)) : undefined;

  return (
    <div
      data-testid="wiki-embed"
      data-wiki-target={id}
      contentEditable={false}
      // Rendered through a portal inside the page: React would carry these
      // up to the page (click-to-edit, click-to-focus). Not mouseup or keys:
      // the editors here listen for those on the document.
      onClick={stopReact}
      onMouseDown={stopReact}
      onFocus={stopReact}
      className="wiki-embed not-prose my-2 rounded-md border bg-card text-card-foreground"
    >
      <div data-testid="wiki-embed-header" className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs">
        <button
          type="button"
          data-testid="wiki-embed-collapse"
          aria-label="Close"
          className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-accent"
          onClick={onClose}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        {node && (
          <>
            <spec.Icon className={`h-3.5 w-3.5 ${spec.text}`} aria-hidden />
            <span className="text-sm font-medium">{node.title}</span>
            <span className="text-muted-foreground">{spec.label}</span>
            {stage && (
              <span className="rounded border px-1.5 py-0.5">
                {stageStyle(settings?.task_rules, stage).label || stageLabel(stage)}
              </span>
            )}
            {node.assignee && <span className="text-muted-foreground">{node.assignee_name || node.assignee}</span>}
            {node.due && <span className="text-muted-foreground">Due {formatDue(node.due, localToday())}</span>}
            <Button type="button" variant="ghost" size="sm" className="ml-auto h-6 px-2 text-xs" onClick={() => scope.openLink(id)}>
              Open
            </Button>
          </>
        )}
      </div>
      {phase === "loading" && <div className="h-10 px-3 py-2 text-sm text-muted-foreground">Opening…</div>}
      {phase === "error" && (
        <div className="flex h-10 items-center gap-2 px-3 text-sm text-muted-foreground">
          Couldn't open this item.
          <Button type="button" variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => { setPhase("loading"); void load(); }}>
            Try again
          </Button>
        </div>
      )}
      {phase === "deleted" && <div className="h-10 px-3 py-2 text-sm text-muted-foreground">This item was deleted.</div>}
      {phase === "ready" && node && (
        <EmbedScopeContext.Provider value={inner}>
          <div data-testid="wiki-embed-body" className="px-1">
            {node.can_edit && !node.newer_draft && !OWN_PAGE_ONLY.has(node.type) ? (
              <MarkdownEditor
                content={text}
                onChange={(next) => {
                  setText(next);
                  // The editor re-serialises on load; only a real change is an edit.
                  if (saver.typed(next)) setSaved(null);
                }}
                nestId={scope.nestId}
                currentNodeId={id}
                onWikiLinkClick={(title, linkId) => scope.openLink(linkId || title)}
                autofocus={false}
                compact
                variant="page"
              />
            ) : (
              <DocumentViewer
                content={text}
                onWikiLinkClick={(t) => scope.openLink(t)}
                className="min-h-0 max-h-none px-3 py-2"
              />
            )}
          </div>
          <div data-testid="wiki-embed-status" className="border-t px-3 py-1 text-xs text-muted-foreground">
            {statusText(node, saved)}
          </div>
        </EmbedScopeContext.Provider>
      )}
    </div>
  );
}
