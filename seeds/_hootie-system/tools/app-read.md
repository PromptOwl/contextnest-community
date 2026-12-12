---
title: Read an app
name: app_read
binds_to: primitive:app_read
writes: false
input_schema:
  type: object
  properties:
    nest: { type: string, description: The nest (id or name) }
    app: { type: string, description: "The app's name" }
    file: { type: string, enum: [data, page, view], description: "data, page or view" }
  required: [nest, app, file]
---
Read one file of an app: data (the table as CSV), page (the HTML) or view (the layout). Read a file before you edit it.
