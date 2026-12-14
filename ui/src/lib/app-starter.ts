/**
 * New → App (PO-1617): one step that makes a small working app.
 *
 * An app is a §1.12 view whose layout holds an html block. The starter is
 * three ordinary nodes, made through the same `POST /nests/:id/nodes` every
 * other create uses, so governance, access and review behave as for any write:
 *
 *   1. a table "<name> data" with a key column and no rows,
 *   2. an artifact "<name> page": the starter HTML below,
 *   3. a view "<name>": a `data` block `d` bound to the table and an `html`
 *      block `h` with `data_from: ["d"]` and `write_to: ["d"]`, tagged
 *      `view:app` so it opens as the app (PO-1585).
 *
 * The starter HTML lists the table's rows from `nest-data` and adds a row
 * through the view page's write bridge (`src/views/write.ts`): it posts
 * `{ type: "nest-write", block: "d", ops: [{ op: "append", row }], token }`
 * to its parent and reads the `nest-write-result`. It loads nothing from the
 * network (the frame's CSP forbids it) and says in plain words when the data
 * is withheld (a draft not yet approved) or when it has no write token.
 */

import { VIEW_APP_TAG } from "./view-app-mode";

/** The tag that opens a view as its app by default (PO-1585): one constant, in view-app-mode. */
export const APP_TAG = VIEW_APP_TAG;
/** The data block the starter binds, and the html block that shows it. */
export const APP_DATA_BLOCK = "d";
export const APP_HTML_BLOCK = "h";
/** The starter table: a key column first (row ops address rows by it). */
export const APP_TABLE_HEADER = "id:key,title,notes";

/** App needs table and artifact nodes, and views. */
export function appStarterOffered(flags: { typeTableEnabled: boolean; typeArtifactEnabled: boolean; typeViewEnabled: boolean }): boolean {
  return flags.typeTableEnabled && flags.typeArtifactEnabled && flags.typeViewEnabled;
}

/** The label of a view's type: "App" when its layout has an html block. */
export function viewTypeLabel(hasApp: boolean): "App" | "View" {
  return hasApp ? "App" : "View";
}

/** "Leads" for the first try, "Leads 2", "Leads 3" … after a title clash. */
export function numberedName(name: string, n: number): string {
  return n <= 1 ? name : `${name} ${n}`;
}

export function appTitles(name: string, n = 1): { view: string; table: string; page: string } {
  const base = numberedName(name.trim(), n);
  return { view: base, table: `${base} data`, page: `${base} page` };
}

export interface NodePayload {
  title: string;
  type: string;
  content: string;
  tags?: string[];
  folder?: string;
  view?: unknown;
}

const inFolder = (folder?: string) => (folder ? { folder } : {});

export function starterTablePayload(title: string, folder?: string): NodePayload {
  return { title, type: "table", content: APP_TABLE_HEADER, ...inFolder(folder) };
}

export function starterArtifactPayload(title: string, appName: string, folder?: string): NodePayload {
  return { title, type: "artifact", content: starterAppHtml(appName), ...inFolder(folder) };
}

export function starterViewPayload(
  title: string,
  ref: { tableId: string; tableTitle: string; artifactId: string; pageTitle: string },
  folder?: string,
): NodePayload {
  const { tableId, artifactId } = ref;
  return {
    title,
    type: "view",
    content: `A small app. Its rows live in the table "${ref.tableTitle}". Edit the page "${ref.pageTitle}" to change how it looks.`,
    tags: [APP_TAG],
    view: {
      blocks: [
        { id: APP_DATA_BLOCK, data: { binding: tableId } },
        { id: APP_HTML_BLOCK, html: { ref: artifactId, data_from: [APP_DATA_BLOCK], write_to: [APP_DATA_BLOCK] } },
      ],
    },
    ...inFolder(folder),
  };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The starter app. Plain HTML, inline CSS and one inline script; every value
 * from the table is set with textContent, never as markup.
 */
export function starterAppHtml(appName: string): string {
  const name = escapeHtml(appName.trim() || "App");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>
  body { font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 24px; color: #1f2937; background: #fff; }
  main { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 16px; }
  .add { display: flex; gap: 8px; flex-wrap: wrap; margin: 0 0 16px; }
  input { flex: 1 1 160px; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 6px; font: inherit; }
  button { padding: 8px 14px; border: 0; border-radius: 6px; background: #111827; color: #fff; font: inherit; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid #e5e7eb; }
  li { padding: 10px 2px; border-bottom: 1px solid #e5e7eb; }
  li span { display: block; color: #6b7280; font-size: 13px; }
  #note { color: #6b7280; margin: 0 0 12px; }
</style>
</head>
<body>
<main>
  <h1>${name}</h1>
  <p id="note"></p>
  <div id="add" class="add">
    <input id="title" name="title" placeholder="Title" maxlength="200" autocomplete="off">
    <input id="notes" name="notes" placeholder="Notes" maxlength="500" autocomplete="off">
    <button id="save" type="button">Add</button>
  </div>
  <ul id="rows"></ul>
</main>
<script>
(function () {
  "use strict";
  var BLOCK = "${APP_DATA_BLOCK}";
  var note = document.getElementById("note");
  var list = document.getElementById("rows");
  var form = document.getElementById("add");
  var save = document.getElementById("save");
  function readJson(el) {
    if (!el) return null;
    try { return JSON.parse(el.textContent || ""); } catch (e) { return null; }
  }
  function say(text) { note.textContent = text; }
  function addRow(row) {
    var li = document.createElement("li");
    li.textContent = row.title || "(no title)";
    if (row.notes) {
      var s = document.createElement("span");
      s.textContent = row.notes;
      li.appendChild(s);
    }
    list.appendChild(li);
  }
  var data = readJson(document.getElementById("nest-data"));
  var entry = data && data[BLOCK];
  if (!data) {
    say("Open this page through its view to see the data.");
  } else if (!entry || !entry.ok) {
    say(entry && entry.error === "withheld"
      ? "This app shows its data once the view and this page are published."
      : "The data for this app is not available to you.");
  } else {
    var rows = entry.rows || [];
    for (var i = 0; i < rows.length; i++) addRow(rows[i]);
    if (!rows.length) say("Nothing here yet. Add the first one.");
  }
  var token = readJson(document.getElementById("nest-write-token"));
  if (typeof token !== "string" || !entry || !entry.ok) {
    form.style.display = "none";
    if (entry && entry.ok) say((note.textContent ? note.textContent + " " : "") + "You can read this app but not add to it.");
    return;
  }
  var pending = null;
  // The frame is sandboxed without allow-forms, so a form element never submits:
  // the button and the Enter key call add() instead.
  var titleEl = document.getElementById("title");
  var notesEl = document.getElementById("notes");
  function onEnter(ev) { if (ev.key === "Enter") { ev.preventDefault(); add(); } }
  titleEl.addEventListener("keydown", onEnter);
  notesEl.addEventListener("keydown", onEnter);
  save.addEventListener("click", add);
  function add() {
    var title = titleEl.value.trim();
    var notes = notesEl.value.trim();
    if (!title || pending) return;
    pending = { title: title, notes: notes };
    save.disabled = true;
    var key = "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    window.parent.postMessage({ type: "nest-write", block: BLOCK, token: token, id: key,
      ops: [{ op: "append", row: { id: key, title: title, notes: notes } }] }, "*");
  }
  window.addEventListener("message", function (ev) {
    var m = ev.data;
    if (ev.source !== window.parent || !m || m.type !== "nest-write-result" || !pending) return;
    var row = pending;
    pending = null;
    save.disabled = false;
    if (!m.ok) { say("Could not add it (" + (m.error || "error") + ")."); return; }
    titleEl.value = "";
    notesEl.value = "";
    if (m.state === "published") { addRow(row); say(""); }
    else { say("Sent for review. It shows here once it is published."); }
  });
})();
</script>
</body>
</html>
`;
}

/** What `create` returns: the made node's id is all this needs. */
export type CreateFn = (payload: NodePayload) => Promise<{ node: { id: string } }>;

/** A step failed after some nodes were made; `made` names them. */
export class StarterAppError extends Error {
  constructor(message: string, readonly made: string[]) {
    super(message);
    this.name = "StarterAppError";
  }
}

/** A title already in use: the server's 409 "A document already exists at …".
 *  Any other 409 is a real refusal and is reported, not retried. */
const isClash = (e: unknown) => {
  const err = e as { status?: number; message?: unknown } | null;
  return err?.status === 409 && /already exists/i.test(String(err.message ?? ""));
};
const MAX_TRIES = 9;

/**
 * Make the three nodes in order. A title clash (409) moves to the next number
 * ("Leads 2"); the number the table settles on is used for the other two,
 * and each of them moves on again only if its own title clashes.
 */
export async function createStarterApp(
  create: CreateFn,
  name: string,
  opts: { folder?: string } = {},
): Promise<{ viewId: string; tableId: string; artifactId: string; title: string }> {
  const clean = name.trim();
  if (!clean) throw new StarterAppError("Give the app a name.", []);
  const made: string[] = [];
  const attempt = async <T>(from: number, step: (n: number) => Promise<T>): Promise<{ n: number; out: T }> => {
    for (let n = from; n < from + MAX_TRIES; n++) {
      try {
        return { n, out: await step(n) };
      } catch (e) {
        if (!isClash(e)) {
          const why = e instanceof Error ? e.message : String(e);
          throw new StarterAppError(
            made.length ? `Could not finish the app: ${why} Made so far: ${made.join(", ")}.` : `Could not make the app: ${why}`,
            [...made],
          );
        }
      }
    }
    throw new StarterAppError(`The name "${clean}" and its numbered versions are all in use. Pick another name.`, [...made]);
  };

  const table = await attempt(1, async (n) => (await create(starterTablePayload(appTitles(clean, n).table, opts.folder))).node.id);
  made.push(appTitles(clean, table.n).table);
  const page = await attempt(table.n, async (n) =>
    // The page's heading is the app's numbered name ("Leads 2"), not the typed one.
    (await create(starterArtifactPayload(appTitles(clean, n).page, appTitles(clean, n).view, opts.folder))).node.id,
  );
  made.push(appTitles(clean, page.n).page);
  const ref = { tableId: table.out, tableTitle: made[0], artifactId: page.out, pageTitle: made[1] };
  const view = await attempt(table.n, async (n) => (await create(starterViewPayload(appTitles(clean, n).view, ref, opts.folder))).node.id);
  return { viewId: view.out, tableId: table.out, artifactId: page.out, title: appTitles(clean, view.n).view };
}
