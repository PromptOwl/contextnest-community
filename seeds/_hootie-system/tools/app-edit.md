---
title: Edit an app
name: app_edit
binds_to: primitive:app_edit
writes: true
input_schema:
  type: object
  properties:
    nest: { type: string, description: The nest (id or name) }
    app: { type: string, description: "The app's name" }
    file: { type: string, enum: [data, page], description: data or page }
    old_string: { type: string, description: The exact text to replace }
    new_string: { type: string, description: The text to put in its place }
    replace_all: { type: boolean, description: Replace every occurrence }
  required: [nest, app, file, old_string, new_string]
---
Propose a small change to one file of an app: replace old_string with new_string, exactly. old_string must appear once in the file (read it first with app_read; give enough surrounding text), or set replace_all. Add a column by editing the table's header line (data), e.g. "id:key,customer,notes" → "id:key,customer,notes,due:date"; existing rows keep their values. Nothing changes until the person confirms the card.
