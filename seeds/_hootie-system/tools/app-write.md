---
title: "Write an app's files"
name: app_write
binds_to: primitive:app_write
writes: true
input_schema:
  type: object
  properties:
    nest: { type: string, description: The nest (id or name) }
    app: { type: string, description: "The app's name, e.g. \"Customer follow-ups\"" }
    file: { type: string, enum: [data, page, view], description: "data, page or view" }
    content: { type: string, description: "The file's full text (data: CSV; page: HTML; view: omit)" }
  required: [nest, app, file]
---
Propose creating or replacing one file of an app, in its folder apps/<name>/. file "data": content is the table as CSV, first column the row key ending in :key (e.g. "id:key,customer,next_step,done"), optionally with a few rows. file "page": content is the whole HTML document (read rows from nest-data, write with nest-write; a button, not a <form>). file "view": no content; it binds the app's data and page and opens as the app. Build a new app as data, then page, then view, in one turn. To change part of an existing file use app_edit. Nothing changes until the person confirms the card.
