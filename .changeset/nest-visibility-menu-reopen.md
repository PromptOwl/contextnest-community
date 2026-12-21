---
"@promptowl/contextnest-community": patch
---

Every dropdown menu opens and stays open when its button is clicked again right after a choice. Before, a click while the menu was still fading out (about a tenth of a second) opened the menu and closed it at once (PO-1856). The nest visibility menu also stays shut, and takes no second choice, while a change is saving, including while a description written in the "Make this nest public?" dialog saves. Before, a second choice could be overwritten by the first save when it landed.
