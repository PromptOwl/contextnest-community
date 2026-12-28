---
title: Build an app
---
# Build an app

An app is a live page over a table. People open it, see the rows and add new ones. It is a view with two blocks: a `data` block that reads a table, and an `html` block that shows your page and may write back to that table.

You can ask an agent connected over MCP to build it for you. Give it this page.

## The three parts

1. **A table** (type "table"). Its first line is the header. The first column is the row key and ends in `:key`. Example: `id:key,title,done`.
2. **The page** (type "artifact"). This is the app's HTML. It runs in a sandbox with no network and no form submit: use a button, not a `<form>`. It gets the rows from the view and asks the view to write.
3. **The view** (type "view"). Its blocks connect the two:

```json
{ "blocks": [
  { "id": "d", "data": { "binding": "<table id>" } },
  { "id": "h", "html": { "ref": "<artifact id>", "data_from": ["d"], "write_to": ["d"] } }
] }
```

`data_from` gives the page the rows of block `d`. `write_to` lets the page add, change and delete rows of that table. Add the tag `view:app` to the view to open it as the app by default.

## What the page does

Read the rows:

```js
var data = JSON.parse(document.getElementById("nest-data").textContent);
var rows = data.d.ok ? data.d.rows : [];   // [{ id: "r1", title: "…", done: "" }]
```

Add a row:

```js
var tokenEl = document.getElementById("nest-write-token"); // absent until view and page are approved
var token = tokenEl ? JSON.parse(tokenEl.textContent) : null;
window.parent.postMessage({ type: "nest-write", block: "d", token: token,
  ops: [{ op: "append", row: { id: "r" + Date.now(), title: "New lead" } }] }, "*");
window.addEventListener("message", function (e) {
  if (e.data && e.data.type === "nest-write-result") { /* e.data.ok, e.data.state, e.data.error */ }
});
```

Other operations: `{ op: "update", key, set: { … } }` and `{ op: "delete", key }`.

Know who is using the app (optional). Add the tag `view:viewer` to the view, and the page gets the signed-in person:

```js
var meEl = document.getElementById("nest-viewer"); // absent without the tag, or for a public visitor
var me = meEl ? JSON.parse(meEl.textContent) : null;  // { id, email, name }
// e.g. assign a task to them: { op: "append", row: { id: "r" + Date.now(), title: "…", assignee: me.email } }
```

## What an app can and cannot do

- Table rows: read and write.
- `list` blocks (documents that match a selector) and `md` blocks (one document's text): read only. A list gives `id, title, version, status, tags` only.
- Each write is made as the person who uses the app, with their own permission. In a nest with review on, the change is a draft that goes to review.
- The page gets data and may write only after the view and the page are approved, and only while everyone who wrote them can read this nest. Otherwise its data entry is `withheld` and it has no write token: have the page say so in words, e.g. "This view's data is held back: the view or its page needs approval, or was written by someone who can't read this nest." It shows no rows then.
- If a write comes back with `error: "read_only"`, show its `message` to the person as it is: the app can't save right now, and the message says what will fix it.

## Check it

1. Open the view. You see your page with the table's rows.
2. Add a row. Open the table. The row is there, or in review if the nest has review on.
