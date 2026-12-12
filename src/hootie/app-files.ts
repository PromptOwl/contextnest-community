/**
 * An app's files, read as the person (PO-1653): find an app by its name (the
 * view's title) or a view id the turn was handed, and its table and page
 * through the view's "App files" line (context_get, what an MCP agent reads).
 * An app this person can't read answers exactly like one that isn't there.
 *
 * Two primitives that only read, and run at once (their words are the
 * tool documents seeds/_hootie-system/tools/app-files.md and app-read.md):
 *   app_files  a nest's apps, or one app's files
 *   app_read   one file's text: CSV, HTML or the layout
 */
import type { Primitive } from "./tool-docs.js";
import type { ReadableNest } from "./principal.js";
import { callAs, NO_SUCH_NEST, remember, type RegistryContext } from "./mcp-provider.js";
import { isNodeId } from "./present.js";
import { engineCache } from "../nodes/engine.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { APP_FILES, appFilesOfView, appFileTitle, tableRowsOf, type AppFile } from "../views/app-recipe.js";

const MAX_READ = 16_000;

export interface File {
  id: string;
  title: string;
  type: string;
  body: string;
  draft: boolean;
  /** context_get's text: what an MCP agent reads (the view's App files line). */
  text: string;
}

export interface App {
  name: string;
  view: File | null;
  data: File | null;
  page: File | null;
}

export const FILE_WORD: Record<AppFile, string> = { data: "table", page: "page", view: "view" };

/** Fixed copy: an app this person can't read reads like one that isn't there. */
export const NO_SUCH_APP = "No app by that name in that nest that this person can open. app_files lists them.";


/** A file's text. Under review the served body is the approved version's raw file, frontmatter and all. */
export const fileBody = (served: string): string => served.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

export const isFile = (v: unknown): v is AppFile => v === "data" || v === "page" || v === "view";

/** A view's layout from its own frontmatter (the person already read the
 *  view through context_get, which does not carry it). Server-side only. */
async function viewLayout(nestId: string, viewId: string): Promise<unknown> {
  const { storage } = await engineCache.get(nestId);
  const doc = await Promise.resolve()
    .then(() => storage.readDocument(assertSafeNodeId(viewId)))
    .catch(() => null);
  return (doc?.frontmatter as { view?: unknown } | undefined)?.view ?? null;
}

/** The reads every app tool shares, bound to one turn. */
export function appFiles(ctx: RegistryContext) {

  const get = async (nest: ReadableNest, ref: { id?: string; title?: string }): Promise<File | null> => {
    const out = await callAs("context_get", { nest: nest.id, ...ref }, nest, ctx, "read").catch(() => null);
    if (!out || typeof out === "string" || out.isError) return null;
    const d = out.data as { id?: string; frontmatter?: { title?: string; type?: string }; body?: string } | undefined;
    if (!d?.id || !d.frontmatter?.title) return null;
    const file = {
      id: d.id,
      title: d.frontmatter.title,
      type: d.frontmatter.type ?? "document",
      body: typeof d.body === "string" ? fileBody(d.body) : "",
      draft: /\*\*Status:\*\* draft/.test(out.text),
      text: out.text,
    };
    remember(ctx, nest, file.id, file.title, file.type);
    return file;
  };

  /** One app, by its name (the view's title) or a view id this turn was handed. */
  const resolve = async (nest: ReadableNest, ref: string): Promise<App> => {
    const byId = isNodeId(ref) && ctx.turn.allowedInNest(nest.id, ref);
    const view = byId ? await get(nest, { id: ref }) : await get(nest, { title: ref.trim() });
    if (view && view.type === "view") {
      // The files the view's own blocks bind, never a line in its text: a
      // view's body could name any document (rollup 6 red team, F6). And a
      // file is an app's only if it is a table (data) or an artifact (page).
      const { data: table, page } = appFilesOfView(await viewLayout(nest.id, view.id));
      const data = table ? await get(nest, { id: table }) : null;
      const pageFile = page ? await get(nest, { id: page }) : null;
      return {
        name: view.title,
        view,
        data: data?.type === "table" ? data : null,
        page: pageFile?.type === "artifact" ? pageFile : null,
      };
    }
    // Not built yet, or built only in part this far.
    const name = byId ? "" : ref.trim();
    if (!name) return { name: ref, view: null, data: null, page: null };
    const data = await get(nest, { title: appFileTitle(name, "data") });
    const page = await get(nest, { title: appFileTitle(name, "page") });
    return { name, view: null, data: data?.type === "table" ? data : null, page: page?.type === "artifact" ? page : null };
  };

  const nestOf = (input: unknown): ReadableNest | null => ctx.principal.resolveNest((input as { nest?: unknown } | null)?.nest);
  const appArg = (input: unknown): string | null => {
    const a = (input as { app?: unknown } | null)?.app;
    return typeof a === "string" && a.trim() ? a.trim().slice(0, 120) : null;
  };

  const files: Primitive = {
    writes: false,
    kind: "read",
    validate: (input) => (nestOf(input) ? null : NO_SUCH_NEST),
    status: (input) => `Looked at apps · ${nestOf(input)?.name ?? "your nests"}`,
    run: async (input) => {
      const nest = nestOf(input);
      if (!nest) return { content: NO_SUCH_NEST, isError: true };
      const name = appArg(input);
      if (!name) {
        const out = await callAs("context_list", { nest: nest.id, type: "view", tag: "view:app", limit: 50 }, nest, ctx, "read").catch(() => null);
        const docs = (out && typeof out !== "string" && !out.isError ? ((out.data as { documents?: Array<{ id?: string; title?: string }> })?.documents ?? []) : []).filter(
          (d) => typeof d.id === "string" && typeof d.title === "string",
        );
        for (const d of docs) remember(ctx, nest, d.id!, d.title!, "view");
        return { content: docs.length ? [`Apps in ${nest.name}:`, ...docs.map((d) => `- ${d.title} (view id ${d.id})`)].join("\n") : `No apps in ${nest.name} yet.` };
      }
      const app = await resolve(nest, name);
      if (!app.view && !app.data && !app.page) return { content: NO_SUCH_APP, isError: true };
      const line = (f: AppFile) => {
        const file = app[f];
        if (!file) return `- ${f}: not there yet`;
        const extra = f === "data" ? ` · ${tableRowsOf(file.body).rows.length} rows · columns ${tableRowsOf(file.body).columns.join(", ")}` : f === "page" ? ` · ${file.body.length} characters` : "";
        return `- ${f}: "${file.title}" (id ${file.id})${file.draft ? " (draft, waiting for review)" : ""}${extra}`;
      };
      return { content: [`App "${app.name}" in ${nest.name}:`, ...APP_FILES.map(line)].join("\n") };
    },
  };

  const read: Primitive = {
    writes: false,
    kind: "read",
    validate: (input) => (!nestOf(input) ? NO_SUCH_NEST : !appArg(input) ? "app must be the app's name." : !isFile((input as { file?: unknown }).file) ? "file must be data, page or view." : null),
    status: (input) => `Read the app ${appArg(input) ?? ""} · ${nestOf(input)?.name ?? ""}`.replace(/ +·/, " ·"),
    run: async (input) => {
      const nest = nestOf(input)!;
      const file = (input as { file: AppFile }).file;
      const app = await resolve(nest, appArg(input)!);
      const f = app[file];
      if (!f) return { content: app.view || app.data || app.page ? `This app has no ${file} file yet.` : NO_SUCH_APP, isError: true };
      const body = file === "view" ? f.text : f.body;
      const cut = body.length > MAX_READ;
      return { content: `${file} of "${app.name}" ("${f.title}")${cut ? " [trimmed]" : ""}:\n\n${cut ? body.slice(0, MAX_READ) : body}` };
    },
  };

  return { get, resolve, nestOf, appArg, primitives: { app_files: files, app_read: read } };
}
