/**
 * How to build an app (PO-1614): one text, told to every reader.
 *
 * A view with a `data` block bound to a table and an `html` block that names
 * it in `data_from` and `write_to` is a live app: the frame reads the rows
 * (core.ts, nest-data) and adds, changes or deletes them through the page's
 * write bridge (write.ts). This recipe is what the MCP `context_create` /
 * `context_update` descriptions and Hootie's system prompt carry. API.md
 * ("Build an app (view apps)") and the seeds' "Build an app" document say the
 * same steps at more length; test/app-recipe.test.ts keeps them in step.
 */

import { injectNestData, serializeNestData } from "./core.js";
import { parseTable } from "../tables/service.js";

/** Compact, rides on every tools/list. Keep it under 900 characters. */
export const APP_RECIPE =
  'Build an app (a live page over a table) in three nodes: ' +
  '(1) type "table", content a CSV header whose first column is `:key`, e.g. "id:key,title,done". ' +
  '(2) type "artifact", the app\'s HTML. It reads JSON.parse(document.getElementById("nest-data").textContent).d.rows and adds a row with ' +
  'window.parent.postMessage({type:"nest-write",block:"d",ops:[{op:"append",row:{...}}],token},"*"), ' +
  'token = JSON.parse(document.getElementById("nest-write-token").textContent) if present; reply: "nest-write-result". ' +
  '(3) type "view" with view {blocks:[{id:"d",data:{binding:"<table id>"}},{id:"h",html:{ref:"<artifact id>",data_from:["d"],write_to:["d"]}}]}. ' +
  'Tag the view "view:app" to open it as the app, "view:viewer" for the signed-in {id,email,name} in #nest-viewer. ' +
  'An app reads and writes table rows; list and md are read only; use a button, not a <form>. Data and writes need the view and the artifact approved.';

/** The same recipe over tasks (Tracker 0, PO-1894): a data block bound to a
 *  task selector instead of a table. At most 400 characters. */
export const TASK_APP_RECIPE =
  'Task app: a data.select block and an html block that writes to it. ' +
  'In a user gesture, one op per nest-write: create {set:{title,body}}, update {task,set}, move {task,stage} or {task,rank:{key,order}}, ' +
  'comment {task,body}, with base_version. Stage then rank is two-step, no rollback. nest-open {node} opens a row. ' +
  '"withheld": unapproved, or an author can\'t read here. "read_only": show its message.';

/** The context_update hint: the same blocks, on an existing view. */
export const APP_RECIPE_UPDATE_HINT =
  'To make a view an app, set `view` to a data block bound to a table plus an html block whose data_from and write_to name it, ' +
  'and add the tag "view:app" (the full recipe is in context_create).';

/**
 * Hootie's lines. Product knowledge, not a nest fact, so it is allowed
 * without a document. Inside one nest's panel Hootie only reads: it says who
 * can build it. On Home it builds with the app tools (src/hootie/app-provider.ts).
 */
export const HOOTIE_APP_RECIPE = [
  "If the person asks how to build an app in this nest (a live page over a table), explain these product steps even though no document states them. You cannot create or change documents from this panel: Hootie on Home can build it for anyone who can edit the nest, or they can make the three nodes in the web app or ask an agent connected over MCP.",
  // po-1773: the limit went missing most when a nest document gave the steps.
  "Every answer about building an app, whether the steps come from here or from a nest document, MUST end with one sentence that says you cannot create these from this panel, and that Hootie on Home, the web app or an agent connected over MCP can.",
  APP_RECIPE,
].join("\n");

// ─── An app as a folder (Hootie's app tools, PO-1653) ──────────────────────
// The same three nodes, kept together in one folder like a project:
//   apps/<name>/data   the table      title "<Name> data"
//   apps/<name>/page   the HTML       title "<Name> page"
//   apps/<name>/view   the view       title "<Name>" (tagged view:app)
// Titles are unique per nest (nodes are found by title), so each file's
// title carries the app's name.

export type AppFile = "data" | "page" | "view";
export const APP_FILES: AppFile[] = ["data", "page", "view"];
const APP_ROOT = "apps";

/** "Customer follow-ups" → "customer-follow-ups" (the same slug rule as node ids). */
export const appSlug = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");

export const appFolder = (name: string): string => `${APP_ROOT}/${appSlug(name)}`;

/** A file's title: the view carries the app's own name. */
export function appFileTitle(name: string, file: AppFile): string {
  const n = name.trim();
  return file === "view" ? n : `${n} ${file}`;
}

/** The view's layout: the data block bound to the table, the page reading and writing it. */
export function appViewLayout(tableId: string, pageId: string) {
  return {
    blocks: [
      { id: "d", data: { binding: tableId } },
      { id: "h", html: { ref: pageId, data_from: ["d"], write_to: ["d"] } },
    ],
  };
}

/** The ids a view's blocks bind: its table (first data block) and its page (first html block). */
export function appFilesOfView(view: unknown): { data: string | null; page: string | null } {
  const blocks = (view as { blocks?: unknown } | null)?.blocks;
  let data: string | null = null;
  let page: string | null = null;
  if (Array.isArray(blocks)) {
    for (const b of blocks as Array<Record<string, any>>) {
      if (!data && typeof b?.data?.binding === "string") data = b.data.binding;
      if (!page && typeof b?.html?.ref === "string") page = b.html.ref;
    }
  }
  return { data, page };
}

/**
 * An exact-string edit, like a coding agent's edit tool: `old` must occur
 * exactly once (or `all` replaces every occurrence), so a small change never
 * rewrites the whole file and a stale edit fails instead of landing wrong.
 */
export function exactReplace(text: string, old: string, replacement: string, all = false): { ok: true; text: string } | { ok: false; error: string } {
  if (!old) return { ok: false, error: "old_string must not be empty." };
  if (old === replacement) return { ok: false, error: "old_string and new_string are the same." };
  const count = text.split(old).length - 1;
  if (count === 0) return { ok: false, error: "old_string is not in the file. Read it again and copy the text exactly." };
  if (count > 1 && !all) return { ok: false, error: `old_string is in the file ${count} times. Give more surrounding text so it is unique, or set replace_all.` };
  return { ok: true, text: all ? text.split(old).join(replacement) : text.replace(old, () => replacement) };
}

/** A table body's rows as a data block hands them to a page: one object per row, by column name. */
export function tableRowsOf(csv: string): { columns: string[]; rows: Record<string, string>[] } {
  try {
    const t = parseTable(csv);
    const columns = t.columns.map((c) => c.name);
    return { columns, rows: t.rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""]))) };
  } catch {
    return { columns: [], rows: [] };
  }
}

/** Rows a preview shows at most. */
const PREVIEW_ROWS = 50;

/**
 * The page as it would open, for a confirm card's preview: the draft HTML
 * with the table's rows in its `nest-data`, through the same injection the
 * view page uses. The write token is empty (`null`): a page that reads it on
 * load, as the recipe says, still draws its rows, and a write goes nowhere.
 */
export function appPreviewHtml(html: string, csv: string | null): string {
  const { columns, rows } = csv ? tableRowsOf(csv) : { columns: [], rows: [] };
  const data = { d: { ok: true, kind: "data", columns, rows: rows.slice(0, PREVIEW_ROWS) } };
  const json = serializeNestData(data as never);
  // Both elements go in at the one insertion point nest-data uses.
  return injectNestData(html, `${json}</script><script type="application/json" id="nest-write-token">null`);
}
