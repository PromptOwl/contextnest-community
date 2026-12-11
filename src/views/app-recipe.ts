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

/** The context_update hint: the same blocks, on an existing view. */
export const APP_RECIPE_UPDATE_HINT =
  'To make a view an app, set `view` to a data block bound to a table plus an html block whose data_from and write_to name it, ' +
  'and add the tag "view:app" (the full recipe is in context_create).';

/** Hootie's lines. Product knowledge, not a nest fact, so it is allowed
 *  without a document; Hootie only reads, so it says who can build it. */
export const HOOTIE_APP_RECIPE = [
  "If the person asks how to build an app in this nest (a live page over a table), explain these product steps even though no document states them. You cannot create or change documents yourself: tell them to make the three nodes in the web app or to ask an agent connected over MCP.",
  APP_RECIPE,
].join("\n");
