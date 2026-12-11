---
"@promptowl/contextnest-community": patch
---

Review requests name people by display name, not email: `GET /me/work` rows carry `requested_by_name`, the review queue sets `requestedByName` for people too, and My Work and the review pane use them (PO-1640).
