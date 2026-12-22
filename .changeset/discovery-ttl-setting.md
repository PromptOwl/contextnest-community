---
"@promptowl/contextnest-community": patch
---

New setting `DISCOVERY_TTL_MS` sets how long the server keeps a nest's document list in memory. The default stays 30 s. On a single instance on a Cloud Storage (GCS FUSE) mount, set it higher (for example `900000`) together with `DRIFT_SCAN_INTERVAL_MS=0`: a big nest then is not read again file by file every 30 s, and requests no longer stall behind that read.
