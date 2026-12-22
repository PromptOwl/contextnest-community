---
"@promptowl/contextnest-community": patch
---

An imported nest now gets its own settings file (`.context/config.yaml`, with version 1 and the nest name) when its documents are registered. Before, an import left the nest without one, so Structure rules could not be saved there. An existing settings file is never changed.
