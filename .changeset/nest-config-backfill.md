---
"@promptowl/contextnest-community": patch
---

On the first start after this update, the server writes a settings file (`.context/config.yaml`, with version 1 and the nest name) for each existing nest that has none, so Structure rules can be saved on older nests. An existing settings file is never changed. A nest that fails is logged and skipped, and the server tries it again on the next start.
