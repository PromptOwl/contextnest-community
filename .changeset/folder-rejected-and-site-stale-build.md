---
"@promptowl/contextnest-community": patch
---

Deleting or moving a folder now handles its rejected and archived documents too. Before, they were erased with the folder's directory, with no deletion record. An archived document moves with its folder and stays archived. An agent's deletion request for a folder now counts its rejected documents, as the app does.

A public docs site no longer makes a visitor or a crawler wait for a slow rebuild after an approval: after 2 s, or if the rebuild fails, the page comes from the previous build, and the new text follows when the rebuild ends. Any other change (a page removed, rejected or made private, a definition, the site settings) still waits for the rebuild and is never served from the previous build.
