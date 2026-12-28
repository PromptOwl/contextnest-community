---
"@promptowl/contextnest-community": patch
---

Fix My Work **Tasks** tab intermittently rendering an empty content pane after a hard reload or direct deep-link to `/my-work` (po-1611).

- Clear `workLoading` and `workError` when React Query's `liveWork` resolves.
- Add a sequence guard (`loadSeqRef`) to `loadWork()` so a stale pre-bootstrap request cannot overwrite a newer load when `currentUserEmail` settles, and keep existing data visible when `liveWork` is already loaded.
- Render explicit loading (`my-work-tasks-loading`) and error + Retry (`my-work-tasks-error`) states on the **Tasks** tab instead of rendering nothing when `workLoading` is true.
