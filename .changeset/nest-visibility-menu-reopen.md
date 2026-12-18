---
"@promptowl/contextnest-community": patch
---

The nest visibility menu (beside the nest's name, and on a document page) opens and stays open when clicked again right after a change. Before, a click within about a tenth of a second of the change opened the menu and closed it at once (PO-1856). The menu also stays shut while a change is saving: before, a click on the document page's visibility control could open it mid-save, and a second choice could be overwritten by the first save when it landed.
