---
"@promptowl/contextnest-community": patch
---

A nest imported from a zip made on macOS keeps its CONTEXT.md as the nest's instructions (PO-1022). The import now skips the `__MACOSX` folder that macOS Compress adds. Before, that folder stopped the import from removing the zip's wrapper folder, so CONTEXT.md went into a subfolder and the `._` files from macOS became documents.
