---
"@promptowl/contextnest-community": patch
---

Settings → Task numbering has a Stages list in place of the comma-separated "Stage columns" box. Each stage has a name, a colour, a "Done" switch and up/down order, and "Add stage" adds one. Renaming changes only the name people see: the stage key (the tag tasks carry) never changes. A stage that tasks are still in cannot be deleted until they move. The nest's names and colours show on board column headers, the task page stage picker, the Relations stage icons and My Work. `task_rules` takes a new `stage_styles` field (`{ "<stage>": { label, color } }`).
