---
"@promptowl/contextnest-community": patch
---

Replace the native browser `window.confirm` popup with the app's `AlertDialog` when permanently deleting a Distill schedule (po-2083).

- In `ui/src/components/distill/DistillSchedules.tsx`, clicking **Delete for good** now opens the standard `AlertDialog` (`Delete "<name>" for good?`) with **Cancel** and destructive **Delete for good** buttons (with loading spinner).
