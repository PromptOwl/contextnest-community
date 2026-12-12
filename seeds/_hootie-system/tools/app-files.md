---
title: "List an app's files"
name: app_files
binds_to: primitive:app_files
writes: false
input_schema:
  type: object
  properties:
    nest: { type: string, description: The nest (id or name) }
    app: { type: string, description: "One app's name, to list its files" }
  required: [nest]
---
List a nest's apps (live pages over a table), or with `app` one app's files: data (the table, CSV), page (the HTML) and view (binds them). Each app lives in its own folder, apps/<name>/.
